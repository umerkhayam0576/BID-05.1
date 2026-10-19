import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { getAuthenticatedUserId } from '../auth/middleware'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import {
  auditLogs, companyLoans, employees, financeAccounts, financeInvoices, financeTransactions, groupCompanies,
  groupMembers, groups, hrLeaveRequests, hrPayrollRuns, memberships, users, workspaces,
} from '../db/app-schema'

/**
 * Multi-company owner command center.
 *
 * A group can see SUMMARIES of a company only after that company's owner has agreed (an active
 * group_companies row). Group access never grants membership of the company, never shows individual
 * people or records, never merges money across currencies, and every view is written to the company's
 * own audit trail. The company owner can withdraw consent at any time.
 */
export const groupRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  if (err?.message === 'Authentication required') return res.status(401).json({ error: err.message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: err.message })
  return res.status(500).json({ error: fallback })
}

const id = (value: unknown, label = 'Not found'): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(text)) throw new HttpError(404, label)
  return text
}

type GroupRole = 'group_owner' | 'group_admin' | 'group_viewer'

async function groupRole(groupId: string, userId: string): Promise<GroupRole | null> {
  const [row] = await db.select({ role: groupMembers.role }).from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId))).limit(1)
  return (row?.role as GroupRole | undefined) ?? null
}

async function requireGroupRole(req: Request, groupId: string, allowed: GroupRole[]): Promise<{ userId: string; role: GroupRole }> {
  const userId = getAuthenticatedUserId(req)
  const role = await groupRole(groupId, userId)
  // Non-members get the same answer as a group that does not exist.
  if (!role) throw new HttpError(404, 'Group not found')
  if (!allowed.includes(role)) throw new HttpError(403, 'Permission denied: your group role does not allow this')
  return { userId, role }
}

async function isCompanyOwner(userId: string, workspaceId: string): Promise<boolean> {
  const [row] = await db.select({ id: memberships.id }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active'), eq(memberships.role, 'owner'))).limit(1)
  return !!row
}

async function companyOwnerIds(workspaceId: string): Promise<string[]> {
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), eq(memberships.role, 'owner')))
  return rows.map((row: { userId: string }) => row.userId)
}

/* ------------------------------------------------------------------ groups and members */

groupRoutes.post('/', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : ''
    if (!name) throw new HttpError(400, 'A group needs a name')
    const group = await db.transaction(async (tx: any) => {
      const [created] = await tx.insert(groups).values({ name, createdByUserId: userId }).returning()
      await tx.insert(groupMembers).values({ groupId: created.id, userId, role: 'group_owner' })
      return created
    })
    return res.status(201).json({ id: group.id, name: group.name })
  } catch (error) { return fail(res, error, 'Failed to create the group') }
})

groupRoutes.get('/', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const rows = await db.select({ id: groups.id, name: groups.name, role: groupMembers.role })
      .from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(eq(groupMembers.userId, userId), eq(groups.status, 'active')))
    return res.json({ groups: rows })
  } catch (error) { return fail(res, error, 'Failed to load groups') }
})

/** Company owners see which groups can view their company, and can withdraw consent. Registered before /:id. */
groupRoutes.get('/company-links', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const workspaceId = id(req.query.workspaceId, 'Active workspace membership required')
    if (!(await isCompanyOwner(userId, workspaceId))) throw new HttpError(403, 'Permission denied: only the company owner can see group access')
    const rows = await db.select({ linkId: groupCompanies.id, status: groupCompanies.status, groupId: groups.id, groupName: groups.name, createdAt: groupCompanies.createdAt, approvedAt: groupCompanies.approvedAt })
      .from(groupCompanies).innerJoin(groups, eq(groups.id, groupCompanies.groupId))
      .where(eq(groupCompanies.workspaceId, workspaceId)).orderBy(desc(groupCompanies.createdAt))
    return res.json({ links: rows })
  } catch (error) { return fail(res, error, 'Failed to load group access') }
})

groupRoutes.get('/:groupId', async (req, res) => {
  try {
    const groupId = id(req.params.groupId, 'Group not found')
    const { role } = await requireGroupRole(req, groupId, ['group_owner', 'group_admin', 'group_viewer'])
    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1)
    const members = await db.select({ userId: groupMembers.userId, role: groupMembers.role, name: users.displayName, email: users.email })
      .from(groupMembers).innerJoin(users, sql`${users.id}::text = ${groupMembers.userId}`).where(eq(groupMembers.groupId, groupId))
    const links = await db.select({ linkId: groupCompanies.id, workspaceId: groupCompanies.workspaceId, status: groupCompanies.status, name: workspaces.name })
      .from(groupCompanies).innerJoin(workspaces, eq(workspaces.id, groupCompanies.workspaceId)).where(eq(groupCompanies.groupId, groupId))
    return res.json({
      group: { id: group.id, name: group.name },
      yourRole: role,
      members: role === 'group_owner' ? members : members.map((m: { userId: string; role: string; name: string }) => ({ userId: m.userId, role: m.role, name: m.name })),
      companies: links,
    })
  } catch (error) { return fail(res, error, 'Failed to load the group') }
})

