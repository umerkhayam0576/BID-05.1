import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { budgetChanges, budgets, financeAccounts, paymentRequests } from '../db/app-schema'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { budgetStatus, createBudget, createPaymentRequest, proposeBudgetChange } from './service'

/** Payment requests and budgets. Mounted at /api/payments. */
export const paymentRoutes = Router()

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

paymentRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const accounts = ctx.permissions.includes('finance.manage')
      ? await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance }).from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
      : []
    return res.json({ canManageBudgets: ctx.permissions.includes('finance.manage'), canSeeAll: seesAll(ctx), accounts })
  } catch (error) { return fail(res, error, 'Could not load settings') }
})

/* ------------------------------------------------------------------ payment requests */

paymentRoutes.get('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const rows = await db.select().from(paymentRequests).where(all ? eq(paymentRequests.workspaceId, workspaceId) : and(eq(paymentRequests.workspaceId, workspaceId), eq(paymentRequests.requesterUserId, ctx.userId))).orderBy(desc(paymentRequests.createdAt)).limit(200)
    return res.json({ requests: rows })
  } catch (error) { return fail(res, error, 'Could not load payment requests') }
})

paymentRoutes.post('/requests', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    return res.status(201).json(await createPaymentRequest({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the payment request') }
})

paymentRoutes.post('/requests/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const [row] = await db.select().from(paymentRequests).where(and(eq(paymentRequests.id, idParam(req.params.id)), eq(paymentRequests.workspaceId, workspaceId))).limit(1)
    if (!row || !row.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (row.status !== 'pending') throw new ApprovalError(409, `A payment that is ${row.status} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: row.approvalRequestId, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the payment request') }
})

// Finance chooses the paying account. A payment that was already approved and waiting for it is recorded right away.
paymentRoutes.put('/requests/:id/account', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const [row] = await db.select().from(paymentRequests).where(and(eq(paymentRequests.id, idParam(req.params.id)), eq(paymentRequests.workspaceId, workspaceId))).limit(1)
    if (!row) throw new ApprovalError(404, 'Not found')
    if (row.status === 'paid') throw new ApprovalError(409, 'This payment has already been made')
    if (['rejected', 'cancelled', 'needs_revision'].includes(row.status)) throw new ApprovalError(409, `This payment is ${row.status.replace('_', ' ')}`)
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
    if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
    if (account.currency !== row.currency) throw new ApprovalError(400, `That account holds ${account.currency}, but the payment is in ${row.currency}`)
    await db.update(paymentRequests).set({ accountId, updatedAt: new Date() }).where(eq(paymentRequests.id, row.id))
    await recordAudit(req, { workspaceId, action: 'payment.account_chosen', entityType: 'payment_request', entityId: row.id, actorRole: actor.role, after: { accountId }, correlationId: row.approvalRequestId })
    let paid = false
    if (row.status === 'approved' && row.approvalRequestId) paid = Boolean(await runExecution(row.approvalRequestId, actor).catch(() => null))
    return res.json({ accountId, paid })
  } catch (error) { return fail(res, error, 'Could not set the account') }
})

paymentRoutes.get('/requests/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [row] = await db.select().from(paymentRequests).where(and(eq(paymentRequests.id, idParam(req.params.id)), eq(paymentRequests.workspaceId, workspaceId))).limit(1)
    const approval = row?.approvalRequestId ? await buildApprovalRecord(workspaceId, row.approvalRequestId) : null
    if (!row || !approval || !canReadRecord(approval, ctx.userId, ctx.permissions)) throw new ApprovalError(404, 'Not found')
    return res.json({ payment: row, approval })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

/* ------------------------------------------------------------------ budgets */

paymentRoutes.get('/budgets', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    return res.json({ budgets: await budgetStatus(workspaceId) })
  } catch (error) { return fail(res, error, 'Could not load budgets') }
})

paymentRoutes.post('/budgets', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const row = await createBudget({ workspaceId, userId: ctx.userId, body: req.body ?? {} })
    await recordAudit(req, { workspaceId, action: 'budget.created', entityType: 'budget', entityId: row.id, actorRole: actor.role, after: { name: row.name, currency: row.currency, limit: row.limitAmount, category: row.category, costCentre: row.costCentre, periodStart: row.periodStart, periodEnd: row.periodEnd } })
    return res.status(201).json({ budget: row })
  } catch (error) { return fail(res, error, 'Could not create the budget') }
})

paymentRoutes.post('/budgets/:id/close', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const [row] = await db.update(budgets).set({ status: 'closed', updatedAt: new Date() }).where(and(eq(budgets.id, idParam(req.params.id)), eq(budgets.workspaceId, workspaceId), eq(budgets.status, 'active'))).returning()
    if (!row) throw new ApprovalError(404, 'Active budget not found')
    await recordAudit(req, { workspaceId, action: 'budget.closed', entityType: 'budget', entityId: row.id, actorRole: actor.role })
    return res.json({ budget: row })
  } catch (error) { return fail(res, error, 'Could not close the budget') }
})

// Changing a limit is an approval, like any other decision about company money.
paymentRoutes.post('/budgets/:id/change', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    if (!ctx.permissions.includes('finance.manage')) throw new ApprovalError(403, 'Permission denied: finance.manage')
    return res.status(201).json(await proposeBudgetChange({ workspaceId, actor, budgetId: idParam(req.params.id), newLimit: req.body?.newLimit, reason: req.body?.reason }))
  } catch (error) { return fail(res, error, 'Could not submit the budget change') }
})

paymentRoutes.get('/budgets/:id/changes', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    return res.json({ changes: await db.select().from(budgetChanges).where(and(eq(budgetChanges.budgetId, idParam(req.params.id)), eq(budgetChanges.workspaceId, workspaceId))).orderBy(desc(budgetChanges.createdAt)) })
  } catch (error) { return fail(res, error, 'Could not load changes') }
})

// Totals per currency. Never added across currencies.
paymentRoutes.get('/summary', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const rows = await db.select({ currency: paymentRequests.currency, status: paymentRequests.status, total: sql<string>`sum(${paymentRequests.amount})`, count: sql<number>`count(*)::int` }).from(paymentRequests).where(eq(paymentRequests.workspaceId, workspaceId)).groupBy(paymentRequests.currency, paymentRequests.status)
    const currencies = Array.from(new Set(rows.map((r: { currency: string }) => r.currency))).sort() as string[]
    const pick = (currency: string, status: string) => rows.find((r: { currency: string; status: string }) => r.currency === currency && r.status === status)
    return res.json({ byCurrency: currencies.map((currency) => ({ currency, paid: pick(currency, 'paid')?.total ?? '0.00', paidCount: pick(currency, 'paid')?.count ?? 0, approvedUnpaid: pick(currency, 'approved')?.total ?? '0.00', pending: pick(currency, 'pending')?.total ?? '0.00' })) })
  } catch (error) { return fail(res, error, 'Could not load the summary') }
})
