import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { financeInvoices, reserveFunds, workspaces, ledgerAccounts } from '../db/app-schema'
import { cents, fromCents } from '../ledger/service'

/**
 * The figures of one calendar month of a company's books, per currency (currencies are never added together or converted).
 * Everything comes from the double-entry ledger, so it agrees with what the portal shows; invoicing comes from the invoices.
 * The result is plain data: it is stored with a hash when a statement is made, and the PDF, CSV and email are all drawn from it.
 */

export interface Line { label: string; amount: string }
export interface CurrencyFigures {
  currency: string
  cash: { opening: string; closing: string; change: string }
  revenue: { total: string; lines: Line[] }
  expenses: { total: string; lines: Line[] }
  netResult: string
  moneyIn: { total: string; lines: Line[] }
  moneyOut: { total: string; lines: Line[] }
  invoicing: { invoicedCount: number; invoiced: string; outstanding: string; overdue: string } | null
  reserve: { accountName: string; added: string; withdrawn: string; closing: string } | null
}
export interface StatementFigures {
  version: 1
  period: string
  from: string
  to: string
  company: { name: string; country: string | null }
  generatedAt: string
  currencies: CurrencyFigures[]
}

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/
export const isPeriod = (v: unknown): v is string => typeof v === 'string' && PERIOD.test(v)

export function periodRange(period: string): { from: string; to: string } {
  const [, y, m] = PERIOD.exec(period)!
  const from = `${y}-${m}-01`
  const to = new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10)
  return { from, to }
}

/** The calendar month before the one `now` falls in, as YYYY-MM. */
export function previousPeriod(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  return d.toISOString().slice(0, 7)
}

