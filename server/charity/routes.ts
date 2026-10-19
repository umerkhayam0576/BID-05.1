import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { charityMandates, charityPayments, charityRequests, financeAccounts } from '../db/app-schema'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { checkAccount, createCharityRequest, createMandate, FREQUENCIES } from './service'

/** Charity requests, recurring mandates and their recorded payments. Mounted at /api/charity. */
export const charityRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ApprovalError(403, 'Permission denied: staff only')
  return { workspaceId, ctx, actor: { userId: ctx.userId, role: ctx.role.code, req } }
}
const seesAll = (ctx: AuthorizationContext) => ['finance.view', 'finance.manage', 'governance.manage', 'security.audit'].some((p) => ctx.permissions.includes(p))
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

charityRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const accounts = ctx.permissions.includes('finance.manage')
      ? await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance }).from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
      : []
    return res.json({ frequencies: FREQUENCIES, canChooseAccount: ctx.permissions.includes('finance.manage'), canSeeAll: seesAll(ctx), accounts })
  } catch (error) { return fail(res, error, 'Could not load charity settings') }
})

/* ------------------------------------------------------------------ one-off requests */

charityRoutes.get('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const rows = await db.select().from(charityRequests).where(all ? eq(charityRequests.workspaceId, workspaceId) : and(eq(charityRequests.workspaceId, workspaceId), eq(charityRequests.requesterUserId, ctx.userId))).orderBy(desc(charityRequests.createdAt)).limit(200)
    return res.json({ requests: rows })
  } catch (error) { return fail(res, error, 'Could not load donation requests') }
})

charityRoutes.post('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    const result = await createCharityRequest({ workspaceId, actor, body: req.body ?? {} })
    return res.status(201).json(result)
  } catch (error) { return fail(res, error, 'Could not submit the donation request') }
})

