import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, notExists, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import {
  clientAcquisitions, clients, commissionEvents, commissionPolicies, commissions, financePayments, memberships, notifications,
} from '../db/app-schema'
import { accrueCommissionForPayment, toThousandths } from './engine'
import type { AccrualResult, SkipReason } from './engine'

export const commissionRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KINDS = ['new_client', 'repeat_client'] as const
const STATUSES = ['estimated', 'pending_eligibility', 'approved', 'payable', 'paid', 'reversed', 'disputed'] as const
type Status = typeof STATUSES[number]

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

type Permission = 'sales.view' | 'commissions.view' | 'commissions.manage' | 'commissions.approve' | 'commissions.pay'

function workspaceIdFrom(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId
    : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const id = raw.trim()
  if (!id) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(id)) throw new HttpError(403, 'Active workspace membership required')
  return id
}

async function authorize(req: Request, permission: Permission) {
  const workspaceId = workspaceIdFrom(req)
  const context = await resolveAuthorizationContext(req, workspaceId)
  assertPermission(context, permission)
  return { workspaceId, context, seesAll: context.permissions.includes('commissions.view') }
}

function errorResponse(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' ||
      message === 'No active RBAC role is assigned to this workspace membership') {
    return res.status(403).json({ error: message })
  }
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const idParam = (value: unknown, label: string) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(id)) throw new HttpError(404, label)
  return id
}

function text(value: unknown, label: string, max: number, required = false): string | null {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    if (required) throw new HttpError(400, `${label} is required`)
    return null
  }
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text`)
  const result = value.trim()
  if (result.length > max) throw new HttpError(400, `${label} is too long`)
  return result
}

function dateOnly(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label} must be a valid YYYY-MM-DD date`)
  }
  return value
}

async function requireInternalMember(workspaceId: string, userId: string, label: string) {
  const [member] = await db.select({ role: memberships.role }).from(memberships).where(and(
    eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active'),
  )).limit(1)
  if (!member || member.role === 'client') throw new HttpError(400, `${label} must be an active internal member`)
}

const SKIP_TEXT: Record<SkipReason, string> = {
  payment_not_recorded: 'The payment is not in the recorded state',
  no_invoice: 'The payment is not linked to an invoice',
  no_project: 'The invoice is not linked to a project (manual invoices have no project)',
  no_client: 'The project has no client record',
  no_acquisition_record: 'No acquisition record exists for this client (client predates the commission engine or was created manually)',
  no_policy: 'No commission policy was in force on the payment date',
  outside_repeat_window: 'The payment is outside the repeat-commission window',
  zero_amount: 'The calculated commission is zero',
  already_accrued: 'A commission already exists for this payment',
}

// ------------------------------------------------------------------------------------ policies

commissionRoutes.get('/policies', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'commissions.view')
    const rows = await db.select().from(commissionPolicies).where(eq(commissionPolicies.workspaceId, workspaceId))
      .orderBy(desc(commissionPolicies.effectiveFrom), desc(commissionPolicies.createdAt))
    res.json({
      policies: rows,
      // Examples only. Nothing is applied until a manager creates a policy.
      suggestions: [
        { kind: 'new_client', name: 'New client acquisition', ratePercent: '10.000' },
        { kind: 'repeat_client', name: 'Repeat client', ratePercent: '1.000' },
      ],
      supportedBases: ['collected_net_of_tax'],
    })
  } catch (error) { return errorResponse(res, error, 'Could not load commission policies') }
})

