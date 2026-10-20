import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { employees, financeAccounts, financeTransactions, hrAdvances, hrPayrollDeductions, hrPayrollRuns } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'

/**
 * Employee advances. An employee asks for money against future pay; the approval engine decides (request type "employee_advance");
 * finance then disburses it from a company account, which records the money out in the ledger (debit Employee advances receivable,
 * credit the bank). It is repaid by payroll: each payroll draft deducts one installment, and the repayment counts only when that run is
 * PAID. One open advance per employee. Approval is not payment, and "disbursed" means recorded in the ledger, not that money moved.
 */

export const ADVANCE_LINKED_TYPE = 'employee_advance'
export const MAX_INSTALLMENTS = 36
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function money(v: unknown) {
  const value = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value) || Number(value) <= 0) throw new ApprovalError(400, 'amount must be above zero with at most two decimals')
  return fromCents(cents(value))
}

/** Equal installments rounded UP to the cent, so the last one is never larger than the others. */
export function installmentFor(amount: string, installments: number): string {
  const total = Number(cents(amount))
  return fromCents(BigInt(Math.ceil(total / installments)))
}

export async function ownEmployee(workspaceId: string, userId: string) {
  const own = await db.select({ id: employees.id, name: employees.name }).from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, userId), eq(employees.status, 'active'))).limit(2)
  if (own.length === 0) throw new ApprovalError(404, 'Active employee record not found for this account')
  if (own.length > 1) throw new ApprovalError(409, 'Multiple active employee records are linked to this account')
  return own[0]
}

export async function createAdvance(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor, body } = input
  const employee = await ownEmployee(workspaceId, actor.userId)
  const amount = money(body.amount)
  const currency = text(body.currency, 10).toUpperCase()
  const installments = Number(body.installments)
  const reason = text(body.reason, 2000)
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApprovalError(400, 'A three-letter currency code is required')
  if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) throw new ApprovalError(400, `installments must be a whole number from 1 to ${MAX_INSTALLMENTS}`)
  if (!reason) throw new ApprovalError(400, 'Say what the advance is for')
  const [open] = await db.select({ id: hrAdvances.id }).from(hrAdvances).where(and(eq(hrAdvances.employeeId, employee.id), inArray(hrAdvances.status, ['pending_approval', 'approved', 'disbursed']))).limit(1)
  if (open) throw new ApprovalError(409, 'You already have an advance that is not fully repaid. Finish or cancel it before asking for another.')
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: ADVANCE_LINKED_TYPE, title: `Salary advance for ${employee.name}`, requesterUserId: actor.userId, beneficiaryUserId: actor.userId,
    amount: Number(amount), currency, category: 'advance', justification: reason, linkedEntityType: ADVANCE_LINKED_TYPE, linkedEntityId: id, idempotencyKey: `advance:${id}`,
  }, actor)
  try {
    const [advance] = await db.insert(hrAdvances).values({ id, workspaceId, employeeId: employee.id, requestedByUserId: actor.userId, amount, currency, installments, installmentAmount: installmentFor(amount, installments), reason, approvalRequestId: approval.id }).returning()
    return { advance, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The advance could not be recorded' }, actor).catch(() => undefined)
    if ((error as { code?: string; cause?: { code?: string } })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505') throw new ApprovalError(409, 'You already have an advance that is not fully repaid.')
    throw error
  }
}

/** Records the money out in the ledger, once. Never overdraws the account. */
export async function disburseAdvance(input: { workspaceId: string; advanceId: string; accountId: string; actorUserId: string }) {
  const outcome = await db.transaction(async (tx: any) => {
    const [advance] = await tx.select().from(hrAdvances).where(and(eq(hrAdvances.id, input.advanceId), eq(hrAdvances.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!advance) throw new ApprovalError(404, 'Not found')
    if (advance.status === 'disbursed' || advance.status === 'repaid') return { advance, again: true }
    if (advance.status !== 'approved') throw new ApprovalError(409, `An advance that is ${advance.status.replace('_', ' ')} cannot be disbursed`)
    const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, input.accountId), eq(financeAccounts.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
    if (account.currency !== advance.currency) throw new ApprovalError(400, `That account holds ${account.currency}, but the advance is in ${advance.currency}`)
    if (cents(account.currentBalance) < cents(advance.amount)) throw new ApprovalError(409, `Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${advance.amount} is needed.`)
    const today = new Date().toISOString().slice(0, 10)
    const [txn] = await tx.insert(financeTransactions).values({
      workspaceId: advance.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'employee_advance', description: `Salary advance (${advance.installments} installments)`,
      amount: fromCents(-cents(advance.amount)), transactionDate: today, reference: `ADV-${advance.id.slice(0, 8)}`, createdByUserId: input.actorUserId, status: 'posted',
      metadata: { source: 'employee-advance', advanceId: advance.id, employeeId: advance.employeeId },
    }).returning({ id: financeTransactions.id })
    const bank = await ensureBankAccount(tx, advance.workspaceId, account, input.actorUserId)
    const receivable = await ensureSystemAccount(tx, advance.workspaceId, 'employee_advances', advance.currency)
    await postJournal(tx, {
      workspaceId: advance.workspaceId, entryDate: today, memo: `Salary advance disbursed`, currency: advance.currency, sourceType: 'employee_advance', sourceId: advance.id,
      idempotencyKey: `advance:${advance.id}`, createdByUserId: input.actorUserId,
      lines: [{ accountId: receivable, debit: advance.amount, dimension: { category: 'employee_advance', advanceId: advance.id, employeeId: advance.employeeId, transactionId: txn.id } }, { accountId: bank, credit: advance.amount }],
    })
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(advance.amount)) }).where(eq(financeAccounts.id, account.id))
    const [updated] = await tx.update(hrAdvances).set({ status: 'disbursed', disbursedAccountId: account.id, disbursedAt: new Date(), updatedAt: new Date() }).where(eq(hrAdvances.id, advance.id)).returning()
    return { advance: updated, again: false }
  })
  if (!outcome.again) {
    await recordSystemAudit({ workspaceId: outcome.advance.workspaceId, action: 'advance.disbursed', entityType: 'employee_advance', entityId: outcome.advance.id, after: { amount: outcome.advance.amount, currency: outcome.advance.currency, accountId: input.accountId, disbursedBy: input.actorUserId }, reason: 'Approved salary advance recorded in the company ledger', source: 'human' })
    await notifyUsers(outcome.advance.workspaceId, [outcome.advance.requestedByUserId], { type: 'advance', title: 'Your salary advance was disbursed', body: `${outcome.advance.amount} ${outcome.advance.currency}, repaid in ${outcome.advance.installments} installments from your pay.`, entityType: 'employee_advance', entityId: outcome.advance.id })
  }
  return outcome.advance
}

