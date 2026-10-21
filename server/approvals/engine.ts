import type { Request } from 'express'
import { and, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { recordAudit, recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import {
  approvalAbsences, approvalDecisions, approvalDelegations, approvalPolicies, approvalRequests, memberships, roles, userRoles,
} from '../db/app-schema'
import { enqueue } from '../jobs/queue'

/**
 * The approval engine: one reusable decision process for every kind of request.
 *
 * Principles enforced here, not in the screens:
 *  - Silence is never consent. A deadline can escalate or expire a request; it can never record a vote. The single exception is a
 *    low-risk operation whose policy explicitly pre-authorised continuation, and even then the request is marked "policy continuation",
 *    never as someone's approval.
 *  - Approval is not execution. An approved request is carried out afterwards, once, by a retryable job that re-checks its conditions.
 *  - A person gets one vote per request, whatever hats they wear. A delegate acts under their own identity for a delegator who has
 *    accepted the delegation, within its window and scope.
 *  - The policy that applied when the request was submitted decides it, even if the policy is changed later.
 */

export class ApprovalError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const REQUEST_TYPES = ['payment', 'charity', 'loan', 'ownership_change', 'partner_distribution', 'budget_change', 'hiring', 'expense', 'policy_exception', 'support_access', 'journal_entry', 'employee_advance', 'reserve_drawdown', 'other'] as const
export type RequestType = typeof REQUEST_TYPES[number]

export type PolicyRow = typeof approvalPolicies.$inferSelect
export type RequestRow = typeof approvalRequests.$inferSelect

export interface StageSnapshot { name: string; roles: string[]; explicitUserIds: string[]; approverUserIds: string[]; required: number }
export interface Snapshot {
  policyId: string; policyName: string; version: number; mode: PolicyRow['mode']; riskClass: string
  allowRequesterApprove: boolean; allowBeneficiaryApprove: boolean
  timeoutBehavior: PolicyRow['timeoutBehavior']; deadlineHours: number | null; reminderHoursBefore: number[]
  escalationUserIds: string[]; backupUserIds: string[]; preAuthorizedContinue: boolean; continueMinApprovals: number
  stages: StageSnapshot[]
  escalated: boolean
  remindersSent: number[]
}

/* ------------------------------------------------------------------------------- executors */

export type Executor = (request: RequestRow) => Promise<{ note?: string } | void>
const executors = new Map<string, Executor>()
/** A module registers what happens, exactly once, after a request of its type is approved. */
export const registerExecutor = (type: string, executor: Executor, appliesTo?: (request: { linkedEntityType: string | null }) => boolean) => { executors.set(type, executor); if (appliesTo) applicability.set(type, appliesTo); else applicability.delete(type) }
const applicability = new Map<string, (request: { linkedEntityType: string | null }) => boolean>()
/** True when something will run after this request is approved. An executor may limit itself to requests linked to its own kind of record. */
export const hasExecutor = (request: { requestType: string; linkedEntityType: string | null }) => executors.has(request.requestType) && (applicability.get(request.requestType)?.(request) ?? true)

// Called when a request ends WITHOUT approval (rejected, sent back, cancelled, expired) so the thing it was about can record that.
export type Finalizer = (request: RequestRow, outcome: 'rejected' | 'needs_revision' | 'cancelled' | 'expired') => Promise<void>
const finalizers = new Map<string, Finalizer>()
export const registerFinalizer = (type: string, finalizer: Finalizer) => { finalizers.set(type, finalizer) }
async function finalize(request: RequestRow, outcome: 'rejected' | 'needs_revision' | 'cancelled' | 'expired') {
  const fn = finalizers.get(request.requestType)
  if (fn) await fn(request, outcome).catch((error) => console.error('approval finalizer failed', request.id, error instanceof Error ? error.message : error))
}

/* ------------------------------------------------------------------------------- people */

/** Active, internal members of the company among the given ids. */
async function activeInternal(workspaceId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client'), inArray(memberships.userId, ids)))
  return new Set(rows.map((r: { userId: string }) => r.userId))
}

async function usersHoldingRoles(workspaceId: string, roleCodes: string[]): Promise<string[]> {
  if (!roleCodes.length) return []
  const rows = await db.selectDistinct({ userId: userRoles.userId }).from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(userRoles.workspaceId, workspaceId), eq(userRoles.status, 'active'), inArray(roles.code, roleCodes)))
  return rows.map((r: { userId: string }) => r.userId)
}

