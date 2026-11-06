import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '../../db'
import { financeAccounts, financeInvoices, financeTransactions, journalEntries, paymentConnections, paymentMovements, paymentRequests } from '../../db/app-schema'
import { recordInvoicePaymentTx } from '../../finance/routes'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../../ledger/service'
import { FeedError, hashOf } from './adapters'
import type { NormalizedMovement } from './adapters'

/**
 * Movements are EVIDENCE of what happened at a provider. They reach the books only when someone with finance rights matches or posts them
 * (postMovement), and each of those steps is audited by the caller. A movement is never changed once it has been handled.
 */

export type ConnectionRow = typeof paymentConnections.$inferSelect
export type MovementRow = typeof paymentMovements.$inferSelect

const today = (d: Date) => d.toISOString().slice(0, 10)
const KNOWN_INVOICE_ERRORS = ['Invoice not found', 'This invoice already', 'Payment amount must', 'Company finance account', 'Account currency']

/* ------------------------------------------------------------------------------- ingestion */

export interface IngestResult { created: number; duplicates: number; updated: number; createdIds: string[]; updatedIds: string[] }

/**
 * Stores movements, once each. The same external id twice changes nothing, except that a movement still waiting (pending) and not yet handled
 * may move forward to its final status. Everything happens in one transaction: a statement is stored whole or not at all.
 */
export async function ingestMovements(connection: ConnectionRow, movements: NormalizedMovement[], source: 'webhook' | 'import' | 'manual', importBatchId: string | null = null, actorUserId: string | null = null): Promise<IngestResult> {
  const result: IngestResult = { created: 0, duplicates: 0, updated: 0, createdIds: [], updatedIds: [] }
  const fresh: NormalizedMovement[] = []
  await db.transaction(async (tx: any) => {
    for (const m of movements) {
      const values = {
        workspaceId: connection.workspaceId, connectionId: connection.id, provider: connection.provider, externalId: m.externalId, direction: m.direction, kind: m.kind, amount: m.amount, feeAmount: m.feeAmount,
        currency: m.currency, status: m.status, method: m.method, counterpartyName: m.counterpartyName, reference: m.reference, description: m.description, occurredAt: m.occurredAt, source, importBatchId,
        rawHash: hashOf(JSON.stringify([m.externalId, m.direction, m.amount, m.currency, m.status, m.occurredAt.toISOString()])), details: m.details,
      }
      const inserted = await tx.insert(paymentMovements).values(values).onConflictDoNothing().returning({ id: paymentMovements.id })
      if (inserted.length > 0) { result.created++; result.createdIds.push(inserted[0].id); fresh.push(m); continue }
      const [existing] = await tx.select().from(paymentMovements).where(and(eq(paymentMovements.connectionId, connection.id), eq(paymentMovements.externalId, m.externalId))).for('update').limit(1)
      if (existing && existing.status === 'pending' && m.status !== 'pending' && existing.matchState === 'unmatched') {
        await tx.update(paymentMovements).set({ status: m.status, amount: m.amount, feeAmount: m.feeAmount, updatedAt: new Date() }).where(eq(paymentMovements.id, existing.id))
        result.updated++
        result.updatedIds.push(existing.id)
      } else result.duplicates++
    }
    await tx.update(paymentConnections).set({ lastEventAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(paymentConnections.id, connection.id))
  })
  // The people who handle money hear about new payments and transactions as they arrive (one notice per batch, not one per line).
  if (fresh.length > 0) {
    try {
      const { notifyHolders } = await import('../../communications/activity')
      const one = fresh[0]
      const amount = (m: NormalizedMovement) => `${Number(m.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${m.currency}`
      await notifyHolders(connection.workspaceId, ['finance.manage'], actorUserId, {
        type: 'payment',
        title: fresh.length === 1 ? (one.direction === 'in' ? 'A payment was received' : 'A payment went out') : `${fresh.length} new payments were recorded`,
        body: fresh.length === 1 ? `${amount(one)}${one.counterpartyName ? ` · ${one.counterpartyName}` : ''} · ${connection.label}` : `${connection.label}: ${amount(one)}${one.counterpartyName ? ` (${one.counterpartyName})` : ''} and ${fresh.length - 1} more`,
        entityType: 'payment_connection', entityId: connection.id,
      })
    } catch (error) { console.error('[payments] could not notify', error instanceof Error ? error.message : error) }
  }
  return result
}

/* ------------------------------------------------------------------------------- posting */

export type PostAction = 'invoice' | 'other_income' | 'expense' | 'payment_request' | 'ignore'
export const POST_ACTIONS: readonly PostAction[] = ['invoice', 'other_income', 'expense', 'payment_request', 'ignore']

export interface PostInput {
  workspaceId: string
  movementId: string
  userId: string
  action: PostAction
  accountId?: string | null
  invoiceNumber?: string | null
  paymentRequestId?: string | null
  note?: string | null
  /** The movement may be less than what the invoice still owes (a deposit or an instalment). */
  allowPartial?: boolean
}

const methodForInvoice = (method: string | null): 'credit_card' | 'ach_debit' | 'wire_transfer' => {
  const m = (method ?? '').toLowerCase()
  if (m === 'card' || m === 'credit_card') return 'credit_card'
  if (m === 'ach' || m === 'ach_debit' || m === 'us_bank_account') return 'ach_debit'
  return 'wire_transfer'
}

async function accountFor(tx: any, movement: MovementRow, connection: ConnectionRow, accountId: string | null | undefined) {
  const id = accountId || connection.defaultAccountId
  if (!id) throw new FeedError(400, 'Choose the company bank account this money belongs to')
  const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, id), eq(financeAccounts.workspaceId, movement.workspaceId))).for('update').limit(1)
  if (!account || account.status !== 'active') throw new FeedError(400, 'That account was not found or is not active')
  if (account.currency !== movement.currency) throw new FeedError(400, `That account holds ${account.currency}, but the movement is in ${movement.currency}`)
  return account
}

