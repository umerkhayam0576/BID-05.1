import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import {
  clients, companyLoans, financeAccounts, financeInvoices, financeTransactions, notifications, paymentRequests, projectAccess, projectDeliverables, projects, reminderTargets, reminders, users, workspaces,
} from '../db/app-schema'

/**
 * The home page of the phone app for the company's own people, in one request: what is due to be delivered, what is waiting on the client, today's reminders,
 * how the projects stand, and the whole money picture (cash, what came in and went out, where the money went, what clients owe). Every part is limited to
 * what the person may see: deliveries to the projects they work on (all of them for project managers), money to people with finance access.
 * Mounted at /api/home.
 */
export const homeRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100)
const money = (c: number) => (c / 100).toFixed(2)
const day = (d: Date) => d.toISOString().slice(0, 10)

function fail(res: Response, error: unknown) {
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[home]', message)
  return res.status(500).json({ error: 'Could not load your home page' })
}

/** Buckets for a deliverable, in the order a person should look at them. */
export function bucketOf(status: string, dueDate: string | null, today: string): string {
  if (status === 'accepted') return 'accepted'
  if (status === 'submitted') return 'awaiting_client'
  if (status === 'revision_requested') return 'revision'
  if (dueDate && dueDate < today) return 'overdue'
  if (dueDate === today) return 'due_today'
  if (status === 'internal_review' || status === 'approved_for_submission') return 'in_review'
  return 'upcoming'
}

async function deliveries(workspaceId: string, userId: string, seesAll: boolean, today: string) {
  const mine = seesAll ? null : (await db.select({ id: projectAccess.projectId }).from(projectAccess).where(eq(projectAccess.userId, userId))).map((r: { id: string }) => r.id)
  if (mine && !mine.length) return { counts: { overdue: 0, dueToday: 0, inReview: 0, awaitingClient: 0, revision: 0, deliveredThisWeek: 0, acceptedThisMonth: 0 }, items: [] }
  const rows = await db.select({
    id: projectDeliverables.id, title: projectDeliverables.title, status: projectDeliverables.status, dueDate: projectDeliverables.dueDate, projectId: projectDeliverables.projectId,
    submittedAt: projectDeliverables.submittedAt, acceptedAt: projectDeliverables.acceptedAt, projectName: projects.name, projectNumber: projects.projectNumber, responsible: users.displayName,
  }).from(projectDeliverables).innerJoin(projects, eq(projects.id, projectDeliverables.projectId))
    .leftJoin(users, sql`${users.id}::text = ${projectDeliverables.responsibleUserId}`)
    .where(and(eq(projectDeliverables.workspaceId, workspaceId), ne(projects.status, 'cancelled'), ...(mine ? [inArray(projectDeliverables.projectId, mine)] : [])))
  const weekAgo = new Date(Date.now() - 7 * 86_400_000)
  const monthAgo = new Date(Date.now() - 30 * 86_400_000)
  const counts = { overdue: 0, dueToday: 0, inReview: 0, awaitingClient: 0, revision: 0, deliveredThisWeek: 0, acceptedThisMonth: 0 }
  const order: Record<string, number> = { overdue: 0, due_today: 1, revision: 2, awaiting_client: 3, in_review: 4, upcoming: 5, accepted: 6 }
  const items: Array<{ id: string; title: string; status: string; bucket: string; dueDate: string | null; projectId: string; projectName: string; projectNumber: string | null; responsible: string | null; deliveredAt: string | null }> = []
  for (const r of rows as Array<typeof rows[number]>) {
    const bucket = bucketOf(r.status, r.dueDate, today)
    if (bucket === 'overdue') counts.overdue++
    if (bucket === 'due_today') counts.dueToday++
    if (bucket === 'in_review') counts.inReview++
    if (bucket === 'awaiting_client') counts.awaitingClient++
    if (bucket === 'revision') counts.revision++
    if (r.submittedAt && r.submittedAt >= weekAgo) counts.deliveredThisWeek++
    if (r.acceptedAt && r.acceptedAt >= monthAgo) counts.acceptedThisMonth++
    const recentlyAccepted = bucket === 'accepted' && r.acceptedAt && r.acceptedAt >= weekAgo
    if (bucket !== 'accepted' && bucket !== 'upcoming' || recentlyAccepted) {
      items.push({ id: r.id, title: r.title, status: r.status, bucket, dueDate: r.dueDate, projectId: r.projectId, projectName: r.projectName, projectNumber: r.projectNumber, responsible: r.responsible, deliveredAt: (r.submittedAt ?? r.acceptedAt)?.toISOString() ?? null })
    }
  }
  items.sort((a, b) => order[a.bucket] - order[b.bucket] || (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9'))
  return { counts, items: items.slice(0, 60) }
}

async function projectSummary(workspaceId: string, userId: string, seesAll: boolean, today: string) {
  const mine = seesAll ? null : (await db.select({ id: projectAccess.projectId }).from(projectAccess).where(eq(projectAccess.userId, userId))).map((r: { id: string }) => r.id)
  if (mine && !mine.length) return { byStatus: {}, late: [] }
  const rows = await db.select({ id: projects.id, name: projects.name, status: projects.status, dueDate: projects.dueDate }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), ...(mine ? [inArray(projects.id, mine)] : [])))
  const byStatus: Record<string, number> = {}
  const late: Array<{ id: string; name: string; dueDate: string; daysLate: number }> = []
  for (const r of rows as Array<{ id: string; name: string; status: string; dueDate: string | null }>) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1
    if (r.dueDate && r.dueDate < today && !['completed', 'cancelled'].includes(r.status)) late.push({ id: r.id, name: r.name, dueDate: r.dueDate, daysLate: Math.round((Date.parse(today) - Date.parse(r.dueDate)) / 86_400_000) })
  }
  late.sort((a, b) => b.daysLate - a.daysLate)
  return { byStatus, late: late.slice(0, 5) }
}

