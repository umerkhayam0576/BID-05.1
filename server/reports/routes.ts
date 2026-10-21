import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import {
  clients, contracts, financeAccounts, financeExpenses, financeInvoices, financeTransactions, memberships, projectDeliverables, projectRfis, projectTasks, projects, users,
} from '../db/app-schema'
import { cents, fromCents } from '../ledger/service'

/**
 * Reports: the same real records the Studio shows, as tables people can read, filter by date, and take away as a CSV file.
 * Each report needs the rights that the underlying records need. Exports are written to the audit trail (who took what, for which dates).
 * Mounted at /api/reports.
 */
export const reportRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ROWS = 20_000

type Cell = string | number | null
interface Column { key: string; label: string; money?: boolean }
export interface Report { title: string; columns: Column[]; rows: Array<Record<string, Cell>>; totals: Array<{ label: string; value: string }>; truncated: boolean }

class ReportError extends Error { constructor(public status: number, message: string) { super(message) } }

export const anyOf = (ctx: AuthorizationContext, codes: string[]) => codes.some((c) => ctx.permissions.includes(c))
export const KINDS: Record<string, { label: string; needs: string[]; ranged: boolean }> = {
  'cash-flow': { label: 'Cash movements', needs: ['finance.view', 'finance.manage'], ranged: true },
  receivables: { label: 'What clients owe (ageing)', needs: ['finance.view', 'finance.manage'], ranged: false },
  expenses: { label: 'Expense claims', needs: ['finance.view', 'finance.manage'], ranged: true },
  projects: { label: 'Project delivery', needs: ['reports.view', 'projects.manage'], ranged: false },
  rfis: { label: 'RFIs', needs: ['reports.view', 'projects.manage'], ranged: true },
  contracts: { label: 'Contracts', needs: ['reports.view', 'clients.view', 'clients.manage'], ranged: false },
}

const realDate = (value: unknown): string | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const d = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value
}

function range(req: Request) {
  const today = new Date().toISOString().slice(0, 10)
  const from = req.query.from === undefined ? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10) : realDate(req.query.from)
  const to = req.query.to === undefined ? today : realDate(req.query.to)
  if (!from || !to) throw new ReportError(400, 'from and to must be real dates (YYYY-MM-DD)')
  if (to < from) throw new ReportError(400, 'The end date cannot be before the start date')
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 800) throw new ReportError(400, 'Choose a period of at most about two years')
  return { from, to, today }
}

