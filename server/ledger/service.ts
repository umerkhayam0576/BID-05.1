import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { financeAccounts, journalEntries, journalLines, ledgerAccounts } from '../db/app-schema'
import { ApprovalError } from '../approvals/engine'

/**
 * Double-entry ledger. One entry = one currency, balanced to the cent (also enforced by database triggers), immutable, corrected only by
 * a reversing entry. Money is handled in whole cents so no floating-point error can unbalance an entry. Currencies are never mixed.
 */

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense'
export type SystemKind = 'opening_balance' | 'owner_distributions' | 'loans_receivable' | 'interest_income' | 'operating_expenses' | 'donations' | 'payroll_expense' | 'employee_advances' | 'advance_write_offs' | 'unallocated_receipts' | 'revenue' | 'processing_fees' | 'other_income' | 'other_adjustments'
const SYSTEM: Record<SystemKind, { code: string; name: string; type: AccountType }> = {
  opening_balance: { code: '3000', name: 'Opening balances', type: 'equity' },
  owner_distributions: { code: '3200', name: 'Owner distributions', type: 'equity' },
  loans_receivable: { code: '1200', name: 'Loans receivable', type: 'asset' },
  interest_income: { code: '4100', name: 'Interest income', type: 'income' },
  operating_expenses: { code: '5000', name: 'Operating expenses', type: 'expense' },
  donations: { code: '5900', name: 'Charitable donations', type: 'expense' },
  payroll_expense: { code: '5200', name: 'Salaries and wages', type: 'expense' },
  employee_advances: { code: '1300', name: 'Employee advances receivable', type: 'asset' },
  advance_write_offs: { code: '5300', name: 'Written-off salary advances', type: 'expense' },
  unallocated_receipts: { code: '2900', name: 'Unallocated receipts', type: 'liability' },
  revenue: { code: '4000', name: 'Revenue from invoices', type: 'income' },
  processing_fees: { code: '5100', name: 'Payment processing fees', type: 'expense' },
  other_income: { code: '4900', name: 'Other income (manual entries)', type: 'income' },
  other_adjustments: { code: '5990', name: 'Other adjustments (manual entries)', type: 'expense' },
}