groupRoutes.post('/:groupId/members', async (req, res) => {
  try {
    const groupId = id(req.params.groupId, 'Group not found')
    await requireGroupRole(req, groupId, ['group_owner'])
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
    const role = req.body?.role
    if (!['group_owner', 'group_admin', 'group_viewer'].includes(role)) throw new HttpError(400, 'role must be group_owner, group_admin or group_viewer')
    const [user] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1)
    if (!user) throw new HttpError(404, 'No user with that email address. They must create an account first.')
    await db.insert(groupMembers).values({ groupId, userId: user.id, role })
      .onConflictDoUpdate({ target: [groupMembers.groupId, groupMembers.userId], set: { role } })
    return res.status(201).json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to add the member') }
})

groupRoutes.delete('/:groupId/members/:userId', async (req, res) => {
  try {
    const groupId = id(req.params.groupId, 'Group not found')
    await requireGroupRole(req, groupId, ['group_owner'])
    const target = String(req.params.userId)
    const owners = await db.select({ userId: groupMembers.userId }).from(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.role, 'group_owner')))
    if (owners.length === 1 && owners[0].userId === target) throw new HttpError(409, 'A group must keep at least one owner')
    const removed = await db.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, target))).returning({ id: groupMembers.id })
    if (removed.length === 0) throw new HttpError(404, 'Member not found')
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to remove the member') }
})

/* ------------------------------------------------------------------ consent to view a company */

groupRoutes.post('/:groupId/companies', async (req, res) => {
  try {
    const groupId = id(req.params.groupId, 'Group not found')
    const { userId } = await requireGroupRole(req, groupId, ['group_owner', 'group_admin'])
    const workspaceId = id(req.body?.workspaceId, 'Company not found')
    const [workspace] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    if (!workspace) throw new HttpError(404, 'Company not found')

    const [existing] = await db.select().from(groupCompanies).where(and(eq(groupCompanies.groupId, groupId), eq(groupCompanies.workspaceId, workspaceId))).limit(1)
    if (existing && existing.status === 'active') throw new HttpError(409, 'This company is already linked')
    const ownerHere = await isCompanyOwner(userId, workspaceId)
    const status = ownerHere ? 'active' : 'pending'
    const values = {
      status, requestedByUserId: userId,
      approvedByUserId: ownerHere ? userId : null, approvedAt: ownerHere ? new Date() : null,
      revokedByUserId: null, revokedAt: null,
    }
    const [link] = existing
      ? await db.update(groupCompanies).set(values).where(eq(groupCompanies.id, existing.id)).returning()
      : await db.insert(groupCompanies).values({ groupId, workspaceId, ...values }).returning()

    const [group] = await db.select({ name: groups.name }).from(groups).where(eq(groups.id, groupId)).limit(1)
    await recordAudit(req, { workspaceId, action: ownerHere ? 'group.access_granted' : 'group.access_requested', entityType: 'group', entityId: groupId, after: { groupName: group.name } })
    if (!ownerHere) {
      await notifyUsers(workspaceId, await companyOwnerIds(workspaceId), {
        type: 'security', title: 'A group asked to view your company', body: `${group.name} asked for access to company summaries. Review it under group access.`, entityType: 'group_link', entityId: link.id,
      })
    }
    return res.status(201).json({ linkId: link.id, status })
  } catch (error) { return fail(res, error, 'Failed to link the company') }
})