export async function postMovement(input: PostInput): Promise<{ movement: MovementRow; journalEntryId: string | null }> {
  return db.transaction(async (tx: any) => {
    const [movement] = await tx.select().from(paymentMovements).where(and(eq(paymentMovements.id, input.movementId), eq(paymentMovements.workspaceId, input.workspaceId))).for('update').limit(1) as [MovementRow | undefined]
    if (!movement) throw new FeedError(404, 'Not found')
    if (movement.matchState !== 'unmatched') throw new FeedError(409, `This movement was already ${movement.matchState === 'ignored' ? 'ignored' : 'matched'}. A handled movement is never changed.`)
    const note = (input.note ?? '').trim().slice(0, 2000)
    const [connection] = await tx.select().from(paymentConnections).where(eq(paymentConnections.id, movement.connectionId)).limit(1) as [ConnectionRow]
    const finish = async (changes: Partial<typeof paymentMovements.$inferInsert>) => {
      const [row] = await tx.update(paymentMovements).set({ ...changes, handledByUserId: input.userId, handledAt: new Date(), handlingNote: note || null, updatedAt: new Date() }).where(eq(paymentMovements.id, movement.id)).returning()
      return row as MovementRow
    }

    if (input.action === 'ignore') {
      if (note.length < 3) throw new FeedError(400, 'Say why this movement is being ignored')
      return { movement: await finish({ matchState: 'ignored' }), journalEntryId: null }
    }
    if (movement.status !== 'succeeded') throw new FeedError(409, `A ${movement.status} movement cannot be posted to the books`)

    const fee = cents(movement.feeAmount)
    const gross = cents(movement.amount)

    if (input.action === 'payment_request') {
      if (movement.direction !== 'out') throw new FeedError(400, 'Only money going out can be matched to a payment request')
      if (!input.paymentRequestId) throw new FeedError(400, 'Choose the payment request')
      const [request] = await tx.select().from(paymentRequests).where(and(eq(paymentRequests.id, input.paymentRequestId), eq(paymentRequests.workspaceId, movement.workspaceId))).for('update').limit(1)
      if (!request) throw new FeedError(404, 'Payment request not found')
      if (!['approved', 'paid'].includes(request.status)) throw new FeedError(409, `A payment request that is ${request.status.replace('_', ' ')} was not approved, so it cannot explain this payment`)
      if (request.currency !== movement.currency || cents(request.amount) !== gross) throw new FeedError(409, `The request is for ${request.amount} ${request.currency}, but this movement is ${movement.amount} ${movement.currency}`)
      const [alreadyUsed] = await tx.select({ id: paymentMovements.id }).from(paymentMovements).where(and(eq(paymentMovements.paymentRequestId, request.id), eq(paymentMovements.matchState, 'matched'))).limit(1)
      if (alreadyUsed) throw new FeedError(409, 'Another movement is already matched to this payment request')
      // Link only: the request's own payment step posts it to the ledger, once.
      return { movement: await finish({ matchState: 'matched', paymentRequestId: request.id, journalEntryId: request.journalEntryId ?? null }), journalEntryId: request.journalEntryId ?? null }
    }

    const account = await accountFor(tx, movement, connection, input.accountId)

    if (input.action === 'invoice') {
      if (movement.direction !== 'in') throw new FeedError(400, 'Only money coming in can be matched to an invoice')
      const invoiceNumber = (input.invoiceNumber ?? '').trim()
      if (!invoiceNumber) throw new FeedError(400, 'Enter the invoice number')
      const [invoice] = await tx.select().from(financeInvoices).where(and(eq(financeInvoices.workspaceId, movement.workspaceId), eq(financeInvoices.invoiceNumber, invoiceNumber))).limit(1)
      if (!invoice) throw new FeedError(404, 'Invoice not found')
      if (invoice.currency !== movement.currency) throw new FeedError(409, `The invoice is in ${invoice.currency}, but this movement is in ${movement.currency}`)
      let recorded
      try {
        recorded = await recordInvoicePaymentTx(tx, {
          workspaceId: movement.workspaceId, userId: input.userId, invoiceNumber, amount: movement.amount, paymentMethod: methodForInvoice(movement.method), requestedAccountId: account.id,
          paymentDate: today(movement.occurredAt), partial: input.allowPartial === true, externalRef: `${movement.provider}:${movement.externalId}`, feeOverride: (movement.details as { feeReported?: boolean }).feeReported ? Number(movement.feeAmount) : undefined,
        })
      } catch (error) {
        if (error instanceof Error && KNOWN_INVOICE_ERRORS.some((m) => error.message.startsWith(m))) throw new FeedError(409, error.message)
        throw error
      }
      const [entry] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.sourceType, 'invoice_payment'), eq(journalEntries.sourceId, recorded.payment.id))).limit(1)
      return { movement: await finish({ matchState: 'matched', invoiceId: invoice.id, accountId: account.id, journalEntryId: entry?.id ?? null }), journalEntryId: entry?.id ?? null }
    }

    const bank = await ensureBankAccount(tx, movement.workspaceId, account, input.userId)
    const date = today(movement.occurredAt)
    const key = `payment-movement:${movement.id}`

    if (input.action === 'other_income') {
      if (movement.direction !== 'in') throw new FeedError(400, 'Only money coming in can be recorded as income')
      const income = await ensureSystemAccount(tx, movement.workspaceId, 'other_income', movement.currency)
      const lines: Array<{ accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }> = [{ accountId: bank, debit: fromCents(gross - fee) }, { accountId: income, credit: movement.amount, dimension: { paymentMovementId: movement.id, provider: movement.provider } }]
      if (fee > 0n) lines.push({ accountId: await ensureSystemAccount(tx, movement.workspaceId, 'processing_fees', movement.currency), debit: fromCents(fee), dimension: { paymentMovementId: movement.id } })
      if (gross - fee === 0n) lines.shift()
      const { entry } = await postJournal(tx, { workspaceId: movement.workspaceId, entryDate: date, memo: `${movement.provider} receipt: ${movement.description ?? movement.reference ?? movement.externalId}`.slice(0, 200), currency: movement.currency, sourceType: 'payment_movement', sourceId: movement.id, idempotencyKey: key, createdByUserId: input.userId, lines })
      await tx.insert(financeTransactions).values({ workspaceId: movement.workspaceId, accountId: account.id, transactionType: 'income', category: 'provider_receipt', description: `${movement.provider} receipt`, amount: movement.amount, transactionDate: date, reference: movement.externalId, createdByUserId: input.userId, status: 'posted', metadata: { paymentMovementId: movement.id } })
      if (fee > 0n) await tx.insert(financeTransactions).values({ workspaceId: movement.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'payment_processing_fee', description: `${movement.provider} fee`, amount: fromCents(-fee), transactionDate: date, reference: movement.externalId, createdByUserId: input.userId, status: 'posted', metadata: { paymentMovementId: movement.id } })
      await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) + gross - fee) }).where(eq(financeAccounts.id, account.id))
      return { movement: await finish({ matchState: 'matched', accountId: account.id, journalEntryId: entry.id }), journalEntryId: entry.id }
    }

    // expense: money that left the account with no approved payment request behind it. It is recorded, flagged as having no approval on record, and needs a reason.
    if (movement.direction !== 'out') throw new FeedError(400, 'Only money going out can be recorded as an expense')
    if (note.length < 3) throw new FeedError(400, 'Say what this payment was for and why there is no approved payment request')
    const total = gross + fee
    if (cents(account.currentBalance) < total) throw new FeedError(409, `The account shows ${account.currentBalance} ${account.currency}, less than the ${fromCents(total)} that left it. Record the missing deposit first`)
    const expense = await ensureSystemAccount(tx, movement.workspaceId, 'operating_expenses', movement.currency)
    const lines: Array<{ accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }> = [{ accountId: expense, debit: movement.amount, dimension: { paymentMovementId: movement.id, provider: movement.provider, approval: 'none' } }]
    if (fee > 0n) lines.push({ accountId: await ensureSystemAccount(tx, movement.workspaceId, 'processing_fees', movement.currency), debit: fromCents(fee), dimension: { paymentMovementId: movement.id } })
    lines.push({ accountId: bank, credit: fromCents(total) })
    const { entry } = await postJournal(tx, { workspaceId: movement.workspaceId, entryDate: date, memo: `${movement.provider} payment out: ${movement.description ?? movement.reference ?? movement.externalId}`.slice(0, 200), currency: movement.currency, sourceType: 'payment_movement', sourceId: movement.id, idempotencyKey: key, createdByUserId: input.userId, lines })
    await tx.insert(financeTransactions).values({ workspaceId: movement.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'provider_payment', description: `${movement.provider} payment out`, amount: fromCents(-total), transactionDate: date, reference: movement.externalId, createdByUserId: input.userId, status: 'posted', metadata: { paymentMovementId: movement.id, approval: 'none' } })
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - total) }).where(eq(financeAccounts.id, account.id))
    return { movement: await finish({ matchState: 'matched', accountId: account.id, journalEntryId: entry.id }), journalEntryId: entry.id }
  })
}

