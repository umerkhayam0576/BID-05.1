import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { BlockedError } from '../jobs/queue'
import { budgetChanges, budgets, financeAccounts, financeTransactions, paymentRequests } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'

/**
 * Budgets and payment requests.
 *
 *  - A payment request is decided by the approval engine (type "payment"), against the company's policy for its amount AND currency.
 *  - A budget limits spending in one currency over a period, for a category and/or cost centre. Pending, approved and paid requests all
 *    count against it, so simultaneous requests cannot together exceed it. Going over needs a stated reason, shown to the approvers.
 *  - Approval is not payment: finance chooses the paying account; paying records an expense in the double-entry ledger, once.
 *  - Changing a budget's limit is itself an approval ("budget_change").
 */

const todayText = (now = new Date()) => now.toISOString().slice(0, 10)
const isDateText = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
export function money(v: unknown, label: string): string {
  const t = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t) || Number(t) <= 0) throw new ApprovalError(400, `${label} must be an amount above zero with at most two decimals`)
  return fromCents(cents(t))
}
export function currencyOf(v: unknown): string {
  const c = (typeof v === 'string' ? v.trim() : '').toUpperCase()
  if (!/^[A-Z]{3}$/.test(c)) throw new ApprovalError(400, 'A three-letter currency code is required (for example USD or PKR)')
  return c
}

/* ------------------------------------------------------------------------------- budgets */

export async function budgetUsage(exec: any, budgetId: string, excludeRequestId?: string) {
  const rows = await exec.select({ status: paymentRequests.status, id: paymentRequests.id, amount: paymentRequests.amount }).from(paymentRequests).where(and(eq(paymentRequests.budgetId, budgetId), inArray(paymentRequests.status, ['pending', 'approved', 'paid']))) as Array<{ status: string; id: string; amount: string }>
  const sum = (status: string) => rows.filter((r) => r.status === status && r.id !== excludeRequestId).reduce((t, r) => t + cents(r.amount), 0n)
  const paid = sum('paid'); const committed = sum('approved'); const pending = sum('pending')
  return { paid, committed, pending, reserved: paid + committed + pending }
}

export async function createBudget(input: { workspaceId: string; userId: string; body: Record<string, unknown> }) {
  const { workspaceId, body } = input
  const name = text(body.name, 120)
  if (!name) throw new ApprovalError(400, 'A budget needs a name')
  const periodStart = text(body.periodStart, 10); const periodEnd = text(body.periodEnd, 10)
  if (!isDateText(periodStart) || !isDateText(periodEnd) || periodEnd < periodStart) throw new ApprovalError(400, 'periodStart and periodEnd must be dates (YYYY-MM-DD), with the end on or after the start')
  const [row] = await db.insert(budgets).values({
    workspaceId, name, category: text(body.category, 80) || null, costCentre: text(body.costCentre, 80) || null, currency: currencyOf(body.currency), periodStart, periodEnd,
    limitAmount: money(body.limitAmount, 'limitAmount'), createdByUserId: input.userId,
  }).returning()
  return row
}

export async function budgetStatus(workspaceId: string) {
  const rows = await db.select().from(budgets).where(eq(budgets.workspaceId, workspaceId)).orderBy(budgets.currency, budgets.periodStart) as Array<typeof budgets.$inferSelect>
  const out = []
  for (const b of rows) {
    const u = await budgetUsage(db, b.id)
    out.push({ ...b, paid: fromCents(u.paid), committed: fromCents(u.committed), pending: fromCents(u.pending), remaining: fromCents(cents(b.limitAmount) - u.reserved) })
  }
  return out
}

async function pickBudget(workspaceId: string, input: { budgetId?: string | null; category: string | null; costCentre: string | null; currency: string }): Promise<typeof budgets.$inferSelect | null> {
  const today = todayText()
  if (input.budgetId) {
    const [b] = await db.select().from(budgets).where(and(eq(budgets.id, input.budgetId), eq(budgets.workspaceId, workspaceId))).limit(1)
    if (!b || b.status !== 'active') throw new ApprovalError(400, 'That budget was not found or is closed')
    if (b.currency !== input.currency) throw new ApprovalError(400, `That budget is in ${b.currency}; this payment is in ${input.currency}. Budgets never mix currencies.`)
    if (today < b.periodStart || today > b.periodEnd) throw new ApprovalError(400, 'That budget does not cover today')
    return b
  }
  const rows = await db.select().from(budgets).where(and(eq(budgets.workspaceId, workspaceId), eq(budgets.status, 'active'), eq(budgets.currency, input.currency))) as Array<typeof budgets.$inferSelect>
  const fits = rows.filter((b) => today >= b.periodStart && today <= b.periodEnd && (!b.category || b.category === input.category) && (!b.costCentre || b.costCentre === input.costCentre))
  // The most specific budget wins: one that names the category and cost centre beats a general one.
  fits.sort((a, b) => (Number(!!b.category) + Number(!!b.costCentre)) - (Number(!!a.category) + Number(!!a.costCentre)) || a.createdAt.getTime() - b.createdAt.getTime())
  return fits[0] ?? null
}

