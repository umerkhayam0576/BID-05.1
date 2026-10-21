import { requireStepUp } from '../mobile/service'
import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { approvalAbsences, approvalDecisions, approvalDelegations, approvalPolicies, approvalRequests, memberships, roles, users } from '../db/app-schema'
import {
  activeDelegationsFor, ApprovalError, cancelRequest, decideRequest, REQUEST_TYPES, runExecution, submitRequest,
} from './engine'
import type { Snapshot } from './engine'
import { buildApprovalRecord, canReadRecord } from './record'

/** Approval policies, requests, decisions, delegations and absences. Mounted at /api/approvals. */
export const approvalRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODES = ['single', 'n_of_m', 'majority', 'unanimous', 'sequential'] as const
const RISKS = ['low', 'standard', 'high', 'critical'] as const

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new HttpError(403, 'Permission denied: staff only')
  return { workspaceId, ctx, actor: { userId: ctx.userId, role: ctx.role.code, req } }
}

const canSeeAll = (ctx: AuthorizationContext) => ctx.permissions.includes('governance.manage') || ctx.permissions.includes('security.audit')
const idParam = (v: unknown, label: string) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new HttpError(404, label); return id }
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function dateValue(value: unknown, label: string): Date {
  const d = typeof value === 'string' ? new Date(value) : null
  if (!d || Number.isNaN(d.getTime())) throw new HttpError(400, `${label} must be a valid date and time`)
  return d
}

async function nameMap(workspaceId: string, ids: string[]) {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (!unique.length) return new Map<string, string>()
  const rows = await db.select({ id: users.id, name: users.displayName }).from(users).where(sql`${users.id}::text in (${sql.join(unique.map((i) => sql`${i}`), sql`, `)})`)
  void workspaceId
  return new Map(rows.map((r: { id: string; name: string }) => [String(r.id), r.name]))
}

async function internalMembers(workspaceId: string, ids: string[]) {
  if (!ids.length) return new Set<string>()
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), inArray(memberships.userId, ids), sql`${memberships.role} <> 'client'`))
  return new Set(rows.map((r: { userId: string }) => r.userId))
}

const wrap = (res: Response, error: unknown, fallback: string) => (error instanceof ApprovalError ? res.status(error.status).json({ error: error.message }) : fail(res, error, fallback))

/* ------------------------------------------------------------------ policies */

approvalRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const roleRows = await db.select({ code: roles.code, name: roles.name }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.status, 'active')))
    return res.json({ requestTypes: REQUEST_TYPES, modes: MODES, riskClasses: RISKS, roles: roleRows.filter((r: { code: string }) => r.code !== 'CLIENT'), canManagePolicies: ctx.permissions.includes('governance.manage'), canSeeAll: canSeeAll(ctx) })
  } catch (error) { return wrap(res, error, 'Could not load approval settings') }
})

approvalRoutes.get('/policies', async (req, res) => {
  try {
    const { workspaceId } = await context(req)
    const all = req.query.all === '1'
    const rows = await db.select().from(approvalPolicies).where(all ? eq(approvalPolicies.workspaceId, workspaceId) : and(eq(approvalPolicies.workspaceId, workspaceId), eq(approvalPolicies.status, 'active')))
      .orderBy(asc(approvalPolicies.requestType), asc(approvalPolicies.name), desc(approvalPolicies.version))
    return res.json({ policies: rows })
  } catch (error) { return wrap(res, error, 'Could not load policies') }
})