/* ------------------------------------------------------------------------------- summary */

export async function summaryFor(workspaceId: string) {
  const rows = await db.select({
    currency: paymentMovements.currency, direction: paymentMovements.direction, state: paymentMovements.matchState,
    total: sql<string>`sum(${paymentMovements.amount})::text`, count: sql<number>`count(*)::int`,
  }).from(paymentMovements).where(and(eq(paymentMovements.workspaceId, workspaceId), eq(paymentMovements.status, 'succeeded'))).groupBy(paymentMovements.currency, paymentMovements.direction, paymentMovements.matchState) as Array<{ currency: string; direction: string; state: string; total: string; count: number }>
  const byCurrency = new Map<string, { currency: string; inTotal: bigint; outTotal: bigint; unmatched: number }>()
  for (const r of rows) {
    const entry = byCurrency.get(r.currency) ?? { currency: r.currency, inTotal: 0n, outTotal: 0n, unmatched: 0 }
    if (r.state !== 'ignored') { if (r.direction === 'in') entry.inTotal += cents(r.total); else entry.outTotal += cents(r.total) }
    if (r.state === 'unmatched') entry.unmatched += r.count
    byCurrency.set(r.currency, entry)
  }
  // Different currencies are never added together.
  return Array.from(byCurrency.values()).sort((a, b) => a.currency.localeCompare(b.currency)).map((e) => ({ currency: e.currency, moneyIn: fromCents(e.inTotal), moneyOut: fromCents(e.outTotal), unmatched: e.unmatched }))
}