async function holdsAnyRole(workspaceId: string, userId: string, roleCodes: string[]): Promise<boolean> {
  if (!roleCodes.length) return false
  return (await usersHoldingRoles(workspaceId, roleCodes)).includes(userId)
}

/* ------------------------------------------------------------------------------- policies */

export async function selectPolicy(workspaceId: string, requestType: string, amount: number | null, category: string | null, currency: string | null = null): Promise<PolicyRow | null> {
  const rows = await db.select().from(approvalPolicies).where(and(
    eq(approvalPolicies.workspaceId, workspaceId), eq(approvalPolicies.requestType, requestType), eq(approvalPolicies.status, 'active'),
  )) as PolicyRow[]
  const fits = rows.filter((p) => {
    if (p.category && p.category !== category) return false
    // Limits are written in one currency. A request in another currency does not match them (amounts in different currencies are never compared).
    if (p.currency && currency && currency !== p.currency) return false
    const min = p.amountMin === null ? null : Number(p.amountMin)
    const max = p.amountMax === null ? null : Number(p.amountMax)
    if (min !== null || max !== null) {
      if (amount === null || currency !== p.currency) return false
      if (min !== null && amount < min) return false
      if (max !== null && amount >= max) return false
    }
    return true
  })
  // The most specific policy wins: a category match, then the highest lower bound, then the newest version.
  fits.sort((a, b) => Number(!!b.category) - Number(!!a.category) || Number(b.amountMin ?? -1) - Number(a.amountMin ?? -1) || b.version - a.version)
  return fits[0] ?? null
}

async function buildSnapshot(workspaceId: string, policy: PolicyRow, requester: string, beneficiary: string | null): Promise<Snapshot> {
  const specs: Array<{ name: string; roles: string[]; userIds: string[]; required: number | 'all' | 'majority' }> =
    policy.mode === 'sequential'
      ? (policy.stages as Array<{ name?: string; roles?: string[]; userIds?: string[]; required?: number | 'all' }>).map((s, i) => ({ name: s.name || `Stage ${i + 1}`, roles: s.roles ?? [], userIds: s.userIds ?? [], required: s.required ?? 1 }))
      : [{ name: 'Approval', roles: policy.eligibleRoles as string[], userIds: policy.eligibleUserIds as string[], required: policy.mode === 'single' ? 1 : policy.mode === 'n_of_m' ? (policy.requiredCount ?? 1) : policy.mode === 'majority' ? 'majority' : 'all' }]
  if (!specs.length) throw new ApprovalError(409, 'This approval policy has no stages')
  const stages: StageSnapshot[] = []
  for (const spec of specs) {
    const candidates = Array.from(new Set([...(await usersHoldingRoles(workspaceId, spec.roles)), ...spec.userIds]))
    const internal = await activeInternal(workspaceId, candidates)
    let eligible = candidates.filter((id) => internal.has(id))
    // The people the request is about do not get to approve it unless the policy explicitly says so.
    if (!policy.allowRequesterApprove) eligible = eligible.filter((id) => id !== requester)
    if (!policy.allowBeneficiaryApprove && beneficiary) eligible = eligible.filter((id) => id !== beneficiary)
    const n = eligible.length
    const required = spec.required === 'all' ? n : spec.required === 'majority' ? Math.floor(n / 2) + 1 : spec.required
    if (n === 0 || required < 1 || required > n) {
      throw new ApprovalError(409, `This request cannot be approved under the "${policy.name}" policy: ${n === 0 ? 'nobody is eligible to approve it' : `it needs ${required} approval${required === 1 ? '' : 's'} but only ${n} eligible approver${n === 1 ? ' is' : 's are'} available`} (the requester${beneficiary ? ' and beneficiary are' : ' is'} excluded unless the policy allows them).`)
    }
    stages.push({ name: spec.name, roles: spec.roles, explicitUserIds: spec.userIds, approverUserIds: eligible, required })
  }
  return {
    policyId: policy.id, policyName: policy.name, version: policy.version, mode: policy.mode, riskClass: policy.riskClass,
    allowRequesterApprove: policy.allowRequesterApprove, allowBeneficiaryApprove: policy.allowBeneficiaryApprove,
    timeoutBehavior: policy.timeoutBehavior, deadlineHours: policy.deadlineHours, reminderHoursBefore: (policy.reminderHoursBefore as number[]) ?? [],
    escalationUserIds: policy.escalationUserIds as string[], backupUserIds: policy.backupUserIds as string[],
    preAuthorizedContinue: policy.preAuthorizedContinue, continueMinApprovals: policy.continueMinApprovals, stages, escalated: false, remindersSent: [],
  }
}

