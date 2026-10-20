import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { financeAccounts, financeExpenses, approvalRequests } from '../db/app-schema'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { CLAIM_LINKED_TYPE, createExpenseClaim, reimburseClaim } from './service'

/** Employee expense claims: submit, follow, cancel, and (finance) record the reimbursement. Mounted at /api/expenses. */
export const expenseRoutes = Router()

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
const seesAll = (ctx: AuthorizationContext) => ['finance.view', 'finance.manage', 'expenses.manage', 'governance.manage'].some((p) => ctx.permissions.includes(p))
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

/** The approval request behind a claim; its existence is what makes a row an employee claim rather than a finance-entered expense. */
async function approvalFor(workspaceId: string, claimId: string) {
  const [approval] = await db.select().from(approvalRequests)
    .where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.requestType, 'expense'), eq(approvalRequests.linkedEntityType, CLAIM_LINKED_TYPE), eq(approvalRequests.linkedEntityId, claimId))).limit(1)
  return approval ?? null
}

expenseRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const canReimburse = ctx.permissions.includes('finance.manage')
    const accounts = canReimburse
      ? await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance }).from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
      : []
    return res.json({ canSubmit: ctx.permissions.includes('approvals.request'), canSeeAll: seesAll(ctx), canReimburse, accounts })
  } catch (error) { return fail(res, error, 'Could not load expense settings') }
})

expenseRoutes.get('/claims', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const approvals = await db.select().from(approvalRequests)
      .where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.requestType, 'expense'), eq(approvalRequests.linkedEntityType, CLAIM_LINKED_TYPE), ...(all ? [] : [eq(approvalRequests.requesterUserId, ctx.userId)])))
      .orderBy(desc(approvalRequests.submittedAt)).limit(200)
    const ids = approvals.map((a: { linkedEntityId: string | null }) => a.linkedEntityId).filter((id: string | null): id is string => Boolean(id))
    const rows = ids.length ? await db.select().from(financeExpenses).where(and(eq(financeExpenses.workspaceId, workspaceId), inArray(financeExpenses.id, ids))) : []
    const byId = new Map(rows.map((r: { id: string }) => [r.id, r]))
    const claims = approvals.flatMap((a: { id: string; linkedEntityId: string | null }) => {
      const claim = a.linkedEntityId ? byId.get(a.linkedEntityId) : undefined
      return claim ? [{ ...(claim as object), approvalRequestId: a.id }] : []
    })
    return res.json({ claims })
  } catch (error) { return fail(res, error, 'Could not load expense claims') }
})

expenseRoutes.post('/claims', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    return res.status(201).json(await createExpenseClaim({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the expense claim') }
})

expenseRoutes.post('/claims/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const claimId = idParam(req.params.id)
    const [claim] = await db.select().from(financeExpenses).where(and(eq(financeExpenses.id, claimId), eq(financeExpenses.workspaceId, workspaceId))).limit(1)
    const approval = claim ? await approvalFor(workspaceId, claimId) : null
    if (!claim || !approval) throw new ApprovalError(404, 'Not found')
    if (claim.status !== 'pending_approval') throw new ApprovalError(409, `A claim that is ${claim.status.replace('_', ' ')} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the claim') }
})

// Finance records the reimbursement from a chosen account, once. An approved claim that cannot be paid yet (no funds) stays approved.
expenseRoutes.post('/claims/:id/reimburse', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const claimId = idParam(req.params.id)
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    if (!(await approvalFor(workspaceId, claimId))) throw new ApprovalError(404, 'Not found')
    const result = await reimburseClaim({ workspaceId, claimId, accountId, actorUserId: ctx.userId })
    if (!result.reimbursed) return res.status(409).json({ error: result.reason })
    return res.json(result)
  } catch (error) { return fail(res, error, 'Could not record the reimbursement') }
})

// Retry the carry-out step when an approval is decided but the claim still shows pending (for example after a job failure).
expenseRoutes.post('/claims/:id/sync', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'governance.manage')
    const approval = await approvalFor(workspaceId, idParam(req.params.id))
    if (!approval) throw new ApprovalError(404, 'Not found')
    await runExecution(approval.id, actor)
    return res.json({ synced: true })
  } catch (error) { return fail(res, error, 'Could not refresh the claim') }
})

expenseRoutes.get('/claims/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const claimId = idParam(req.params.id)
    const [claim] = await db.select().from(financeExpenses).where(and(eq(financeExpenses.id, claimId), eq(financeExpenses.workspaceId, workspaceId))).limit(1)
    const request = claim ? await approvalFor(workspaceId, claimId) : null
    const approval = request ? await buildApprovalRecord(workspaceId, request.id) : null
    if (!claim || !approval || !(claim.employeeUserId === ctx.userId || seesAll(ctx) || canReadRecord(approval, ctx.userId, ctx.permissions))) throw new ApprovalError(404, 'Not found')
    return res.json({ claim: { id: claim.id, category: claim.category, description: claim.description, amount: claim.amount, currency: claim.currency, expenseDate: claim.expenseDate, status: claim.status }, approval })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})
