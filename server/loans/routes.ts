import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { companyLoanApplications, companyLoanInstallments, companyLoanRestructures, companyLoans, financeAccounts } from '../db/app-schema'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { createSchedule, proposeRestructure } from './service'

/** Loan schedules, restructuring and disbursement account selection. Mounted at /api/loans. */
export const loanRoutes = Router()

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
const financeReader = (ctx: AuthorizationContext) => ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage')
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function loadLoan(workspaceId: string, loanId: string, ctx: AuthorizationContext) {
  const [loan] = await db.select().from(companyLoans).where(and(eq(companyLoans.id, loanId), eq(companyLoans.workspaceId, workspaceId))).limit(1)
  // The borrower sees their own loan; finance sees every loan; nobody else sees it exists.
  if (!loan || (loan.borrowerUserId !== ctx.userId && !financeReader(ctx))) throw new ApprovalError(404, 'Loan not found')
  return loan
}

function withOverdue(rows: Array<typeof companyLoanInstallments.$inferSelect>, today: string) {
  return rows.map((r) => ({ ...r, overdue: ['scheduled', 'partial'].includes(r.status) && r.dueDate < today, outstanding: (Number(r.totalDue) - Number(r.paidAmount)).toFixed(2) }))
}

// The signed-in person's own loans, each with its next installments.
loanRoutes.get('/mine', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const loans = await db.select().from(companyLoans).where(and(eq(companyLoans.workspaceId, workspaceId), eq(companyLoans.borrowerUserId, ctx.userId))).orderBy(desc(companyLoans.createdAt))
    const today = new Date().toISOString().slice(0, 10)
    const out = []
    for (const loan of loans) {
      const installments = await db.select().from(companyLoanInstallments).where(and(eq(companyLoanInstallments.loanId, loan.id), eq(companyLoanInstallments.status, 'scheduled'))).orderBy(asc(companyLoanInstallments.dueDate)).limit(3)
      out.push({ loan, upcoming: withOverdue(installments, today) })
    }
    return res.json({ loans: out })
  } catch (error) { return fail(res, error, 'Could not load your loans') }
})

loanRoutes.get('/:loanId/schedule', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const loan = await loadLoan(workspaceId, idParam(req.params.loanId), ctx)
    const rows = await db.select().from(companyLoanInstallments).where(eq(companyLoanInstallments.loanId, loan.id)).orderBy(asc(companyLoanInstallments.scheduleVersion), asc(companyLoanInstallments.sequence))
    const restructures = await db.select().from(companyLoanRestructures).where(eq(companyLoanRestructures.loanId, loan.id)).orderBy(desc(companyLoanRestructures.createdAt))
    return res.json({ loan: { id: loan.id, loanNumber: loan.loanNumber, currentBalance: loan.currentBalance, status: loan.status, nextPaymentDue: loan.nextPaymentDue, maturityDate: loan.maturityDate }, installments: withOverdue(rows, new Date().toISOString().slice(0, 10)), restructures })
  } catch (error) { return fail(res, error, 'Could not load the schedule') }
})

// A borrower can ask for a longer or shorter term; finance can ask on their behalf. It is decided under the loan approval policy and
// the borrower can never approve their own. Nothing changes until it is approved.
loanRoutes.post('/:loanId/restructure', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    const result = await proposeRestructure({ workspaceId, actor, loanId: idParam(req.params.loanId), newTermMonths: req.body?.newTermMonths, reason: req.body?.reason, canActForOthers: ctx.permissions.includes('finance.manage') })
    return res.status(201).json(result)
  } catch (error) { return fail(res, error, 'Could not submit the restructure') }
})

loanRoutes.post('/restructures/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const [row] = await db.select().from(companyLoanRestructures).where(and(eq(companyLoanRestructures.id, idParam(req.params.id)), eq(companyLoanRestructures.workspaceId, workspaceId))).limit(1)
    if (!row || !row.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (row.status !== 'pending') throw new ApprovalError(409, `A restructure that is ${row.status} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: row.approvalRequestId, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel') }
})

// Finance chooses the account an approved loan is paid from; an approved application that was waiting for it is disbursed right away.
loanRoutes.put('/applications/:id/account', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const [application] = await db.select().from(companyLoanApplications).where(and(eq(companyLoanApplications.id, idParam(req.params.id)), eq(companyLoanApplications.workspaceId, workspaceId))).limit(1)
    if (!application) throw new ApprovalError(404, 'Not found')
    const approvalRequestId = (application.metadata as { approvalRequestId?: string } | null)?.approvalRequestId
    if (!approvalRequestId) throw new ApprovalError(409, 'This application is not decided through the approval engine')
    if (application.status !== 'pending') throw new ApprovalError(409, `This application is ${application.status}`)
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
    if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
    if (account.currency !== application.currency) throw new ApprovalError(400, `This loan is in ${application.currency}; that account holds ${account.currency}`)
    await db.update(companyLoanApplications).set({ metadata: { ...(application.metadata as object), disbursementAccountId: accountId }, updatedAt: new Date() }).where(eq(companyLoanApplications.id, application.id))
    await recordAudit(req, { workspaceId, action: 'loan.disbursement_account_chosen', entityType: 'loan_application', entityId: application.id, actorRole: actor.role, after: { accountId }, correlationId: approvalRequestId })
    const ran = await runExecution(approvalRequestId, actor).catch(() => null)
    return res.json({ accountId, disbursed: Boolean(ran && ran.executionState === 'completed') })
  } catch (error) { return fail(res, error, 'Could not set the account') }
})

// Loans that existed before schedules did: finance can generate one from the current balance.
loanRoutes.post('/:loanId/schedule/generate', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const loan = await loadLoan(workspaceId, idParam(req.params.loanId), ctx)
    if (loan.status !== 'active') throw new ApprovalError(409, 'Only an active loan can be given a schedule')
    const term = Number(req.body?.termMonths)
    const result = await db.transaction(async (tx: any) => {
      const [locked] = await tx.select().from(companyLoans).where(eq(companyLoans.id, loan.id)).for('update').limit(1)
      const existing = await tx.select({ id: companyLoanInstallments.id }).from(companyLoanInstallments).where(eq(companyLoanInstallments.loanId, loan.id)).limit(1)
      if (existing.length) throw new ApprovalError(409, 'This loan already has a schedule. Use a restructure to change it.')
      return createSchedule(tx, locked, locked.currentBalance, term, new Date().toISOString().slice(0, 10), 1)
    })
    await recordAudit(req, { workspaceId, action: 'loan.schedule_generated', entityType: 'company_loan', entityId: loan.id, actorRole: actor.role, after: { termMonths: term, installments: result.length } })
    return res.status(201).json({ installments: result.length, firstDue: result[0].dueDate, lastDue: result[result.length - 1].dueDate })
  } catch (error) { return fail(res, error, 'Could not generate the schedule') }
})
