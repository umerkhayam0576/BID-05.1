import { asc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { companySubscriptions, platformPlans, workspaces } from '../db/app-schema'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * Plans and company subscriptions. This records what each company has agreed to pay Refay Management so the platform can see who pays what;
 * nothing here charges a card. A subscription keeps its own copy of the price, so editing a plan never changes an existing company.
 */

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'cancelled'] as const
export type SubscriptionStatus = typeof SUBSCRIPTION_STATUSES[number]
const INTERVALS = ['month', 'year'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_PRICE = 10_000_000

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const today = () => new Date().toISOString().slice(0, 10)

function money(value: unknown, label: string): string {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_PRICE) throw new PlatformActionError(400, `${label} must be a number from 0 to ${MAX_PRICE.toLocaleString('en-US')}`)
  return n.toFixed(2)
}
function currencyCode(value: unknown): string {
  // Checked as typed: cutting it to 3 letters first would let "DOLLARS" through as "DOL".
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(code)) throw new PlatformActionError(400, 'Currency must be a 3-letter code such as USD')
  return code
}
function optionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value))) throw new PlatformActionError(400, `${label} must be a date like 2026-12-31`)
  return value
}

function storageLimit(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw new PlatformActionError(400, 'Storage limit must be a whole number of megabytes, or empty for the default')
  return n
}

export async function listPlans(includeRetired = true) {
  const rows = await db.select().from(platformPlans).where(includeRetired ? undefined : eq(platformPlans.status, 'active')).orderBy(asc(platformPlans.status), asc(platformPlans.priceAmount), asc(platformPlans.name))
  const usage = await db.select({ planId: companySubscriptions.planId, n: sql<number>`count(*)::int` }).from(companySubscriptions).where(sql`${companySubscriptions.status} <> 'cancelled'`).groupBy(companySubscriptions.planId)
  const used = new Map((usage as Array<{ planId: string; n: number }>).map((u) => [u.planId, u.n]))
  return (rows as Array<typeof platformPlans.$inferSelect>).map((p) => ({ ...p, companies: used.get(p.id) ?? 0 }))
}

export async function createPlan(actor: PlatformIdentity, body: Record<string, unknown>) {
  const code = clean(body.code, 40).toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(code)) throw new PlatformActionError(400, 'Code must be 2 to 40 letters, numbers, dashes or underscores, such as "starter"')
  const name = clean(body.name, 80)
  if (!name) throw new PlatformActionError(400, 'Give the plan a name')
  const interval = body.billingInterval === undefined ? 'month' : body.billingInterval
  if (!INTERVALS.includes(interval as typeof INTERVALS[number])) throw new PlatformActionError(400, 'Billing interval must be month or year')
  const seatLimit = body.seatLimit === undefined || body.seatLimit === null || body.seatLimit === '' ? null : Number(body.seatLimit)
  if (seatLimit !== null && (!Number.isInteger(seatLimit) || seatLimit < 1 || seatLimit > 100_000)) throw new PlatformActionError(400, 'Seat limit must be a whole number, or empty for no limit')
  const values = { code, name, description: clean(body.description, 500) || null, priceAmount: money(body.priceAmount ?? 0, 'Price'), currency: currencyCode(body.currency ?? 'USD'), billingInterval: interval as string, seatLimit, storageLimitMb: storageLimit(body.storageLimitMb), createdByUserId: actor.userId }
  try {
    return await db.transaction(async (tx: any) => {
      const [plan] = await tx.insert(platformPlans).values(values).returning()
      await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.plan_created', targetType: 'plan', targetId: plan.id, details: { code, name, price: values.priceAmount, currency: values.currency, interval } }, tx)
      return plan
    })
  } catch (error: any) {
    if (error?.cause?.code === '23505' || /unique/i.test(String(error?.cause?.message ?? error?.message))) throw new PlatformActionError(409, `A plan with the code "${code}" already exists`)
    throw error
  }
}

