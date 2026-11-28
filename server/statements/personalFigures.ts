import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { entityOwnerships, entityValuations, personalAssets, personalLiabilities, personalProperties, users, workspaces } from '../db/app-schema'
import { cents, fromCents } from '../ledger/service'
import { periodRange } from './figures'
import type { Line } from './figures'

/**
 * The figures of one calendar month of a person's own money (their Personal Wealth Hub), per currency; currencies are never added together or
 * converted. Balances and flows are exact for the month, from the person's own accounts. What they own and owe (assets, property, debts, company
 * stakes) is only recorded as it stands, so that part is a snapshot of the day the statement is made, and says so.
 */

export interface PersonalCurrencyFigures {
  currency: string
  cash: { opening: string; closing: string; change: string }
  accounts: Line[]
  income: { total: string; lines: Line[] }
  spending: { total: string; lines: Line[] }
  saved: string
  fromCompanies: { distributionsPaid: string; capitalPutIn: string; loansRepaid: string }
  position: { investmentsAndOtherAssets: string; property: string; mortgages: string; debts: string; companyStakes: string; netWorth: string }
}
export interface PersonalFigures {
  version: 1
  kind: 'personal'
  period: string
  from: string
  to: string
  person: { name: string }
  generatedAt: string
  currencies: PersonalCurrencyFigures[]
}

const TRANSFER = 'Transfer'
const rows = <T,>(res: unknown): T[] => (Array.isArray(res) ? res : (res as { rows?: T[] }).rows ?? []) as T[]
const sorted = (m: Map<string, bigint>): Line[] => [...m.entries()].filter(([, v]) => v !== 0n).sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0].localeCompare(b[0]))).map(([label, v]) => ({ label, amount: fromCents(v) }))
const bump = (m: Map<string, bigint>, key: string, v: bigint) => m.set(key, (m.get(key) ?? 0n) + v)