// A policy is never edited. A new one closes the one it replaces on its own start date, so every commission
// can be traced to the exact rate that applied when the money was collected.
commissionRoutes.post('/policies', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'commissions.manage')
    const body = req.body ?? {}
    const kind = KINDS.find((k) => k === body.kind)
    if (!kind) throw new HttpError(400, 'kind must be new_client or repeat_client')
    const name = text(body.name, 'name', 120, true)!
    const rate = typeof body.ratePercent === 'number' ? String(body.ratePercent) : text(body.ratePercent, 'ratePercent', 10, true)!
    if (!/^\d{1,3}(\.\d{1,3})?$/.test(rate) || toThousandths(rate) > 100_000n) throw new HttpError(400, 'ratePercent must be between 0 and 100 with at most three decimals')
    if (body.basis != null && body.basis !== 'collected_net_of_tax') throw new HttpError(400, 'Only the collected_net_of_tax basis is supported')
    const effectiveFrom = dateOnly(body.effectiveFrom, 'effectiveFrom')
    let repeatWindowMonths: number | null = null
    if (body.repeatWindowMonths != null && body.repeatWindowMonths !== '') {
      if (kind !== 'repeat_client') throw new HttpError(400, 'repeatWindowMonths only applies to repeat_client policies')
      repeatWindowMonths = Number(body.repeatWindowMonths)
      if (!Number.isInteger(repeatWindowMonths) || repeatWindowMonths < 1 || repeatWindowMonths > 600) throw new HttpError(400, 'repeatWindowMonths must be a whole number of months')
    }
    const created = await db.transaction(async (tx: any) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId + ':commission-policy:' + kind}))`)
      const [latest] = await tx.select().from(commissionPolicies)
        .where(and(eq(commissionPolicies.workspaceId, workspaceId), eq(commissionPolicies.kind, kind)))
        .orderBy(desc(commissionPolicies.effectiveFrom)).limit(1)
      if (latest && effectiveFrom <= latest.effectiveFrom) {
        throw new HttpError(409, `A ${kind} policy already starts on ${latest.effectiveFrom}; the new one must start after it`)
      }
      if (latest && (latest.effectiveTo === null || latest.effectiveTo > effectiveFrom)) {
        await tx.update(commissionPolicies).set({ effectiveTo: effectiveFrom }).where(eq(commissionPolicies.id, latest.id))
      }
      const [row] = await tx.insert(commissionPolicies).values({
        workspaceId, kind, name, ratePercent: rate, basis: 'collected_net_of_tax', repeatWindowMonths, effectiveFrom, createdByUserId: context.userId,
      }).returning()
      return { row, replaced: latest?.id ?? null }
    })
    await recordAudit(req, {
      workspaceId, action: 'commission.policy_created', entityType: 'commission_policy', entityId: created.row.id,
      before: created.replaced ? { replacedPolicyId: created.replaced } : undefined,
      after: { kind, ratePercent: rate, effectiveFrom, repeatWindowMonths },
    })
    res.status(201).json({ policy: created.row })
  } catch (error) { return errorResponse(res, error, 'Could not create the policy') }
})

// ------------------------------------------------------------------------------------ attribution

commissionRoutes.get('/acquisitions', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'commissions.view')
    const rows = await db.select({
      id: clientAcquisitions.id, clientId: clientAcquisitions.clientId, clientName: clients.name, leadId: clientAcquisitions.leadId,
      acquirerUserId: clientAcquisitions.acquirerUserId, accountManagerUserId: clientAcquisitions.accountManagerUserId,
      firstProjectId: clientAcquisitions.firstProjectId, attributionStatus: clientAcquisitions.attributionStatus,
      acquiredAt: clientAcquisitions.acquiredAt, resolutionReason: clientAcquisitions.resolutionReason,
    }).from(clientAcquisitions)
      .leftJoin(clients, and(eq(clients.id, clientAcquisitions.clientId), eq(clients.workspaceId, clientAcquisitions.workspaceId)))
      .where(eq(clientAcquisitions.workspaceId, workspaceId)).orderBy(desc(clientAcquisitions.acquiredAt)).limit(200)
    res.json({ acquisitions: rows })
  } catch (error) { return errorResponse(res, error, 'Could not load client attribution') }
})

// A manager decides who is credited when a lead changed hands with a commission-review flag. Commissions that were
// waiting on the decision become estimated, and the credited person on them is updated to the decision.
commissionRoutes.post('/acquisitions/:id/resolve', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'commissions.manage')
    const id = idParam(req.params.id, 'Acquisition not found')
    const acquirerUserId = text(req.body?.acquirerUserId, 'acquirerUserId', 200, true)!
    const reason = text(req.body?.reason, 'reason', 500, true)!
    await requireInternalMember(workspaceId, acquirerUserId, 'acquirerUserId')
    const result = await db.transaction(async (tx: any) => {
      const [acq] = await tx.select().from(clientAcquisitions)
        .where(and(eq(clientAcquisitions.workspaceId, workspaceId), eq(clientAcquisitions.id, id))).for('update').limit(1)
      if (!acq) throw new HttpError(404, 'Acquisition not found')
      if (acq.attributionStatus !== 'review_required') throw new HttpError(409, 'This attribution is already confirmed')
      const [updated] = await tx.update(clientAcquisitions).set({
        acquirerUserId, accountManagerUserId: acq.accountManagerUserId === acq.acquirerUserId ? acquirerUserId : acq.accountManagerUserId,
        attributionStatus: 'confirmed', resolvedByUserId: context.userId, resolutionReason: reason, updatedAt: new Date(),
      }).where(eq(clientAcquisitions.id, id)).returning()
      const waiting = await tx.select().from(commissions).where(and(
        eq(commissions.workspaceId, workspaceId), eq(commissions.clientId, acq.clientId), eq(commissions.status, 'pending_eligibility'),
      )).for('update')
      for (const row of waiting) {
        const recipient = row.kind === 'new_client' ? updated.acquirerUserId : updated.accountManagerUserId
        await tx.update(commissions).set({ status: 'estimated', recipientUserId: recipient, statusNote: null, updatedAt: new Date() }).where(eq(commissions.id, row.id))
        await tx.insert(commissionEvents).values({ workspaceId, commissionId: row.id, fromStatus: 'pending_eligibility', toStatus: 'estimated', actorUserId: context.userId, note: `Attribution confirmed: ${reason}` })
      }
      return { updated, released: waiting.length, previous: acq.acquirerUserId }
    })
    await recordAudit(req, {
      workspaceId, action: 'commission.attribution_resolved', entityType: 'client_acquisition', entityId: id,
      before: { acquirerUserId: result.previous }, after: { acquirerUserId, reason, commissionsReleased: result.released },
    })
    res.json({ acquisition: result.updated, commissionsReleased: result.released })
  } catch (error) { return errorResponse(res, error, 'Could not resolve the attribution') }
})

// Changing the account manager only affects commissions on FUTURE payments; the acquirer's credit never moves here.
commissionRoutes.post('/acquisitions/:id/account-manager', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'commissions.manage')
    const id = idParam(req.params.id, 'Acquisition not found')
    const accountManagerUserId = text(req.body?.accountManagerUserId, 'accountManagerUserId', 200, true)!
    const reason = text(req.body?.reason, 'reason', 500, true)!
    await requireInternalMember(workspaceId, accountManagerUserId, 'accountManagerUserId')
    const [before] = await db.select().from(clientAcquisitions)
      .where(and(eq(clientAcquisitions.workspaceId, workspaceId), eq(clientAcquisitions.id, id))).limit(1)
    if (!before) throw new HttpError(404, 'Acquisition not found')
    const [row] = await db.update(clientAcquisitions).set({ accountManagerUserId, updatedAt: new Date() })
      .where(and(eq(clientAcquisitions.workspaceId, workspaceId), eq(clientAcquisitions.id, id))).returning()
    await recordAudit(req, {
      workspaceId, action: 'commission.account_manager_changed', entityType: 'client_acquisition', entityId: id,
      before: { accountManagerUserId: before.accountManagerUserId }, after: { accountManagerUserId, reason },
    })
    res.json({ acquisition: row })
  } catch (error) { return errorResponse(res, error, 'Could not change the account manager') }
})

// ------------------------------------------------------------------------------------ commissions

commissionRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, context, seesAll } = await authorize(req, 'sales.view')
    const conditions = [eq(commissions.workspaceId, workspaceId)]
    // Everyone sees their own commissions; seeing everyone's needs commissions.view.
    if (!seesAll) conditions.push(eq(commissions.recipientUserId, context.userId))
    else if (typeof req.query.recipientUserId === 'string' && req.query.recipientUserId) conditions.push(eq(commissions.recipientUserId, req.query.recipientUserId))
    if (typeof req.query.status === 'string' && req.query.status) {
      const status = STATUSES.find((s) => s === req.query.status)
      if (!status) throw new HttpError(400, 'Invalid status')
      conditions.push(eq(commissions.status, status))
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
    const offset = Math.max(Number(req.query.offset) || 0, 0)
    const rows = await db.select().from(commissions).where(and(...conditions)).orderBy(desc(commissions.createdAt)).limit(limit).offset(offset)
    res.json({ commissions: rows, seesAll })
  } catch (error) { return errorResponse(res, error, 'Could not load commissions') }
})

// Liability by currency and status. Estimated commissions are reported separately: they are not owed yet.
commissionRoutes.get('/summary', async (req, res) => {
  try {
    const { workspaceId, context, seesAll } = await authorize(req, 'sales.view')
    const conditions = [eq(commissions.workspaceId, workspaceId)]
    if (!seesAll) conditions.push(eq(commissions.recipientUserId, context.userId))
    const rows = await db.select({
      currency: commissions.currency, status: commissions.status,
      total: sql<string>`coalesce(sum(${commissions.amount}), 0)::text`, count: sql<number>`count(*)::int`,
    }).from(commissions).where(and(...conditions)).groupBy(commissions.currency, commissions.status)
    const byCurrency: Record<string, Record<string, { total: string; count: number }>> = {}
    for (const row of rows as Array<{ currency: string; status: string; total: string; count: number }>) {
      byCurrency[row.currency] ??= {}
      byCurrency[row.currency][row.status] = { total: row.total, count: row.count }
    }
    res.json({ seesAll, byCurrency, definition: 'Owed = approved + payable. Estimated and pending_eligibility are not yet owed. Paid is cash already paid out. Reversed is excluded from every total.' })
  } catch (error) { return errorResponse(res, error, 'Could not load the summary') }
})

commissionRoutes.get('/unaccrued', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'commissions.view')
    const rows = await db.select().from(financePayments).where(and(
      eq(financePayments.workspaceId, workspaceId), eq(financePayments.status, 'recorded'),
      notExists(db.select({ one: sql`1` }).from(commissions).where(and(eq(commissions.workspaceId, workspaceId), eq(commissions.paymentId, financePayments.id)))),
    )).orderBy(desc(financePayments.createdAt)).limit(100)
    res.json({ payments: rows.map((p: { id: string; invoiceId: string | null; amount: string; currency: string; paymentDate: string }) => ({ id: p.id, invoiceId: p.invoiceId, amount: p.amount, currency: p.currency, paymentDate: p.paymentDate })) })
  } catch (error) { return errorResponse(res, error, 'Could not load unaccrued payments') }
})

// Safe to repeat: re-running for a payment that already has its commission changes nothing.
commissionRoutes.post('/accrue', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'commissions.manage')
    const paymentId = idParam(req.body?.paymentId, 'Payment not found')
    const result: AccrualResult = await db.transaction(async (tx: any) => accrueCommissionForPayment(tx, workspaceId, paymentId))
    if (result.created.length) {
      await recordAudit(req, { workspaceId, action: 'commission.accrued', entityType: 'commission', entityId: result.created[0].id, after: { paymentId, amount: result.created[0].amount, kind: result.created[0].kind } })
    }
    res.json({ created: result.created, skipped: result.skipped ?? null, skippedReason: result.skipped ? SKIP_TEXT[result.skipped] : null })
  } catch (error) { return errorResponse(res, error, 'Could not accrue the commission') }
})

commissionRoutes.get('/:id/events', async (req, res) => {
  try {
    const { workspaceId, context, seesAll } = await authorize(req, 'sales.view')
    const id = idParam(req.params.id, 'Commission not found')
    const [row] = await db.select().from(commissions).where(and(eq(commissions.workspaceId, workspaceId), eq(commissions.id, id))).limit(1)
    if (!row || (!seesAll && row.recipientUserId !== context.userId)) throw new HttpError(404, 'Commission not found')
    const events = await db.select().from(commissionEvents).where(and(eq(commissionEvents.workspaceId, workspaceId), eq(commissionEvents.commissionId, id))).orderBy(commissionEvents.createdAt)
    res.json({ commission: row, events })
  } catch (error) { return errorResponse(res, error, 'Could not load the commission history') }
})

interface Rule { from: readonly Status[]; to: Status; permission: Permission; notSelf: boolean; note: boolean }
const RULES: Rule[] = [
  { from: ['estimated'], to: 'approved', permission: 'commissions.approve', notSelf: true, note: false },
  { from: ['approved'], to: 'payable', permission: 'commissions.approve', notSelf: false, note: false },
  { from: ['payable'], to: 'paid', permission: 'commissions.pay', notSelf: true, note: false },
  { from: ['estimated', 'pending_eligibility', 'approved', 'payable', 'disputed'], to: 'reversed', permission: 'commissions.manage', notSelf: false, note: true },
  { from: ['estimated', 'approved', 'payable'], to: 'disputed', permission: 'commissions.manage', notSelf: false, note: true },
  { from: ['disputed'], to: 'approved', permission: 'commissions.approve', notSelf: true, note: true },
]

// One status change at a time; the UPDATE only succeeds from the expected status, so two people acting at once cannot both win.
commissionRoutes.post('/:id/transition', async (req, res) => {
  try {
    const workspaceId = workspaceIdFrom(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const id = idParam(req.params.id, 'Commission not found')
    const to = STATUSES.find((s) => s === req.body?.to)
    if (!to) throw new HttpError(400, 'Invalid target status')
    const candidates = RULES.filter((r) => r.to === to)
    if (!candidates.length) throw new HttpError(400, `A commission cannot be moved to ${to} by hand`)
    const note = text(req.body?.note, 'note', 500)
    const payoutReference = text(req.body?.payoutReference, 'payoutReference', 200)

    const result = await db.transaction(async (tx: any) => {
      const [row] = await tx.select().from(commissions).where(and(eq(commissions.workspaceId, workspaceId), eq(commissions.id, id))).for('update').limit(1)
      if (!row) throw new HttpError(404, 'Commission not found')
      const rule = candidates.find((r) => r.from.includes(row.status))
      if (!rule) throw new HttpError(409, `A ${row.status.replace('_', ' ')} commission cannot become ${to.replace('_', ' ')}`)
      assertPermission(context, rule.permission)
      if (rule.notSelf && row.recipientUserId === context.userId) throw new HttpError(403, 'You cannot approve or pay your own commission')
      if (rule.note && !note) throw new HttpError(400, 'A note explaining the reason is required')
      if (to === 'paid' && !payoutReference) throw new HttpError(400, 'payoutReference is required when recording a payout')
      const updates: Record<string, unknown> = { status: to, statusNote: note, updatedAt: new Date() }
      if (to === 'approved') Object.assign(updates, { approvedByUserId: context.userId, approvedAt: new Date() })
      if (to === 'paid') Object.assign(updates, { paidByUserId: context.userId, paidAt: new Date(), payoutReference })
      const [updated] = await tx.update(commissions).set(updates).where(and(eq(commissions.id, id), eq(commissions.status, row.status))).returning()
      if (!updated) throw new HttpError(409, 'The commission changed while you were working; reload and try again')
      await tx.insert(commissionEvents).values({ workspaceId, commissionId: id, fromStatus: row.status, toStatus: to, actorUserId: context.userId, note: note ?? payoutReference })
      await tx.insert(notifications).values({
        workspaceId, recipientUserId: row.recipientUserId, type: 'commission_update', title: `Commission ${to.replace('_', ' ')}`,
        body: `Your ${row.kind.replace('_', ' ')} commission of ${row.amount} ${row.currency} is now ${to.replace('_', ' ')}.`, entityType: 'commission', entityId: id,
      })
      return { updated, from: row.status }
    })
    await recordAudit(req, { workspaceId, action: `commission.${to}`, entityType: 'commission', entityId: id, before: { status: result.from }, after: { status: to, note, payoutReference } })
    res.json({ commission: result.updated })
  } catch (error) { return errorResponse(res, error, 'Could not update the commission') }
})