/* ------------------------------------------------------------------------------- suggestions */

export type Suggestion =
  | { kind: 'invoice'; invoiceNumber: string; why: string }
  | { kind: 'payment_request'; paymentRequestId: string; payee: string; why: string }

/**
 * A hint for finance, never an action: which invoice or approved payment request a waiting movement most likely belongs to.
 * Money in: an invoice whose number equals the movement's reference, otherwise the only unpaid invoice for exactly that amount and currency.
 * Money out: among approved or paid payment requests not yet explaining another payment, the one for exactly that amount and currency
 * (the one whose payee matches the counterparty when there are several). Nothing is suggested when it would be a guess.
 */
export async function suggestMatches(workspaceId: string, movements: MovementRow[]): Promise<Map<string, Suggestion>> {
  const out = new Map<string, Suggestion>()
  const waiting = movements.filter((m) => m.matchState === 'unmatched' && m.status === 'succeeded')
  if (waiting.length === 0) return out
  const currencies = Array.from(new Set(waiting.map((m) => m.currency)))

  if (waiting.some((m) => m.direction === 'in')) {
    const invoices = await db.select({ number: financeInvoices.invoiceNumber, total: financeInvoices.totalAmount, currency: financeInvoices.currency })
      .from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), ne(financeInvoices.status, 'paid'), inArray(financeInvoices.currency, currencies))).limit(2000) as Array<{ number: string; total: string; currency: string }>
    for (const m of waiting.filter((x) => x.direction === 'in')) {
      const reference = (m.reference ?? '').trim().toLowerCase()
      const byReference = reference ? invoices.find((i) => i.number.toLowerCase() === reference && i.currency === m.currency) : undefined
      if (byReference) { out.set(m.id, { kind: 'invoice', invoiceNumber: byReference.number, why: cents(byReference.total) === cents(m.amount) ? 'The reference is this invoice number and the amount matches' : `The reference is this invoice number, but the invoice is for ${byReference.total}` }); continue }
      const sameAmount = invoices.filter((i) => i.currency === m.currency && cents(i.total) === cents(m.amount))
      if (sameAmount.length === 1) out.set(m.id, { kind: 'invoice', invoiceNumber: sameAmount[0].number, why: 'The only unpaid invoice for exactly this amount' })
    }
  }

  if (waiting.some((m) => m.direction === 'out')) {
    const used = new Set((await db.select({ id: paymentMovements.paymentRequestId }).from(paymentMovements).where(and(eq(paymentMovements.workspaceId, workspaceId), eq(paymentMovements.matchState, 'matched'))) as Array<{ id: string | null }>).map((r) => r.id).filter((v): v is string => Boolean(v)))
    const requests = (await db.select({ id: paymentRequests.id, payee: paymentRequests.payeeName, amount: paymentRequests.amount, currency: paymentRequests.currency })
      .from(paymentRequests).where(and(eq(paymentRequests.workspaceId, workspaceId), inArray(paymentRequests.status, ['approved', 'paid']), inArray(paymentRequests.currency, currencies))).limit(2000) as Array<{ id: string; payee: string; amount: string; currency: string }>).filter((r) => !used.has(r.id))
    const claimed = new Set<string>()
    for (const m of waiting.filter((x) => x.direction === 'out')) {
      const candidates = requests.filter((r) => r.currency === m.currency && cents(r.amount) === cents(m.amount) && !claimed.has(r.id))
      const name = (m.counterpartyName ?? '').trim().toLowerCase()
      const byPayee = name ? candidates.filter((r) => r.payee.toLowerCase().includes(name) || name.includes(r.payee.toLowerCase())) : []
      const pick = byPayee.length === 1 ? byPayee[0] : candidates.length === 1 ? candidates[0] : null
      if (pick) { claimed.add(pick.id); out.set(m.id, { kind: 'payment_request', paymentRequestId: pick.id, payee: pick.payee, why: byPayee.length === 1 ? 'Approved request with the same amount and payee' : 'The only approved request for exactly this amount' }) }
    }
  }
  return out
}

/* ------------------------------------------------------------------------------- export */

/** A spreadsheet treats a cell that begins with = + - @ (or a tab or return) as a formula; a leading apostrophe makes it plain text. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(',')
