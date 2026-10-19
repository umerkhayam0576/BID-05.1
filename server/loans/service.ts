import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { BlockedError } from '../jobs/queue'
import { approvalDecisions, approvalRequests, companyLoanApplications, companyLoanInstallments, companyLoanRestructures, companyLoans } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { occurrenceDate } from '../charity/service'

/**
 * Loans on the approval engine: installment schedules, repayment allocation, restructuring.
 *
 * Opt-in per company: once a company has an active approval policy of type "loan", new loan applications must be approved through the
 * engine (separation of duties, quorum, delegation, deadlines, audit). A company with no such policy keeps the older single-decision
 * flow in the finance screens; nothing is changed for it silently.
 */

export interface LoanDeps {
  createLoan: (tx: any, workspaceId: string, application: any, userId: string, accountId: string) => Promise<{ loan: any; liability: any; transaction: any }>
  evaluate: (workspaceId: string, applicantUserId: string, amount: number) => Promise<{ eligible: boolean; reasons: string[]; maximumEligibleAmount?: unknown; activeLoanCount?: unknown; policy: { allowAdminOverride: boolean } }>
}
let deps: LoanDeps | null = null
export const registerLoanDeps = (value: LoanDeps) => { deps = value }

const cents = (v: string | number) => BigInt(Math.round(Number(v) * 100))
const fromCents = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`
const todayText = (now = new Date()) => now.toISOString().slice(0, 10)

/* ------------------------------------------------------------------------------- schedule */

export interface ScheduleRow { sequence: number; dueDate: string; principalDue: string; interestDue: string; totalDue: string }

/**
 * Equal principal parts in whole cents (the last one absorbs the remainder, so the parts add up exactly), plus interest on the declining
 * balance when a rate is given. Due dates are counted from the start date, one month apart.
 */
export function buildSchedule(principal: string, annualRatePercent: number, termMonths: number, start: string): ScheduleRow[] {
  if (!Number.isInteger(termMonths) || termMonths < 1 || termMonths > 120) throw new ApprovalError(400, 'The term must be a whole number of months from 1 to 120')
  const total = cents(principal)
  if (total <= 0n) throw new ApprovalError(400, 'There is no balance to schedule')
  const part = total / BigInt(termMonths)
  let remaining = total
  const rows: ScheduleRow[] = []
  for (let i = 1; i <= termMonths; i++) {
    const principalDue = i === termMonths ? remaining : part
    const interest = annualRatePercent > 0 ? BigInt(Math.round(Number(remaining) * annualRatePercent / 1200)) : 0n
    rows.push({ sequence: i, dueDate: occurrenceDate(start, 'monthly', i), principalDue: fromCents(principalDue), interestDue: fromCents(interest), totalDue: fromCents(principalDue + interest) })
    remaining -= principalDue
  }
  return rows
}

export async function createSchedule(tx: any, loan: { id: string; workspaceId: string; interestRate: string }, principal: string, termMonths: number, start: string, version: number) {
  const rows = buildSchedule(principal, Number(loan.interestRate), termMonths, start)
  await tx.insert(companyLoanInstallments).values(rows.map((r) => ({ workspaceId: loan.workspaceId, loanId: loan.id, scheduleVersion: version, ...r })))
  const last = rows[rows.length - 1]
  await tx.update(companyLoans).set({ maturityDate: last.dueDate, nextPaymentDue: rows[0].dueDate, monthlyPayment: rows[0].totalDue, updatedAt: new Date() }).where(eq(companyLoans.id, loan.id))
  return rows
}

/** Applies a repayment to the oldest unpaid installments first. A payment larger than the next installment pays ahead. */
export async function allocateRepayment(tx: any, workspaceId: string, loanId: string, amount: string): Promise<void> {
  const open = await tx.select().from(companyLoanInstallments)
    .where(and(eq(companyLoanInstallments.workspaceId, workspaceId), eq(companyLoanInstallments.loanId, loanId), inArray(companyLoanInstallments.status, ['scheduled', 'partial'])))
    .orderBy(asc(companyLoanInstallments.dueDate), asc(companyLoanInstallments.sequence)).for('update') as Array<typeof companyLoanInstallments.$inferSelect>
  let left = cents(amount)
  for (const inst of open) {
    if (left <= 0n) break
    const owed = cents(inst.totalDue) - cents(inst.paidAmount)
    const pay = left < owed ? left : owed
    const paid = cents(inst.paidAmount) + pay
    left -= pay
    const done = paid >= cents(inst.totalDue)
    await tx.update(companyLoanInstallments).set({ paidAmount: fromCents(paid), status: done ? 'paid' : 'partial', paidAt: done ? new Date() : null }).where(eq(companyLoanInstallments.id, inst.id))
  }
  const [next] = await tx.select({ dueDate: companyLoanInstallments.dueDate }).from(companyLoanInstallments)
    .where(and(eq(companyLoanInstallments.loanId, loanId), inArray(companyLoanInstallments.status, ['scheduled', 'partial']))).orderBy(asc(companyLoanInstallments.dueDate)).limit(1)
  await tx.update(companyLoans).set({ nextPaymentDue: next?.dueDate ?? null }).where(eq(companyLoans.id, loanId))
}

/* ------------------------------------------------------------------------------- approvals */

export async function submitLoanApproval(input: { workspaceId: string; applicationId: string; applicantUserId: string; amount: string; currency: string; purpose: string; reasons: string[]; eligible: boolean; actor: Actor }) {
  const justification = `${input.purpose}${input.eligible ? '' : `\n\nThe applicant does not meet the loan policy: ${input.reasons.join('; ')}. Approving this request is a deliberate exception.`}`
  const { request } = await submitRequest({
    workspaceId: input.workspaceId, requestType: 'loan', title: 'Company loan application', requesterUserId: input.applicantUserId, beneficiaryUserId: input.applicantUserId,
    amount: Number(input.amount), currency: input.currency, justification, linkedEntityType: 'loan_application', linkedEntityId: input.applicationId, idempotencyKey: `loan-application:${input.applicationId}`,
  }, input.actor)
  return request
}

export async function proposeRestructure(input: { workspaceId: string; actor: Actor & { userId: string }; loanId: string; newTermMonths: unknown; reason: unknown; canActForOthers: boolean }) {
  const { workspaceId, actor } = input
  const [loan] = await db.select().from(companyLoans).where(and(eq(companyLoans.id, input.loanId), eq(companyLoans.workspaceId, workspaceId))).limit(1)
  if (!loan || (loan.borrowerUserId !== actor.userId && !input.canActForOthers)) throw new ApprovalError(404, 'Loan not found')
  if (loan.status !== 'active') throw new ApprovalError(409, 'Only an active loan can be restructured')
  const term = Number(input.newTermMonths)
  if (!Number.isInteger(term) || term < 1 || term > 120) throw new ApprovalError(400, 'newTermMonths must be a whole number from 1 to 120')
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 2000) : ''
  if (!reason) throw new ApprovalError(400, 'Say why the loan needs to be restructured')
  if (cents(loan.currentBalance) <= 0n) throw new ApprovalError(409, 'There is no balance left to restructure')
  const [open] = await db.select({ id: companyLoanRestructures.id }).from(companyLoanRestructures).where(and(eq(companyLoanRestructures.loanId, loan.id), eq(companyLoanRestructures.status, 'pending'))).limit(1)
  if (open) throw new ApprovalError(409, 'A restructure of this loan is already waiting for approval')
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'loan', title: `Restructure loan ${loan.loanNumber} over ${term} months`, requesterUserId: actor.userId, beneficiaryUserId: loan.borrowerUserId,
    amount: Number(loan.currentBalance), currency: loan.currency, justification: reason, linkedEntityType: 'loan_restructure', linkedEntityId: id, idempotencyKey: `loan-restructure:${id}`,
  }, actor)
  try {
    const [row] = await db.insert(companyLoanRestructures).values({ id, workspaceId, loanId: loan.id, requestedByUserId: actor.userId, newTermMonths: term, effectiveDate: todayText(), reason, status: 'pending', approvalRequestId: approval.id, balanceAtRequest: loan.currentBalance }).returning()
    return { restructure: row, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The restructure could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

const NEEDS_PERSON = [/disbursementAccountId is required/i, /Insufficient company account balance/i, /Disbursement company finance account not found/i]

async function lastApprover(approvalRequestId: string): Promise<string | null> {
  const [row] = await db.select({ actor: approvalDecisions.actorUserId }).from(approvalDecisions).where(and(eq(approvalDecisions.requestId, approvalRequestId), eq(approvalDecisions.decision, 'approve'))).orderBy(desc(approvalDecisions.createdAt)).limit(1)
  return row?.actor ?? null
}

async function executeApplication(request: typeof approvalRequests.$inferSelect) {
  if (!deps) throw new Error('The loan module is not ready')
  const [application] = await db.select().from(companyLoanApplications).where(and(eq(companyLoanApplications.id, request.linkedEntityId!), eq(companyLoanApplications.workspaceId, request.workspaceId))).limit(1)
  if (!application) throw new Error('The loan application no longer exists')
  if (application.status === 'approved') return { note: 'The loan was already created.' }
  if (application.status !== 'pending') throw new Error(`The application is ${application.status}, so no loan can be created`)
  const accountId = String((application.metadata as { disbursementAccountId?: string } | null)?.disbursementAccountId ?? '').trim()
  if (!accountId) throw new BlockedError('Finance must choose the account the loan is paid from before it can be disbursed')
  const eligibility = await deps.evaluate(request.workspaceId, application.applicantUserId, Number(application.requestedAmount))
  if (!eligibility.eligible && !eligibility.policy.allowAdminOverride) throw new Error(`The applicant is no longer eligible and the loan policy allows no exceptions: ${eligibility.reasons.join('; ')}`)
  const approver = (await lastApprover(request.id)) ?? application.applicantUserId
  let result: { loan: any }
  try {
    result = await db.transaction(async (tx: any) => {
      const [claimed] = await tx.select({ status: companyLoanApplications.status }).from(companyLoanApplications).where(eq(companyLoanApplications.id, application.id)).for('update').limit(1)
      if (!claimed || claimed.status !== 'pending') throw new Error('The application is no longer pending')
      const created = await deps!.createLoan(tx, request.workspaceId, application, approver, accountId)
      await tx.update(companyLoanApplications).set({
        status: 'approved', eligibilityStatus: eligibility.eligible ? 'eligible' : 'ineligible', decidedByUserId: approver, decidedAt: new Date(), companyLoanId: created.loan.id,
        eligibilitySnapshot: { ...((application.eligibilitySnapshot || {}) as Record<string, unknown>), finalCheckAt: new Date().toISOString(), finalReasons: eligibility.reasons, overrideEligibility: !eligibility.eligible, overrideReason: eligibility.eligible ? null : 'Approved through the approval policy despite not meeting the loan policy', approvalRequestId: request.id },
        updatedAt: new Date(),
      }).where(eq(companyLoanApplications.id, application.id))
      return created
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (NEEDS_PERSON.some((re) => re.test(message))) throw new BlockedError(message)
    throw error
  }
  await recordSystemAudit({ workspaceId: request.workspaceId, action: 'loan.disbursed_after_approval', entityType: 'loan_application', entityId: application.id, after: { loanId: result.loan.id, amount: result.loan.principalAmount, termMonths: application.requestedTermMonths, accountId, overrode: !eligibility.eligible }, reason: 'Approved under the company approval policy', correlationId: request.id })
  await notifyUsers(request.workspaceId, [application.applicantUserId], { type: 'loan', title: 'Your loan was approved and disbursed', body: `Loan ${result.loan.loanNumber}. Your repayment schedule is available.`, entityType: 'company_loan', entityId: result.loan.id })
  return { note: `Loan ${result.loan.loanNumber} created and disbursed.` }
}

async function executeRestructure(request: typeof approvalRequests.$inferSelect) {
  const id = request.linkedEntityId!
  const applied = await db.transaction(async (tx: any) => {
    const [r] = await tx.select().from(companyLoanRestructures).where(and(eq(companyLoanRestructures.id, id), eq(companyLoanRestructures.workspaceId, request.workspaceId))).for('update').limit(1)
    if (!r) throw new Error('The restructure no longer exists')
    if (r.status === 'applied') return null
    if (r.status !== 'pending') throw new Error(`The restructure is ${r.status}`)
    const [loan] = await tx.select().from(companyLoans).where(eq(companyLoans.id, r.loanId)).for('update').limit(1)
    if (!loan || loan.status !== 'active') throw new Error('The loan is no longer active')
    if (cents(loan.currentBalance) <= 0n) throw new Error('There is no balance left to restructure')
    const latest = await tx.select({ version: companyLoanInstallments.scheduleVersion }).from(companyLoanInstallments).where(eq(companyLoanInstallments.loanId, loan.id)).orderBy(desc(companyLoanInstallments.scheduleVersion)).limit(1)
    const version: number = latest[0]?.version ?? 0
    await tx.update(companyLoanInstallments).set({ status: 'superseded' }).where(and(eq(companyLoanInstallments.loanId, loan.id), inArray(companyLoanInstallments.status, ['scheduled', 'partial'])))
    const rows = await createSchedule(tx, loan, loan.currentBalance, r.newTermMonths, todayText(), version + 1)
    await tx.update(companyLoanRestructures).set({ status: 'applied', appliedAt: new Date(), updatedAt: new Date() }).where(eq(companyLoanRestructures.id, r.id))
    return { r, loan, rows, version: version + 1 }
  })
  if (!applied) return { note: 'Already applied.' }
  await recordSystemAudit({ workspaceId: request.workspaceId, action: 'loan.restructured', entityType: 'company_loan', entityId: applied.loan.id, before: { termEndsOn: applied.loan.maturityDate, monthlyPayment: applied.loan.monthlyPayment }, after: { newTermMonths: applied.r.newTermMonths, balance: applied.loan.currentBalance, firstDue: applied.rows[0].dueDate, lastDue: applied.rows[applied.rows.length - 1].dueDate, scheduleVersion: applied.version }, reason: applied.r.reason, correlationId: request.id })
  await notifyUsers(request.workspaceId, [applied.loan.borrowerUserId], { type: 'loan', title: 'Your loan repayment schedule was changed', body: `${applied.loan.loanNumber}: ${applied.r.newTermMonths} monthly installments from ${applied.rows[0].dueDate}.`, entityType: 'company_loan', entityId: applied.loan.id })
  return { note: 'The new schedule is in effect. Earlier unpaid installments were superseded, not deleted.' }
}

registerExecutor('loan', async (request) => {
  if (request.linkedEntityType === 'loan_application' && request.linkedEntityId) return executeApplication(request)
  if (request.linkedEntityType === 'loan_restructure' && request.linkedEntityId) return executeRestructure(request)
  return { note: 'Nothing to carry out.' }
})

registerFinalizer('loan', async (request, outcome) => {
  if (!request.linkedEntityId) return
  if (request.linkedEntityType === 'loan_application') {
    const status = outcome === 'needs_revision' ? 'needs_information' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
    await db.update(companyLoanApplications).set({ status, decidedAt: new Date(), decisionNotes: `Decided through the approval policy: ${outcome.replace('_', ' ')}`, updatedAt: new Date() }).where(and(eq(companyLoanApplications.id, request.linkedEntityId), eq(companyLoanApplications.workspaceId, request.workspaceId), eq(companyLoanApplications.status, 'pending')))
  } else if (request.linkedEntityType === 'loan_restructure') {
    const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
    await db.update(companyLoanRestructures).set({ status, updatedAt: new Date() }).where(and(eq(companyLoanRestructures.id, request.linkedEntityId), eq(companyLoanRestructures.workspaceId, request.workspaceId), eq(companyLoanRestructures.status, 'pending')))
  }
})