export async function buildPersonalFigures(userId: string, period: string, now = new Date()): Promise<PersonalFigures> {
  const { from, to } = periodRange(period)
  const [person] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1)

  // Each account: what it held when the month began and when it ended (the opening balance plus income less spending).
  const accounts = rows<{ id: string; name: string; currency: string; opening: string; before: string; upto: string }>(await db.execute(sql`
    select a.id, a.name, a.currency,
      a.opening_balance::text as opening,
      coalesce(sum(case t.transaction_type when 'income' then t.amount when 'expense' then -t.amount else 0 end) filter (where t.transaction_date < ${from}), 0)::text as before,
      coalesce(sum(case t.transaction_type when 'income' then t.amount when 'expense' then -t.amount else 0 end) filter (where t.transaction_date <= ${to}), 0)::text as upto
    from app_personal_accounts a
    left join app_personal_transactions t on t.account_id = a.id and t.user_id = a.user_id
    where a.user_id = ${userId} and a.status = 'active' and a.created_at < (${to}::date + 1)
    group by a.id`))

  // Money in and out during the month by category (moving money between your own accounts is neither).
  const flow = rows<{ currency: string; type: string; category: string; total: string }>(await db.execute(sql`
    select a.currency, t.transaction_type as type, coalesce(nullif(t.category, ''), 'Uncategorised') as category, sum(t.amount)::text as total
    from app_personal_transactions t join app_personal_accounts a on a.id = t.account_id
    where t.user_id = ${userId} and a.status = 'active' and t.transaction_date between ${from} and ${to} and coalesce(t.category, '') <> ${TRANSFER}
    group by a.currency, t.transaction_type, category`))

  // What the person's companies paid them or they put in, during the month.
  const lines = rows<{ currency: string; amount: string }>(await db.execute(sql`
    select d.currency, l.amount::text as amount
    from app_distribution_lines l join app_distributions d on d.id = l.distribution_id
    where l.partner_user_id = ${userId} and l.status = 'paid' and d.status not in ('rejected', 'cancelled')
      and coalesce(l.paid_at, d.paid_at, d.created_at) >= ${from}::date and coalesce(l.paid_at, d.paid_at, d.created_at) < (${to}::date + 1)`))
  const events = rows<{ currency: string; kind: string; amount: string }>(await db.execute(sql`
    select currency, kind, amount::text as amount from app_personal_wealth_events where user_id = ${userId} and event_date between ${from} and ${to}`))

  // What they own and owe, as recorded now.
  const assets = await db.select().from(personalAssets).where(and(eq(personalAssets.userId, userId), eq(personalAssets.status, 'active'))) as Array<typeof personalAssets.$inferSelect>
  const properties = await db.select().from(personalProperties).where(and(eq(personalProperties.userId, userId), eq(personalProperties.status, 'active'))) as Array<typeof personalProperties.$inferSelect>
  const debts = await db.select().from(personalLiabilities).where(and(eq(personalLiabilities.userId, userId), eq(personalLiabilities.status, 'active'))) as Array<typeof personalLiabilities.$inferSelect>
  const stakes = await db.select({ workspaceId: entityOwnerships.workspaceId, percent: entityOwnerships.ownershipPercent }).from(entityOwnerships).where(and(eq(entityOwnerships.userId, userId), eq(entityOwnerships.status, 'active'))) as Array<{ workspaceId: string; percent: string }>
  const owned = stakes.length ? await db.select({ id: workspaces.id }).from(workspaces).where(and(inArray(workspaces.id, stakes.map((s) => s.workspaceId)), eq(workspaces.createdByUserId, userId))) as Array<{ id: string }> : []
  const stakeValue = new Map<string, bigint>()
  for (const s of stakes.filter((x) => owned.some((o) => o.id === x.workspaceId))) {
    const [valuation] = await db.select().from(entityValuations).where(eq(entityValuations.workspaceId, s.workspaceId)).orderBy(desc(entityValuations.asOf), desc(entityValuations.createdAt)).limit(1)
    if (valuation) bump(stakeValue, valuation.currency, (cents(valuation.amount) * BigInt(Math.round(Number(s.percent) * 100))) / 10000n)
  }

  const currencies = new Set<string>([...accounts.map((a) => a.currency), ...flow.map((f) => f.currency), ...lines.map((l) => l.currency), ...events.map((e) => e.currency), ...assets.map((a) => a.currency), ...properties.map((p) => p.currency), ...debts.map((d) => d.currency), ...stakeValue.keys()])
  const out: PersonalCurrencyFigures[] = []
  for (const currency of [...currencies].sort()) {
    const mine = accounts.filter((a) => a.currency === currency)
    const opening = mine.reduce((t, a) => t + cents(a.opening) + cents(a.before), 0n)
    const closing = mine.reduce((t, a) => t + cents(a.opening) + cents(a.upto), 0n)
    const income = new Map<string, bigint>(); const spending = new Map<string, bigint>()
    for (const f of flow.filter((x) => x.currency === currency)) bump(f.type === 'income' ? income : spending, f.category, cents(f.total))
    const inc = sorted(income); const spe = sorted(spending)
    const total = (l: Line[]) => l.reduce((t, x) => t + cents(x.amount), 0n)
    const sum = (list: Array<{ currency: string }>, pick: (x: any) => string) => list.filter((x) => x.currency === currency).reduce((t, x) => t + cents(pick(x)), 0n)
    const investments = sum(assets, (a) => a.currentValue)
    const property = sum(properties, (p) => p.currentValue)
    const mortgages = sum(properties, (p) => p.mortgageBalance)
    const owed = sum(debts, (d) => d.currentBalance)
    const stake = stakeValue.get(currency) ?? 0n
    const ev = (kind: string) => events.filter((e) => e.currency === currency && e.kind === kind).reduce((t, e) => t + cents(e.amount), 0n)
    const entry: PersonalCurrencyFigures = {
      currency,
      cash: { opening: fromCents(opening), closing: fromCents(closing), change: fromCents(closing - opening) },
      accounts: mine.map((a) => ({ label: a.name, amount: fromCents(cents(a.opening) + cents(a.upto)) })),
      income: { total: fromCents(total(inc)), lines: inc }, spending: { total: fromCents(total(spe)), lines: spe }, saved: fromCents(total(inc) - total(spe)),
      fromCompanies: { distributionsPaid: fromCents(lines.filter((l) => l.currency === currency).reduce((t, l) => t + cents(l.amount), 0n)), capitalPutIn: fromCents(ev('capital_contribution')), loansRepaid: fromCents(ev('loan_repayment')) },
      position: { investmentsAndOtherAssets: fromCents(investments), property: fromCents(property), mortgages: fromCents(mortgages), debts: fromCents(owed), companyStakes: fromCents(stake), netWorth: fromCents(closing + investments + property + stake - mortgages - owed) },
    }
    out.push(entry)
  }
  return { version: 1, kind: 'personal', period, from, to, person: { name: person?.name ?? 'You' }, generatedAt: now.toISOString(), currencies: out }
}

/** Every personal transaction of the month, as it stood when the statement was made. */
export async function personalDetail(userId: string, period: string, madeAt: Date, limit = 50_000) {
  const { from, to } = periodRange(period)
  const all = rows<{ date: string; account: string; currency: string; type: string; category: string; description: string; amount: string }>(await db.execute(sql`
    select t.transaction_date::text as date, a.name as account, a.currency, t.transaction_type as type, coalesce(t.category, '') as category, coalesce(t.description, '') as description, t.amount::text as amount
    from app_personal_transactions t join app_personal_accounts a on a.id = t.account_id
    where t.user_id = ${userId} and t.transaction_date between ${from} and ${to} and t.created_at <= ${madeAt.toISOString()}
    order by t.transaction_date, t.created_at limit ${limit + 1}`))
  return { rows: all.slice(0, limit), truncated: all.length > limit }
}

