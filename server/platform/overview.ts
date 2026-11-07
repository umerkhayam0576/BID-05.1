import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { clients, financeInvoices, memberships, platformAuditLogs, projects, userMfa, userSessions, users, workspaces } from '../db/app-schema'
import { isQuiet, lastActiveOf, listCompanies, PlatformActionError, QUIET_DAYS } from './companies'
import { subscriptionOf, subscriptionSummary } from './subscriptions'

/**
 * What the platform console shows: the numbers, one company in detail, and the people. Counts and totals only. Nothing from inside a
 * company (client names, files, messages, individual invoices) is ever returned here; that needs the company's own consent.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Invoices that were actually issued: a draft or a cancelled one is not money anybody is owed.
const ISSUED = sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled')`

interface MoneyRow { currency: string; invoiced: string; collected: string }

const sumMoney = (rows: MoneyRow[]) => rows.map((r) => ({
  currency: r.currency, invoiced: r.invoiced, collected: r.collected, outstanding: (Number(r.invoiced) - Number(r.collected)).toFixed(2),
}))

/** Monday of each of the last `n` weeks, oldest first, as YYYY-MM-DD (UTC). */
function lastWeeks(n: number): string[] {
  const now = new Date()
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)))
  return Array.from({ length: n }, (_, i) => new Date(monday.getTime() - (n - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10))
}

async function signupsByWeek(table: typeof users | typeof workspaces, weeks: string[]) {
  const rows = await db.select({ week: sql<string>`date_trunc('week', ${table.createdAt} at time zone 'UTC')::date::text`, n: sql<number>`count(*)::int` })
    .from(table).where(sql`${table.createdAt} >= ${weeks[0]}::date`).groupBy(sql`1`)
  const byWeek = new Map((rows as Array<{ week: string; n: number }>).map((r) => [r.week, r.n]))
  return weeks.map((week) => ({ week, count: byWeek.get(week) ?? 0 }))
}

export async function platformStats() {
  const weeks = lastWeeks(8)
  const { counts: companyCounts } = await listCompanies({ limit: 1 })
  const [u] = await db.select({
    total: sql<number>`count(*)::int`,
    active: sql<number>`count(*) filter (where ${users.status} = 'active')::int`,
    platformStaff: sql<number>`count(*) filter (where ${users.platformRole} is not null)::int`,
    last7: sql<number>`count(*) filter (where ${users.createdAt} >= now() - interval '7 days')::int`,
    last30: sql<number>`count(*) filter (where ${users.createdAt} >= now() - interval '30 days')::int`,
  }).from(users)
  const [{ n: twoStep }] = await db.select({ n: sql<number>`count(*)::int` }).from(userMfa).where(sql`${userMfa.enabledAt} is not null`)
  const [{ n: quiet }] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaces).where(sql`${workspaces.status} = 'active' and coalesce((select max(a.created_at) from app_audit_logs a where a.workspace_id = ${workspaces.id} and a.source = 'human' and a.action not like 'security.%' and a.action not like 'platform.%'), ${workspaces.createdAt}) < now() - make_interval(days => ${QUIET_DAYS})`)
  const [c] = await db.select({
    last7: sql<number>`count(*) filter (where ${workspaces.createdAt} >= now() - interval '7 days')::int`,
    last30: sql<number>`count(*) filter (where ${workspaces.createdAt} >= now() - interval '30 days')::int`,
  }).from(workspaces)
  const [m] = await db.select({
    staff: sql<number>`count(*) filter (where ${memberships.role} <> 'client')::int`,
    clientLogins: sql<number>`count(*) filter (where ${memberships.role} = 'client')::int`,
  }).from(memberships).where(eq(memberships.status, 'active'))
  const [{ n: clientRecords }] = await db.select({ n: sql<number>`count(*)::int` }).from(clients)
  const [{ n: projectCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(projects)
  const money = await db.select({ currency: financeInvoices.currency, invoiced: sql<string>`coalesce(sum(${financeInvoices.totalAmount}), 0)::numeric(16,2)::text`, collected: sql<string>`coalesce(sum(${financeInvoices.paidAmount}), 0)::numeric(16,2)::text` })
    .from(financeInvoices).where(ISSUED).groupBy(financeInvoices.currency)

  return {
    companies: { ...companyCounts, total: Object.values(companyCounts).reduce((a, b) => a + b, 0), registeredLast7Days: c.last7, registeredLast30Days: c.last30, quiet, quietDays: QUIET_DAYS },
    users: { total: u.total, active: u.active, platformStaff: u.platformStaff, registeredLast7Days: u.last7, registeredLast30Days: u.last30, twoStepOn: twoStep },
    usage: { staffSeats: m.staff, clientLogins: m.clientLogins, clientRecords, projects: projectCount },
    // What the companies themselves invoiced and collected from their own clients, per currency (never mixed). Totals only.
    companyMoney: sumMoney(money as MoneyRow[]).sort((a, b) => a.currency.localeCompare(b.currency)),
    subscriptions: await subscriptionSummary(),
    signups: { users: await signupsByWeek(users, weeks), companies: await signupsByWeek(workspaces, weeks) },
  }
}

export async function companyDetail(workspaceId: string) {
  if (!UUID.test(workspaceId)) throw new PlatformActionError(404, 'Company not found')
  const [company] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  if (!company) throw new PlatformActionError(404, 'Company not found')

  const people = await db.select({ userId: users.id, name: users.displayName, email: users.email, role: memberships.role, since: memberships.createdAt, accountStatus: users.status }).from(memberships)
    .innerJoin(users, eq(sql`${users.id}::text`, memberships.userId)).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active')))
  const owners = (people as Array<{ userId: string; name: string; email: string; role: string }>).filter((p) => p.role === 'owner')
  const byRole: Record<string, number> = {}
  for (const p of people as Array<{ role: string }>) byRole[p.role] = (byRole[p.role] ?? 0) + 1

  const [{ n: clientRecords }] = await db.select({ n: sql<number>`count(*)::int` }).from(clients).where(eq(clients.workspaceId, workspaceId))
  const [{ n: projectCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(projects).where(eq(projects.workspaceId, workspaceId))
  const [{ n: invoiceCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), ISSUED))
  const money = await db.select({ currency: financeInvoices.currency, invoiced: sql<string>`coalesce(sum(${financeInvoices.totalAmount}), 0)::numeric(16,2)::text`, collected: sql<string>`coalesce(sum(${financeInvoices.paidAmount}), 0)::numeric(16,2)::text` })
    .from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), ISSUED)).groupBy(financeInvoices.currency)

  const lastActive = (await lastActiveOf([workspaceId])).get(workspaceId) ?? company.createdAt
  const subscription = await subscriptionOf(workspaceId)
  const staff = (people as Array<{ role: string }>).filter((p) => p.role !== 'client').length
  const history = await db.select({ sequence: platformAuditLogs.sequence, createdAt: platformAuditLogs.createdAt, action: platformAuditLogs.action, actorUserId: platformAuditLogs.actorUserId, actorRole: platformAuditLogs.actorRole, reason: platformAuditLogs.reason, details: platformAuditLogs.details })
    .from(platformAuditLogs).where(eq(platformAuditLogs.targetId, workspaceId)).orderBy(desc(platformAuditLogs.sequence)).limit(20)

  return {
    id: company.id, name: company.name, country: company.country ?? null, currency: company.currency, legalStructure: company.legalStructure, industryType: company.industryType,
    status: company.status, statusReason: company.statusReason ?? null, statusChangedAt: company.statusChangedAt ?? null, createdAt: company.createdAt, lastActiveAt: lastActive, quiet: isQuiet(company.status, lastActive),
    owners: owners.map((o) => ({ userId: o.userId, name: o.name, email: o.email })),
    people: { staff, clientLogins: byRole.client ?? 0, byRole },
    // Who has an account in this company and in what role, newest first. Names and roles only: pay, reviews and documents stay private.
    members: (people as Array<{ userId: string; name: string; email: string; role: string; since: Date; accountStatus: string }>)
      .map((p) => ({ userId: p.userId, name: p.name, email: p.email, role: p.role, since: p.since, accountStatus: p.accountStatus }))
      .sort((a, b) => b.since.getTime() - a.since.getTime()).slice(0, 300),
    usage: { clientRecords, projects: projectCount, issuedInvoices: invoiceCount },
    money: sumMoney(money as MoneyRow[]),
    subscription: subscription ? { ...subscription, seatsUsed: staff } : null,
    history,
  }
}