/* ------------------------------------------------------------------------------- audit helper */

export interface Actor { userId: string | null; role?: string | null; req?: Request }

async function audit(actor: Actor, workspaceId: string, request: RequestRow, action: string, extra: { before?: unknown; after?: unknown; reason?: string | null } = {}) {
  const entry = {
    workspaceId, action, entityType: 'approval_request', entityId: request.id, correlationId: request.id, actorRole: actor.role ?? null,
    before: extra.before, after: { requestType: request.requestType, state: request.state, policy: `${(request.policySnapshot as Snapshot).policyName} v${(request.policySnapshot as Snapshot).version}`, ...(extra.after as object | undefined) },
    reason: extra.reason ?? null,
  }
  if (actor.req) await recordAudit(actor.req, entry)
  else await recordSystemAudit(entry)
}

/* ------------------------------------------------------------------------------- submit */

export interface SubmitInput {
  workspaceId: string; requestType: string; title: string; requesterUserId: string
  beneficiaryUserId?: string | null; amount?: number | null; currency?: string | null; category?: string | null
  justification?: string | null; linkedEntityType?: string | null; linkedEntityId?: string | null; idempotencyKey?: string | null
}

export async function submitRequest(input: SubmitInput, actor: Actor): Promise<{ request: RequestRow; replayed: boolean }> {
  const { workspaceId } = input
  if (!(REQUEST_TYPES as readonly string[]).includes(input.requestType)) throw new ApprovalError(400, `requestType must be one of ${REQUEST_TYPES.join(', ')}`)
  if (!input.title.trim()) throw new ApprovalError(400, 'A request needs a title')
  if (input.amount != null && (!Number.isFinite(input.amount) || input.amount < 0)) throw new ApprovalError(400, 'amount must be zero or more')
  if (input.amount != null && !/^[A-Z]{3}$/.test(input.currency ?? '')) throw new ApprovalError(400, 'A request with an amount needs a three-letter currency code')
  if (input.idempotencyKey) {
    const [existing] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.idempotencyKey, input.idempotencyKey))).limit(1)
    if (existing) return { request: existing, replayed: true }
  }
  const policy = await selectPolicy(workspaceId, input.requestType, input.amount ?? null, input.category ?? null, input.currency ?? null)
  if (!policy) throw new ApprovalError(409, `No approval policy covers a ${input.requestType.replace('_', ' ')} request${input.amount != null ? ` of ${input.amount}${input.currency ? ` ${input.currency}` : ''}` : ''}. A manager must create one first; requests never go through unapproved.`)
  const snapshot = await buildSnapshot(workspaceId, policy, input.requesterUserId, input.beneficiaryUserId ?? null)
  const now = new Date()
  const [created] = await db.insert(approvalRequests).values({
    workspaceId, requestType: input.requestType, title: input.title.trim().slice(0, 200), linkedEntityType: input.linkedEntityType ?? null, linkedEntityId: input.linkedEntityId ?? null,
    requesterUserId: input.requesterUserId, beneficiaryUserId: input.beneficiaryUserId ?? null, amount: input.amount == null ? null : input.amount.toFixed(2), currency: input.currency ?? null,
    category: input.category ?? null, justification: input.justification?.trim().slice(0, 4000) || null, policyId: policy.id, policySnapshot: snapshot as unknown as Record<string, unknown>,
    state: 'pending', submittedAt: now, deadlineAt: policy.deadlineHours ? new Date(now.getTime() + policy.deadlineHours * 3_600_000) : null, idempotencyKey: input.idempotencyKey ?? null,
  }).onConflictDoNothing().returning()
  if (!created) {
    const [existing] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.idempotencyKey, input.idempotencyKey ?? ''))).limit(1)
    if (existing) return { request: existing, replayed: true }
    throw new ApprovalError(409, 'Could not record the request')
  }
  await audit(actor, workspaceId, created, 'approval.submitted', { after: { amount: created.amount, currency: created.currency, deadlineAt: created.deadlineAt }, reason: input.justification ?? null })
  await notifyApprovers(created, snapshot.stages[0].approverUserIds, 'An approval request needs your decision')
  return { request: created, replayed: false }
}

