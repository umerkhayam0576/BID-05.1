import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { employees, hrPayrollItems, hrPayrollRuns } from '../db/app-schema'

/**
 * Payslips (an employee's own paid pay statements) and payroll history (HR and finance, per year). Mounted under /api/workspace/hr.
 * A payslip exists only once its run is paid, and a person can only ever see the payslips of their own linked employee record.
 * Pay is GROSS. The only deduction is repayment of a salary advance (net = gross - deduction); no tax or other deduction exists yet, and every statement says so.
 */
export const payslipRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GROSS_NOTE = 'Gross pay as recorded. The only deduction this system applies is repayment of a salary advance; no tax or other deductions are calculated.'

class PayslipError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

async function context(req: Request) {
  const workspaceId = (typeof req.query.workspaceId === 'string' ? req.query.workspaceId : '').trim()
  if (!workspaceId) throw new PayslipError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new PayslipError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}

function yearParam(value: unknown): number {
  if (value === undefined || value === '') return new Date().getUTCFullYear()
  const year = Number(value)
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new PayslipError(400, 'year must be between 2000 and 2100')
  return year
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof PayslipError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function ownEmployeeId(workspaceId: string, userId: string, membershipRole: string): Promise<string> {
  if (membershipRole === 'client') throw new PayslipError(403, 'Permission denied: staff only')
  const own = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, userId), eq(employees.status, 'active'))).limit(2)
  if (own.length === 0) throw new PayslipError(404, 'Active employee record not found for this account')
  if (own.length > 1) throw new PayslipError(409, 'Multiple active employee records are linked to this account')
  return own[0].id
}

const slip = (row: { itemId: string; runId: string; periodMonth: string; currency: string; grossAmount: string; deductionAmount: string; payFrequency: string; paidAt: Date | null; employeeName: string; employeeNumber: string | null }) => ({
  id: row.itemId, runId: row.runId, period: String(row.periodMonth).slice(0, 7), currency: row.currency, grossAmount: row.grossAmount, deductionAmount: row.deductionAmount, netAmount: ((Math.round(Number(row.grossAmount) * 100) - Math.round(Number(row.deductionAmount) * 100)) / 100).toFixed(2), payFrequency: row.payFrequency,
  paidAt: row.paidAt, employeeName: row.employeeName, employeeNumber: row.employeeNumber, note: GROSS_NOTE,
})

const slipColumns = {
  itemId: hrPayrollItems.id, runId: hrPayrollRuns.id, periodMonth: hrPayrollRuns.periodMonth, currency: hrPayrollItems.currency, grossAmount: hrPayrollItems.grossAmount, deductionAmount: hrPayrollItems.deductionAmount,
  payFrequency: hrPayrollItems.payFrequency, paidAt: hrPayrollRuns.paidAt, employeeName: hrPayrollItems.employeeName, employeeNumber: hrPayrollItems.employeeNumber,
}

payslipRoutes.get('/me/payslips', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const employeeId = await ownEmployeeId(workspaceId, ctx.userId, ctx.membershipRole)
    const year = yearParam(req.query.year)
    const rows = await db.select(slipColumns).from(hrPayrollItems)
      .innerJoin(hrPayrollRuns, and(eq(hrPayrollRuns.id, hrPayrollItems.payrollRunId), eq(hrPayrollRuns.workspaceId, hrPayrollItems.workspaceId)))
      .where(and(eq(hrPayrollItems.workspaceId, workspaceId), eq(hrPayrollItems.employeeId, employeeId), eq(hrPayrollRuns.status, 'paid'), gte(hrPayrollRuns.periodMonth, `${year}-01-01`), lt(hrPayrollRuns.periodMonth, `${year + 1}-01-01`)))
      .orderBy(desc(hrPayrollRuns.periodMonth), asc(hrPayrollItems.currency))
    return res.json({ year, payslips: rows.map(slip), note: GROSS_NOTE })
  } catch (error) { return fail(res, error, 'Could not load your payslips') }
})

payslipRoutes.get('/me/payslips/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const employeeId = await ownEmployeeId(workspaceId, ctx.userId, ctx.membershipRole)
    const id = String(req.params.id)
    if (!UUID.test(id)) throw new PayslipError(404, 'Payslip not found')
    const [row] = await db.select(slipColumns).from(hrPayrollItems)
      .innerJoin(hrPayrollRuns, and(eq(hrPayrollRuns.id, hrPayrollItems.payrollRunId), eq(hrPayrollRuns.workspaceId, hrPayrollItems.workspaceId)))
      .where(and(eq(hrPayrollItems.id, id), eq(hrPayrollItems.workspaceId, workspaceId), eq(hrPayrollItems.employeeId, employeeId), eq(hrPayrollRuns.status, 'paid'))).limit(1)
    if (!row) throw new PayslipError(404, 'Payslip not found')
    await recordAudit(req, { workspaceId, action: 'payslip.viewed', entityType: 'payroll_item', entityId: id, after: { period: String(row.periodMonth).slice(0, 7) } })
    return res.json({ payslip: slip(row) })
  } catch (error) { return fail(res, error, 'Could not load the payslip') }
})

// One row per payroll run in the year: what was run, for how many people, how much, and whether it was paid.
payslipRoutes.get('/payroll-history', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.payroll.view')
    const year = yearParam(req.query.year)
    const runs = await db.select({
      id: hrPayrollRuns.id, periodMonth: hrPayrollRuns.periodMonth, currency: hrPayrollRuns.currency, status: hrPayrollRuns.status, totalGross: hrPayrollRuns.totalGross,
      approvedAt: hrPayrollRuns.approvedAt, paidAt: hrPayrollRuns.paidAt,
      // Column names are written out in full: inside a subquery Drizzle would render the outer column without its table and compare the wrong thing.
      employees: sql<number>`(select count(*)::int from "app_hr_payroll_items" where "app_hr_payroll_items"."payroll_run_id" = "app_hr_payroll_runs"."id")`,
    }).from(hrPayrollRuns)
      .where(and(eq(hrPayrollRuns.workspaceId, workspaceId), gte(hrPayrollRuns.periodMonth, `${year}-01-01`), lt(hrPayrollRuns.periodMonth, `${year + 1}-01-01`)))
      .orderBy(desc(hrPayrollRuns.periodMonth), asc(hrPayrollRuns.currency))
    // Totals per currency, paid runs only. Different currencies are never added together.
    const paidTotals = new Map<string, number>()
    for (const run of runs) if (run.status === 'paid') paidTotals.set(run.currency, (paidTotals.get(run.currency) ?? 0) + Math.round(Number(run.totalGross) * 100))
    return res.json({
      year, note: GROSS_NOTE,
      runs: runs.map((r: { periodMonth: string }) => ({ ...r, period: String(r.periodMonth).slice(0, 7) })),
      paidByCurrency: Array.from(paidTotals, ([currency, cents]) => ({ currency, totalGross: (cents / 100).toFixed(2) })).sort((a, b) => a.currency.localeCompare(b.currency)),
    })
  } catch (error) { return fail(res, error, 'Could not load payroll history') }
})