export async function updatePlan(actor: PlatformIdentity, id: string, body: Record<string, unknown>) {
  if (!UUID.test(id)) throw new PlatformActionError(404, 'Plan not found')
  return db.transaction(async (tx: any) => {
    const [before] = await tx.select().from(platformPlans).where(eq(platformPlans.id, id)).for('update').limit(1)
    if (!before) throw new PlatformActionError(404, 'Plan not found')
    const changes: Record<string, unknown> = {}
    if (body.name !== undefined) { const name = clean(body.name, 80); if (!name) throw new PlatformActionError(400, 'Give the plan a name'); changes.name = name }
    if (body.description !== undefined) changes.description = clean(body.description, 500) || null
    if (body.priceAmount !== undefined) changes.priceAmount = money(body.priceAmount, 'Price')
    if (body.currency !== undefined) changes.currency = currencyCode(body.currency)
    if (body.billingInterval !== undefined) { if (!INTERVALS.includes(body.billingInterval as typeof INTERVALS[number])) throw new PlatformActionError(400, 'Billing interval must be month or year'); changes.billingInterval = body.billingInterval }
    if (body.seatLimit !== undefined) {
      const limit = body.seatLimit === null || body.seatLimit === '' ? null : Number(body.seatLimit)
      if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100_000)) throw new PlatformActionError(400, 'Seat limit must be a whole number, or empty for no limit')
      changes.seatLimit = limit
    }
    if (body.storageLimitMb !== undefined) changes.storageLimitMb = storageLimit(body.storageLimitMb)
    if (body.status !== undefined) { if (body.status !== 'active' && body.status !== 'retired') throw new PlatformActionError(400, 'Status must be active or retired'); changes.status = body.status }
    if (Object.keys(changes).length === 0) throw new PlatformActionError(400, 'Nothing to change')
    const [plan] = await tx.update(platformPlans).set({ ...changes, updatedAt: new Date() }).where(eq(platformPlans.id, id)).returning()
    const diff: Record<string, { from: unknown; to: unknown }> = {}
    for (const key of Object.keys(changes)) diff[key] = { from: (before as any)[key], to: (plan as any)[key] }
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.plan_changed', targetType: 'plan', targetId: id, details: { code: before.code, changes: diff, note: 'Existing subscriptions keep the price they agreed to' } }, tx)
    return plan
  })
}

export async function subscriptionOf(workspaceId: string) {
  const [row] = await db.select({
    id: companySubscriptions.id, planId: companySubscriptions.planId, planName: platformPlans.name, planCode: platformPlans.code, seatLimit: platformPlans.seatLimit, storageLimitMb: platformPlans.storageLimitMb,
    status: companySubscriptions.status, priceAmount: companySubscriptions.priceAmount, currency: companySubscriptions.currency, billingInterval: companySubscriptions.billingInterval,
    startedOn: companySubscriptions.startedOn, trialEndsOn: companySubscriptions.trialEndsOn, renewsOn: companySubscriptions.renewsOn, cancelledOn: companySubscriptions.cancelledOn, note: companySubscriptions.note,
  }).from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).where(eq(companySubscriptions.workspaceId, workspaceId)).limit(1)
  return row ?? null
}

/** Puts a company on a plan, or changes its status, price, renewal date or note. */
export async function setSubscription(actor: PlatformIdentity, workspaceId: string, body: Record<string, unknown>) {
  if (!UUID.test(workspaceId)) throw new PlatformActionError(404, 'Company not found')
  await db.transaction(async (tx: any) => {
    const [company] = await tx.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update').limit(1)
    if (!company) throw new PlatformActionError(404, 'Company not found')
    const [existing] = await tx.select().from(companySubscriptions).where(eq(companySubscriptions.workspaceId, workspaceId)).limit(1)

    const planId = body.planId === undefined ? existing?.planId : body.planId
    if (typeof planId !== 'string' || !UUID.test(planId)) throw new PlatformActionError(400, 'Choose a plan')
    const [plan] = await tx.select().from(platformPlans).where(eq(platformPlans.id, planId)).limit(1)
    if (!plan) throw new PlatformActionError(404, 'Plan not found')
    const changingPlan = !existing || existing.planId !== planId
    if (changingPlan && plan.status !== 'active') throw new PlatformActionError(409, 'That plan is retired. Choose an active plan')

    const status = body.status === undefined ? (existing?.status ?? 'active') : body.status
    if (!SUBSCRIPTION_STATUSES.includes(status as SubscriptionStatus)) throw new PlatformActionError(400, `Status must be one of: ${SUBSCRIPTION_STATUSES.join(', ')}`)

    // A new plan brings its price unless one is given; the same plan keeps the price the company already agreed to.
    const price = body.priceAmount !== undefined ? money(body.priceAmount, 'Price') : (changingPlan || !existing ? plan.priceAmount : existing.priceAmount)
    const currency = body.currency !== undefined ? currencyCode(body.currency) : (changingPlan || !existing ? plan.currency : existing.currency)
    const interval = changingPlan || !existing ? plan.billingInterval : existing.billingInterval
    const trialEndsOn = body.trialEndsOn !== undefined ? optionalDate(body.trialEndsOn, 'Trial end') : (existing?.trialEndsOn ?? null)
    const renewsOn = body.renewsOn !== undefined ? optionalDate(body.renewsOn, 'Renewal date') : (existing?.renewsOn ?? null)
    const note = body.note !== undefined ? (clean(body.note, 500) || null) : (existing?.note ?? null)
    if (status === 'trialing' && !trialEndsOn) throw new PlatformActionError(400, 'A trial needs an end date')
    const cancelledOn = status === 'cancelled' ? (existing?.cancelledOn ?? today()) : null

    const values = { planId, status, priceAmount: price, currency, billingInterval: interval, trialEndsOn, renewsOn, cancelledOn, note, updatedByUserId: actor.userId, updatedAt: new Date() }
    if (existing) await tx.update(companySubscriptions).set(values).where(eq(companySubscriptions.id, existing.id))
    else await tx.insert(companySubscriptions).values({ ...values, workspaceId, startedOn: today() })

    await appendPlatformEvent({
      actorUserId: actor.userId, actorRole: actor.role, action: existing ? 'platform.subscription_changed' : 'platform.subscription_created', targetType: 'workspace', targetId: workspaceId,
      details: { company: company.name, plan: plan.code, status, price, currency, interval, ...(existing ? { previous: { planId: existing.planId, status: existing.status, price: existing.priceAmount, currency: existing.currency } } : {}) },
    }, tx)
  })
  return subscriptionOf(workspaceId)
}