/**
 * What can still be deducted from an advance: its amount, less what was repaid, less what is already planned in payroll runs that are
 * still open (draft or approved). A cancelled run releases its deductions; a paid run's deductions are already in repaid_amount.
 */
export async function remainingToSchedule(tx: any, advance: { id: string; amount: string; repaidAmount: string; writtenOffAmount: string }): Promise<bigint> {
  const [planned] = await tx.select({ total: sql<string>`coalesce(sum(${hrPayrollDeductions.amount}), 0)::text` }).from(hrPayrollDeductions)
    .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayrollDeductions.payrollRunId))
    .where(and(eq(hrPayrollDeductions.advanceId, advance.id), inArray(hrPayrollRuns.status, ['draft', 'approved'])))
  return cents(advance.amount) - cents(advance.repaidAmount) - cents(advance.writtenOffAmount) - cents(planned?.total ?? '0')
}

/* ------------------------------------------------------------------------------- engine hooks */

registerExecutor(ADVANCE_LINKED_TYPE, async (request) => {
  if (request.linkedEntityType !== ADVANCE_LINKED_TYPE || !request.linkedEntityId) return { note: 'No advance is attached to this approval, so there is nothing to carry out.' }
  const [advance] = await db.update(hrAdvances).set({ status: 'approved', updatedAt: new Date() })
    .where(and(eq(hrAdvances.id, request.linkedEntityId), eq(hrAdvances.workspaceId, request.workspaceId), eq(hrAdvances.status, 'pending_approval'))).returning()
  if (advance) {
    await recordSystemAudit({ workspaceId: advance.workspaceId, action: 'advance.approved', entityType: 'employee_advance', entityId: advance.id, after: { amount: advance.amount, currency: advance.currency }, reason: 'Approved', correlationId: request.id })
    await notifyUsers(advance.workspaceId, [advance.requestedByUserId], { type: 'advance', title: 'Your salary advance was approved', body: 'Finance will disburse it.', entityType: 'employee_advance', entityId: advance.id })
  }
  return { note: 'Approved. Finance records the disbursement.' }
}, (request) => request.linkedEntityType === ADVANCE_LINKED_TYPE)

registerFinalizer(ADVANCE_LINKED_TYPE, async (request, outcome) => {
  if (request.linkedEntityType !== ADVANCE_LINKED_TYPE || !request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  await db.update(hrAdvances).set({ status, updatedAt: new Date() })
    .where(and(eq(hrAdvances.id, request.linkedEntityId), eq(hrAdvances.workspaceId, request.workspaceId), eq(hrAdvances.status, 'pending_approval')))
})