/* ------------------------------------------------------------------------------- payment requests */

export async function createPaymentRequest(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor, body } = input
  const payeeName = text(body.payeeName, 200)
  const purpose = text(body.purpose, 2000)
  if (!payeeName) throw new ApprovalError(400, 'Name who is being paid')
  if (!purpose) throw new ApprovalError(400, 'Say what the payment is for')
  const amount = money(body.amount, 'amount')
  const currency = currencyOf(body.currency)
  const category = text(body.category, 80) || null
  const costCentre = text(body.costCentre, 80) || null
  const overBudgetReason = text(body.overBudgetReason, 1000) || null
  const budget = await pickBudget(workspaceId, { budgetId: typeof body.budgetId === 'string' && body.budgetId ? body.budgetId : null, category, costCentre, currency })
  const id = randomUUID()

  // Reserve the amount against the budget first, with the budget row locked, so simultaneous requests cannot together exceed it.
  let over = false
  let budgetNote = 'No budget covers this payment.'
  await db.transaction(async (tx: any) => {
    if (budget) {
      const [locked] = await tx.select().from(budgets).where(eq(budgets.id, budget.id)).for('update').limit(1)
      const usage = await budgetUsage(tx, budget.id)
      const remaining = cents(locked.limitAmount) - usage.reserved
      over = cents(amount) > remaining
      if (over && !overBudgetReason) throw new ApprovalError(409, `This would exceed the budget "${budget.name}": ${fromCents(remaining < 0n ? 0n : remaining)} ${budget.currency} remains and ${amount} is requested. Give a reason to request it anyway.`)
      budgetNote = `Budget "${budget.name}" (${budget.currency}): limit ${locked.limitAmount}, reserved ${fromCents(usage.reserved)}, this request ${amount}${over ? `, which EXCEEDS the budget by ${fromCents(cents(amount) - remaining)}. Reason given: ${overBudgetReason}` : `, leaving ${fromCents(remaining - cents(amount))}`}.`
    }
    await tx.insert(paymentRequests).values({ id, workspaceId, requesterUserId: actor.userId, payeeName, payeeDetails: text(body.payeeDetails, 1000) || null, category, costCentre, budgetId: budget?.id ?? null, amount, currency, purpose, overBudget: over, overBudgetReason: over ? overBudgetReason : null, status: 'pending' })
  })
  try {
    const { request: approval } = await submitRequest({
      workspaceId, requestType: 'payment', title: `Pay ${payeeName}`, requesterUserId: actor.userId, amount: Number(amount), currency, category,
      justification: `${purpose}\n\n${budgetNote}`, linkedEntityType: 'payment_request', linkedEntityId: id, idempotencyKey: `payment-request:${id}`,
    }, actor)
    const [row] = await db.update(paymentRequests).set({ approvalRequestId: approval.id }).where(eq(paymentRequests.id, id)).returning()
    return { paymentRequest: row, approvalRequestId: approval.id, budget: budget ? { id: budget.id, name: budget.name } : null, overBudget: over }
  } catch (error) {
    // The approval was refused, so this request never existed as far as anyone is concerned: remove the row we just made (it was never visible
    // outside this call) so the budget is not held by it.
    await db.delete(paymentRequests).where(and(eq(paymentRequests.id, id), eq(paymentRequests.status, 'pending')))
    throw error
  }
}

type PayResult = { posted: true } | { posted: false; reason: string }