groupRoutes.post('/links/:linkId/approve', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const linkId = id(req.params.linkId, 'Request not found')
    const [link] = await db.select().from(groupCompanies).where(eq(groupCompanies.id, linkId)).limit(1)
    // Only the company's owner may even learn that the request exists.
    if (!link || !(await isCompanyOwner(userId, link.workspaceId))) throw new HttpError(404, 'Request not found')
    if (link.status !== 'pending') throw new HttpError(409, 'This request is no longer pending')
    await db.update(groupCompanies).set({ status: 'active', approvedByUserId: userId, approvedAt: new Date() }).where(eq(groupCompanies.id, linkId))
    const [group] = await db.select({ name: groups.name }).from(groups).where(eq(groups.id, link.groupId)).limit(1)
    await recordAudit(req, { workspaceId: link.workspaceId, action: 'group.access_granted', entityType: 'group', entityId: link.groupId, after: { groupName: group.name } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to approve the request') }
})

groupRoutes.post('/links/:linkId/revoke', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    const linkId = id(req.params.linkId, 'Link not found')
    const [link] = await db.select().from(groupCompanies).where(eq(groupCompanies.id, linkId)).limit(1)
    if (!link) throw new HttpError(404, 'Link not found')
    const companyOwner = await isCompanyOwner(userId, link.workspaceId)
    const groupOwner = (await groupRole(link.groupId, userId)) === 'group_owner'
    if (!companyOwner && !groupOwner) throw new HttpError(404, 'Link not found')
    if (link.status === 'revoked') throw new HttpError(409, 'Already revoked')
    await db.update(groupCompanies).set({ status: 'revoked', revokedByUserId: userId, revokedAt: new Date() }).where(eq(groupCompanies.id, linkId))
    await recordAudit(req, { workspaceId: link.workspaceId, action: 'group.access_revoked', entityType: 'group', entityId: link.groupId, after: { by: companyOwner ? 'company_owner' : 'group_owner' } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to revoke access') }
})

/* ------------------------------------------------------------------ overview */

type MoneyByCurrency = Record<string, number>

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100)
function addTo(map: MoneyByCurrency, currency: string, amountCents: number) {
  map[currency] = (map[currency] ?? 0) + amountCents
}
const toMoney = (map: MoneyByCurrency): Record<string, string> =>
  Object.fromEntries(Object.entries(map).map(([currency, c]) => [currency, (c / 100).toFixed(2)]))

async function companySummary(workspaceId: string, baseCurrency: string, includePayroll: boolean) {
  const today = new Date().toISOString().slice(0, 10)
  const monthStart = `${today.slice(0, 7)}-01`
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)

  const [{ headcount }] = await db.select({ headcount: sql<number>`count(*)::int` }).from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.status, 'active')))
  const [{ pendingLeave }] = await db.select({ pendingLeave: sql<number>`count(*)::int` }).from(hrLeaveRequests).where(and(eq(hrLeaveRequests.workspaceId, workspaceId), eq(hrLeaveRequests.status, 'pending')))

  const cash: MoneyByCurrency = {}
  for (const row of await db.select({ currency: financeAccounts.currency, total: sql<string>`coalesce(sum(${financeAccounts.currentBalance}), 0)` }).from(financeAccounts).where(eq(financeAccounts.workspaceId, workspaceId)).groupBy(financeAccounts.currency)) {
    addTo(cash, row.currency, cents(row.total))
  }

  const outstanding: MoneyByCurrency = {}
  const overdue: MoneyByCurrency = {}
  let overdueCount = 0
  for (const row of await db.select({ currency: financeInvoices.currency, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, dueDate: financeInvoices.dueDate, status: financeInvoices.status })
    .from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), inArray(financeInvoices.status, ['issued', 'sent', 'overdue', 'partially_paid'])))) {
    const open = cents(row.total) - cents(row.paid)
    if (open <= 0) continue
    addTo(outstanding, row.currency, open)
    if (row.dueDate && row.dueDate < today) { addTo(overdue, row.currency, open); overdueCount += 1 }
  }

  // Loan principal flows are financing, not income or expense, so they are excluded here.
  const income30: MoneyByCurrency = {}
  const expenses30: MoneyByCurrency = {}
  for (const row of await db.select({ currency: financeAccounts.currency, amount: financeTransactions.amount, category: financeTransactions.category })
    .from(financeTransactions).innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
    .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.status, 'posted'), sql`${financeTransactions.transactionDate} >= ${since}`))) {
    if (row.category === 'company_loan_disbursement' || row.category === 'company_loan_repayment') continue
    const value = cents(row.amount)
    if (value >= 0) addTo(income30, row.currency, value)
    else addTo(expenses30, row.currency, -value)
  }

  const loans: MoneyByCurrency = {}
  const [loanRow] = await db.select({ total: sql<string>`coalesce(sum(${companyLoans.currentBalance}), 0)`, n: sql<number>`count(*)::int` }).from(companyLoans).where(and(eq(companyLoans.workspaceId, workspaceId), eq(companyLoans.status, 'active')))
  if (cents(loanRow.total) > 0) addTo(loans, baseCurrency, cents(loanRow.total))

  const summary: Record<string, unknown> = {
    headcount, pendingLeave,
    cash: toMoney(cash),
    receivables: { outstanding: toMoney(outstanding), overdue: toMoney(overdue), overdueCount },
    income30d: toMoney(income30),
    expenses30d: toMoney(expenses30),
    loansOutstanding: { amounts: toMoney(loans), count: loanRow.n, currencyNote: `Loans are recorded in the company's base currency (${baseCurrency}).` },
  }
  if (includePayroll) {
    const open = await db.select({ n: sql<number>`count(*)::int` }).from(hrPayrollRuns).where(and(eq(hrPayrollRuns.workspaceId, workspaceId), inArray(hrPayrollRuns.status, ['draft', 'approved'])))
    const paid: MoneyByCurrency = {}
    for (const row of await db.select({ currency: hrPayrollRuns.currency, total: sql<string>`coalesce(sum(${hrPayrollRuns.totalGross}), 0)` }).from(hrPayrollRuns)
      .where(and(eq(hrPayrollRuns.workspaceId, workspaceId), eq(hrPayrollRuns.status, 'paid'), sql`${hrPayrollRuns.periodMonth} >= ${monthStart}`)).groupBy(hrPayrollRuns.currency)) {
      addTo(paid, row.currency, cents(row.total))
    }
    summary.payroll = { openRuns: open[0].n, paidThisMonth: toMoney(paid) }
  }
  return { summary, raw: { cash, outstanding, overdue, income30, expenses30, loans, overdueCount, headcount, pendingLeave } }
}