async function notifyApprovers(request: RequestRow, userIds: string[], title: string) {
  const recipients = userIds.filter((id) => id !== request.requesterUserId)
  if (!recipients.length) return
  // The message names the request, never the amounts or reasons: those are behind the signed-in link.
  await notifyUsers(request.workspaceId, recipients, { type: 'approval', title, body: `${request.title}${request.deadlineAt ? ` — decide by ${request.deadlineAt.toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`, entityType: 'approval_request', entityId: request.id })
}

/* ------------------------------------------------------------------------------- deciding */

function stageDecisions(decisions: Array<typeof approvalDecisions.$inferSelect>, stage: number) {
  const inStage = decisions.filter((d) => d.stage === stage)
  return { approvals: inStage.filter((d) => d.decision === 'approve').length, rejections: inStage.filter((d) => d.decision === 'reject').length, revisions: inStage.filter((d) => d.decision === 'request_revision').length, voted: inStage.length }
}

export type Evaluation = 'pending' | 'stage_approved' | 'approved' | 'rejected' | 'needs_revision'

export function evaluate(snapshot: Snapshot, stage: number, decisions: Array<typeof approvalDecisions.$inferSelect>): Evaluation {
  const spec = snapshot.stages[stage]
  const { approvals, revisions, voted } = stageDecisions(decisions, stage)
  if (revisions > 0) return 'needs_revision'
  if (approvals >= spec.required) return stage === snapshot.stages.length - 1 ? 'approved' : 'stage_approved'
  // It can no longer reach the required number even if everyone who has not voted approves.
  const remaining = spec.approverUserIds.length - voted
  if (approvals + remaining < spec.required) return 'rejected'
  return 'pending'
}

/** The approver slot this person votes in: their own, or one they hold through an accepted delegation. */
async function resolveSlot(workspaceId: string, request: RequestRow, snapshot: Snapshot, actorUserId: string, onBehalfOf: string | null, now: Date) {
  const stage = snapshot.stages[request.currentStage]
  const stillEligible = async (userId: string) => {
    if (!stage.approverUserIds.includes(userId)) return false
    if (!(await activeInternal(workspaceId, [userId])).has(userId)) return false
    // Lost the role that made them eligible? Then they are no longer eligible, even though they were when it was submitted.
    return stage.explicitUserIds.includes(userId) || snapshot.backupUserIds.includes(userId) || (await holdsAnyRole(workspaceId, userId, stage.roles))
  }
  if (!onBehalfOf || onBehalfOf === actorUserId) {
    if (await stillEligible(actorUserId)) return { slotUserId: actorUserId, delegationId: null as string | null }
    if (!onBehalfOf) {
      // Maybe they are a delegate: find the first delegator whose slot is open.
      const delegations = await db.select().from(approvalDelegations).where(and(
        eq(approvalDelegations.workspaceId, workspaceId), eq(approvalDelegations.delegateUserId, actorUserId), eq(approvalDelegations.status, 'active'),
        lte(approvalDelegations.startsAt, now), gte(approvalDelegations.endsAt, now),
      )) as Array<typeof approvalDelegations.$inferSelect>
      for (const d of delegations) {
        if (!(await delegationCovers(d, request)) || !(await stillEligible(d.delegatorUserId))) continue
        return { slotUserId: d.delegatorUserId, delegationId: d.id }
      }
    }
    throw new ApprovalError(403, 'You are not an eligible approver for this request')
  }
  const [d] = await db.select().from(approvalDelegations).where(and(
    eq(approvalDelegations.workspaceId, workspaceId), eq(approvalDelegations.delegateUserId, actorUserId), eq(approvalDelegations.delegatorUserId, onBehalfOf), eq(approvalDelegations.status, 'active'),
    lte(approvalDelegations.startsAt, now), gte(approvalDelegations.endsAt, now),
  )).limit(1)
  if (!d || !(await delegationCovers(d, request)) || !(await stillEligible(onBehalfOf))) throw new ApprovalError(403, 'You do not hold an active delegation that covers this request')
  return { slotUserId: onBehalfOf, delegationId: d.id }
}

async function delegationCovers(d: typeof approvalDelegations.$inferSelect, request: RequestRow) {
  const scope = (d.scope ?? {}) as { requestTypes?: string[]; maxAmount?: number }
  if (scope.requestTypes?.length && !scope.requestTypes.includes(request.requestType)) return false
  if (scope.maxAmount !== undefined && scope.maxAmount !== null && request.amount !== null && Number(request.amount) > Number(scope.maxAmount)) return false
  return true
}

export async function decideRequest(args: { workspaceId: string; requestId: string; actorUserId: string; decision: 'approve' | 'reject' | 'request_revision'; comment?: string | null; onBehalfOf?: string | null; now?: Date }, actor: Actor): Promise<RequestRow> {
  const { workspaceId } = args
  const now = args.now ?? new Date()
  if (!['approve', 'reject', 'request_revision'].includes(args.decision)) throw new ApprovalError(400, 'decision must be approve, reject or request_revision')
  const comment = args.comment?.trim().slice(0, 2000) || null
  if (args.decision !== 'approve' && !comment) throw new ApprovalError(400, 'Say why you are rejecting or asking for a revision')

  const outcome = await db.transaction(async (tx: any) => {
    const [request] = await tx.select().from(approvalRequests).where(and(eq(approvalRequests.id, args.requestId), eq(approvalRequests.workspaceId, workspaceId))).for('update').limit(1)
    if (!request) throw new ApprovalError(404, 'Request not found')
    if (request.state !== 'pending') throw new ApprovalError(409, `This request is already ${String(request.state).replace('_', ' ')}`)
    const snapshot = request.policySnapshot as Snapshot
    if (args.actorUserId === request.requesterUserId && !snapshot.allowRequesterApprove) throw new ApprovalError(403, 'You cannot decide your own request')
    if (request.beneficiaryUserId && args.actorUserId === request.beneficiaryUserId && !snapshot.allowBeneficiaryApprove) throw new ApprovalError(403, 'The person who benefits from a request cannot decide it')
    // Resolved against the live database inside this transaction (the helpers use the shared pool, which is fine: they only read).
    const slot = await resolveSlot(workspaceId, request, snapshot, args.actorUserId, args.onBehalfOf ?? null, now)
    const previous = await tx.select().from(approvalDecisions).where(eq(approvalDecisions.requestId, request.id)) as Array<typeof approvalDecisions.$inferSelect>
    if (previous.some((d) => d.stage === request.currentStage && (d.slotUserId === slot.slotUserId || d.actorUserId === args.actorUserId))) {
      throw new ApprovalError(409, 'You have already decided this request' + (slot.delegationId ? ' (a person gets one vote, even with a delegation)' : ''))
    }
    try {
      await tx.insert(approvalDecisions).values({ workspaceId, requestId: request.id, stage: request.currentStage, slotUserId: slot.slotUserId, actorUserId: args.actorUserId, delegationId: slot.delegationId, decision: args.decision, comment })
    } catch (error) {
      if ((error as { code?: string; cause?: { code?: string } })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505') throw new ApprovalError(409, 'You have already decided this request')
      throw error
    }
    const all = [...previous, { stage: request.currentStage, decision: args.decision } as typeof approvalDecisions.$inferSelect]
    const verdict = evaluate(snapshot, request.currentStage, all)
    const patch: Record<string, unknown> = { updatedAt: now }
    if (verdict === 'stage_approved') patch.currentStage = request.currentStage + 1
    if (verdict === 'approved') Object.assign(patch, { state: 'approved', decidedAt: now, approvalBasis: 'votes', executionState: hasExecutor(request) ? 'not_started' : 'not_applicable' })
    if (verdict === 'rejected') Object.assign(patch, { state: 'rejected', decidedAt: now })
    if (verdict === 'needs_revision') Object.assign(patch, { state: 'needs_revision', decidedAt: now })
    const [updated] = await tx.update(approvalRequests).set(patch).where(eq(approvalRequests.id, request.id)).returning()
    if (verdict === 'approved' && hasExecutor(request)) {
      await enqueue({ workspaceId, kind: 'approval_execute', dedupeKey: `approval-exec:${request.id}`, payload: { requestId: request.id } }, tx)
    }
    return { updated, verdict, slot, request }
  })
  const { updated, verdict, slot } = outcome
  await audit(actor, workspaceId, updated, `approval.${args.decision === 'approve' ? 'approved_by' : args.decision === 'reject' ? 'rejected_by' : 'revision_requested_by'}`, {
    after: { slotUserId: slot.slotUserId, onBehalfOfDelegation: slot.delegationId, verdict }, reason: comment,
  })
  if (verdict === 'stage_approved') {
    const next = (updated.policySnapshot as Snapshot).stages[updated.currentStage]
    await notifyApprovers(updated, next.approverUserIds, `Approval stage ${updated.currentStage + 1} needs your decision`)
  }
  if (['approved', 'rejected', 'needs_revision'].includes(verdict)) {
    await notifyUsers(workspaceId, [updated.requesterUserId], { type: 'approval', title: `Your request was ${verdict === 'approved' ? 'approved' : verdict === 'rejected' ? 'rejected' : 'sent back for changes'}`, body: updated.title, entityType: 'approval_request', entityId: updated.id })
    await audit(actor, workspaceId, updated, `approval.${verdict}`, { reason: comment })
    if (verdict === 'rejected' || verdict === 'needs_revision') await finalize(updated, verdict)
  }
  return updated
}

export async function cancelRequest(args: { workspaceId: string; requestId: string; actorUserId: string; reason?: string | null; allowAnyone?: boolean }, actor: Actor): Promise<RequestRow> {
  const reason = args.reason?.trim().slice(0, 1000) || null
  const row = await db.transaction(async (tx: any) => {
    const [request] = await tx.select().from(approvalRequests).where(and(eq(approvalRequests.id, args.requestId), eq(approvalRequests.workspaceId, args.workspaceId))).for('update').limit(1)
    if (!request) throw new ApprovalError(404, 'Request not found')
    if (request.requesterUserId !== args.actorUserId && !args.allowAnyone) throw new ApprovalError(403, 'Only the requester can cancel a request')
    if (request.state !== 'pending') throw new ApprovalError(409, `A request that is ${String(request.state).replace('_', ' ')} cannot be cancelled`)
    const [updated] = await tx.update(approvalRequests).set({ state: 'cancelled', decidedAt: new Date(), updatedAt: new Date() }).where(eq(approvalRequests.id, request.id)).returning()
    return updated
  })
  await audit(actor, args.workspaceId, row, 'approval.cancelled', { reason })
  await finalize(row, 'cancelled')
  const snapshot = row.policySnapshot as Snapshot
  await notifyUsers(args.workspaceId, snapshot.stages.flatMap((s) => s.approverUserIds).filter((id) => id !== args.actorUserId), { type: 'approval', title: 'An approval request was cancelled', body: row.title, entityType: 'approval_request', entityId: row.id })
  return row
}

/* ------------------------------------------------------------------------------- execution */

/**
 * Carries out an approved request, once. Re-checks that it is still approved and not already executed. Safe to call repeatedly: a
 * request that is executing or completed is left alone, so a retry can never act twice.
 */
export async function runExecution(requestId: string, actor: Actor = { userId: null }): Promise<RequestRow | null> {
  const claimed = await db.update(approvalRequests).set({ executionState: 'executing', updatedAt: new Date() })
    .where(and(eq(approvalRequests.id, requestId), eq(approvalRequests.state, 'approved'), inArray(approvalRequests.executionState, ['not_started', 'scheduled', 'failed']))).returning()
  const request: RequestRow | undefined = claimed[0]
  if (!request) return null
  const executor = hasExecutor(request) ? executors.get(request.requestType) : undefined
  try {
    if (!executor) {
      const [row] = await db.update(approvalRequests).set({ executionState: 'not_applicable', updatedAt: new Date() }).where(eq(approvalRequests.id, request.id)).returning()
      return row
    }
    const result = await executor(request)
    const [row] = await db.update(approvalRequests).set({ executionState: 'completed', executedAt: new Date(), executionNote: (result && result.note) || null, updatedAt: new Date() }).where(eq(approvalRequests.id, request.id)).returning()
    await audit(actor, request.workspaceId, row, 'approval.executed', { reason: `Approved under ${(request.policySnapshot as Snapshot).policyName} v${(request.policySnapshot as Snapshot).version}` })
    return row
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500)
    const [row] = await db.update(approvalRequests).set({ executionState: 'failed', executionNote: message, updatedAt: new Date() }).where(eq(approvalRequests.id, request.id)).returning()
    await audit(actor, request.workspaceId, row, 'approval.execution_failed', { reason: message })
    throw error
  }
}

/* ------------------------------------------------------------------------------- deadlines */

async function absentNow(workspaceId: string, userIds: string[], now: Date): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const rows = await db.select({ userId: approvalAbsences.userId }).from(approvalAbsences).where(and(eq(approvalAbsences.workspaceId, workspaceId), inArray(approvalAbsences.userId, userIds), lte(approvalAbsences.startsAt, now), gte(approvalAbsences.endsAt, now)))
  return new Set(rows.map((r: { userId: string }) => r.userId))
}

/** Reminders, escalation and expiry. Never records a vote. */
export async function processDeadlines(now: Date = new Date()): Promise<{ reminded: number; escalated: number; expired: number; continued: number }> {
  const result = { reminded: 0, escalated: 0, expired: 0, continued: 0 }
  const open = await db.select().from(approvalRequests).where(and(eq(approvalRequests.state, 'pending'), sql`${approvalRequests.deadlineAt} is not null`, gte(approvalRequests.deadlineAt, new Date(now.getTime() - 90 * 86_400_000)))).limit(500) as RequestRow[]
  for (const request of open) {
    const snapshot = request.policySnapshot as Snapshot
    const stage = snapshot.stages[request.currentStage]
    const decisions = await db.select().from(approvalDecisions).where(eq(approvalDecisions.requestId, request.id)) as Array<typeof approvalDecisions.$inferSelect>
    const voted = new Set(decisions.filter((d) => d.stage === request.currentStage).map((d) => d.slotUserId))
    const waiting = stage.approverUserIds.filter((id) => !voted.has(id))
    const deadline = request.deadlineAt!

    // Reminders before the deadline, once per tier. Someone who is away is reminded through their active delegate as well.
    for (const hours of snapshot.reminderHoursBefore) {
      if (snapshot.remindersSent.includes(hours) || now.getTime() < deadline.getTime() - hours * 3_600_000 || now >= deadline) continue
      const absent = await absentNow(request.workspaceId, waiting, now)
      const delegates = absent.size ? (await db.select({ id: approvalDelegations.delegateUserId }).from(approvalDelegations).where(and(
        eq(approvalDelegations.workspaceId, request.workspaceId), inArray(approvalDelegations.delegatorUserId, Array.from(absent)), eq(approvalDelegations.status, 'active'), lte(approvalDelegations.startsAt, now), gte(approvalDelegations.endsAt, now),
      ))).map((r: { id: string }) => r.id) : []
      const to = Array.from(new Set([...waiting, ...delegates]))
      if (to.length) await notifyUsers(request.workspaceId, to, { type: 'approval', title: 'Reminder: an approval is waiting for you', body: `${request.title} — ${hours} hour${hours === 1 ? '' : 's'} left`, entityType: 'approval_request', entityId: request.id })
      snapshot.remindersSent.push(hours)
      await db.update(approvalRequests).set({ policySnapshot: snapshot as unknown as Record<string, unknown> }).where(eq(approvalRequests.id, request.id))
      result.reminded++
    }
    if (now < deadline) continue

    const policyText = `Policy "${snapshot.policyName}" v${snapshot.version}: the deadline passed without the required approvals`
    const approvals = decisions.filter((d) => d.decision === 'approve').length
    // Low-risk, pre-authorised routine operations only: continue, but as "policy continuation", never as a person's vote.
    if (snapshot.timeoutBehavior === 'continue' && snapshot.riskClass === 'low' && snapshot.preAuthorizedContinue && approvals >= snapshot.continueMinApprovals) {
      const [row] = await db.update(approvalRequests).set({ state: 'approved', decidedAt: now, approvalBasis: 'policy_continuation', executionState: hasExecutor(request) ? 'not_started' : 'not_applicable', updatedAt: now })
        .where(and(eq(approvalRequests.id, request.id), eq(approvalRequests.state, 'pending'))).returning()
      if (row) {
        if (hasExecutor(row)) await enqueue({ workspaceId: row.workspaceId, kind: 'approval_execute', dedupeKey: `approval-exec:${row.id}`, payload: { requestId: row.id } })
        await audit({ userId: null }, row.workspaceId, row, 'approval.policy_continuation', { reason: `${policyText}; pre-authorised low-risk continuation with ${approvals} approval(s)` })
        await notifyUsers(row.workspaceId, [row.requesterUserId, ...stage.approverUserIds], { type: 'approval', title: 'A request continued under its pre-authorised policy', body: row.title, entityType: 'approval_request', entityId: row.id })
        result.continued++
      }
      continue
    }
    if (snapshot.timeoutBehavior !== 'expire' && !snapshot.escalated) {
      // First time out: escalate. Backups become eligible; the deadline is extended once; nobody's silence is recorded as a vote.
      snapshot.escalated = true
      for (const s of snapshot.stages) s.approverUserIds = Array.from(new Set([...s.approverUserIds, ...(await activeInternal(request.workspaceId, snapshot.backupUserIds))].filter((id) => id !== request.requesterUserId || snapshot.allowRequesterApprove)))
      const next = snapshot.deadlineHours ? new Date(now.getTime() + snapshot.deadlineHours * 3_600_000) : null
      const [row] = await db.update(approvalRequests).set({ policySnapshot: snapshot as unknown as Record<string, unknown>, escalatedAt: now, deadlineAt: next, updatedAt: now })
        .where(and(eq(approvalRequests.id, request.id), eq(approvalRequests.state, 'pending'))).returning()
      if (row) {
        await audit({ userId: null }, row.workspaceId, row, 'approval.escalated', { reason: policyText, after: { waitingOn: waiting, backups: snapshot.backupUserIds } })
        await notifyUsers(row.workspaceId, Array.from(new Set([...snapshot.escalationUserIds, ...snapshot.backupUserIds, ...waiting, row.requesterUserId])), { type: 'approval', title: 'An approval request was escalated', body: `${row.title} has had no decision by its deadline`, entityType: 'approval_request', entityId: row.id })
        result.escalated++
      }
      continue
    }
    const [row] = await db.update(approvalRequests).set({ state: 'expired', decidedAt: now, updatedAt: now }).where(and(eq(approvalRequests.id, request.id), eq(approvalRequests.state, 'pending'))).returning()
    if (row) {
      await audit({ userId: null }, row.workspaceId, row, 'approval.expired', { reason: `${policyText}${snapshot.escalated ? ' even after escalation' : ''}. It was not approved and nothing was executed.`, after: { waitingOn: waiting } })
      await notifyUsers(row.workspaceId, [row.requesterUserId, ...snapshot.escalationUserIds], { type: 'approval', title: 'An approval request expired without approval', body: row.title, entityType: 'approval_request', entityId: row.id })
      await finalize(row, 'expired')
      result.expired++
    }
  }
  return result
}

/* ------------------------------------------------------------------------------- visibility */

export async function activeDelegationsFor(workspaceId: string, userId: string, now = new Date()) {
  return db.select().from(approvalDelegations).where(and(
    eq(approvalDelegations.workspaceId, workspaceId), eq(approvalDelegations.delegateUserId, userId), eq(approvalDelegations.status, 'active'), lte(approvalDelegations.startsAt, now), gte(approvalDelegations.endsAt, now),
  )) as Promise<Array<typeof approvalDelegations.$inferSelect>>
}