export async function payPaymentRequest(requestId: string): Promise<PayResult | null> {
  const outcome = await db.transaction(async (tx: any): Promise<{ r: typeof paymentRequests.$inferSelect; result: PayResult; fresh: boolean } | null> => {
    const [r] = await tx.select().from(paymentRequests).where(eq(paymentRequests.id, requestId)).for('update').limit(1)
    if (!r || !['approved', 'paid'].includes(r.status)) return null
    if (r.status === 'paid') return { r, result: { posted: true }, fresh: false }
    if (!r.accountId) return { r, result: { posted: false, reason: 'No paying account has been chosen yet. Someone with finance rights must choose one.' }, fresh: false }
    const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, r.accountId), eq(financeAccounts.workspaceId, r.workspaceId))).for('update').limit(1)
    if (!account || account.status !== 'active') return { r, result: { posted: false, reason: 'The paying account is missing or not active.' }, fresh: false }
    if (account.currency !== r.currency) return { r, result: { posted: false, reason: `The paying account holds ${account.currency}, but the payment is in ${r.currency}.` }, fresh: false }
    if (cents(account.currentBalance) < cents(r.amount)) return { r, result: { posted: false, reason: `Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${r.amount} is needed.` }, fresh: false }
    const bank = await ensureBankAccount(tx, r.workspaceId, account, r.requesterUserId)
    const expense = await ensureSystemAccount(tx, r.workspaceId, 'operating_expenses', r.currency)
    const { entry } = await postJournal(tx, {
      workspaceId: r.workspaceId, entryDate: todayText(), memo: `Payment to ${r.payeeName}: ${r.purpose}`, currency: r.currency, sourceType: 'payment_request', sourceId: r.id, idempotencyKey: `payment:${r.id}`, createdByUserId: r.requesterUserId,
      lines: [{ accountId: expense, debit: r.amount, dimension: { category: r.category, costCentre: r.costCentre, budgetId: r.budgetId, paymentRequestId: r.id, approvalRequestId: r.approvalRequestId } }, { accountId: bank, credit: r.amount }],
    })
    const [txn] = await tx.insert(financeTransactions).values({
      workspaceId: r.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'payment_request', description: `Payment to ${r.payeeName}`, amount: fromCents(-cents(r.amount)), transactionDate: todayText(),
      reference: `PAY-${r.id.slice(0, 8)}`, createdByUserId: r.requesterUserId, status: 'posted', metadata: { source: 'approval-engine', paymentRequestId: r.id, approvalRequestId: r.approvalRequestId, journalEntryId: entry.id },
    }).returning({ id: financeTransactions.id })
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(r.amount)) }).where(eq(financeAccounts.id, account.id))
    const [paid] = await tx.update(paymentRequests).set({ status: 'paid', paidAt: new Date(), transactionId: txn.id, journalEntryId: entry.id, updatedAt: new Date() }).where(eq(paymentRequests.id, r.id)).returning()
    return { r: paid, result: { posted: true }, fresh: true }
  })
  if (!outcome) return null
  if (outcome.fresh) {
    await recordSystemAudit({ workspaceId: outcome.r.workspaceId, action: 'payment.recorded', entityType: 'payment_request', entityId: outcome.r.id, after: { amount: outcome.r.amount, currency: outcome.r.currency, payee: outcome.r.payeeName, journalEntryId: outcome.r.journalEntryId }, reason: 'Approved payment recorded in the company ledger', correlationId: outcome.r.approvalRequestId })
    await notifyUsers(outcome.r.workspaceId, [outcome.r.requesterUserId], { type: 'payment', title: 'Your payment was recorded as paid', body: outcome.r.payeeName, entityType: 'payment_request', entityId: outcome.r.id })
  }
  return outcome.result
}

/* ------------------------------------------------------------------------------- budget changes */

