import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { BlockedError } from '../jobs/queue'
import { charityMandates, charityPayments, charityRequests, financeAccounts, financeTransactions } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { ensureBankAccount, ensureSystemAccount, postJournal } from '../ledger/service'

/**
 * Charity requests and recurring mandates. Both are decided by the approval engine (request type "charity"). Approval is not payment:
 * paying records an outflow in the company ledger from an account chosen by someone with finance rights, once per request and once per
 * mandate date. The system never moves real money; "paid" means "recorded in the ledger".
 */

export const FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
export type Frequency = typeof FREQUENCIES[number]
const MAX_OCCURRENCES = 240
const CATCH_UP_LIMIT = 12

const todayText = (now = new Date()) => now.toISOString().slice(0, 10)
const isDateText = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v

/** The date of occurrence number n (0 = the start date). Counted from the start date, so month-end clamping never drifts. */
export function occurrenceDate(start: string, frequency: Frequency, n: number): string {
  const base = new Date(`${start}T00:00:00Z`)
  if (frequency === 'weekly') return new Date(base.getTime() + n * 7 * 86_400_000).toISOString().slice(0, 10)
  const months = n * (frequency === 'monthly' ? 1 : frequency === 'quarterly' ? 3 : 12)
  const year = base.getUTCFullYear() + Math.floor((base.getUTCMonth() + months) / 12)
  const month = (base.getUTCMonth() + months) % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(base.getUTCDate(), lastDay))).toISOString().slice(0, 10)
}