async function todaysReminders(workspaceId: string, userId: string) {
  const endOfToday = new Date(); endOfToday.setUTCHours(23, 59, 59, 999)
  const rows = await db.select({ id: reminders.id, title: reminders.title, dueAt: reminders.dueAt }).from(reminderTargets)
    .innerJoin(reminders, eq(reminders.id, reminderTargets.reminderId))
    .where(and(eq(reminderTargets.workspaceId, workspaceId), eq(reminderTargets.userId, userId), isNull(reminderTargets.doneAt), lte(reminders.dueAt, endOfToday)))
    .orderBy(asc(reminders.dueAt)).limit(20)
  const now = Date.now()
  return rows.map((r: { id: string; title: string; dueAt: Date }) => ({ id: r.id, title: r.title, dueAt: r.dueAt.toISOString(), overdue: r.dueAt.getTime() < now }))
}

/** The money picture in the company's main currency; other currencies are listed on their own and never converted. */
async function finance(workspaceId: string, today: string, mainCurrency: string) {
  const now = new Date()
  const firstOfMonth = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
  const since = day(firstOfMonth(5))
  const monthKey = (d: Date) => d.toISOString().slice(0, 7)

  const accounts = await db.select({ id: financeAccounts.id, name: financeAccounts.name, type: financeAccounts.accountType, currency: financeAccounts.currency, balance: financeAccounts.currentBalance }).from(financeAccounts)
    .where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active'))).orderBy(asc(financeAccounts.name))
  const currencies = [...new Set([mainCurrency, ...accounts.map((a: { currency: string }) => a.currency)])]

  const flows = await db.select({
    currency: financeAccounts.currency, month: sql<string>`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`,
    moneyIn: sql<string>`coalesce(sum(case when ${financeTransactions.amount} > 0 then ${financeTransactions.amount} else 0 end), 0)::text`,
    moneyOut: sql<string>`coalesce(sum(case when ${financeTransactions.amount} < 0 then -${financeTransactions.amount} else 0 end), 0)::text`,
  }).from(financeTransactions).innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
    .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.status, 'posted'), ne(financeTransactions.transactionType, 'transfer'), gte(financeTransactions.transactionDate, since)))
    .groupBy(financeAccounts.currency, sql`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`)

  // Where the money went (and where it came from) this month and last month, by the category it was recorded under.
  const thisMonth = day(firstOfMonth(0))
  const lastMonth = day(firstOfMonth(1))
  const byCategory = await db.select({
    currency: financeAccounts.currency, month: sql<string>`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`, category: sql<string>`coalesce(nullif(${financeTransactions.category}, ''), 'Uncategorised')`,
    moneyIn: sql<string>`coalesce(sum(case when ${financeTransactions.amount} > 0 then ${financeTransactions.amount} else 0 end), 0)::text`,
    moneyOut: sql<string>`coalesce(sum(case when ${financeTransactions.amount} < 0 then -${financeTransactions.amount} else 0 end), 0)::text`,
  }).from(financeTransactions).innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
    .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.status, 'posted'), ne(financeTransactions.transactionType, 'transfer'), gte(financeTransactions.transactionDate, lastMonth)))
    .groupBy(financeAccounts.currency, sql`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`, sql`coalesce(nullif(${financeTransactions.category}, ''), 'Uncategorised')`)

  const open = await db.select({ id: financeInvoices.id, number: financeInvoices.invoiceNumber, clientId: financeInvoices.clientId, currency: financeInvoices.currency, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, dueDate: financeInvoices.dueDate }).from(financeInvoices)
    .where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled', 'paid')`))
  const clientNames = new Map<string, string>((await db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.workspaceId, workspaceId))).map((c: { id: string; name: string }) => [c.id, c.name]))
  const payables = await db.select({ currency: paymentRequests.currency, amount: paymentRequests.amount }).from(paymentRequests).where(and(eq(paymentRequests.workspaceId, workspaceId), inArray(paymentRequests.status, ['pending', 'approved'])))
  const loans = await db.select({ currency: companyLoans.currency, balance: companyLoans.currentBalance }).from(companyLoans).where(and(eq(companyLoans.workspaceId, workspaceId), eq(companyLoans.status, 'active')))

  const months = Array.from({ length: 6 }, (_, i) => monthKey(firstOfMonth(5 - i)))
  const per = currencies.map((currency) => {
    const cash = accounts.filter((a: { currency: string }) => a.currency === currency).reduce((t: number, a: { balance: string }) => t + cents(a.balance), 0)
    const series = months.map((month) => { const f = flows.find((x: { currency: string; month: string }) => x.currency === currency && x.month === month); return { month, moneyIn: f?.moneyIn ?? '0', moneyOut: f?.moneyOut ?? '0', net: money(cents(f?.moneyIn) - cents(f?.moneyOut)) } })
    const cur = series[series.length - 1]
    const prev = series[series.length - 2]
    const cats = (month: string) => byCategory.filter((c: { currency: string; month: string }) => c.currency === currency && c.month === month)
    const out = cats(thisMonth.slice(0, 7)).filter((c: { moneyOut: string }) => cents(c.moneyOut) > 0).map((c: { category: string; moneyOut: string }) => ({ category: c.category, amount: c.moneyOut })).sort((a: { amount: string }, b: { amount: string }) => cents(b.amount) - cents(a.amount)).slice(0, 8)
    const inn = cats(thisMonth.slice(0, 7)).filter((c: { moneyIn: string }) => cents(c.moneyIn) > 0).map((c: { category: string; moneyIn: string }) => ({ category: c.category, amount: c.moneyIn })).sort((a: { amount: string }, b: { amount: string }) => cents(b.amount) - cents(a.amount)).slice(0, 5)
    const inv = open.filter((i: { currency: string }) => i.currency === currency)
    const owing = inv.map((i: { id: string; number: string; clientId: string | null; total: string; paid: string; dueDate: string | null }) => ({ ...i, balance: Math.max(0, cents(i.total) - cents(i.paid)) })).filter((i: { balance: number }) => i.balance > 0)
    const age = { current: 0, d1_30: 0, d31_60: 0, d61_plus: 0 }
    for (const i of owing as Array<{ balance: number; dueDate: string | null }>) {
      const late = i.dueDate && i.dueDate < today ? Math.round((Date.parse(today) - Date.parse(i.dueDate)) / 86_400_000) : 0
      if (late <= 0) age.current += i.balance; else if (late <= 30) age.d1_30 += i.balance; else if (late <= 60) age.d31_60 += i.balance; else age.d61_plus += i.balance
    }
    const byClient = new Map<string, { client: string; amount: number; overdue: number }>()
    for (const i of owing as Array<{ clientId: string | null; balance: number; dueDate: string | null }>) {
      const key = i.clientId ?? 'none'
      const e = byClient.get(key) ?? { client: String((i.clientId && clientNames.get(i.clientId)) || 'No client'), amount: 0, overdue: 0 }
      e.amount += i.balance; if (i.dueDate && i.dueDate < today) e.overdue += i.balance
      byClient.set(key, e)
    }
    const totalOwed = owing.reduce((t: number, i: { balance: number }) => t + i.balance, 0)
    const toPay = payables.filter((p: { currency: string }) => p.currency === currency).reduce((t: number, p: { amount: string }) => t + cents(p.amount), 0)
    const loan = loans.filter((l: { currency: string }) => l.currency === currency).reduce((t: number, l: { balance: string }) => t + cents(l.balance), 0)
    const avgOut = series.slice(-3).reduce((t, m) => t + cents(m.moneyOut), 0) / 3
    return {
      currency, cash: money(cash), months: series,
      thisMonth: { moneyIn: cur.moneyIn, moneyOut: cur.moneyOut, net: cur.net }, lastMonth: { moneyIn: prev.moneyIn, moneyOut: prev.moneyOut, net: prev.net },
      spendingByCategory: out.map((c: { category: string; amount: string }) => ({ category: c.category, amount: c.amount })), incomeByCategory: inn.map((c: { category: string; amount: string }) => ({ category: c.category, amount: c.amount })),
      receivables: { total: money(totalOwed), overdue: money(age.d1_30 + age.d31_60 + age.d61_plus), ageing: { current: money(age.current), days1to30: money(age.d1_30), days31to60: money(age.d31_60), days61plus: money(age.d61_plus) }, topClients: [...byClient.values()].sort((a, b) => b.amount - a.amount).slice(0, 5).map((c) => ({ client: c.client, amount: money(c.amount), overdue: money(c.overdue) })) },
      agreedToPay: money(toPay), loansOutstanding: money(loan), runwayMonths: avgOut > 0 ? Math.round((cash / avgOut) * 10) / 10 : null,
    }
  })
  return { mainCurrency, accounts: accounts.map((a: { id: string; name: string; type: string; currency: string; balance: string }) => ({ id: a.id, name: a.name, type: a.type, currency: a.currency, balance: a.balance })), currencies: per }
}