export async function proposeBudgetChange(input: { workspaceId: string; actor: Actor & { userId: string }; budgetId: string; newLimit: unknown; reason: unknown }) {
  const { workspaceId, actor } = input
  const [budget] = await db.select().from(budgets).where(and(eq(budgets.id, input.budgetId), eq(budgets.workspaceId, workspaceId))).limit(1)
  if (!budget) throw new ApprovalError(404, 'Budget not found')
  if (budget.status !== 'active') throw new ApprovalError(409, 'A closed budget cannot be changed')
  const newLimit = money(input.newLimit, 'newLimit')
  const reason = text(input.reason, 2000)
  if (!reason) throw new ApprovalError(400, 'Say why the budget is changing')
  if (newLimit === budget.limitAmount) throw new ApprovalError(400, 'That is already the limit')
  const usage = await budgetUsage(db, budget.id)
  if (cents(newLimit) < usage.reserved) throw new ApprovalError(409, `The new limit is below what is already committed (${fromCents(usage.reserved)} ${budget.currency}).`)
  const [open] = await db.select({ id: budgetChanges.id }).from(budgetChanges).where(and(eq(budgetChanges.budgetId, budget.id), eq(budgetChanges.status, 'pending'))).limit(1)
  if (open) throw new ApprovalError(409, 'A change to this budget is already waiting for approval')
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'budget_change', title: `Change budget "${budget.name}" from ${budget.limitAmount} to ${newLimit} ${budget.currency}`, requesterUserId: actor.userId,
    amount: Number(newLimit), currency: budget.currency, category: budget.category, justification: reason, linkedEntityType: 'budget_change', linkedEntityId: id, idempotencyKey: `budget-change:${id}`,
  }, actor)
  try {
    const [row] = await db.insert(budgetChanges).values({ id, workspaceId, budgetId: budget.id, requestedByUserId: actor.userId, oldLimit: budget.limitAmount, newLimit, reason, status: 'pending', approvalRequestId: approval.id }).returning()
    return { change: row, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The change could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

async function applyBudgetChange(request: { id: string; workspaceId: string; linkedEntityId: string | null }) {
  const applied = await db.transaction(async (tx: any) => {
    const [c] = await tx.select().from(budgetChanges).where(and(eq(budgetChanges.id, request.linkedEntityId!), eq(budgetChanges.workspaceId, request.workspaceId))).for('update').limit(1)
    if (!c || c.status !== 'pending') return null
    const [b] = await tx.select().from(budgets).where(eq(budgets.id, c.budgetId)).for('update').limit(1)
    const usage = await budgetUsage(tx, b.id)
    if (cents(c.newLimit) < usage.reserved) throw new Error(`The new limit is below what has been committed since the request (${fromCents(usage.reserved)})`)
    await tx.update(budgets).set({ limitAmount: c.newLimit, updatedAt: new Date() }).where(eq(budgets.id, b.id))
    await tx.update(budgetChanges).set({ status: 'applied', appliedAt: new Date(), updatedAt: new Date() }).where(eq(budgetChanges.id, c.id))
    return { c, b }
  })
  if (applied) await recordSystemAudit({ workspaceId: request.workspaceId, action: 'budget.limit_changed', entityType: 'budget', entityId: applied.b.id, before: { limit: applied.c.oldLimit }, after: { limit: applied.c.newLimit, currency: applied.b.currency }, reason: applied.c.reason, correlationId: request.id })
}

/* ------------------------------------------------------------------------------- engine hooks */

registerExecutor('payment', async (request) => {
  if (request.linkedEntityType === 'payment_request' && request.linkedEntityId) {
    await db.update(paymentRequests).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(paymentRequests.id, request.linkedEntityId), eq(paymentRequests.workspaceId, request.workspaceId), eq(paymentRequests.status, 'pending')))
    const result = await payPaymentRequest(request.linkedEntityId)
    if (result && !result.posted) throw new BlockedError(result.reason)
    return { note: 'Recorded in the company ledger.' }
  }
  return { note: 'Nothing to carry out.' }
})

registerExecutor('budget_change', async (request) => {
  if (request.linkedEntityType === 'budget_change' && request.linkedEntityId) { await applyBudgetChange(request); return { note: 'The new limit is in effect.' } }
  return { note: 'Nothing to carry out.' }
})

const mapped = (outcome: 'rejected' | 'needs_revision' | 'cancelled' | 'expired') => (outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected')

registerFinalizer('payment', async (request, outcome) => {
  if (request.linkedEntityType !== 'payment_request' || !request.linkedEntityId) return
  await db.update(paymentRequests).set({ status: mapped(outcome), updatedAt: new Date() }).where(and(eq(paymentRequests.id, request.linkedEntityId), eq(paymentRequests.workspaceId, request.workspaceId), eq(paymentRequests.status, 'pending')))
})

registerFinalizer('budget_change', async (request, outcome) => {
  if (request.linkedEntityType !== 'budget_change' || !request.linkedEntityId) return
  await db.update(budgetChanges).set({ status: mapped(outcome), updatedAt: new Date() }).where(and(eq(budgetChanges.id, request.linkedEntityId), eq(budgetChanges.workspaceId, request.workspaceId), eq(budgetChanges.status, 'pending')))
})