export const cents = (v: string | number) => BigInt(Math.round(Number(v) * 100))
export const fromCents = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`
const DEBIT_NORMAL = new Set<AccountType>(['asset', 'expense'])

export async function ensureSystemAccount(tx: any, workspaceId: string, kind: SystemKind, currency: string): Promise<string> {
  const spec = SYSTEM[kind]
  const code = `${spec.code}-${currency}`
  await tx.insert(ledgerAccounts).values({ workspaceId, code, name: `${spec.name} (${currency})`, accountType: spec.type, currency }).onConflictDoNothing()
  const [row] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.workspaceId, workspaceId), eq(ledgerAccounts.code, code))).limit(1)
  return row.id
}

/**
 * The ledger account that mirrors a company finance account. Call it BEFORE the finance account's balance is changed in the same
 * transaction: the first time, the balance at that moment becomes the opening balance entry, so the ledger starts in step with the bank.
 */
export async function ensureBankAccount(tx: any, workspaceId: string, finance: { id: string; name: string; currency: string; currentBalance: string }, userId: string | null): Promise<string> {
  const [existing] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.financeAccountId, finance.id)).limit(1)
  if (existing) return existing.id
  await tx.insert(ledgerAccounts).values({ workspaceId, code: `1000-${finance.id.slice(0, 8)}`, name: `Bank: ${finance.name}`, accountType: 'asset', currency: finance.currency, financeAccountId: finance.id }).onConflictDoNothing()
  const [row] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.financeAccountId, finance.id)).limit(1)
  const opening = cents(finance.currentBalance)
  if (opening !== 0n) {
    const equity = await ensureSystemAccount(tx, workspaceId, 'opening_balance', finance.currency)
    const amount = fromCents(opening < 0n ? -opening : opening)
    await postJournal(tx, {
      workspaceId, entryDate: new Date().toISOString().slice(0, 10), memo: `Opening balance of ${finance.name}`, currency: finance.currency, sourceType: 'opening_balance', sourceId: finance.id, idempotencyKey: `opening:${finance.id}`, createdByUserId: userId,
      lines: opening > 0n ? [{ accountId: row.id, debit: amount }, { accountId: equity, credit: amount }] : [{ accountId: equity, debit: amount }, { accountId: row.id, credit: amount }],
    })
  }
  return row.id
}

export interface JournalLineInput { accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }
export interface JournalInput {
  workspaceId: string; entryDate: string; memo: string; currency: string; sourceType: string; sourceId?: string | null
  lines: JournalLineInput[]; idempotencyKey?: string | null; createdByUserId?: string | null; reversalOfId?: string | null
}

/** Posts one balanced entry inside the caller's transaction. Repeating the same idempotency key returns the original entry. */
export async function postJournal(tx: any, input: JournalInput): Promise<{ entry: typeof journalEntries.$inferSelect; replayed: boolean }> {
  if (input.idempotencyKey) {
    const [prior] = await tx.select().from(journalEntries).where(and(eq(journalEntries.workspaceId, input.workspaceId), eq(journalEntries.idempotencyKey, input.idempotencyKey))).limit(1)
    if (prior) return { entry: prior, replayed: true }
  }
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new ApprovalError(400, 'A journal entry needs a three-letter currency')
  if (input.lines.length < 2) throw new ApprovalError(400, 'A journal entry needs at least two lines')
  let debit = 0n
  let credit = 0n
  for (const l of input.lines) {
    const d = l.debit ? cents(l.debit) : 0n
    const c = l.credit ? cents(l.credit) : 0n
    if (d < 0n || c < 0n || (d > 0n) === (c > 0n)) throw new ApprovalError(400, 'Each line is either a debit or a credit, above zero')
    debit += d; credit += c
  }
  if (debit !== credit) throw new ApprovalError(400, `The entry does not balance: debits ${fromCents(debit)}, credits ${fromCents(credit)}`)
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ledger:${input.workspaceId}`}))`)
  const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${journalEntries.entryNumber}), 0) + 1` }).from(journalEntries).where(eq(journalEntries.workspaceId, input.workspaceId))
  const [entry] = await tx.insert(journalEntries).values({
    workspaceId: input.workspaceId, entryNumber: next, entryDate: input.entryDate, memo: input.memo.slice(0, 500), currency: input.currency, sourceType: input.sourceType,
    sourceId: input.sourceId ?? null, reversalOfId: input.reversalOfId ?? null, createdByUserId: input.createdByUserId ?? null, idempotencyKey: input.idempotencyKey ?? null,
  }).returning()
  await tx.insert(journalLines).values(input.lines.map((l) => ({ workspaceId: input.workspaceId, entryId: entry.id, accountId: l.accountId, debit: l.debit ?? '0', credit: l.credit ?? '0', dimension: l.dimension ?? {} })))
  return { entry, replayed: false }
}

/** Reverses an entry by posting its mirror image. An entry can be reversed once. */
export async function reverseEntry(workspaceId: string, entryId: string, reason: string, userId: string) {
  return db.transaction(async (tx: any) => {
    const [original] = await tx.select().from(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.workspaceId, workspaceId))).limit(1)
    if (!original) throw new ApprovalError(404, 'Entry not found')
    if (original.reversalOfId) throw new ApprovalError(409, 'A reversing entry cannot itself be reversed; post a new entry instead')
    const [already] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.reversalOfId, original.id)).limit(1)
    if (already) throw new ApprovalError(409, 'This entry has already been reversed')
    const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, original.id)) as Array<typeof journalLines.$inferSelect>
    return postJournal(tx, {
      workspaceId, entryDate: new Date().toISOString().slice(0, 10), memo: `Reversal of entry ${original.entryNumber}: ${reason}`.slice(0, 500), currency: original.currency, sourceType: 'reversal', sourceId: original.id,
      reversalOfId: original.id, createdByUserId: userId, idempotencyKey: `reversal:${original.id}`,
      lines: lines.map((l) => ({ accountId: l.accountId, debit: l.credit === '0.00' ? undefined : l.credit, credit: l.debit === '0.00' ? undefined : l.debit, dimension: l.dimension as Record<string, unknown> })),
    })
  })
}