const cents = (value: string | number) => BigInt(Math.round(Number(value) * 100))
const fromCents = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`
const money = (v: unknown, label: string) => {
  const text = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text) || Number(text) <= 0) throw new ApprovalError(400, `${label} must be an amount above zero with at most two decimals`)
  return fromCents(cents(text))
}
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

interface Common { recipientName: string; recipientDetails: string | null; category: string | null; purpose: string; amount: string; currency: string }
function common(body: Record<string, unknown>): Common {
  const recipientName = text(body.recipientName, 200)
  const purpose = text(body.purpose, 2000)
  const currency = (typeof body.currency === 'string' ? body.currency.trim() : '').toUpperCase()
  if (!recipientName) throw new ApprovalError(400, 'Name the charity or recipient')
  if (!purpose) throw new ApprovalError(400, 'Say what the donation is for')
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApprovalError(400, 'A three-letter currency code is required')
  return { recipientName, recipientDetails: text(body.recipientDetails, 1000) || null, category: text(body.category, 80) || null, purpose, amount: money(body.amount, 'amount'), currency }
}

/* ------------------------------------------------------------------------------- creating */

export async function createCharityRequest(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor } = input
  const c = common(input.body)
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'charity', title: `Donation to ${c.recipientName}`, requesterUserId: actor.userId, amount: Number(c.amount), currency: c.currency,
    category: c.category ?? 'charity', justification: c.purpose, linkedEntityType: 'charity_request', linkedEntityId: id, idempotencyKey: `charity-request:${id}`,
  }, actor)
  try {
    const [row] = await db.insert(charityRequests).values({ id, workspaceId, requesterUserId: actor.userId, ...c, status: 'pending', approvalRequestId: approval.id }).returning()
    return { charityRequest: row, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The donation could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

export async function createMandate(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown>; canChooseAccount: boolean }) {
  const { workspaceId, actor, body } = input
  const c = common(body)
  const frequency = FREQUENCIES.find((f) => f === body.frequency)
  if (!frequency) throw new ApprovalError(400, `frequency must be one of ${FREQUENCIES.join(', ')}`)
  const startDate = text(body.startDate, 10)
  if (!isDateText(startDate)) throw new ApprovalError(400, 'startDate is required, as YYYY-MM-DD')
  if (startDate < todayText()) throw new ApprovalError(400, 'A mandate cannot start in the past')
  // Always bounded: either a number of payments or an end date.
  let total = body.occurrences === undefined || body.occurrences === null || body.occurrences === '' ? null : Number(body.occurrences)
  if (total !== null && (!Number.isInteger(total) || total < 1 || total > MAX_OCCURRENCES)) throw new ApprovalError(400, `occurrences must be a whole number from 1 to ${MAX_OCCURRENCES}`)
  const endDate = text(body.endDate, 10)
  if (endDate) {
    if (!isDateText(endDate) || endDate < startDate) throw new ApprovalError(400, 'endDate must be a date on or after the start date')
    let n = 0
    while (n < MAX_OCCURRENCES && occurrenceDate(startDate, frequency, n) <= endDate) n++
    total = total === null ? n : Math.min(total, n)
  }
  if (total === null) throw new ApprovalError(400, 'A mandate must be limited: give the number of payments or an end date')
  if (total < 1) throw new ApprovalError(400, 'No payment falls between the start and end dates')

  let accountId: string | null = null
  if (typeof body.accountId === 'string' && body.accountId) {
    if (!input.canChooseAccount) throw new ApprovalError(403, 'Only finance can choose the paying account')
    accountId = await checkAccount(workspaceId, body.accountId, c.currency)
  }
  const id = randomUUID()
  const commitment = fromCents(cents(c.amount) * BigInt(total))
  // The policy is chosen by the total the company is committing, so a long mandate cannot slip under a per-payment limit.
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'charity', title: `Recurring donation to ${c.recipientName}: ${total} ${frequency} payments of ${c.amount} ${c.currency}`, requesterUserId: actor.userId,
    amount: Number(commitment), currency: c.currency, category: c.category ?? 'charity', justification: c.purpose, linkedEntityType: 'charity_mandate', linkedEntityId: id, idempotencyKey: `charity-mandate:${id}`,
  }, actor)
  try {
    const [row] = await db.insert(charityMandates).values({ id, workspaceId, createdByUserId: actor.userId, ...c, frequency, startDate, totalOccurrences: total, accountId, status: 'pending_approval', approvalRequestId: approval.id }).returning()
    return { mandate: row, approvalRequestId: approval.id, commitment }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The mandate could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

export async function checkAccount(workspaceId: string, accountId: string, currency: string): Promise<string> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId)) throw new ApprovalError(400, 'Choose an account')
  const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
  if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
  if (account.currency !== currency) throw new ApprovalError(400, `That account holds ${account.currency}, but the donation is in ${currency}`)
  return account.id
}

/* ------------------------------------------------------------------------------- posting */

type PostResult = { posted: true; paymentId: string } | { posted: false; reason: string; changed: boolean }

interface Target { workspaceId: string; requestId: string | null; mandateId: string | null; dueDate: string; amount: string; currency: string; accountId: string | null; description: string; reference: string; createdBy: string; correlationId: string | null }

/** Records one outflow in the ledger, at most once for this request or mandate date. Never overdraws the account. */
async function post(tx: any, t: Target): Promise<PostResult> {
  const existing = await tx.select().from(charityPayments).where(t.requestId ? and(eq(charityPayments.requestId, t.requestId)) : and(eq(charityPayments.mandateId, t.mandateId!), eq(charityPayments.dueDate, t.dueDate))).limit(1)
  if (existing[0]?.status === 'posted') return { posted: true, paymentId: existing[0].id }
  const block = async (reason: string): Promise<PostResult> => {
    await tx.insert(charityPayments).values({ workspaceId: t.workspaceId, requestId: t.requestId, mandateId: t.mandateId, dueDate: t.dueDate, amount: t.amount, currency: t.currency, accountId: t.accountId, status: 'blocked', note: reason })
      .onConflictDoUpdate({ target: t.requestId ? [charityPayments.requestId] : [charityPayments.mandateId, charityPayments.dueDate], set: { status: 'blocked', note: reason, accountId: t.accountId } })
    return { posted: false, reason, changed: existing[0]?.note !== reason || existing[0]?.status !== 'blocked' }
  }
  if (!t.accountId) return block('No paying account has been chosen yet. Someone with finance rights must choose one.')
  const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, t.accountId), eq(financeAccounts.workspaceId, t.workspaceId))).for('update').limit(1)
  if (!account || account.status !== 'active') return block('The paying account is missing or not active.')
  if (account.currency !== t.currency) return block(`The paying account holds ${account.currency}, but the donation is in ${t.currency}.`)
  if (cents(account.currentBalance) < cents(t.amount)) return block(`Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${t.amount} is needed.`)
  const [txn] = await tx.insert(financeTransactions).values({
    workspaceId: t.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'charity_donation', description: t.description, amount: fromCents(-cents(t.amount)),
    transactionDate: todayText(), reference: t.reference, createdByUserId: t.createdBy, status: 'posted',
    metadata: { source: 'approval-engine', approvalRequestId: t.correlationId, charityRequestId: t.requestId, charityMandateId: t.mandateId, dueDate: t.dueDate },
  }).returning({ id: financeTransactions.id })
  // Double entry: the donation is an expense, the bank is credited. Done before the balance changes so a first-time ledger opens in step.
  const bank = await ensureBankAccount(tx, t.workspaceId, account, t.createdBy)
  const expense = await ensureSystemAccount(tx, t.workspaceId, 'donations', t.currency)
  await postJournal(tx, { workspaceId: t.workspaceId, entryDate: todayText(), memo: t.description, currency: t.currency, sourceType: t.mandateId ? 'charity_mandate' : 'charity_request', sourceId: (t.mandateId ?? t.requestId)!, idempotencyKey: `charity:${t.requestId ?? `${t.mandateId}:${t.dueDate}`}`, createdByUserId: t.createdBy, lines: [{ accountId: expense, debit: t.amount, dimension: { category: 'charity', charityRequestId: t.requestId, charityMandateId: t.mandateId, approvalRequestId: t.correlationId } }, { accountId: bank, credit: t.amount }] })
  await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(t.amount)) }).where(eq(financeAccounts.id, account.id))
  const [payment] = await tx.insert(charityPayments).values({ workspaceId: t.workspaceId, requestId: t.requestId, mandateId: t.mandateId, dueDate: t.dueDate, amount: t.amount, currency: t.currency, accountId: account.id, status: 'posted', transactionId: txn.id, postedAt: new Date() })
    .onConflictDoUpdate({ target: t.requestId ? [charityPayments.requestId] : [charityPayments.mandateId, charityPayments.dueDate], set: { status: 'posted', transactionId: txn.id, postedAt: new Date(), note: null, accountId: account.id } }).returning({ id: charityPayments.id })
  return { posted: true, paymentId: payment.id }
}

export async function payCharityRequest(requestId: string): Promise<PostResult | null> {
  const outcome = await db.transaction(async (tx: any) => {
    const [r] = await tx.select().from(charityRequests).where(eq(charityRequests.id, requestId)).for('update').limit(1)
    if (!r || !['approved', 'paid'].includes(r.status)) return null
    const result = await post(tx, { workspaceId: r.workspaceId, requestId: r.id, mandateId: null, dueDate: todayText(), amount: r.amount, currency: r.currency, accountId: r.accountId, description: `Donation to ${r.recipientName}`, reference: `CHARITY-${r.id.slice(0, 8)}`, createdBy: r.requesterUserId, correlationId: r.approvalRequestId })
    if (result.posted && r.status !== 'paid') await tx.update(charityRequests).set({ status: 'paid', updatedAt: new Date() }).where(eq(charityRequests.id, r.id))
    return { r, result, newlyPaid: result.posted && r.status !== 'paid' }
  })
  if (!outcome) return null
  if (outcome.newlyPaid) {
    await recordSystemAudit({ workspaceId: outcome.r.workspaceId, action: 'charity.payment_recorded', entityType: 'charity_request', entityId: outcome.r.id, after: { amount: outcome.r.amount, currency: outcome.r.currency, recipient: outcome.r.recipientName }, reason: 'Approved donation recorded in the company ledger', correlationId: outcome.r.approvalRequestId })
    await notifyUsers(outcome.r.workspaceId, [outcome.r.requesterUserId], { type: 'charity', title: 'Your donation was recorded as paid', body: outcome.r.recipientName, entityType: 'charity_request', entityId: outcome.r.id })
  }
  return outcome.result
}

/** Posts every due payment of every active mandate, in date order, each at most once. Returns how many were recorded. */
export async function runDueMandates(now = new Date()): Promise<number> {
  const today = todayText(now)
  const mandates = await db.select().from(charityMandates).where(eq(charityMandates.status, 'active')).orderBy(asc(charityMandates.startDate)).limit(200) as Array<typeof charityMandates.$inferSelect>
  let count = 0
  for (const m of mandates) {
    for (let step = 0; step < CATCH_UP_LIMIT; step++) {
      const outcome = await db.transaction(async (tx: any) => {
        const [row] = await tx.select().from(charityMandates).where(eq(charityMandates.id, m.id)).for('update').limit(1)
        if (!row || row.status !== 'active') return { stop: true as const }
        const index = row.occurrencesDone + row.occurrencesSkipped
        if (index >= row.totalOccurrences) { await tx.update(charityMandates).set({ status: 'completed', updatedAt: new Date() }).where(eq(charityMandates.id, row.id)); return { stop: true as const } }
        const dueDate = occurrenceDate(row.startDate, row.frequency, index)
        if (dueDate > today) return { stop: true as const }
        const result = await post(tx, { workspaceId: row.workspaceId, requestId: null, mandateId: row.id, dueDate, amount: row.amount, currency: row.currency, accountId: row.accountId, description: `Recurring donation to ${row.recipientName} (${index + 1}/${row.totalOccurrences})`, reference: `CHARITY-M-${row.id.slice(0, 8)}-${index + 1}`, createdBy: row.createdByUserId, correlationId: row.approvalRequestId })
        if (!result.posted) return { stop: true as const, blocked: result.reason, changed: result.changed, row, dueDate }
        const done = row.occurrencesDone + 1
        await tx.update(charityMandates).set({ occurrencesDone: done, status: done + row.occurrencesSkipped >= row.totalOccurrences ? 'completed' : 'active', updatedAt: new Date() }).where(eq(charityMandates.id, row.id))
        return { stop: false as const, posted: true as const, row, dueDate, number: index + 1 }
      })
      if ('posted' in outcome && outcome.posted) {
        count++
        await recordSystemAudit({ workspaceId: outcome.row.workspaceId, action: 'charity.mandate_payment_recorded', entityType: 'charity_mandate', entityId: outcome.row.id, after: { number: outcome.number, of: outcome.row.totalOccurrences, dueDate: outcome.dueDate, amount: outcome.row.amount, currency: outcome.row.currency }, reason: 'Due payment of an approved mandate recorded in the company ledger', correlationId: outcome.row.approvalRequestId })
      }
      // Tell the person who can fix it, once per change of reason, not on every scan.
      if ('blocked' in outcome && outcome.blocked && outcome.changed) {
        await notifyUsers(outcome.row.workspaceId, [outcome.row.createdByUserId], { type: 'charity', title: 'A recurring donation could not be paid', body: `${outcome.row.recipientName}: ${outcome.blocked}`, entityType: 'charity_mandate', entityId: outcome.row.id })
      }
      if (outcome.stop) break
    }
  }
  return count
}

/* ------------------------------------------------------------------------------- engine hooks */

registerExecutor('charity', async (request) => {
  if (!request.linkedEntityId || !request.linkedEntityType) return { note: 'No charity record is attached to this approval, so there is nothing to carry out.' }
  if (request.linkedEntityType === 'charity_mandate') {
    const [m] = await db.update(charityMandates).set({ status: 'active', updatedAt: new Date() })
      .where(and(eq(charityMandates.id, request.linkedEntityId), eq(charityMandates.workspaceId, request.workspaceId), eq(charityMandates.status, 'pending_approval'))).returning()
    if (m) await recordSystemAudit({ workspaceId: m.workspaceId, action: 'charity.mandate_activated', entityType: 'charity_mandate', entityId: m.id, after: { totalOccurrences: m.totalOccurrences, amount: m.amount, currency: m.currency, frequency: m.frequency, startDate: m.startDate }, reason: 'Approved', correlationId: request.id })
    await runDueMandates()
    return { note: 'The mandate is active. Payments are recorded on their due dates.' }
  }
  if (request.linkedEntityType === 'charity_request') {
    await db.update(charityRequests).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(charityRequests.id, request.linkedEntityId), eq(charityRequests.workspaceId, request.workspaceId), eq(charityRequests.status, 'pending')))
    const result = await payCharityRequest(request.linkedEntityId)
    if (result && !result.posted) throw new BlockedError(result.reason)
    return { note: 'Recorded in the company ledger.' }
  }
  return { note: 'Nothing to carry out.' }
})

registerFinalizer('charity', async (request, outcome) => {
  if (!request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  if (request.linkedEntityType === 'charity_request') {
    await db.update(charityRequests).set({ status, updatedAt: new Date() }).where(and(eq(charityRequests.id, request.linkedEntityId), eq(charityRequests.workspaceId, request.workspaceId), eq(charityRequests.status, 'pending')))
  } else if (request.linkedEntityType === 'charity_mandate') {
    await db.update(charityMandates).set({ status, updatedAt: new Date() }).where(and(eq(charityMandates.id, request.linkedEntityId), eq(charityMandates.workspaceId, request.workspaceId), eq(charityMandates.status, 'pending_approval')))
  }
})