charityRoutes.post('/requests/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const [row] = await db.select().from(charityRequests).where(and(eq(charityRequests.id, idParam(req.params.id)), eq(charityRequests.workspaceId, workspaceId))).limit(1)
    if (!row || !row.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (row.status !== 'pending') throw new ApprovalError(409, `A donation that is ${row.status} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: row.approvalRequestId, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the donation') }
})

// Finance chooses the account that pays. If the donation was already approved and waiting for an account, it is paid right away.
charityRoutes.put('/requests/:id/account', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const [row] = await db.select().from(charityRequests).where(and(eq(charityRequests.id, idParam(req.params.id)), eq(charityRequests.workspaceId, workspaceId))).limit(1)
    if (!row) throw new ApprovalError(404, 'Not found')
    if (row.status === 'paid') throw new ApprovalError(409, 'This donation has already been paid')
    if (['rejected', 'cancelled', 'needs_revision'].includes(row.status)) throw new ApprovalError(409, `This donation is ${row.status.replace('_', ' ')}`)
    const accountId = await checkAccount(workspaceId, typeof req.body?.accountId === 'string' ? req.body.accountId : '', row.currency)
    await db.update(charityRequests).set({ accountId, updatedAt: new Date() }).where(eq(charityRequests.id, row.id))
    await recordAudit(req, { workspaceId, action: 'charity.account_chosen', entityType: 'charity_request', entityId: row.id, actorRole: actor.role, after: { accountId }, correlationId: row.approvalRequestId })
    let paid = false
    if (row.status === 'approved' && row.approvalRequestId) paid = Boolean(await runExecution(row.approvalRequestId, actor).catch(() => null))
    return res.json({ accountId, paid })
  } catch (error) { return fail(res, error, 'Could not set the account') }
})

// Totals per currency. Different currencies are never added together: USD is totalled in USD, PKR in PKR.
charityRoutes.get('/summary', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const paid = await db.select({ currency: charityPayments.currency, total: sql<string>`sum(${charityPayments.amount})`, count: sql<number>`count(*)::int` }).from(charityPayments).where(and(eq(charityPayments.workspaceId, workspaceId), eq(charityPayments.status, 'posted'))).groupBy(charityPayments.currency)
    const mandates = await db.select().from(charityMandates).where(and(eq(charityMandates.workspaceId, workspaceId), inArray(charityMandates.status, ['active', 'paused'])))
    const committed = new Map<string, bigint>()
    for (const m of mandates) {
      const left = BigInt(m.totalOccurrences - m.occurrencesDone - m.occurrencesSkipped)
      committed.set(m.currency, (committed.get(m.currency) ?? 0n) + left * BigInt(Math.round(Number(m.amount) * 100)))
    }
    const currencies = Array.from(new Set([...paid.map((p: { currency: string }) => p.currency), ...committed.keys()])).sort()
    return res.json({ byCurrency: currencies.map((currency) => ({
      currency,
      paidTotal: paid.find((p: { currency: string }) => p.currency === currency)?.total ?? '0.00',
      paidCount: paid.find((p: { currency: string }) => p.currency === currency)?.count ?? 0,
      committedRemaining: `${(committed.get(currency) ?? 0n) / 100n}.${String((committed.get(currency) ?? 0n) % 100n).padStart(2, '0')}`,
    })) })
  } catch (error) { return fail(res, error, 'Could not load the summary') }
})

// Everything about one donation: who asked, who approved, who chose the account, and the ledger entry. Read-only.
charityRoutes.get('/requests/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [row] = await db.select().from(charityRequests).where(and(eq(charityRequests.id, idParam(req.params.id)), eq(charityRequests.workspaceId, workspaceId))).limit(1)
    const approval = row?.approvalRequestId ? await buildApprovalRecord(workspaceId, row.approvalRequestId) : null
    if (!row || !approval || !canReadRecord(approval, ctx.userId, ctx.permissions)) throw new ApprovalError(404, 'Not found')
    const payments = await db.select().from(charityPayments).where(eq(charityPayments.requestId, row.id))
    return res.json({ donation: { id: row.id, recipientName: row.recipientName, purpose: row.purpose, amount: row.amount, currency: row.currency, status: row.status, accountId: row.accountId }, approval, payments })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

charityRoutes.get('/mandates/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [row] = await db.select().from(charityMandates).where(and(eq(charityMandates.id, idParam(req.params.id)), eq(charityMandates.workspaceId, workspaceId))).limit(1)
    const approval = row?.approvalRequestId ? await buildApprovalRecord(workspaceId, row.approvalRequestId) : null
    if (!row || !approval || !canReadRecord(approval, ctx.userId, ctx.permissions)) throw new ApprovalError(404, 'Not found')
    const payments = await db.select().from(charityPayments).where(eq(charityPayments.mandateId, row.id)).orderBy(charityPayments.dueDate)
    return res.json({ mandate: { id: row.id, recipientName: row.recipientName, purpose: row.purpose, amount: row.amount, currency: row.currency, frequency: row.frequency, startDate: row.startDate, totalOccurrences: row.totalOccurrences, occurrencesDone: row.occurrencesDone, occurrencesSkipped: row.occurrencesSkipped, status: row.status }, approval, payments })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

/* ------------------------------------------------------------------ mandates */

charityRoutes.get('/mandates', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const rows = await db.select().from(charityMandates).where(all ? eq(charityMandates.workspaceId, workspaceId) : and(eq(charityMandates.workspaceId, workspaceId), eq(charityMandates.createdByUserId, ctx.userId))).orderBy(desc(charityMandates.createdAt)).limit(200)
    return res.json({ mandates: rows })
  } catch (error) { return fail(res, error, 'Could not load mandates') }
})

charityRoutes.post('/mandates', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    const result = await createMandate({ workspaceId, actor, body: req.body ?? {}, canChooseAccount: ctx.permissions.includes('finance.manage') })
    return res.status(201).json(result)
  } catch (error) { return fail(res, error, 'Could not submit the mandate') }
})

async function loadMandate(req: Request, workspaceId: string) {
  const [row] = await db.select().from(charityMandates).where(and(eq(charityMandates.id, idParam(req.params.id)), eq(charityMandates.workspaceId, workspaceId))).limit(1)
  if (!row) throw new ApprovalError(404, 'Not found')
  return row
}

charityRoutes.put('/mandates/:id/account', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const row = await loadMandate(req, workspaceId)
    if (['completed', 'rejected', 'cancelled'].includes(row.status)) throw new ApprovalError(409, `This mandate is ${row.status}`)
    const accountId = await checkAccount(workspaceId, typeof req.body?.accountId === 'string' ? req.body.accountId : '', row.currency)
    await db.update(charityMandates).set({ accountId, updatedAt: new Date() }).where(eq(charityMandates.id, row.id))
    await recordAudit(req, { workspaceId, action: 'charity.mandate_account_chosen', entityType: 'charity_mandate', entityId: row.id, actorRole: actor.role, after: { accountId }, correlationId: row.approvalRequestId })
    return res.json({ accountId })
  } catch (error) { return fail(res, error, 'Could not set the account') }
})

// Pausing, resuming and cancelling only ever reduce what the company is committed to, so they need no new approval.
// Changing the amount, recipient or schedule means cancelling and proposing a new mandate, which goes through approval again.
async function change(req: Request, res: Response, action: 'pause' | 'resume' | 'cancel') {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const row = await loadMandate(req, workspaceId)
    if (row.createdByUserId !== ctx.userId && !ctx.permissions.includes('governance.manage')) throw new ApprovalError(403, 'Permission denied: only the person who set it up, or a governance manager, can change a mandate')
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : ''
    let status = row.status
    let skipped = row.occurrencesSkipped
    if (action === 'pause') {
      if (row.status !== 'active') throw new ApprovalError(409, 'Only an active mandate can be paused')
      status = 'paused'
    } else if (action === 'resume') {
      if (row.status !== 'paused') throw new ApprovalError(409, 'Only a paused mandate can be resumed')
      // Payments that fell due while it was paused are skipped, not paid in a lump.
      const { occurrenceDate } = await import('./service')
      const today = new Date().toISOString().slice(0, 10)
      while (row.occurrencesDone + skipped < row.totalOccurrences && occurrenceDate(row.startDate, row.frequency as (typeof FREQUENCIES)[number], row.occurrencesDone + skipped) < today) skipped++
      status = row.occurrencesDone + skipped >= row.totalOccurrences ? 'completed' : 'active'
    } else {
      if (['completed', 'rejected', 'cancelled'].includes(row.status)) throw new ApprovalError(409, `A mandate that is ${row.status} cannot be cancelled`)
      if (row.status === 'pending_approval' && row.approvalRequestId) {
        await cancelRequest({ workspaceId, requestId: row.approvalRequestId, actorUserId: ctx.userId, reason, allowAnyone: true }, actor)
        return res.json({ status: 'cancelled' })
      }
      status = 'cancelled'
    }
    const [updated] = await db.update(charityMandates).set({ status, occurrencesSkipped: skipped, updatedAt: new Date() }).where(and(eq(charityMandates.id, row.id), eq(charityMandates.status, row.status))).returning()
    if (!updated) throw new ApprovalError(409, 'The mandate changed; reload and try again')
    await recordAudit(req, { workspaceId, action: `charity.mandate_${action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'resumed'}`, entityType: 'charity_mandate', entityId: row.id, actorRole: actor.role, after: { status, skipped: skipped - row.occurrencesSkipped }, reason: reason || null, correlationId: row.approvalRequestId })
    return res.json({ status: updated.status, skipped: skipped - row.occurrencesSkipped })
  } catch (error) { return fail(res, error, 'Could not update the mandate') }
}
charityRoutes.post('/mandates/:id/pause', (req, res) => change(req, res, 'pause'))
charityRoutes.post('/mandates/:id/resume', (req, res) => change(req, res, 'resume'))
charityRoutes.post('/mandates/:id/cancel', (req, res) => change(req, res, 'cancel'))

charityRoutes.get('/payments', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const rows = await db.select().from(charityPayments).where(eq(charityPayments.workspaceId, workspaceId)).orderBy(desc(charityPayments.createdAt)).limit(200)
    return res.json({ payments: rows })
  } catch (error) { return fail(res, error, 'Could not load payments') }
})
