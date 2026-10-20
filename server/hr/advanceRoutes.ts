import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { employees, financeAccounts, hrAdvances, hrPayrollDeductions, hrPayrollRuns } from '../db/app-schema'
import { ApprovalError, cancelRequest } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { createAdvance, disburseAdvance, MAX_INSTALLMENTS, ownEmployee } from './advances'

/** Salary advances: request, follow, cancel, and (finance) disburse. Mounted at /api/workspace/hr/advances. */
export const advanceRoutes = Router()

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
// People who may see everyone's advances: payroll and finance staff, and governance managers.
const seesAll = (ctx: AuthorizationContext) => ['hr.payroll.view', 'hr.payroll.manage', 'finance.view', 'finance.manage', 'governance.manage'].some((p) => ctx.permissions.includes(p))
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

advanceRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const canDisburse = ctx.permissions.includes('finance.manage')
    const accounts = canDisburse
      ? await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance }).from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
      : []
    const own = await ownEmployee(workspaceId, ctx.userId).then(() => true, () => false)
    return res.json({ userId: ctx.userId, canRequest: own && ctx.permissions.includes('approvals.request'), canSeeAll: seesAll(ctx), canDisburse, maxInstallments: MAX_INSTALLMENTS, accounts })
  } catch (error) { return fail(res, error, 'Could not load advance settings') }
})

advanceRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: payroll or finance access')
    const rows = await db.select({ advance: hrAdvances, employeeName: employees.name }).from(hrAdvances)
      .innerJoin(employees, and(eq(employees.id, hrAdvances.employeeId), eq(employees.workspaceId, hrAdvances.workspaceId)))
      .where(all ? eq(hrAdvances.workspaceId, workspaceId) : and(eq(hrAdvances.workspaceId, workspaceId), eq(hrAdvances.requestedByUserId, ctx.userId)))
      .orderBy(desc(hrAdvances.createdAt)).limit(200)
    return res.json({ advances: rows.map((r: { advance: typeof hrAdvances.$inferSelect; employeeName: string }) => ({
      id: r.advance.id, employeeName: r.employeeName, requestedByUserId: r.advance.requestedByUserId, amount: r.advance.amount, currency: r.advance.currency, installments: r.advance.installments,
      installmentAmount: r.advance.installmentAmount, reason: r.advance.reason, status: r.advance.status, repaidAmount: r.advance.repaidAmount,
      outstanding: ((Math.round(Number(r.advance.amount) * 100) - Math.round(Number(r.advance.repaidAmount) * 100) - Math.round(Number(r.advance.writtenOffAmount) * 100)) / 100).toFixed(2), disbursedAt: r.advance.disbursedAt, approvalRequestId: r.advance.approvalRequestId, createdAt: r.advance.createdAt,
    })) })
  } catch (error) { return fail(res, error, 'Could not load advances') }
})

advanceRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    return res.status(201).json(await createAdvance({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the advance request') }
})

advanceRoutes.post('/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const [advance] = await db.select().from(hrAdvances).where(and(eq(hrAdvances.id, idParam(req.params.id)), eq(hrAdvances.workspaceId, workspaceId))).limit(1)
    if (!advance || !advance.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (advance.status !== 'pending_approval') throw new ApprovalError(409, `An advance that is ${advance.status.replace('_', ' ')} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: advance.approvalRequestId, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the advance') }
})

// Finance records the money out of a chosen account, once. Approved advances wait here until someone with finance rights does it.
advanceRoutes.post('/:id/disburse', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    const advance = await disburseAdvance({ workspaceId, advanceId: idParam(req.params.id), accountId, actorUserId: ctx.userId })
    return res.json({ disbursed: true, status: advance.status })
  } catch (error) { return fail(res, error, 'Could not record the disbursement') }
})

// Every payroll run that took (or planned to take) a repayment, so the person and finance can see exactly how the balance moved.
advanceRoutes.get('/:id/repayments', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [advance] = await db.select().from(hrAdvances).where(and(eq(hrAdvances.id, idParam(req.params.id)), eq(hrAdvances.workspaceId, workspaceId))).limit(1)
    if (!advance || !(advance.requestedByUserId === ctx.userId || seesAll(ctx))) throw new ApprovalError(404, 'Not found')
    const rows = await db.select({ amount: hrPayrollDeductions.amount, period: hrPayrollRuns.periodMonth, runStatus: hrPayrollRuns.status, paidAt: hrPayrollRuns.paidAt }).from(hrPayrollDeductions)
      .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayrollDeductions.payrollRunId))
      .where(and(eq(hrPayrollDeductions.advanceId, advance.id), inArray(hrPayrollRuns.status, ['draft', 'approved', 'paid']))).orderBy(hrPayrollRuns.periodMonth)
    return res.json({ repayments: rows.map((r: { amount: string; period: string; runStatus: string; paidAt: Date | null }) => ({ amount: r.amount, period: String(r.period).slice(0, 7), state: r.runStatus === 'paid' ? 'repaid' : 'scheduled', paidAt: r.paidAt })) })
  } catch (error) { return fail(res, error, 'Could not load repayments') }
})

advanceRoutes.get('/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const [advance] = await db.select().from(hrAdvances).where(and(eq(hrAdvances.id, idParam(req.params.id)), eq(hrAdvances.workspaceId, workspaceId))).limit(1)
    const approval = advance?.approvalRequestId ? await buildApprovalRecord(workspaceId, advance.approvalRequestId) : null
    if (!advance || !approval || !(advance.requestedByUserId === ctx.userId || seesAll(ctx) || canReadRecord(approval, ctx.userId, ctx.permissions))) throw new ApprovalError(404, 'Not found')
    return res.json({ advance: { id: advance.id, amount: advance.amount, currency: advance.currency, installments: advance.installments, status: advance.status, reason: advance.reason }, approval })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

