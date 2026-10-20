import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { employees, hrLeavePolicies } from '../db/app-schema'
import { balanceFor, LEAVE_TYPES, LeaveBalanceError } from './leaveBalances'
import type { LeaveType } from './leaveBalances'

/** Leave policies and balances. Mounted at /api/workspace/hr/leave. */
export const leaveRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new LeaveBalanceError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new LeaveBalanceError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}

function yearParam(value: unknown): number {
  if (value === undefined || value === '') return new Date().getUTCFullYear()
  const year = Number(value)
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new LeaveBalanceError(400, 'year must be between 2000 and 2100')
  return year
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof LeaveBalanceError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const allowanceValue = (value: unknown, label: string, allowNull: boolean): string | null => {
  if (value === null || value === undefined || value === '') {
    if (allowNull) return null
    throw new LeaveBalanceError(400, `${label} is required`)
  }
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || Number(text) > 366) throw new LeaveBalanceError(400, `${label} must be between 0 and 366 working days, with at most two decimals`)
  return Number(text).toFixed(2)
}

// The policy for every leave type; a type with no row is not tracked.
leaveRoutes.get('/policies', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.leave.view')
    const rows = await db.select().from(hrLeavePolicies).where(eq(hrLeavePolicies.workspaceId, workspaceId))
    return res.json({
      canManage: ctx.permissions.includes('hr.leave.manage'),
      policies: LEAVE_TYPES.map((leaveType) => {
        const row = rows.find((r: { leaveType: string }) => r.leaveType === leaveType)
        return { leaveType, tracked: Boolean(row && row.annualAllowanceDays !== null), annualAllowanceDays: row?.annualAllowanceDays ?? null, carryOverMaxDays: row?.carryOverMaxDays ?? '0.00' }
      }),
    })
  } catch (error) { return fail(res, error, 'Could not load leave policies') }
})

// annualAllowanceDays: null (or omitted) stops tracking this type. Changing a policy never rewrites past requests; balances are always computed.
leaveRoutes.put('/policies/:leaveType', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.leave.manage')
    const leaveType = String(req.params.leaveType)
    if (!(LEAVE_TYPES as readonly string[]).includes(leaveType)) throw new LeaveBalanceError(404, 'Unknown leave type')
    const annualAllowanceDays = allowanceValue(req.body?.annualAllowanceDays, 'annualAllowanceDays', true)
    const carryOverMaxDays = allowanceValue(req.body?.carryOverMaxDays ?? '0', 'carryOverMaxDays', false)!
    if (annualAllowanceDays === null && Number(carryOverMaxDays) > 0) throw new LeaveBalanceError(400, 'Carry-over needs an annual allowance')
    const [before] = await db.select().from(hrLeavePolicies).where(and(eq(hrLeavePolicies.workspaceId, workspaceId), eq(hrLeavePolicies.leaveType, leaveType))).limit(1)
    const [row] = await db.insert(hrLeavePolicies).values({ workspaceId, leaveType, annualAllowanceDays, carryOverMaxDays, updatedByUserId: ctx.userId })
      .onConflictDoUpdate({ target: [hrLeavePolicies.workspaceId, hrLeavePolicies.leaveType], set: { annualAllowanceDays, carryOverMaxDays, updatedByUserId: ctx.userId, updatedAt: new Date() } }).returning()
    await recordAudit(req, { workspaceId, action: 'leave.policy_changed', entityType: 'leave_policy', entityId: row.id, before: before ? { annualAllowanceDays: before.annualAllowanceDays, carryOverMaxDays: before.carryOverMaxDays } : null, after: { leaveType, annualAllowanceDays, carryOverMaxDays } })
    return res.json({ leaveType, annualAllowanceDays: row.annualAllowanceDays, carryOverMaxDays: row.carryOverMaxDays })
  } catch (error) { return fail(res, error, 'Could not save the leave policy') }
})

async function balancesFor(workspaceId: string, employeeId: string, year: number) {
  return Promise.all(LEAVE_TYPES.map((t) => balanceFor(workspaceId, employeeId, t as LeaveType, year)))
}

leaveRoutes.get('/balances/me', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.leave.self_view')
    const own = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, ctx.userId), eq(employees.status, 'active'))).limit(2)
    if (own.length === 0) throw new LeaveBalanceError(404, 'Active employee record not found for this account')
    if (own.length > 1) throw new LeaveBalanceError(409, 'Multiple active employee records are linked to this account')
    const year = yearParam(req.query.year)
    return res.json({ year, balances: await balancesFor(workspaceId, own[0].id, year) })
  } catch (error) { return fail(res, error, 'Could not load your leave balances') }
})

// One employee when employeeId is given, otherwise every active employee (HR overview).
leaveRoutes.get('/balances', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.leave.view')
    const year = yearParam(req.query.year)
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : ''
    if (employeeId && !UUID.test(employeeId)) throw new LeaveBalanceError(404, 'Employee record not found')
    const people = await db.select({ id: employees.id, name: employees.name }).from(employees)
      .where(employeeId ? and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)) : and(eq(employees.workspaceId, workspaceId), eq(employees.status, 'active')))
      .orderBy(asc(employees.name)).limit(500)
    if (employeeId && people.length === 0) throw new LeaveBalanceError(404, 'Employee record not found')
    const result = []
    for (const person of people) result.push({ employeeId: person.id, name: person.name, balances: await balancesFor(workspaceId, person.id, year) })
    return res.json({ year, employees: result })
  } catch (error) { return fail(res, error, 'Could not load leave balances') }
})