async function names(workspaceId: string, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length) return new Map()
  const rows = await db.select({ userId: memberships.userId, name: users.displayName }).from(memberships)
    .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`).where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, unique)))
  return new Map(rows.map((r: { userId: string; name: string }) => [r.userId, r.name]))
}

const byCurrency = (rows: Array<{ currency: string }>, pick: (r: any) => string, label: string) => {
  const sums = new Map<string, bigint>()
  for (const r of rows) sums.set(r.currency, (sums.get(r.currency) ?? 0n) + cents(pick(r)))
  return [...sums.entries()].sort().map(([currency, total]) => ({ label: `${label} (${currency})`, value: fromCents(total) }))
}

export async function buildReport(kind: string, workspaceId: string, ctx: AuthorizationContext, r: { from: string; to: string; today: string }): Promise<Report> {
  const cap = (rows: any[]) => ({ rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS })
  if (kind === 'cash-flow') {
    const rows = await db.select({ date: financeTransactions.transactionDate, account: financeAccounts.name, currency: financeAccounts.currency, type: financeTransactions.transactionType, category: financeTransactions.category, description: financeTransactions.description, amount: financeTransactions.amount, reference: financeTransactions.reference })
      .from(financeTransactions).innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
      .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.status, 'posted'), gte(financeTransactions.transactionDate, r.from), lte(financeTransactions.transactionDate, r.to)))
      .orderBy(desc(financeTransactions.transactionDate), desc(financeTransactions.createdAt)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const real = c.rows.filter((x: { type: string }) => x.type !== 'transfer')
    return {
      title: 'Cash movements', truncated: c.truncated,
      columns: [{ key: 'date', label: 'Date' }, { key: 'account', label: 'Account' }, { key: 'currency', label: 'Currency' }, { key: 'type', label: 'Type' }, { key: 'category', label: 'Category' }, { key: 'description', label: 'Description' }, { key: 'amount', label: 'Amount', money: true }, { key: 'reference', label: 'Reference' }],
      rows: c.rows.map((x: any) => ({ ...x, category: x.category ?? '', reference: x.reference ?? '' })),
      totals: [
        ...byCurrency(real.filter((x: { amount: string }) => cents(x.amount) > 0n), (x) => x.amount, 'Money in'),
        ...byCurrency(real.filter((x: { amount: string }) => cents(x.amount) < 0n), (x) => x.amount.replace('-', ''), 'Money out'),
      ],
    }
  }
  if (kind === 'receivables') {
    const rows = await db.select({ invoice: financeInvoices.invoiceNumber, clientId: financeInvoices.clientId, issue: financeInvoices.issueDate, due: financeInvoices.dueDate, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, currency: financeInvoices.currency, status: financeInvoices.status, notes: financeInvoices.notes, clientName: clients.name })
      .from(financeInvoices).leftJoin(clients, eq(clients.id, financeInvoices.clientId))
      .where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled', 'paid')`)).orderBy(asc(financeInvoices.dueDate)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const out = c.rows.map((x: any) => {
      const outstanding = cents(x.total) - cents(x.paid)
      const late = x.due && x.due < r.today ? Math.floor((Date.parse(r.today) - Date.parse(x.due)) / 86_400_000) : 0
      return { invoice: x.invoice, client: x.clientName ?? '', issued: x.issue, due: x.due ?? '', currency: x.currency, total: x.total, paid: x.paid, outstanding: fromCents(outstanding), daysLate: late, bucket: late === 0 ? 'Not yet due' : late <= 30 ? '1-30 days late' : late <= 60 ? '31-60 days late' : 'Over 60 days late' }
    }).filter((x: { outstanding: string }) => cents(x.outstanding) > 0n)
    return {
      title: 'What clients owe (ageing)', truncated: c.truncated,
      columns: [{ key: 'invoice', label: 'Invoice' }, { key: 'client', label: 'Client' }, { key: 'issued', label: 'Issued' }, { key: 'due', label: 'Due' }, { key: 'currency', label: 'Currency' }, { key: 'total', label: 'Total', money: true }, { key: 'paid', label: 'Paid', money: true }, { key: 'outstanding', label: 'Outstanding', money: true }, { key: 'daysLate', label: 'Days late' }, { key: 'bucket', label: 'Ageing' }],
      rows: out, totals: [...byCurrency(out, (x) => x.outstanding, 'Outstanding'), ...byCurrency(out.filter((x: { daysLate: number }) => x.daysLate > 0), (x) => x.outstanding, 'Of which overdue')],
    }
  }
  if (kind === 'expenses') {
    const rows = await db.select().from(financeExpenses).where(and(eq(financeExpenses.workspaceId, workspaceId), gte(financeExpenses.expenseDate, r.from), lte(financeExpenses.expenseDate, r.to))).orderBy(desc(financeExpenses.expenseDate)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const who = await names(workspaceId, c.rows.map((x: { employeeUserId: string | null }) => x.employeeUserId ?? ''))
    const out = c.rows.map((x: any) => ({ date: x.expenseDate, person: x.employeeUserId ? who.get(x.employeeUserId) ?? '' : 'Entered by finance', category: x.category, description: x.description, currency: x.currency, amount: x.amount, status: x.status }))
    return {
      title: 'Expense claims', truncated: c.truncated,
      columns: [{ key: 'date', label: 'Date' }, { key: 'person', label: 'Claimed by' }, { key: 'category', label: 'Category' }, { key: 'description', label: 'Description' }, { key: 'currency', label: 'Currency' }, { key: 'amount', label: 'Amount', money: true }, { key: 'status', label: 'Status' }],
      rows: out, totals: byCurrency(out.filter((x: { status: string }) => ['approved', 'reimbursed', 'paid', 'recorded'].includes(x.status)), (x) => x.amount, 'Approved or paid'),
    }
  }
  if (kind === 'projects') {
    const rows = await db.select({ p: projects, clientName: clients.name }).from(projects).leftJoin(clients, eq(clients.id, projects.clientId)).where(eq(projects.workspaceId, workspaceId)).orderBy(desc(projects.createdAt)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const ids = c.rows.map((x: { p: { id: string } }) => x.p.id)
    const tasks = ids.length ? await db.select({ projectId: projectTasks.projectId, status: projectTasks.status }).from(projectTasks).where(inArray(projectTasks.projectId, ids)) : []
    const dels = ids.length ? await db.select({ projectId: projectDeliverables.projectId, status: projectDeliverables.status }).from(projectDeliverables).where(inArray(projectDeliverables.projectId, ids)) : []
    const rfis = ids.length ? await db.select({ projectId: projectRfis.projectId, status: projectRfis.status }).from(projectRfis).where(inArray(projectRfis.projectId, ids)) : []
    const out = c.rows.map(({ p, clientName }: { p: typeof projects.$inferSelect; clientName: string | null }) => {
      const t = tasks.filter((x: { projectId: string }) => x.projectId === p.id)
      const d = dels.filter((x: { projectId: string }) => x.projectId === p.id)
      const open = (s: string) => !['done', 'cancelled'].includes(s)
      return {
        project: p.name, number: p.projectNumber ?? '', client: clientName ?? '', status: p.status, due: p.dueDate ?? '', late: p.dueDate && p.dueDate < r.today && !['completed', 'cancelled'].includes(p.status) ? 'Yes' : '',
        tasksOpen: t.filter((x: { status: string }) => open(x.status)).length, tasksDone: t.filter((x: { status: string }) => x.status === 'done').length,
        deliverablesOpen: d.filter((x: { status: string }) => !['accepted', 'archived'].includes(x.status)).length, deliverablesAccepted: d.filter((x: { status: string }) => x.status === 'accepted').length,
        rfisOpen: rfis.filter((x: { projectId: string; status: string }) => x.status === 'open').length,
      }
    })
    return {
      title: 'Project delivery', truncated: c.truncated,
      columns: [{ key: 'project', label: 'Project' }, { key: 'number', label: 'Number' }, { key: 'client', label: 'Client' }, { key: 'status', label: 'Status' }, { key: 'due', label: 'Due' }, { key: 'late', label: 'Late' }, { key: 'tasksOpen', label: 'Tasks open' }, { key: 'tasksDone', label: 'Tasks done' }, { key: 'deliverablesOpen', label: 'Deliverables to do' }, { key: 'deliverablesAccepted', label: 'Deliverables accepted' }, { key: 'rfisOpen', label: 'RFIs open' }],
      rows: out, totals: [{ label: 'Projects', value: String(out.length) }, { label: 'Late', value: String(out.filter((x: { late: string }) => x.late).length) }],
    }
  }
  if (kind === 'rfis') {
    const rows = await db.select({ x: projectRfis, projectName: projects.name }).from(projectRfis).innerJoin(projects, eq(projects.id, projectRfis.projectId))
      .where(and(eq(projectRfis.workspaceId, workspaceId), gte(sql`${projectRfis.createdAt}::date`, r.from), lte(sql`${projectRfis.createdAt}::date`, r.to))).orderBy(desc(projectRfis.createdAt)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const who = await names(workspaceId, c.rows.flatMap((v: { x: typeof projectRfis.$inferSelect }) => [v.x.raisedByUserId, v.x.assigneeUserId ?? '', v.x.respondedByUserId ?? '']))
    const out = c.rows.map(({ x, projectName }: { x: typeof projectRfis.$inferSelect; projectName: string }) => ({
      project: projectName, number: x.number, direction: x.direction === 'from_client' ? 'Client asked' : 'Company asked', subject: x.subject, status: x.status, raised: x.createdAt.toISOString().slice(0, 10), due: x.dueDate ?? '',
      overdue: x.status === 'open' && x.dueDate && x.dueDate < r.today ? 'Yes' : '', responder: x.assigneeUserId ? who.get(x.assigneeUserId) ?? '' : '', answered: x.respondedAt ? x.respondedAt.toISOString().slice(0, 10) : '',
      daysToAnswer: x.respondedAt ? Math.max(0, Math.round((x.respondedAt.getTime() - x.createdAt.getTime()) / 86_400_000)) : '',
    }))
    const answered = out.filter((x: { daysToAnswer: number | string }) => x.daysToAnswer !== '')
    return {
      title: 'RFIs', truncated: c.truncated,
      columns: [{ key: 'project', label: 'Project' }, { key: 'number', label: 'RFI' }, { key: 'direction', label: 'Direction' }, { key: 'subject', label: 'Subject' }, { key: 'status', label: 'Status' }, { key: 'raised', label: 'Raised' }, { key: 'due', label: 'Respond by' }, { key: 'overdue', label: 'Overdue' }, { key: 'responder', label: 'Responder' }, { key: 'answered', label: 'Answered' }, { key: 'daysToAnswer', label: 'Days to answer' }],
      rows: out, totals: [{ label: 'RFIs in the period', value: String(out.length) }, { label: 'Still open', value: String(out.filter((x: { status: string }) => x.status === 'open').length) }, { label: 'Overdue', value: String(out.filter((x: { overdue: string }) => x.overdue).length) }, { label: 'Average days to answer', value: answered.length ? (answered.reduce((t: number, x: { daysToAnswer: number | string }) => t + Number(x.daysToAnswer), 0) / answered.length).toFixed(1) : '' }],
    }
  }
  if (kind === 'contracts') {
    const rows = await db.select({ c: contracts, clientName: clients.name, projectName: projects.name }).from(contracts).leftJoin(clients, eq(clients.id, contracts.clientId)).leftJoin(projects, eq(projects.id, contracts.projectId))
      .where(eq(contracts.workspaceId, workspaceId)).orderBy(desc(contracts.createdAt)).limit(MAX_ROWS + 1)
    const c = cap(rows)
    const out = c.rows.map(({ c: k, clientName, projectName }: { c: typeof contracts.$inferSelect; clientName: string | null; projectName: string | null }) => ({
      title: k.title, number: k.contractNumber ?? '', client: clientName ?? '', project: projectName ?? '', status: k.status, currency: k.currency, value: k.value, starts: k.startDate ?? '', ends: k.endDate ?? '',
      attention: k.status === 'active' && k.endDate ? (k.endDate < r.today ? 'Past its end date' : k.endDate <= new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) ? 'Ending within 30 days' : '') : '', signedBy: k.signedByName ?? '',
    }))
    return {
      title: 'Contracts', truncated: c.truncated,
      columns: [{ key: 'title', label: 'Contract' }, { key: 'number', label: 'Number' }, { key: 'client', label: 'Client' }, { key: 'project', label: 'Project' }, { key: 'status', label: 'Status' }, { key: 'currency', label: 'Currency' }, { key: 'value', label: 'Value', money: true }, { key: 'starts', label: 'Starts' }, { key: 'ends', label: 'Ends' }, { key: 'attention', label: 'Attention' }, { key: 'signedBy', label: 'Signed by' }],
      rows: out, totals: byCurrency(out.filter((x: { status: string }) => x.status === 'active'), (x) => x.value, 'Active contract value'),
    }
  }
  throw new ReportError(404, 'Unknown report')
}

/** A spreadsheet-safe cell: text that starts with =, +, - or @ could be run as a formula when the file is opened, so it is marked as plain text. */
export function csvCell(value: Cell): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text) && !(typeof value === 'number') && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
export function toCsv(report: Report): string {
  const lines = [report.columns.map((c) => csvCell(c.label)).join(',')]
  for (const row of report.rows) lines.push(report.columns.map((c) => csvCell(row[c.key] ?? '')).join(','))
  if (report.totals.length) { lines.push(''); for (const t of report.totals) lines.push(`${csvCell(t.label)},${csvCell(t.value)}`) }
  return `﻿${lines.join('\r\n')}\r\n`
}