export async function listUsers(opts: { search?: string; limit?: number; offset?: number } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200)
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0)
  const term = (opts.search ?? '').trim().slice(0, 100).replace(/[%_\\]/g, (ch) => `\\${ch}`)
  const where = term ? or(ilike(users.email, `%${term}%`), ilike(users.displayName, `%${term}%`)) : undefined
  const [{ n: total }] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(where)
  const rows = await db.select({ id: users.id, email: users.email, name: users.displayName, status: users.status, platformRole: users.platformRole, createdAt: users.createdAt })
    .from(users).where(where).orderBy(desc(users.createdAt)).limit(limit).offset(offset)
  const ids = (rows as Array<{ id: string }>).map((r) => r.id)

  const mfa = ids.length ? await db.select({ userId: userMfa.userId }).from(userMfa).where(and(inArray(userMfa.userId, ids), sql`${userMfa.enabledAt} is not null`)) : []
  const signedIn = ids.length ? await db.select({ userId: userSessions.userId, last: sql<Date>`max(${userSessions.createdAt})` }).from(userSessions).where(inArray(userSessions.userId, ids)).groupBy(userSessions.userId) : []
  const memberOf = ids.length ? await db.select({ userId: memberships.userId, companyId: workspaces.id, company: workspaces.name, role: memberships.role }).from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId)).where(and(inArray(memberships.userId, ids), eq(memberships.status, 'active'))) : []

  const twoStep = new Set((mfa as Array<{ userId: string }>).map((m) => m.userId))
  const last = new Map((signedIn as Array<{ userId: string; last: Date }>).map((s) => [s.userId, s.last]))
  const companiesOf = new Map<string, Array<{ id: string; name: string; role: string }>>()
  for (const m of memberOf as Array<{ userId: string; companyId: string; company: string; role: string }>) {
    const list = companiesOf.get(m.userId) ?? []
    list.push({ id: m.companyId, name: m.company, role: m.role })
    companiesOf.set(m.userId, list)
  }
  return {
    total,
    users: (rows as Array<{ id: string; email: string; name: string; status: string; platformRole: string | null; createdAt: Date }>).map((r) => {
      const list = companiesOf.get(r.id) ?? []
      return { ...r, twoStepOn: twoStep.has(r.id), lastSignIn: last.get(r.id) ?? null, companyCount: list.length, companies: list.slice(0, 5) }
    }),
  }
}