groupRoutes.get('/:groupId/overview', async (req, res) => {
  try {
    const groupId = id(req.params.groupId, 'Group not found')
    const { userId, role } = await requireGroupRole(req, groupId, ['group_owner', 'group_admin', 'group_viewer'])
    const includePayroll = role !== 'group_viewer'
    const [group] = await db.select({ name: groups.name }).from(groups).where(eq(groups.id, groupId)).limit(1)

    const linked = await db.select({ workspaceId: groupCompanies.workspaceId, name: workspaces.name, currency: workspaces.currency, status: workspaces.status })
      .from(groupCompanies).innerJoin(workspaces, eq(workspaces.id, groupCompanies.workspaceId))
      .where(and(eq(groupCompanies.groupId, groupId), eq(groupCompanies.status, 'active')))

    const totals = { headcount: 0, pendingLeave: 0, overdueCount: 0, cash: {} as MoneyByCurrency, outstanding: {} as MoneyByCurrency, overdue: {} as MoneyByCurrency, income30: {} as MoneyByCurrency, expenses30: {} as MoneyByCurrency }
    const companies = []
    for (const company of linked as Array<{ workspaceId: string; name: string; currency: string; status: string }>) {
      const { summary, raw } = await companySummary(company.workspaceId, company.currency, includePayroll)
      companies.push({ workspaceId: company.workspaceId, name: company.name, baseCurrency: company.currency, ...summary })
      totals.headcount += raw.headcount
      totals.pendingLeave += raw.pendingLeave
      totals.overdueCount += raw.overdueCount
      for (const key of ['cash', 'outstanding', 'overdue', 'income30', 'expenses30'] as const) {
        for (const [currency, value] of Object.entries(raw[key])) addTo(totals[key], currency, value as number)
      }

      // Cross-company access is recorded in the company's own audit trail (at most once per viewer every 10 minutes).
      const [recent] = await db.select({ id: auditLogs.id }).from(auditLogs).where(and(
        eq(auditLogs.workspaceId, company.workspaceId), eq(auditLogs.actorUserId, userId), eq(auditLogs.action, 'group.overview_viewed'),
        eq(auditLogs.entityId, groupId), gt(auditLogs.createdAt, new Date(Date.now() - 10 * 60_000)))).limit(1)
      if (!recent) await recordAudit(req, { workspaceId: company.workspaceId, action: 'group.overview_viewed', entityType: 'group', entityId: groupId, after: { groupName: group.name, role } })
    }

    return res.json({
      group: { id: groupId, name: group.name },
      asOf: new Date().toISOString(),
      yourRole: role,
      companies,
      totals: {
        companies: companies.length,
        headcount: totals.headcount,
        pendingLeave: totals.pendingLeave,
        overdueInvoices: totals.overdueCount,
        cash: toMoney(totals.cash),
        receivablesOutstanding: toMoney(totals.outstanding),
        receivablesOverdue: toMoney(totals.overdue),
        income30d: toMoney(totals.income30),
        expenses30d: toMoney(totals.expenses30),
      },
      notes: [
        'Amounts are shown per currency and are never converted or merged across currencies.',
        'Each company keeps its own books; there are no intercompany eliminations in these totals.',
        'Income and expenses cover the last 30 days of posted ledger entries and exclude loan principal flows.',
        includePayroll ? 'Payroll totals are visible to group owners and administrators only.' : 'Payroll totals are hidden for your group role.',
      ],
    })
  } catch (error) { return fail(res, error, 'Failed to build the overview') }
})