// A policy is never edited. A change is a new version that supersedes the old one; requests already submitted keep the version they started under.
approvalRoutes.post('/policies', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'governance.manage')
    const b = req.body ?? {}
    const requestType = REQUEST_TYPES.find((t) => t === b.requestType)
    if (!requestType) throw new HttpError(400, `requestType must be one of ${REQUEST_TYPES.join(', ')}`)
    const name = text(b.name, 120)
    if (!name) throw new HttpError(400, 'A policy needs a name')
    const mode = MODES.find((m) => m === b.mode)
    if (!mode) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`)
    const riskClass = b.riskClass === undefined ? 'standard' : RISKS.find((r) => r === b.riskClass)
    if (!riskClass) throw new HttpError(400, `riskClass must be one of ${RISKS.join(', ')}`)
    const roleRows = await db.select({ code: roles.code }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.status, 'active')))
    const knownRoles = new Set(roleRows.map((r: { code: string }) => r.code))
    const list = (v: unknown, label: string) => { if (v === undefined || v === null) return [] as string[]; if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new HttpError(400, `${label} must be a list`); return Array.from(new Set(v as string[])) }
    const checkRoles = (codes: string[]) => { const bad = codes.find((c) => !knownRoles.has(c) || c === 'CLIENT'); if (bad) throw new HttpError(400, `Unknown role: ${bad}`) }
    const eligibleRoles = list(b.eligibleRoles, 'eligibleRoles'); checkRoles(eligibleRoles)
    const eligibleUserIds = list(b.eligibleUserIds, 'eligibleUserIds')
    const escalationUserIds = list(b.escalationUserIds, 'escalationUserIds')
    const backupUserIds = list(b.backupUserIds, 'backupUserIds')
    const stages = Array.isArray(b.stages) ? b.stages : []
    const allPeople = [...eligibleUserIds, ...escalationUserIds, ...backupUserIds, ...stages.flatMap((s: { userIds?: string[] }) => s.userIds ?? [])]
    const real = await internalMembers(workspaceId, allPeople)
    if (allPeople.some((id) => !real.has(id))) throw new HttpError(400, 'Every person named in a policy must be an active member of this company')
    if (mode === 'sequential') {
      if (stages.length < 2 || stages.length > 6) throw new HttpError(400, 'A sequential policy needs between 2 and 6 stages')
      for (const s of stages as Array<{ roles?: string[]; userIds?: string[]; required?: unknown }>) {
        checkRoles(s.roles ?? [])
        if (!(s.roles?.length || s.userIds?.length)) throw new HttpError(400, 'Every stage needs approvers')
        if (!(s.required === 'all' || (Number.isInteger(s.required) && (s.required as number) >= 1))) throw new HttpError(400, 'A stage requires a number of approvals or "all"')
      }
    } else if (!eligibleRoles.length && !eligibleUserIds.length) throw new HttpError(400, 'A policy needs approvers: roles and/or people')
    let requiredCount: number | null = null
    if (mode === 'n_of_m') {
      requiredCount = Number(b.requiredCount)
      if (!Number.isInteger(requiredCount) || requiredCount < 2) throw new HttpError(400, 'n_of_m needs requiredCount of at least 2 (use "single" for one approver)')
    }
    const num = (v: unknown, label: string) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${label} must be zero or more`); return n.toFixed(2) }
    const amountMin = num(b.amountMin, 'amountMin'); const amountMax = num(b.amountMax, 'amountMax')
    const policyCurrency = b.currency == null || b.currency === '' ? null : String(b.currency).trim().toUpperCase()
    if (policyCurrency !== null && !/^[A-Z]{3}$/.test(policyCurrency)) throw new HttpError(400, 'currency must be a three-letter code such as USD or PKR')
    if ((amountMin !== null || amountMax !== null) && policyCurrency === null) throw new HttpError(400, 'Amount limits need a currency: a limit of 1000 means different things in USD and in PKR')
    if (amountMin !== null && amountMax !== null && Number(amountMax) <= Number(amountMin)) throw new HttpError(400, 'amountMax must be above amountMin')
    const deadlineHours = b.deadlineHours == null || b.deadlineHours === '' ? null : Number(b.deadlineHours)
    if (deadlineHours !== null && (!Number.isInteger(deadlineHours) || deadlineHours < 1 || deadlineHours > 24 * 90)) throw new HttpError(400, 'deadlineHours must be a whole number of hours between 1 and 2160')
    const reminders = (Array.isArray(b.reminderHoursBefore) ? b.reminderHoursBefore : []).map(Number)
    if (reminders.some((h: number) => !Number.isInteger(h) || h < 1) || (reminders.length && deadlineHours === null)) throw new HttpError(400, 'Reminders need a deadline and whole numbers of hours')
    const timeoutBehavior = b.timeoutBehavior === undefined ? (deadlineHours === null ? 'expire' : 'escalate') : (['escalate', 'expire', 'continue'] as const).find((t) => t === b.timeoutBehavior)
    if (!timeoutBehavior) throw new HttpError(400, 'timeoutBehavior must be escalate, expire or continue')
    const preAuthorizedContinue = b.preAuthorizedContinue === true
    if (timeoutBehavior === 'continue' && !(riskClass === 'low' && preAuthorizedContinue)) throw new HttpError(400, 'Continuing after a deadline is only allowed for low-risk operations that are explicitly pre-authorised. Silence is never approval.')
    if (timeoutBehavior !== 'expire' && deadlineHours === null) throw new HttpError(400, 'Escalation or continuation needs a deadline')
    const continueMinApprovals = b.continueMinApprovals === undefined ? 1 : Number(b.continueMinApprovals)
    if (!Number.isInteger(continueMinApprovals) || continueMinApprovals < 1) throw new HttpError(400, 'continueMinApprovals must be at least 1')

    const created = await db.transaction(async (tx: any) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`approval-policy:${workspaceId}:${requestType}:${name}`}))`)
      const [previous] = await tx.select().from(approvalPolicies).where(and(eq(approvalPolicies.workspaceId, workspaceId), eq(approvalPolicies.requestType, requestType), eq(approvalPolicies.name, name))).orderBy(desc(approvalPolicies.version)).limit(1)
      if (previous) await tx.update(approvalPolicies).set({ status: 'superseded' }).where(and(eq(approvalPolicies.workspaceId, workspaceId), eq(approvalPolicies.requestType, requestType), eq(approvalPolicies.name, name)))
      const [row] = await tx.insert(approvalPolicies).values({
        workspaceId, requestType, name, version: (previous?.version ?? 0) + 1, status: 'active', mode, requiredCount, eligibleRoles, eligibleUserIds, stages: mode === 'sequential' ? stages : [],
        amountMin, amountMax, currency: policyCurrency, category: text(b.category, 80) || null, riskClass, allowRequesterApprove: b.allowRequesterApprove === true, allowBeneficiaryApprove: b.allowBeneficiaryApprove === true,
        deadlineHours, reminderHoursBefore: reminders, timeoutBehavior, escalationUserIds, backupUserIds, preAuthorizedContinue, continueMinApprovals, createdByUserId: ctx.userId,
      }).returning()
      return { row, previous }
    })
    await recordAudit(req, {
      workspaceId, action: 'governance.approval_policy_created', entityType: 'approval_policy', entityId: created.row.id, actorRole: ctx.role.code,
      before: created.previous ? { version: created.previous.version, mode: created.previous.mode, timeoutBehavior: created.previous.timeoutBehavior } : undefined,
      after: { requestType, name, version: created.row.version, mode, requiredCount, riskClass, timeoutBehavior, deadlineHours, allowRequesterApprove: created.row.allowRequesterApprove },
    })
    return res.status(201).json({ policy: created.row })
  } catch (error) { return wrap(res, error, 'Could not save the policy') }
})

/* ------------------------------------------------------------------ requests */

approvalRoutes.get('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const scope = req.query.scope === 'inbox' ? 'inbox' : req.query.scope === 'all' ? 'all' : 'mine'
    if (scope === 'all' && !canSeeAll(ctx)) throw new HttpError(403, 'Permission denied: governance.manage')
    const conditions = [eq(approvalRequests.workspaceId, workspaceId)]
    if (scope === 'mine') conditions.push(eq(approvalRequests.requesterUserId, ctx.userId))
    if (typeof req.query.state === 'string' && req.query.state) conditions.push(eq(approvalRequests.state, req.query.state))
    if (typeof req.query.type === 'string' && req.query.type) conditions.push(eq(approvalRequests.requestType, req.query.type))
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
    let rows = await db.select().from(approvalRequests).where(and(...conditions)).orderBy(desc(approvalRequests.submittedAt)).limit(scope === 'inbox' ? 300 : limit) as Array<typeof approvalRequests.$inferSelect>
    if (scope === 'inbox') {
      const delegations = await activeDelegationsFor(workspaceId, ctx.userId)
      const delegators = delegations.map((d) => d.delegatorUserId)
      const votes = rows.length ? await db.select().from(approvalDecisions).where(inArray(approvalDecisions.requestId, rows.map((r) => r.id))) as Array<typeof approvalDecisions.$inferSelect> : []
      rows = rows.filter((r) => {
        if (r.state !== 'pending') return false
        const stage = (r.policySnapshot as Snapshot).stages[r.currentStage]
        const voted = votes.filter((v) => v.requestId === r.id && v.stage === r.currentStage)
        if (voted.some((v) => v.actorUserId === ctx.userId)) return false
        const mine = stage.approverUserIds.includes(ctx.userId) && !voted.some((v) => v.slotUserId === ctx.userId)
        const forDelegator = delegators.some((d) => stage.approverUserIds.includes(d) && !voted.some((v) => v.slotUserId === d))
        // Your own request is hidden from your inbox unless the policy it was filed under lets requesters decide it.
        return (mine || forDelegator) && (r.requesterUserId !== ctx.userId || Boolean((r.policySnapshot as Snapshot).allowRequesterApprove))
      }).slice(0, limit)
    }
    const people = await nameMap(workspaceId, rows.flatMap((r) => [r.requesterUserId, r.beneficiaryUserId ?? '']))
    return res.json({ requests: rows.map((r) => ({ ...r, requesterName: people.get(r.requesterUserId) ?? null, beneficiaryName: r.beneficiaryUserId ? people.get(r.beneficiaryUserId) ?? null : null, policySnapshot: undefined, policy: `${(r.policySnapshot as Snapshot).policyName} v${(r.policySnapshot as Snapshot).version}` })) })
  } catch (error) { return wrap(res, error, 'Could not load requests') }
})

approvalRoutes.get('/requests/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const id = idParam(req.params.id, 'Request not found')
    const [request] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.id, id), eq(approvalRequests.workspaceId, workspaceId))).limit(1)
    if (!request) throw new HttpError(404, 'Request not found')
    const snapshot = request.policySnapshot as Snapshot
    const everyone = snapshot.stages.flatMap((s) => s.approverUserIds)
    const delegations = await activeDelegationsFor(workspaceId, ctx.userId)
    const involved = request.requesterUserId === ctx.userId || request.beneficiaryUserId === ctx.userId || everyone.includes(ctx.userId) || delegations.some((d) => everyone.includes(d.delegatorUserId)) || canSeeAll(ctx)
    if (!involved) throw new HttpError(404, 'Request not found')
    const decisions = await db.select().from(approvalDecisions).where(eq(approvalDecisions.requestId, id)).orderBy(asc(approvalDecisions.createdAt)) as Array<typeof approvalDecisions.$inferSelect>
    const people = await nameMap(workspaceId, [request.requesterUserId, request.beneficiaryUserId ?? '', ...everyone, ...decisions.flatMap((d) => [d.actorUserId, d.slotUserId])])
    const now = new Date()
    const absent = everyone.length ? await db.select({ userId: approvalAbsences.userId, endsAt: approvalAbsences.endsAt }).from(approvalAbsences).where(and(eq(approvalAbsences.workspaceId, workspaceId), inArray(approvalAbsences.userId, everyone), lte(approvalAbsences.startsAt, now), gte(approvalAbsences.endsAt, now))) : []
    const stageNow = snapshot.stages[request.currentStage]
    const voted = decisions.filter((d) => d.stage === request.currentStage)
    const myOpenSlot = request.state === 'pending' && (request.requesterUserId !== ctx.userId || Boolean((request.policySnapshot as Snapshot).allowRequesterApprove)) && !voted.some((d) => d.actorUserId === ctx.userId)
      && (stageNow.approverUserIds.includes(ctx.userId) && !voted.some((d) => d.slotUserId === ctx.userId) ? ctx.userId : delegations.find((d) => stageNow.approverUserIds.includes(d.delegatorUserId) && !voted.some((v) => v.slotUserId === d.delegatorUserId))?.delegatorUserId)
    return res.json({
      request: { ...request, policySnapshot: undefined },
      requesterName: people.get(request.requesterUserId) ?? null,
      beneficiaryName: request.beneficiaryUserId ? people.get(request.beneficiaryUserId) ?? null : null,
      policy: { name: snapshot.policyName, version: snapshot.version, mode: snapshot.mode, riskClass: snapshot.riskClass, timeoutBehavior: snapshot.timeoutBehavior, escalated: snapshot.escalated },
      stages: snapshot.stages.map((s, i) => ({
        name: s.name, required: s.required, current: i === request.currentStage && request.state === 'pending',
        approvers: s.approverUserIds.map((u) => ({ userId: u, name: people.get(u) ?? null, decision: decisions.find((d) => d.stage === i && d.slotUserId === u)?.decision ?? null, unavailable: absent.some((a: { userId: string }) => a.userId === u) })),
      })),
      decisions: decisions.map((d) => ({ id: d.id, stage: d.stage, decision: d.decision, comment: d.comment, at: d.createdAt, byName: people.get(d.actorUserId) ?? null, onBehalfOfName: d.slotUserId !== d.actorUserId ? people.get(d.slotUserId) ?? null : null, viaDelegation: Boolean(d.delegationId) })),
      youCanDecide: myOpenSlot ? { onBehalfOf: myOpenSlot === ctx.userId ? null : myOpenSlot, onBehalfOfName: myOpenSlot === ctx.userId ? null : people.get(myOpenSlot) ?? null } : null,
      note: 'A deadline can escalate or expire a request; it never counts as anyone\'s approval. Approval and execution are separate.',
    })
  } catch (error) { return wrap(res, error, 'Could not load the request') }
})

// The full track record of a request: asker, rule, every approver and decision, and the audit events tied to it.
approvalRoutes.get('/requests/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const record = await buildApprovalRecord(workspaceId, idParam(req.params.id, 'Request not found'))
    if (!record || !canReadRecord(record, ctx.userId, ctx.permissions)) throw new HttpError(404, 'Request not found')
    return res.json({ record })
  } catch (error) { return wrap(res, error, 'Could not load the record') }
})

approvalRoutes.post('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    const b = req.body ?? {}
    const amount = b.amount === undefined || b.amount === null || b.amount === '' ? null : Number(b.amount)
    if (amount !== null && !Number.isFinite(amount)) throw new HttpError(400, 'amount must be a number')
    const beneficiary = text(b.beneficiaryUserId, 100) || null
    if (beneficiary && !(await internalMembers(workspaceId, [beneficiary])).has(beneficiary)) throw new HttpError(400, 'The beneficiary must be an active member of this company')
    // The requester is always the signed-in person: a request cannot be filed in someone else's name.
    const result = await submitRequest({
      workspaceId, requestType: String(b.requestType ?? ''), title: text(b.title, 200), requesterUserId: ctx.userId, beneficiaryUserId: beneficiary, amount,
      currency: text(b.currency, 3).toUpperCase() || null, category: text(b.category, 80) || null, justification: text(b.justification, 4000) || null,
      linkedEntityType: text(b.linkedEntityType, 60) || null, linkedEntityId: text(b.linkedEntityId, 100) || null, idempotencyKey: text(b.idempotencyKey, 100) || null,
    }, actor)
    return res.status(result.replayed ? 200 : 201).json({ request: { ...result.request, policySnapshot: undefined }, replayed: result.replayed })
  } catch (error) { return wrap(res, error, 'Could not submit the request') }
})

approvalRoutes.post('/requests/:id/decide', requireStepUp, async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const updated = await decideRequest({
      workspaceId, requestId: idParam(req.params.id, 'Request not found'), actorUserId: ctx.userId, decision: req.body?.decision, comment: text(req.body?.comment, 2000) || null,
      onBehalfOf: text(req.body?.onBehalfOf, 100) || null,
    }, actor)
    return res.json({ request: { ...updated, policySnapshot: undefined } })
  } catch (error) { return wrap(res, error, 'Could not record the decision') }
})

approvalRoutes.post('/requests/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const row = await cancelRequest({ workspaceId, requestId: idParam(req.params.id, 'Request not found'), actorUserId: ctx.userId, reason: text(req.body?.reason, 1000) || null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ request: { ...row, policySnapshot: undefined } })
  } catch (error) { return wrap(res, error, 'Could not cancel the request') }
})

// A failed execution can be retried by a governance manager. It still only runs if the request is approved and not already carried out.
approvalRoutes.post('/requests/:id/retry-execution', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'governance.manage')
    const id = idParam(req.params.id, 'Request not found')
    const [request] = await db.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.id, id), eq(approvalRequests.workspaceId, workspaceId))).limit(1)
    if (!request) throw new HttpError(404, 'Request not found')
    const row = await runExecution(id, actor)
    if (!row) throw new HttpError(409, 'Nothing to execute: the request is not approved, or it was already carried out')
    return res.json({ request: { ...row, policySnapshot: undefined } })
  } catch (error) { return wrap(res, error, 'Could not run the request') }
})

/* ------------------------------------------------------------------ delegations and absences */

approvalRoutes.get('/delegations', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const rows = await db.select().from(approvalDelegations).where(and(eq(approvalDelegations.workspaceId, workspaceId), sql`(${approvalDelegations.delegatorUserId} = ${ctx.userId} or ${approvalDelegations.delegateUserId} = ${ctx.userId})`)).orderBy(desc(approvalDelegations.createdAt)) as Array<typeof approvalDelegations.$inferSelect>
    const people = await nameMap(workspaceId, rows.flatMap((d) => [d.delegatorUserId, d.delegateUserId]))
    const label = (d: typeof approvalDelegations.$inferSelect) => ({ ...d, delegatorName: people.get(d.delegatorUserId) ?? null, delegateName: people.get(d.delegateUserId) ?? null })
    return res.json({ given: rows.filter((d) => d.delegatorUserId === ctx.userId).map(label), received: rows.filter((d) => d.delegateUserId === ctx.userId).map(label) })
  } catch (error) { return wrap(res, error, 'Could not load delegations') }
})

approvalRoutes.post('/delegations', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const delegate = text(req.body?.delegateUserId, 100)
    if (!delegate || delegate === ctx.userId) throw new HttpError(400, 'Choose another person to act for you')
    if (!(await internalMembers(workspaceId, [delegate])).has(delegate)) throw new HttpError(400, 'The delegate must be an active member of this company')
    const startsAt = dateValue(req.body?.startsAt, 'startsAt'); const endsAt = dateValue(req.body?.endsAt, 'endsAt')
    if (endsAt <= startsAt) throw new HttpError(400, 'The end must be after the start')
    if (endsAt.getTime() - startsAt.getTime() > 90 * 86_400_000) throw new HttpError(400, 'A delegation can last at most 90 days')
    const scope: { requestTypes?: string[]; maxAmount?: number } = {}
    if (Array.isArray(req.body?.requestTypes) && req.body.requestTypes.length) {
      const bad = req.body.requestTypes.find((t: unknown) => !(REQUEST_TYPES as readonly string[]).includes(String(t)))
      if (bad) throw new HttpError(400, `Unknown request type: ${bad}`)
      scope.requestTypes = req.body.requestTypes
    }
    if (req.body?.maxAmount !== undefined && req.body.maxAmount !== null && req.body.maxAmount !== '') {
      const n = Number(req.body.maxAmount); if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'maxAmount must be zero or more'); scope.maxAmount = n
    }
    const [row] = await db.insert(approvalDelegations).values({ workspaceId, delegatorUserId: ctx.userId, delegateUserId: delegate, scope, startsAt, endsAt, reason: text(req.body?.reason, 500) || null, status: 'pending_acceptance' }).returning()
    await recordAudit(req, { workspaceId, action: 'approval.delegation_offered', entityType: 'approval_delegation', entityId: row.id, actorRole: actor.role, after: { delegate, scope, startsAt, endsAt }, reason: row.reason })
    await notifyUsers(workspaceId, [delegate], { type: 'approval', title: 'You were asked to act as a delegate', body: 'Review and accept or decline in Approvals.', entityType: 'approval_delegation', entityId: row.id })
    return res.status(201).json({ delegation: row })
  } catch (error) { return wrap(res, error, 'Could not create the delegation') }
})

async function respondToDelegation(req: Request, res: Response, action: 'accept' | 'decline' | 'revoke') {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const id = idParam(req.params.id, 'Delegation not found')
    const [d] = await db.select().from(approvalDelegations).where(and(eq(approvalDelegations.id, id), eq(approvalDelegations.workspaceId, workspaceId))).limit(1)
    if (!d) throw new HttpError(404, 'Delegation not found')
    if (action === 'revoke') {
      if (d.delegatorUserId !== ctx.userId && !ctx.permissions.includes('governance.manage')) throw new HttpError(403, 'Permission denied: only the person delegating (or a governance manager) can revoke it')
      if (!['active', 'pending_acceptance'].includes(d.status)) throw new HttpError(409, `A ${d.status.replace('_', ' ')} delegation cannot be revoked`)
    } else {
      if (d.delegateUserId !== ctx.userId) throw new HttpError(404, 'Delegation not found')
      if (d.status !== 'pending_acceptance') throw new HttpError(409, `This delegation is already ${d.status.replace('_', ' ')}`)
      if (d.endsAt <= new Date()) throw new HttpError(409, 'This delegation has already ended')
    }
    const status = action === 'accept' ? 'active' : action === 'decline' ? 'declined' : 'revoked'
    const [row] = await db.update(approvalDelegations).set({ status, respondedAt: new Date() }).where(and(eq(approvalDelegations.id, id), eq(approvalDelegations.status, d.status))).returning()
    if (!row) throw new HttpError(409, 'The delegation changed; reload and try again')
    await recordAudit(req, { workspaceId, action: `approval.delegation_${status}`, entityType: 'approval_delegation', entityId: id, actorRole: actor.role, after: { delegator: d.delegatorUserId, delegate: d.delegateUserId } })
    await notifyUsers(workspaceId, [ctx.userId === d.delegatorUserId ? d.delegateUserId : d.delegatorUserId], { type: 'approval', title: `Delegation ${status}`, body: 'See Approvals for details.', entityType: 'approval_delegation', entityId: id })
    return res.json({ delegation: row })
  } catch (error) { return wrap(res, error, 'Could not update the delegation') }
}
approvalRoutes.post('/delegations/:id/accept', (req, res) => respondToDelegation(req, res, 'accept'))
approvalRoutes.post('/delegations/:id/decline', (req, res) => respondToDelegation(req, res, 'decline'))
approvalRoutes.post('/delegations/:id/revoke', (req, res) => respondToDelegation(req, res, 'revoke'))

approvalRoutes.get('/absences', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const rows = await db.select().from(approvalAbsences).where(canSeeAll(ctx) ? eq(approvalAbsences.workspaceId, workspaceId) : and(eq(approvalAbsences.workspaceId, workspaceId), eq(approvalAbsences.userId, ctx.userId))).orderBy(desc(approvalAbsences.startsAt)).limit(100)
    return res.json({ absences: rows })
  } catch (error) { return wrap(res, error, 'Could not load absences') }
})

approvalRoutes.post('/absences', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const startsAt = dateValue(req.body?.startsAt, 'startsAt'); const endsAt = dateValue(req.body?.endsAt, 'endsAt')
    if (endsAt <= startsAt) throw new HttpError(400, 'The end must be after the start')
    const [row] = await db.insert(approvalAbsences).values({ workspaceId, userId: ctx.userId, startsAt, endsAt, note: text(req.body?.note, 300) || null }).returning()
    await recordAudit(req, { workspaceId, action: 'approval.absence_declared', entityType: 'approval_absence', entityId: row.id, actorRole: actor.role, after: { startsAt, endsAt } })
    return res.status(201).json({ absence: row })
  } catch (error) { return wrap(res, error, 'Could not record the absence') }
})

approvalRoutes.delete('/absences/:id', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const id = idParam(req.params.id, 'Absence not found')
    const removed = await db.delete(approvalAbsences).where(and(eq(approvalAbsences.id, id), eq(approvalAbsences.workspaceId, workspaceId), eq(approvalAbsences.userId, ctx.userId))).returning({ id: approvalAbsences.id })
    if (!removed.length) throw new HttpError(404, 'Absence not found')
    await recordAudit(req, { workspaceId, action: 'approval.absence_removed', entityType: 'approval_absence', entityId: id, actorRole: actor.role })
    return res.json({ ok: true })
  } catch (error) { return wrap(res, error, 'Could not remove the absence') }
})