export const monthName = (period: string) => {
  const { from } = periodRange(period)
  return new Date(`${from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

export const SOURCE_LABELS: Record<string, string> = {
  invoice_payment: 'Invoice payments from clients', payroll_run: 'Payroll', distribution: 'Owner distributions', payment_request: 'Approved payments', payment_movement: 'Payments',
  expense_claim: 'Expense claims paid', loan_disbursement: 'Loans given out', loan_repayment: 'Loan repayments', employee_advance: 'Salary advances', advance_write_off: 'Advances written off',
  manual_transaction: 'Entered by hand', manual_journal: 'Manual journal entries', opening_balance: 'Opening balances', reversal: 'Corrections (reversals)', wealth_event: 'Personal wealth entries',
}
const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** Money that only moves between the company's own accounts is not money in or out; it is shown under the emergency fund. */
const INTERNAL = ['reserve_deposit', 'reserve_drawdown']

/** JSON with keys in a fixed order, so the same figures always give the same hash (the database may reorder keys). */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}
export const hashFigures = (figures: unknown) => createHash('sha256').update(canonical(figures)).digest('hex')

const sumLines = (lines: Line[]) => lines.reduce((t, l) => t + cents(l.amount), 0n)
const sortedLines = (m: Map<string, bigint>): Line[] => [...m.entries()].filter(([, v]) => v !== 0n).sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0].localeCompare(b[0]))).map(([label, v]) => ({ label, amount: fromCents(v) }))
const add = (m: Map<string, bigint>, key: string, v: bigint) => m.set(key, (m.get(key) ?? 0n) + v)

export async function buildFigures(workspaceId: string, period: string, now = new Date()): Promise<StatementFigures> {
  const { from, to } = periodRange(period)
  const [company] = await db.select({ name: workspaces.name, country: workspaces.country }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)

  // What happened in the month, per currency, kind of account, what for, and what the money was for.
  const activity = await db.execute(sql`
    select e.currency, e.source_type, a.account_type, a.name as account_name, (a.finance_account_id is not null) as is_bank,
           coalesce(l.dimension->>'category', '') as category, sum(l.debit)::text as debit, sum(l.credit)::text as credit
    from app_journal_lines l
    join app_journal_entries e on e.id = l.entry_id
    join app_ledger_accounts a on a.id = l.account_id
    where l.workspace_id = ${workspaceId} and e.entry_date between ${from} and ${to}
    group by e.currency, e.source_type, a.account_type, a.name, is_bank, category`) as unknown as { rows?: any[] } | any[]
  const rows: any[] = Array.isArray(activity) ? activity : activity.rows ?? []

  // The bank accounts' balance before the month and at its end.
  const balanceRows = await db.execute(sql`
    select e.currency,
      coalesce(sum(l.debit - l.credit) filter (where e.entry_date < ${from}), 0)::text as opening,
      coalesce(sum(l.debit - l.credit) filter (where e.entry_date <= ${to}), 0)::text as closing
    from app_journal_lines l
    join app_journal_entries e on e.id = l.entry_id
    join app_ledger_accounts a on a.id = l.account_id
    where l.workspace_id = ${workspaceId} and a.finance_account_id is not null
    group by e.currency`) as unknown as { rows?: any[] } | any[]
  const balances = new Map<string, { opening: bigint; closing: bigint }>()
  for (const r of (Array.isArray(balanceRows) ? balanceRows : balanceRows.rows ?? [])) balances.set(r.currency, { opening: cents(r.opening), closing: cents(r.closing) })

  // The emergency fund: what went in and out of its account this month, and what it held at the end.
  const reserve = new Map<string, NonNullable<CurrencyFigures['reserve']>>()
  const [fund] = await db.select().from(reserveFunds).where(eq(reserveFunds.workspaceId, workspaceId)).limit(1)
  if (fund) {
    const [account] = await db.select({ id: ledgerAccounts.id, currency: ledgerAccounts.currency, name: ledgerAccounts.name }).from(ledgerAccounts).where(and(eq(ledgerAccounts.workspaceId, workspaceId), eq(ledgerAccounts.financeAccountId, fund.accountId))).limit(1)
    if (account) {
      const res = await db.execute(sql`
        select coalesce(sum(l.debit) filter (where e.source_type = 'reserve_deposit' and e.entry_date between ${from} and ${to}), 0)::text as added,
               coalesce(sum(l.credit) filter (where e.source_type = 'reserve_drawdown' and e.entry_date between ${from} and ${to}), 0)::text as withdrawn,
               coalesce(sum(l.debit - l.credit) filter (where e.entry_date <= ${to}), 0)::text as closing
        from app_journal_lines l join app_journal_entries e on e.id = l.entry_id
        where l.workspace_id = ${workspaceId} and l.account_id = ${account.id}`) as unknown as { rows?: any[] } | any[]
      const r = (Array.isArray(res) ? res : res.rows ?? [])[0]
      if (r) reserve.set(account.currency, { accountName: account.name, added: fromCents(cents(r.added)), withdrawn: fromCents(cents(r.withdrawn)), closing: fromCents(cents(r.closing)) })
    }
  }

  const invoiceRows = await db.select().from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled')`, sql`${financeInvoices.issueDate} <= ${to}`)) as Array<typeof financeInvoices.$inferSelect>
  const today = now.toISOString().slice(0, 10)

  const currencies = new Set<string>([...rows.map((r) => r.currency), ...balances.keys(), ...reserve.keys(), ...invoiceRows.map((i) => i.currency)])
  const out: CurrencyFigures[] = []
  for (const currency of [...currencies].sort()) {
    const mine = rows.filter((r) => r.currency === currency)
    const revenue = new Map<string, bigint>()
    const expenses = new Map<string, bigint>()
    const moneyIn = new Map<string, bigint>()
    const moneyOut = new Map<string, bigint>()
    for (const r of mine) {
      const debit = cents(r.debit)
      const credit = cents(r.credit)
      if (r.account_type === 'income') add(revenue, r.account_name, credit - debit)
      if (r.account_type === 'expense') add(expenses, r.category ? `${r.account_name}: ${String(r.category).replace(/_/g, ' ')}` : r.account_name, debit - credit)
      if (r.is_bank && !INTERNAL.includes(r.source_type)) {
        if (debit > 0n) add(moneyIn, sourceLabel(r.source_type), debit)
        if (credit > 0n) add(moneyOut, sourceLabel(r.source_type), credit)
      }
    }
    const rev = sortedLines(revenue)
    const exp = sortedLines(expenses)
    const inn = sortedLines(moneyIn)
    const outt = sortedLines(moneyOut)
    const bal = balances.get(currency) ?? { opening: 0n, closing: 0n }
    const mineInvoices = invoiceRows.filter((i) => i.currency === currency)
    const issued = mineInvoices.filter((i) => i.issueDate >= from)
    const open = mineInvoices.filter((i) => i.status !== 'paid')
    const owed = (list: typeof mineInvoices) => list.reduce((t, i) => t + (cents(i.totalAmount) - cents(i.paidAmount)), 0n)
    const invoicing = mineInvoices.length
      ? { invoicedCount: issued.length, invoiced: fromCents(issued.reduce((t, i) => t + cents(i.totalAmount), 0n)), outstanding: fromCents(owed(open)), overdue: fromCents(owed(open.filter((i) => i.dueDate && i.dueDate < today))) }
      : null
    const res = reserve.get(currency) ?? null
    const entry: CurrencyFigures = {
      currency,
      cash: { opening: fromCents(bal.opening), closing: fromCents(bal.closing), change: fromCents(bal.closing - bal.opening) },
      revenue: { total: fromCents(sumLines(rev)), lines: rev }, expenses: { total: fromCents(sumLines(exp)), lines: exp },
      netResult: fromCents(sumLines(rev) - sumLines(exp)),
      moneyIn: { total: fromCents(sumLines(inn)), lines: inn }, moneyOut: { total: fromCents(sumLines(outt)), lines: outt },
      invoicing, reserve: res,
    }
    const quiet = !rev.length && !exp.length && !inn.length && !outt.length && bal.opening === 0n && bal.closing === 0n && !invoicing && !res
    if (!quiet) out.push(entry)
  }
  return { version: 1, period, from, to, company: { name: company?.name ?? 'Company', country: company?.country ?? null }, generatedAt: now.toISOString(), currencies: out }
}

/** Every journal line of the month, as it stood when the statement was made (later back-dated entries are not part of it). */
export async function detailLines(workspaceId: string, period: string, madeAt: Date, limit = 50_000) {
  const { from, to } = periodRange(period)
  const res = await db.execute(sql`
    select e.entry_date::text as date, e.entry_number as number, e.currency, e.source_type as source, e.memo, a.code as account_code, a.name as account, l.debit::text as debit, l.credit::text as credit
    from app_journal_lines l
    join app_journal_entries e on e.id = l.entry_id
    join app_ledger_accounts a on a.id = l.account_id
    where l.workspace_id = ${workspaceId} and e.entry_date between ${from} and ${to} and e.created_at <= ${madeAt.toISOString()}
    order by e.entry_date, e.entry_number, a.code
    limit ${limit + 1}`) as unknown as { rows?: any[] } | any[]
  const all: any[] = Array.isArray(res) ? res : res.rows ?? []
  return { rows: all.slice(0, limit) as Array<{ date: string; number: number; currency: string; source: string; memo: string; account_code: string; account: string; debit: string; credit: string }>, truncated: all.length > limit }
}