/** Revenue picture across the platform: how many companies are in each state and what they pay per month, per currency (never mixed). */
export async function subscriptionSummary() {
  const byStatus = await db.select({ status: companySubscriptions.status, n: sql<number>`count(*)::int` }).from(companySubscriptions).groupBy(companySubscriptions.status)
  const counts: Record<SubscriptionStatus, number> = { trialing: 0, active: 0, past_due: 0, cancelled: 0 }
  for (const row of byStatus as Array<{ status: string; n: number }>) if (row.status in counts) counts[row.status as SubscriptionStatus] = row.n

  const monthly = sql<string>`coalesce(sum(case when ${companySubscriptions.billingInterval} = 'year' then ${companySubscriptions.priceAmount} / 12 else ${companySubscriptions.priceAmount} end), 0)::numeric(14,2)::text`
  const byCurrency = await db.select({ currency: companySubscriptions.currency, status: companySubscriptions.status, monthly }).from(companySubscriptions)
    .where(sql`${companySubscriptions.status} in ('active', 'past_due')`).groupBy(companySubscriptions.currency, companySubscriptions.status)
  const revenue = new Map<string, { currency: string; mrr: number; atRisk: number }>()
  for (const row of byCurrency as Array<{ currency: string; status: string; monthly: string }>) {
    const entry = revenue.get(row.currency) ?? { currency: row.currency, mrr: 0, atRisk: 0 }
    if (row.status === 'active') entry.mrr += Number(row.monthly)
    else entry.atRisk += Number(row.monthly)
    revenue.set(row.currency, entry)
  }
  const [{ n: withoutPlan }] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaces).where(sql`not exists (select 1 from ${companySubscriptions} s where s.workspace_id = ${workspaces.id})`)
  // Paying = on an active subscription with a real price (a free deal is active but not paying).
  const [{ n: paying }] = await db.select({ n: sql<number>`count(*)::int` }).from(companySubscriptions).where(sql`${companySubscriptions.status} = 'active' and ${companySubscriptions.priceAmount} > 0`)

  // Each plan: how many companies are in each state and what the paying ones add up to per month (in the currency they pay in).
  const grouped = await db.select({ planId: companySubscriptions.planId, status: companySubscriptions.status, currency: companySubscriptions.currency, n: sql<number>`count(*)::int`, monthly })
    .from(companySubscriptions).groupBy(companySubscriptions.planId, companySubscriptions.status, companySubscriptions.currency)
  const everyPlan = await listPlans(true)
  const byPlan = everyPlan.map((plan) => {
    const rows = (grouped as Array<{ planId: string; status: string; currency: string; n: number; monthly: string }>).filter((g) => g.planId === plan.id)
    const count = (status: string) => rows.filter((g) => g.status === status).reduce((a, g) => a + g.n, 0)
    const perCurrency = new Map<string, number>()
    for (const g of rows) if (g.status === 'active') perCurrency.set(g.currency, (perCurrency.get(g.currency) ?? 0) + Number(g.monthly))
    return {
      planId: plan.id, name: plan.name, code: plan.code, planStatus: plan.status, price: plan.priceAmount, currency: plan.currency, interval: plan.billingInterval,
      active: count('active'), trialing: count('trialing'), pastDue: count('past_due'), cancelled: count('cancelled'),
      monthly: [...perCurrency.entries()].map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
    }
  })
  return {
    counts,
    payingCompanies: paying as number,
    byPlan,
    companiesWithoutPlan: withoutPlan as number,
    revenue: [...revenue.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map((r) => ({ currency: r.currency, monthlyRecurring: r.mrr.toFixed(2), yearlyRecurring: (r.mrr * 12).toFixed(2), pastDueMonthly: r.atRisk.toFixed(2) })),
  }
}
