import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { financeAccounts, financeExpenses, financeTransactions, personalAccounts, personalTransactions } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'

/**
 * Employee expense claims. A claim is a row in app_finance_expenses whose status follows the approval engine (request type "expense"):
 * pending_approval -> approved -> reimbursed, or rejected / needs_revision / cancelled. Approval is not payment: reimbursing records an
 * outflow in the company ledger from an account chosen by someone with finance rights, once per claim. The system never moves real money;
 * "reimbursed" means "recorded in the ledger". Receipts are not uploaded yet.
 */

export const CLAIM_LINKED_TYPE = 'expense_claim'
const todayText = (now = new Date()) => now.toISOString().slice(0, 10)
const isDateText = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function money(v: unknown) {
  const value = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value) || Number(value) <= 0) throw new ApprovalError(400, 'amount must be above zero with at most two decimals')
  return fromCents(cents(value))
}

export async function createExpenseClaim(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor, body } = input
  const category = text(body.category, 80)
  const description = text(body.description, 2000)
  const currency = text(body.currency, 10).toUpperCase()
  const expenseDate = text(body.expenseDate, 10) || todayText()
  if (!category) throw new ApprovalError(400, 'category is required')
  if (!description) throw new ApprovalError(400, 'description is required')
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApprovalError(400, 'A three-letter currency code is required')
  if (!isDateText(expenseDate)) throw new ApprovalError(400, 'expenseDate must be YYYY-MM-DD')
  if (expenseDate > todayText()) throw new ApprovalError(400, 'An expense cannot be dated in the future')
  const amount = money(body.amount)
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'expense', title: `Expense claim: ${description.slice(0, 80)}`, requesterUserId: actor.userId, beneficiaryUserId: actor.userId,
    amount: Number(amount), currency, category, justification: description, linkedEntityType: CLAIM_LINKED_TYPE, linkedEntityId: id, idempotencyKey: `expense-claim:${id}`,
  }, actor)
  try {
    const [claim] = await db.insert(financeExpenses).values({
      id, workspaceId, employeeUserId: actor.userId, category, description, amount, currency, expenseDate, status: 'pending_approval', notes: text(body.notes, 2000) || null,
    }).returning()
    // Finance hears about a new claim straight away (the approvers are told through the approval itself).
    try {
      const { notifyHolders } = await import('../communications/activity')
      await notifyHolders(workspaceId, ['finance.manage'], actor.userId, { type: 'expense', title: 'A new expense claim was submitted', body: `${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency} · ${category}`, entityType: 'expense_claim', entityId: claim.id })
    } catch { /* the claim is already saved */ }
    return { claim, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The claim could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

type ReimburseResult = { reimbursed: true } | { reimbursed: false; reason: string }

/** Records the reimbursement in the ledger, once. Never overdraws the account. */
export async function reimburseClaim(input: { workspaceId: string; claimId: string; accountId: string; actorUserId: string }): Promise<ReimburseResult> {
  const outcome = await db.transaction(async (tx: any): Promise<{ result: ReimburseResult; claim?: typeof financeExpenses.$inferSelect }> => {
    const [claim] = await tx.select().from(financeExpenses).where(and(eq(financeExpenses.id, input.claimId), eq(financeExpenses.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!claim) throw new ApprovalError(404, 'Not found')
    if (claim.status === 'reimbursed') return { result: { reimbursed: true } }
    if (claim.status !== 'approved') throw new ApprovalError(409, `A claim that is ${claim.status.replace('_', ' ')} cannot be reimbursed`)
    const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, input.accountId), eq(financeAccounts.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
    if (account.currency !== claim.currency) throw new ApprovalError(400, `That account holds ${account.currency}, but the claim is in ${claim.currency}`)
    if (cents(account.currentBalance) < cents(claim.amount)) return { result: { reimbursed: false, reason: `Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${claim.amount} is needed.` } }
    const [txn] = await tx.insert(financeTransactions).values({
      workspaceId: claim.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'expense_reimbursement', description: `Reimbursement: ${claim.description.slice(0, 120)}`,
      amount: fromCents(-cents(claim.amount)), transactionDate: todayText(), reference: `EXP-${claim.id.slice(0, 8)}`, createdByUserId: input.actorUserId, status: 'posted',
      metadata: { source: 'expense-claim', expenseId: claim.id, employeeUserId: claim.employeeUserId },
    }).returning({ id: financeTransactions.id })
    // Double entry: the claim is an operating expense, the bank is credited. Done before the balance changes so a first-time ledger opens in step.
    const bank = await ensureBankAccount(tx, claim.workspaceId, account, input.actorUserId)
    const expense = await ensureSystemAccount(tx, claim.workspaceId, 'operating_expenses', claim.currency)
    await postJournal(tx, {
      workspaceId: claim.workspaceId, entryDate: todayText(), memo: `Expense reimbursement: ${claim.description.slice(0, 120)}`, currency: claim.currency, sourceType: 'expense_claim', sourceId: claim.id,
      idempotencyKey: `expense-claim:${claim.id}`, createdByUserId: input.actorUserId,
      lines: [{ accountId: expense, debit: claim.amount, dimension: { category: claim.category, expenseId: claim.id, transactionId: txn.id } }, { accountId: bank, credit: claim.amount }],
    })
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(claim.amount)) }).where(eq(financeAccounts.id, account.id))
    await tx.update(financeExpenses).set({ status: 'reimbursed', updatedAt: new Date() }).where(eq(financeExpenses.id, claim.id))
    // The person was paid back, so it also shows in THEIR personal finance (income on their first active account in that currency). A person with no
    // such account yet simply has no personal record; nothing is invented for them.
    if (claim.employeeUserId && /^[0-9a-f-]{36}$/i.test(claim.employeeUserId)) {
      const [mine] = await tx.select({ id: personalAccounts.id }).from(personalAccounts)
        .where(and(eq(personalAccounts.userId, claim.employeeUserId), eq(personalAccounts.status, 'active'), eq(personalAccounts.currency, claim.currency))).orderBy(personalAccounts.createdAt).limit(1)
      if (mine) {
        await tx.insert(personalTransactions).values({
          userId: claim.employeeUserId, accountId: mine.id, transactionType: 'income', category: 'expense_reimbursement', description: `Company paid back: ${claim.description.slice(0, 120)}`,
          amount: claim.amount, transactionDate: todayText(), notes: 'Reimbursed by the company; recorded automatically.', sourceType: 'expense_claim', sourceId: claim.id,
        }).onConflictDoNothing()
      }
    }
    return { result: { reimbursed: true }, claim }
  })
  if (outcome.claim) {
    const claim = outcome.claim
    await recordSystemAudit({ workspaceId: claim.workspaceId, action: 'expense.reimbursed', entityType: 'expense_claim', entityId: claim.id, after: { amount: claim.amount, currency: claim.currency, accountId: input.accountId, reimbursedBy: input.actorUserId }, reason: 'Approved expense claim recorded in the company ledger', source: 'human' })
    if (claim.employeeUserId) await notifyUsers(claim.workspaceId, [claim.employeeUserId], { type: 'expense', title: 'Your expense claim was reimbursed', body: claim.description.slice(0, 120), entityType: 'expense_claim', entityId: claim.id })
  }
  return outcome.result
}

/* ------------------------------------------------------------------------------- engine hooks */

registerExecutor('expense', async (request) => {
  if (request.linkedEntityType !== CLAIM_LINKED_TYPE || !request.linkedEntityId) return { note: 'No expense claim is attached to this approval, so there is nothing to carry out.' }
  const [claim] = await db.update(financeExpenses).set({ status: 'approved', approvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(financeExpenses.id, request.linkedEntityId), eq(financeExpenses.workspaceId, request.workspaceId), eq(financeExpenses.status, 'pending_approval'))).returning()
  if (claim) {
    await recordSystemAudit({ workspaceId: claim.workspaceId, action: 'expense.approved', entityType: 'expense_claim', entityId: claim.id, after: { amount: claim.amount, currency: claim.currency }, reason: 'Approved', correlationId: request.id })
    if (claim.employeeUserId) await notifyUsers(claim.workspaceId, [claim.employeeUserId], { type: 'expense', title: 'Your expense claim was approved', body: 'Finance will record the reimbursement.', entityType: 'expense_claim', entityId: claim.id })
  }
  return { note: 'Approved. Finance records the reimbursement.' }
}, (request) => request.linkedEntityType === CLAIM_LINKED_TYPE)

registerFinalizer('expense', async (request, outcome) => {
  if (request.linkedEntityType !== CLAIM_LINKED_TYPE || !request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  await db.update(financeExpenses).set({ status, updatedAt: new Date() })
    .where(and(eq(financeExpenses.id, request.linkedEntityId), eq(financeExpenses.workspaceId, request.workspaceId), eq(financeExpenses.status, 'pending_approval')))
})