export async function trialBalance(workspaceId: string, currency?: string) {
  const rows = await db.select({
    id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.accountType, currency: ledgerAccounts.currency,
    debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)`, credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)`,
  }).from(ledgerAccounts).leftJoin(journalLines, eq(journalLines.accountId, ledgerAccounts.id))
    .where(currency ? and(eq(ledgerAccounts.workspaceId, workspaceId), eq(ledgerAccounts.currency, currency)) : eq(ledgerAccounts.workspaceId, workspaceId))
    .groupBy(ledgerAccounts.id).orderBy(asc(ledgerAccounts.currency), asc(ledgerAccounts.code)) as Array<{ id: string; code: string; name: string; type: AccountType; currency: string; debit: string; credit: string }>
  const accounts = rows.map((r) => {
    const net = cents(r.debit) - cents(r.credit)
    return { ...r, balance: fromCents(DEBIT_NORMAL.has(r.type) ? net : -net) }
  })
  const totals = new Map<string, { debit: bigint; credit: bigint }>()
  for (const r of rows) {
    const t = totals.get(r.currency) ?? { debit: 0n, credit: 0n }
    t.debit += cents(r.debit); t.credit += cents(r.credit)
    totals.set(r.currency, t)
  }
  return { accounts, totals: Array.from(totals, ([cur, t]) => ({ currency: cur, debit: fromCents(t.debit), credit: fromCents(t.credit), balanced: t.debit === t.credit })) }
}

/** Per currency: what the company has, owes, owns, earned and spent, taken only from the ledger. */
export async function reportByCurrency(workspaceId: string) {
  const { accounts, totals } = await trialBalance(workspaceId)
  const out = new Map<string, Record<AccountType, bigint>>()
  for (const a of accounts) {
    const sums = out.get(a.currency) ?? { asset: 0n, liability: 0n, equity: 0n, income: 0n, expense: 0n }
    sums[a.type] += cents(a.balance)
    out.set(a.currency, sums)
  }
  return Array.from(out, ([currency, s]) => ({
    currency, assets: fromCents(s.asset), liabilities: fromCents(s.liability), equity: fromCents(s.equity), income: fromCents(s.income), expenses: fromCents(s.expense), netIncome: fromCents(s.income - s.expense),
    balanced: totals.find((t) => t.currency === currency)?.balanced ?? true,
  }))
}

/** Compares each company finance account with its ledger account. A difference means money moved through a flow that is not journaled yet. */
export async function reconcile(workspaceId: string) {
  const finance = await db.select().from(financeAccounts).where(eq(financeAccounts.workspaceId, workspaceId)).orderBy(asc(financeAccounts.currency), asc(financeAccounts.name)) as Array<typeof financeAccounts.$inferSelect>
  const { accounts } = await trialBalance(workspaceId)
  const bankLedger = await db.select({ id: ledgerAccounts.id, financeAccountId: ledgerAccounts.financeAccountId }).from(ledgerAccounts).where(eq(ledgerAccounts.workspaceId, workspaceId))
  return finance.map((f) => {
    const link = bankLedger.find((b: { financeAccountId: string | null }) => b.financeAccountId === f.id)
    const ledger = link ? accounts.find((a) => a.id === link.id) : null
    const difference = ledger ? fromCents(cents(f.currentBalance) - cents(ledger.balance)) : null
    return { financeAccountId: f.id, name: f.name, currency: f.currency, financeBalance: f.currentBalance, ledgerBalance: ledger?.balance ?? null, difference, inLedger: Boolean(ledger), inStep: ledger ? difference === '0.00' : null }
  })
}

export async function listEntries(workspaceId: string, opts: { sourceType?: string; limit: number; offset: number }) {
  const where = opts.sourceType ? and(eq(journalEntries.workspaceId, workspaceId), eq(journalEntries.sourceType, opts.sourceType)) : eq(journalEntries.workspaceId, workspaceId)
  return db.select().from(journalEntries).where(where).orderBy(desc(journalEntries.entryNumber)).limit(opts.limit).offset(opts.offset)
}