function fail(res: Response, error: unknown) {
  if (error instanceof ReportError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: 'Could not build the report' })
}

async function access(req: Request) {
  const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
  if (!workspaceId) throw new ReportError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ReportError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ReportError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}

/** Which reports this person may open. */
reportRoutes.get('/', async (req, res) => {
  try {
    const { ctx } = await access(req)
    return res.json({ reports: Object.entries(KINDS).filter(([, k]) => anyOf(ctx, k.needs)).map(([id, k]) => ({ id, label: k.label, ranged: k.ranged })) })
  } catch (error) { return fail(res, error) }
})

reportRoutes.get('/:kind', async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    const kind = String(req.params.kind)
    const spec = KINDS[kind]
    if (!spec) throw new ReportError(404, 'Unknown report')
    if (!anyOf(ctx, spec.needs)) throw new ReportError(403, `Permission denied: ${spec.needs[0]}`)
    const period = range(req)
    const report = await buildReport(kind, workspaceId, ctx, period)
    if (req.query.format === 'csv') {
      await recordAudit(req, { workspaceId, action: 'report.exported', entityType: 'report', entityId: undefined, after: { report: kind, from: spec.ranged ? period.from : null, to: spec.ranged ? period.to : null, rows: report.rows.length, truncated: report.truncated } })
      res.setHeader('Content-Type', 'text/csv; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename="${kind}-${period.today}.csv"`)
      res.setHeader('Cache-Control', 'no-store')
      return res.send(toCsv(report))
    }
    return res.json({ ...report, id: kind, ranged: spec.ranged, from: period.from, to: period.to })
  } catch (error) { return fail(res, error) }
})