homeRoutes.get('/', async (req: Request, res: Response) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!UUID.test(workspaceId)) return res.status(workspaceId ? 403 : 400).json({ error: workspaceId ? 'Active workspace membership required' : 'workspaceId is required' })
    const ctx = await resolveAuthorizationContext(req, workspaceId)
    if (ctx.membershipRole === 'client') return res.status(403).json({ error: 'Permission denied: this page is for the company\'s own people' })
    const today = day(new Date())
    const seesAllProjects = ctx.permissions.includes('projects.manage') || ctx.membershipRole === 'owner' || ctx.membershipRole === 'admin'
    const canFinance = ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage')
    const [company] = await db.select({ name: workspaces.name, currency: workspaces.currency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const [unread] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, ctx.userId), isNull(notifications.readAt)))
    const [deliveryBoard, projectBoard, remindersToday, money_] = await Promise.all([
      deliveries(workspaceId, ctx.userId, seesAllProjects, today),
      projectSummary(workspaceId, ctx.userId, seesAllProjects, today),
      todaysReminders(workspaceId, ctx.userId),
      canFinance ? finance(workspaceId, today, company?.currency ?? 'USD') : Promise.resolve(null),
    ])
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ today, company: company?.name ?? '', unreadNotifications: unread?.n ?? 0, deliveries: deliveryBoard, projects: projectBoard, reminders: remindersToday, finance: money_, can: { seeMoney: canFinance, manageProjects: seesAllProjects } })
  } catch (error) { return fail(res, error) }
})
