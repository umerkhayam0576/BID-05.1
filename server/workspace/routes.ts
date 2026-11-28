import { requireWorkspaceAccess } from '../middleware/tenantAuth';
﻿import { Router } from 'express'
import { randomBytes } from 'crypto'
import { and, desc, eq, gt, gte, isNull, lt, lte, or, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { initializeWorkspaceRbac, restoreWorkspaceRbacDefaults } from '../auth/workspaceRbac'
import { getAuthenticatedUserId, getMembership, requireWorkspaceMembership, requireWorkspaceRole } from '../auth/middleware'
import { hashSessionToken, normalizeEmail } from '../auth/service'
import { resolveAuthorizationContext, assertPermission } from '../auth/authorization'
import { recordAudit, verifyAuditChain } from '../audit/auditLog'
import { assertLeaveAvailable, balanceFor, LeaveBalanceError } from '../hr/leaveBalances'
import { payPayrollRun, PayrollPostingError } from '../hr/payrollPosting'
import { remainingToSchedule } from '../hr/advances'
import { assertSeatAvailable } from '../platform/limits';
import { workspaces, attendanceRecords, auditLogs, clients, departments, employeeCompensation, employees, hrAdvances, hrOffboardings, hrAttendance, hrLeaveRequests, hrPayrollDeductions, hrPayrollItems, hrPayrollRuns, memberships, notifications, projects, projectAccess, reminders, salesActivities, salesLeads, workspaceInvitations, users, roles, permissions, rolePermissions, userRoles } from '../db/app-schema'

export const workspaceRoutes = Router()

const SYSTEM_ROLE_CODES = new Set(['OWNER', 'ADMIN', 'SALES', 'EMPLOYEE', 'FINANCE', 'HR', 'CLIENT'])

function requireUser(req: import('express').Request) {
  return getAuthenticatedUserId(req)
}

async function requireWorkspaceRoleAccess(req: import('express').Request, workspaceId: string) {
  const context = await resolveAuthorizationContext(req, workspaceId)
  assertPermission(context, 'people.manage')
  return context
}

async function requireWorkspaceRolesManage(req: import('express').Request, workspaceId: string) {
  const context = await resolveAuthorizationContext(req, workspaceId)
  assertPermission(context, 'roles.manage')
  return context
}

function normalizeRoleCode(value: string) {
  const normalized = value.trim().replace(/[^a-zA-Z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '')
  if (!normalized) {
    throw new Error('Role code is required')
  }

  if (normalized.length > 64) {
    throw new Error('Role code is too long')
  }

  return normalized.toUpperCase()
}

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function monthBounds(month: string): { start: string; end: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null
  const [year, monthNumber] = month.split('-').map(Number)
  if (year < 1) return null
  const lastDay = new Date(0)
  lastDay.setUTCFullYear(year, monthNumber, 0)
  const end = lastDay.toISOString().slice(0, 10)
  return { start: `${month}-01`, end }
}

workspaceRoutes.use((_req, _res, next) => next())

// The company workspace screen asks this first: "what is my role in this company?". It was removed by an earlier commit,
// which left every company workspace unopenable. A person who is not an active member gets the same refusal whether the
// company exists or not, so this cannot be used to discover other companies.
workspaceRoutes.get('/context/:workspaceId', async (req, res) => {
  try {
    const userId = requireUser(req)
    const workspaceId = String(req.params.workspaceId)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) {
      return res.status(403).json({ error: 'Workspace access denied' })
    }
    const [membership] = await db.select({ workspaceId: memberships.workspaceId, userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active')))
      .limit(1)
    if (!membership) return res.status(403).json({ error: 'Workspace access denied' })
    // The permission codes let the screens show only what this person can use, instead of screens that answer "permission denied".
    const ctx = await resolveAuthorizationContext(req, workspaceId).catch(() => null)
    return res.json({ workspaceId: membership.workspaceId, userId: membership.userId, role: membership.role, permissions: ctx?.permissions ?? [] })
  } catch (error) {
    if ((error as Error)?.message === 'Authentication required') return res.status(401).json({ error: 'Authentication required' })
    return res.status(500).json({ error: 'Failed to resolve workspace context' })
  }
})

workspaceRoutes.get('/memberships', async (req, res) => {
  try {
    const userId = requireUser(req)
    const rows = await db
      .select({
        id: memberships.id,
        workspaceId: memberships.workspaceId,
        userId: memberships.userId,
        role: memberships.role,
        status: memberships.status,
        portalRole: employees.portalRole,
        department: employees.department,
        // So the web and the phone can say a company is waiting, rejected or suspended even when its own screens refuse to load.
        companyName: workspaces.name,
        companyStatus: workspaces.status,
        companyStatusReason: workspaces.statusReason,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .leftJoin(employees, and(
        eq(employees.workspaceId, memberships.workspaceId),
        eq(employees.userId, memberships.userId),
        eq(employees.status, 'active'),
      ))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
    return res.json({ memberships: rows })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch memberships' })
  }
})

workspaceRoutes.get('/employees', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.employees.view')

    const rows = await db.select({
      id: employees.id,
      employeeNumber: employees.employeeNumber,
      name: employees.name,
      department: employees.department,
      portalRole: employees.portalRole,
      title: employees.title,
      email: employees.email,
      status: employees.status,
    }).from(employees).where(eq(employees.workspaceId, workspaceId)).orderBy(employees.name)

    return res.json({
      employees: rows,
      canManage: context.permissions.includes('hr.employees.manage'),
      canViewCompensation: context.permissions.includes('hr.salary.view'),
      canManageCompensation: context.permissions.includes('hr.salary.manage'),
    })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
      error?.message === 'Active workspace membership required' ||
      error?.message === 'No active RBAC role is assigned to this workspace membership'
      ? 403
      : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch workspace employees' })
  }
})

/** Monthly and yearly gross for a pay record; hourly pay has no fixed figure. */
function grossFigures(amount: number, frequency: string): { monthly: number | null; annual: number | null } {
  const perYear: Record<string, number> = { monthly: 12, annual: 1, weekly: 52, biweekly: 26, semimonthly: 24 }
  const periods = perYear[frequency]
  if (!periods) return { monthly: null, annual: null }
  const annual = amount * periods
  return { monthly: annual / 12, annual }
}

/** The people directory: each employee with department name, hire date, latest pay (only for those who may see pay) and annual-leave balance. */
workspaceRoutes.get('/employees/directory', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.employees.view')
    const canViewCompensation = context.permissions.includes('hr.salary.view')

    const rows = await db.select({
      id: employees.id, employeeNumber: employees.employeeNumber, name: employees.name, title: employees.title, department: employees.department,
      email: employees.email, status: employees.status, userId: employees.userId, createdAt: employees.createdAt,
    }).from(employees).where(eq(employees.workspaceId, workspaceId)).orderBy(employees.name)
    const departmentRows = await db.select({ id: departments.id, name: departments.name }).from(departments).where(eq(departments.workspaceId, workspaceId)).orderBy(departments.name)
    const departmentName = new Map<string, string>(departmentRows.map((d: { id: string; name: string }) => [d.id, d.name]))

    const latestPay = new Map<string, { gross: string; currency: string; payFrequency: string; effectiveMonth: string }>()
    if (canViewCompensation && rows.length) {
      const pay = await db.select({
        employeeId: employeeCompensation.employeeId, gross: employeeCompensation.grossAmount, currency: employeeCompensation.currency,
        payFrequency: employeeCompensation.payFrequency, effectiveMonth: employeeCompensation.effectiveMonth,
      }).from(employeeCompensation).where(eq(employeeCompensation.workspaceId, workspaceId)).orderBy(desc(employeeCompensation.effectiveMonth))
      for (const p of pay as Array<{ employeeId: string; gross: string; currency: string; payFrequency: string; effectiveMonth: string }>) {
        if (!latestPay.has(p.employeeId)) latestPay.set(p.employeeId, p)
      }
    }

    const year = new Date().getUTCFullYear()
    const directory = await Promise.all(rows.map(async (r: { id: string; employeeNumber: string | null; name: string; title: string | null; department: string | null; email: string | null; status: string; userId: string | null; createdAt: Date }) => {
      const pay = latestPay.get(r.id)
      const figures = pay ? grossFigures(Number(pay.gross), pay.payFrequency) : null
      let leaveDaysAvailable: number | null = null
      try {
        const balance = await balanceFor(workspaceId, r.id, 'annual', year)
        leaveDaysAvailable = balance.tracked && balance.available !== null ? Number(balance.available) : null
      } catch { leaveDaysAvailable = null }
      return {
        id: r.id, employeeNumber: r.employeeNumber, name: r.name, title: r.title, departmentId: r.department,
        departmentName: r.department ? departmentName.get(r.department) ?? null : null,
        email: r.email, status: r.status, hasLogin: !!r.userId, hireDate: r.createdAt.toISOString().slice(0, 10),
        pay: pay ? { currency: pay.currency, payFrequency: pay.payFrequency, gross: Number(pay.gross), monthlyGross: figures?.monthly ?? null, annualGross: figures?.annual ?? null, effectiveMonth: pay.effectiveMonth } : null,
        leaveDaysAvailable,
      }
    }))

    return res.json({
      employees: directory, departments: departmentRows, canManage: context.permissions.includes('hr.employees.manage'),
      canViewCompensation, canManageCompensation: context.permissions.includes('hr.salary.manage'),
    })
  } catch (error: any) {
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to load the staff directory' })
  }
})

/** Enrols a person who has no login yet. If they later accept an invitation with the same email, the invitation fills in this same record. */
workspaceRoutes.post('/employees', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.employees.manage')

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name) return res.status(400).json({ error: 'Employee name is required' })
    if (name.length > 200) return res.status(400).json({ error: 'Employee name is too long' })
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) : ''
    const email = typeof req.body?.email === 'string' && req.body.email.trim() ? normalizeEmail(req.body.email) : ''
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right' })
    const employeeNumber = typeof req.body?.employeeNumber === 'string' ? req.body.employeeNumber.trim().slice(0, 100) : ''

    let departmentId: string | null = null
    if (typeof req.body?.department === 'string' && req.body.department.trim()) {
      const [department] = await db.select({ id: departments.id }).from(departments)
        .where(and(eq(departments.id, req.body.department.trim()), eq(departments.workspaceId, workspaceId))).limit(1)
      if (!department) return res.status(400).json({ error: 'Department is not part of this workspace' })
      departmentId = department.id
    }

    // Pay is optional here, but if it is given it is checked in full first, so nothing half-saved is left behind.
    const hasPay = req.body?.grossAmount !== undefined && req.body.grossAmount !== null && req.body.grossAmount !== ''
    let pay: { amount: string; currency: string; frequency: string; month: string } | null = null
    if (hasPay) {
      assertPermission(context, 'hr.salary.manage')
      const amount = String(req.body.grossAmount).trim()
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) return res.status(400).json({ error: 'Gross compensation must be a positive amount with up to two decimal places' })
      const currency = typeof req.body?.currency === 'string' ? req.body.currency.trim().toUpperCase() : ''
      if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'Currency must be a three-letter code' })
      const frequency = typeof req.body?.payFrequency === 'string' ? req.body.payFrequency.trim().toLowerCase() : 'monthly'
      if (!['hourly', 'weekly', 'biweekly', 'semimonthly', 'monthly', 'annual'].includes(frequency)) return res.status(400).json({ error: 'Invalid pay frequency' })
      const month = typeof req.body?.effectiveMonth === 'string' && req.body.effectiveMonth.trim() ? req.body.effectiveMonth.trim() : new Date().toISOString().slice(0, 7)
      if (!monthBounds(month)) return res.status(400).json({ error: 'effectiveMonth must be in YYYY-MM format' })
      pay = { amount, currency, frequency, month }
    }

    if (email) {
      const [existing] = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.workspaceId, workspaceId), sql`lower(${employees.email}) = ${email}`)).limit(1)
      if (existing) return res.status(409).json({ error: 'Someone with that email is already on the team' })
    }

    const created = await db.transaction(async (tx: any) => {
      const [employee] = await tx.insert(employees).values({
        workspaceId, name, title: title || null, email: email || null, department: departmentId, employeeNumber: employeeNumber || null, status: 'active',
      }).returning({ id: employees.id })
      if (pay) {
        await tx.insert(employeeCompensation).values({
          workspaceId, employeeId: employee.id, effectiveMonth: `${pay.month}-01`, grossAmount: pay.amount, currency: pay.currency, payFrequency: pay.frequency, createdByUserId: context.userId,
        })
      }
      return employee
    })
    await recordAudit(req, { workspaceId, action: 'employee.created', entityType: 'employee', entityId: created.id, after: { name, title, department: departmentId, withPay: !!pay } })
    return res.status(201).json({ id: created.id })
  } catch (error: any) {
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to add the employee' })
  }
})

workspaceRoutes.patch('/employees/:employeeId', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const employeeId = typeof req.params.employeeId === 'string' ? req.params.employeeId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.employees.manage')

    const updates: {
      name?: string;
      employeeNumber?: string | null;
      department?: string | null;
      portalRole?: string | null;
      title?: string | null;
      updatedAt: Date;
    } = { updatedAt: new Date() }
    const body = req.body ?? {}

    if (Object.prototype.hasOwnProperty.call(body, 'name')) {
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!name) return res.status(400).json({ error: 'Employee name is required' })
      if (name.length > 200) return res.status(400).json({ error: 'Employee name is too long' })
      updates.name = name
    }

    if (Object.prototype.hasOwnProperty.call(body, 'employeeNumber')) {
      const employeeNumber = typeof body.employeeNumber === 'string' ? body.employeeNumber.trim() : ''
      if (employeeNumber.length > 100) return res.status(400).json({ error: 'Employee number is too long' })
      updates.employeeNumber = employeeNumber || null
    }

    if (Object.prototype.hasOwnProperty.call(body, 'department')) {
      const departmentId = typeof body.department === 'string' ? body.department.trim() : ''
      if (departmentId) {
        const [department] = await db.select({ id: departments.id })
          .from(departments)
          .where(and(eq(departments.id, departmentId), eq(departments.workspaceId, workspaceId)))
          .limit(1)
        if (!department) return res.status(400).json({ error: 'Department is not part of this workspace' })
      }
      updates.department = departmentId || null
    }

    if (Object.prototype.hasOwnProperty.call(body, 'portalRole')) {
      const portalRole = typeof body.portalRole === 'string' ? body.portalRole.trim().toLowerCase() : ''
      if (portalRole && !['finance', 'hr', 'sales', 'services', 'manager'].includes(portalRole)) {
        return res.status(400).json({ error: 'Invalid employee portal role' })
      }
      updates.portalRole = portalRole || null
    }

    if (Object.prototype.hasOwnProperty.call(body, 'title')) {
      const title = typeof body.title === 'string' ? body.title.trim() : ''
      if (title.length > 200) return res.status(400).json({ error: 'Employee designation is too long' })
      updates.title = title || null
    }

    if (Object.keys(updates).length === 1) {
      return res.status(400).json({ error: 'At least one employee field must be provided' })
    }

    const [employee] = await db.update(employees)
      .set(updates)
      .where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)))
      .returning({
        id: employees.id,
        employeeNumber: employees.employeeNumber,
        name: employees.name,
        department: employees.department,
        portalRole: employees.portalRole,
        title: employees.title,
        email: employees.email,
        status: employees.status,
      })

    if (!employee) return res.status(404).json({ error: 'Employee record not found' })
    await recordAudit(req, { workspaceId, action: 'employee.updated', entityType: 'employee', entityId: employeeId, after: { changed: Object.keys(updates).filter((key) => key !== 'updatedAt'), employee } })
    return res.json({ employee })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to update employee record' })
  }
})

workspaceRoutes.get('/employees/:employeeId/compensation', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const employeeId = typeof req.params.employeeId === 'string' ? req.params.employeeId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.salary.view')

    const [employee] = await db.select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)))
      .limit(1)
    if (!employee) return res.status(404).json({ error: 'Employee record not found' })

    const records = await db.select({
      id: employeeCompensation.id,
      effectiveMonth: employeeCompensation.effectiveMonth,
      grossAmount: employeeCompensation.grossAmount,
      currency: employeeCompensation.currency,
      payFrequency: employeeCompensation.payFrequency,
      notes: employeeCompensation.notes,
      createdAt: employeeCompensation.createdAt,
    }).from(employeeCompensation)
      .where(and(
        eq(employeeCompensation.employeeId, employeeId),
        eq(employeeCompensation.workspaceId, workspaceId),
      ))
      .orderBy(desc(employeeCompensation.effectiveMonth))

    return res.json({ compensation: records })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch compensation history' })
  }
})

workspaceRoutes.post('/employees/:employeeId/compensation', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const employeeId = typeof req.params.employeeId === 'string' ? req.params.employeeId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.salary.manage')

    const [employee] = await db.select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)))
      .limit(1)
    if (!employee) return res.status(404).json({ error: 'Employee record not found' })

    const effectiveMonth = typeof req.body?.effectiveMonth === 'string' ? req.body.effectiveMonth.trim() : ''
    if (!monthBounds(effectiveMonth)) {
      return res.status(400).json({ error: 'effectiveMonth must be in YYYY-MM format' })
    }

    const amount = typeof req.body?.grossAmount === 'string'
      ? req.body.grossAmount.trim()
      : typeof req.body?.grossAmount === 'number' && Number.isFinite(req.body.grossAmount)
        ? String(req.body.grossAmount)
        : ''
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      return res.status(400).json({ error: 'Gross compensation must be a positive amount with up to two decimal places' })
    }

    const currency = typeof req.body?.currency === 'string' ? req.body.currency.trim().toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'Currency must be a three-letter code' })

    const payFrequency = typeof req.body?.payFrequency === 'string' ? req.body.payFrequency.trim().toLowerCase() : ''
    const validFrequencies = ['hourly', 'weekly', 'biweekly', 'semimonthly', 'monthly', 'annual']
    if (!validFrequencies.includes(payFrequency)) return res.status(400).json({ error: 'Invalid pay frequency' })

    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : ''
    if (notes.length > 2000) return res.status(400).json({ error: 'Compensation notes must not exceed 2,000 characters' })

    const [record] = await db.insert(employeeCompensation).values({
      workspaceId,
      employeeId,
      effectiveMonth: `${effectiveMonth}-01`,
      grossAmount: amount,
      currency,
      payFrequency,
      notes: notes || null,
      createdByUserId: context.userId,
    }).returning({ id: employeeCompensation.id })

    await recordAudit(req, { workspaceId, action: 'compensation.recorded', entityType: 'employee_compensation', entityId: record.id, after: { employeeId, effectiveMonth, grossAmount: amount, currency, payFrequency } })
    return res.status(201).json({ created: true, compensationId: record.id })
  } catch (error: any) {
    if (isUniqueViolation(error)) {
      return res.status(409).json({ error: 'Compensation is already recorded for this employee and month' })
    }
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to record compensation' })
  }
})

workspaceRoutes.get('/hr/attendance', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const bounds = monthBounds(month)
    if (!bounds) return res.status(400).json({ error: 'month must be in YYYY-MM format' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.attendance.view')

    const records = await db.select({
      id: hrAttendance.id,
      employeeId: hrAttendance.employeeId,
      employeeName: employees.name,
      employeeNumber: employees.employeeNumber,
      attendanceDate: hrAttendance.attendanceDate,
      status: hrAttendance.status,
      clockIn: hrAttendance.clockIn,
      clockOut: hrAttendance.clockOut,
      notes: hrAttendance.notes,
    }).from(hrAttendance)
      .innerJoin(employees, and(
        eq(employees.id, hrAttendance.employeeId),
        eq(employees.workspaceId, workspaceId),
      ))
      .where(and(
        eq(hrAttendance.workspaceId, workspaceId),
        gte(hrAttendance.attendanceDate, bounds.start),
        lte(hrAttendance.attendanceDate, bounds.end),
      ))
      .orderBy(hrAttendance.attendanceDate, employees.name)

    return res.json({ attendance: records, canManage: context.permissions.includes('hr.attendance.manage') })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch attendance records' })
  }
})

workspaceRoutes.post('/hr/attendance', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const employeeId = typeof req.body?.employeeId === 'string' ? req.body.employeeId.trim() : ''
    const attendanceDate = typeof req.body?.attendanceDate === 'string' ? req.body.attendanceDate.trim() : ''
    if (!workspaceId || !employeeId || !attendanceDate) {
      return res.status(400).json({ error: 'workspaceId, employeeId, and attendanceDate are required' })
    }
    if (!isValidDateOnly(attendanceDate)) return res.status(400).json({ error: 'attendanceDate must be a valid YYYY-MM-DD date' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.attendance.manage')

    const [employee] = await db.select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)))
      .limit(1)
    if (!employee) return res.status(404).json({ error: 'Employee record not found' })

    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : 'present'
    if (!['present', 'absent', 'late', 'half_day', 'remote'].includes(status)) {
      return res.status(400).json({ error: 'Invalid attendance status' })
    }
    const clockIn = typeof req.body?.clockIn === 'string' && req.body.clockIn.trim() ? new Date(req.body.clockIn) : null
    const clockOut = typeof req.body?.clockOut === 'string' && req.body.clockOut.trim() ? new Date(req.body.clockOut) : null
    if ((clockIn && Number.isNaN(clockIn.getTime())) || (clockOut && Number.isNaN(clockOut.getTime()))) {
      return res.status(400).json({ error: 'Clock-in and clock-out must be valid timestamps' })
    }
    if (clockIn && clockOut && clockOut < clockIn) {
      return res.status(400).json({ error: 'Clock-out cannot be earlier than clock-in' })
    }
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : ''
    if (notes.length > 2000) return res.status(400).json({ error: 'Attendance notes must not exceed 2,000 characters' })

    const [record] = await db.insert(hrAttendance).values({
      workspaceId,
      employeeId,
      attendanceDate,
      status,
      clockIn,
      clockOut,
      notes: notes || null,
      recordedByUserId: context.userId,
    }).returning({ id: hrAttendance.id })
    await recordAudit(req, { workspaceId, action: 'attendance.recorded', entityType: 'attendance', entityId: record.id, after: { employeeId, attendanceDate, status } })
    return res.status(201).json({ created: true, attendanceId: record.id })
  } catch (error: any) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: 'Attendance is already recorded for this employee and date' })
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to record attendance' })
  }
})

workspaceRoutes.get('/hr/leave-requests', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const bounds = monthBounds(month)
    if (!bounds) return res.status(400).json({ error: 'month must be in YYYY-MM format' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.leave.view')

    const records = await db.select({
      id: hrLeaveRequests.id,
      employeeId: hrLeaveRequests.employeeId,
      employeeName: employees.name,
      employeeNumber: employees.employeeNumber,
      leaveType: hrLeaveRequests.leaveType,
      startDate: hrLeaveRequests.startDate,
      endDate: hrLeaveRequests.endDate,
      reason: hrLeaveRequests.reason,
      status: hrLeaveRequests.status,
      reviewedByUserId: hrLeaveRequests.reviewedByUserId,
      reviewedAt: hrLeaveRequests.reviewedAt,
      reviewNote: hrLeaveRequests.reviewNote,
      createdAt: hrLeaveRequests.createdAt,
    }).from(hrLeaveRequests)
      .innerJoin(employees, and(
        eq(employees.id, hrLeaveRequests.employeeId),
        eq(employees.workspaceId, workspaceId),
      ))
      .where(and(
        eq(hrLeaveRequests.workspaceId, workspaceId),
        lte(hrLeaveRequests.startDate, bounds.end),
        gte(hrLeaveRequests.endDate, bounds.start),
      ))
      .orderBy(hrLeaveRequests.startDate, employees.name)

    return res.json({ leaveRequests: records, canManage: context.permissions.includes('hr.leave.manage') })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch leave requests' })
  }
})

workspaceRoutes.get('/hr/me', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const bounds = monthBounds(month)
    if (!bounds) return res.status(400).json({ error: 'month must be in YYYY-MM format' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    const canViewAttendance = context.permissions.includes('hr.attendance.self_view')
    const canViewLeave = context.permissions.includes('hr.leave.self_view')
    if (!canViewAttendance && !canViewLeave) {
      assertPermission(context, 'hr.attendance.self_view')
    }

    const ownEmployees = await db.select({
      id: employees.id,
      name: employees.name,
      employeeNumber: employees.employeeNumber,
      title: employees.title,
      department: employees.department,
    }).from(employees).where(and(
      eq(employees.workspaceId, workspaceId),
      eq(employees.userId, context.userId),
      eq(employees.status, 'active'),
    )).limit(2)

    if (ownEmployees.length === 0) return res.status(404).json({ error: 'Active employee record not found for this account' })
    if (ownEmployees.length > 1) return res.status(409).json({ error: 'Multiple active employee records are linked to this account' })

    const employee = ownEmployees[0]
    const attendance = canViewAttendance
      ? await db.select({
        id: hrAttendance.id,
        attendanceDate: hrAttendance.attendanceDate,
        status: hrAttendance.status,
        clockIn: hrAttendance.clockIn,
        clockOut: hrAttendance.clockOut,
        notes: hrAttendance.notes,
      }).from(hrAttendance).where(and(
        eq(hrAttendance.workspaceId, workspaceId),
        eq(hrAttendance.employeeId, employee.id),
        gte(hrAttendance.attendanceDate, bounds.start),
        lte(hrAttendance.attendanceDate, bounds.end),
      )).orderBy(hrAttendance.attendanceDate)
      : []
    const leaveRequests = canViewLeave
      ? await db.select({
        id: hrLeaveRequests.id,
        leaveType: hrLeaveRequests.leaveType,
        startDate: hrLeaveRequests.startDate,
        endDate: hrLeaveRequests.endDate,
        reason: hrLeaveRequests.reason,
        status: hrLeaveRequests.status,
        createdAt: hrLeaveRequests.createdAt,
      }).from(hrLeaveRequests).where(and(
        eq(hrLeaveRequests.workspaceId, workspaceId),
        eq(hrLeaveRequests.employeeId, employee.id),
        lte(hrLeaveRequests.startDate, bounds.end),
        gte(hrLeaveRequests.endDate, bounds.start),
      )).orderBy(desc(hrLeaveRequests.createdAt))
      : []

    return res.json({
      employee,
      attendance,
      leaveRequests,
      canRequestLeave: context.permissions.includes('hr.leave.self_manage'),
      canClock: context.permissions.includes('hr.attendance.self_manage'),
    })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch your HR records' })
  }
})

/** Serialises leave decisions for one employee so two requests cannot both pass the balance check. */
async function withEmployeeLock<T>(employeeId: string, work: (tx: any) => Promise<T>): Promise<T> {
  return db.transaction(async (tx: any) => {
    await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, employeeId)).for('update')
    return work(tx)
  })
}

workspaceRoutes.post('/hr/me/leave-requests', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : ''
    const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : ''
    const leaveType = typeof req.body?.leaveType === 'string' ? req.body.leaveType.trim().toLowerCase() : ''
    if (!workspaceId || !startDate || !endDate || !leaveType) {
      return res.status(400).json({ error: 'workspaceId, leaveType, startDate, and endDate are required' })
    }
    if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate) || endDate < startDate) {
      return res.status(400).json({ error: 'Leave dates must be valid and endDate cannot be before startDate' })
    }

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.leave.self_manage')
    const ownEmployees = await db.select({ id: employees.id })
      .from(employees)
      .where(and(
        eq(employees.workspaceId, workspaceId),
        eq(employees.userId, context.userId),
        eq(employees.status, 'active'),
      ))
      .limit(2)
    if (ownEmployees.length === 0) return res.status(404).json({ error: 'Active employee record not found for this account' })
    if (ownEmployees.length > 1) return res.status(409).json({ error: 'Multiple active employee records are linked to this account' })

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length > 2000) return res.status(400).json({ error: 'Leave reason must not exceed 2,000 characters' })
    const record = await withEmployeeLock(ownEmployees[0].id, async (tx) => {
      await assertLeaveAvailable({ workspaceId, employeeId: ownEmployees[0].id, leaveType, startDate, endDate })
      const [created] = await tx.insert(hrLeaveRequests).values({
        workspaceId,
        employeeId: ownEmployees[0].id,
        leaveType,
        startDate,
        endDate,
        reason: reason || null,
        createdByUserId: context.userId,
      }).returning({ id: hrLeaveRequests.id })
      return created
    })
    return res.status(201).json({ created: true, leaveRequestId: record.id })
  } catch (error: any) {
    if (error instanceof LeaveBalanceError) return res.status(error.status).json({ error: error.message })
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to submit your leave request' })
  }
})

workspaceRoutes.post('/hr/leave-requests', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const employeeId = typeof req.body?.employeeId === 'string' ? req.body.employeeId.trim() : ''
    const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : ''
    const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : ''
    const leaveType = typeof req.body?.leaveType === 'string' ? req.body.leaveType.trim().toLowerCase() : ''
    if (!workspaceId || !employeeId || !startDate || !endDate || !leaveType) {
      return res.status(400).json({ error: 'workspaceId, employeeId, leaveType, startDate, and endDate are required' })
    }
    if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate) || endDate < startDate) {
      return res.status(400).json({ error: 'Leave dates must be valid and endDate cannot be before startDate' })
    }

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.leave.manage')
    const [employee] = await db.select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId)))
      .limit(1)
    if (!employee) return res.status(404).json({ error: 'Employee record not found' })

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length > 2000) return res.status(400).json({ error: 'Leave reason must not exceed 2,000 characters' })
    const record = await withEmployeeLock(employeeId, async (tx) => {
      await assertLeaveAvailable({ workspaceId, employeeId, leaveType, startDate, endDate })
      const [created] = await tx.insert(hrLeaveRequests).values({
        workspaceId,
        employeeId,
        leaveType,
        startDate,
        endDate,
        reason: reason || null,
        createdByUserId: context.userId,
      }).returning({ id: hrLeaveRequests.id })
      return created
    })
    return res.status(201).json({ created: true, leaveRequestId: record.id })
  } catch (error: any) {
    if (error instanceof LeaveBalanceError) return res.status(error.status).json({ error: error.message })
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to create leave request' })
  }
})

workspaceRoutes.patch('/hr/leave-requests/:requestId', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const requestId = typeof req.params.requestId === 'string' ? req.params.requestId.trim() : ''
    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : ''
    if (!workspaceId || !requestId) return res.status(400).json({ error: 'workspaceId and requestId are required' })
    if (!['approved', 'declined', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Status must be approved, declined, or cancelled' })
    }

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.leave.manage')
    const [existing] = await db.select().from(hrLeaveRequests).where(and(
      eq(hrLeaveRequests.id, requestId),
      eq(hrLeaveRequests.workspaceId, workspaceId),
      eq(hrLeaveRequests.status, 'pending'),
    )).limit(1)
    if (!existing) return res.status(404).json({ error: 'Pending leave request not found' })
    const [request] = await withEmployeeLock(existing.employeeId, async (tx) => {
      // Approving spends the balance, so check it again now: other requests may have been approved since this one was made.
      if (status === 'approved') {
        await assertLeaveAvailable({ workspaceId, employeeId: existing.employeeId, leaveType: existing.leaveType, startDate: existing.startDate, endDate: existing.endDate, forApprovalOf: existing.id })
      }
      return tx.update(hrLeaveRequests).set({
        status,
        reviewedByUserId: status === 'cancelled' ? null : context.userId,
        reviewedAt: status === 'cancelled' ? null : new Date(),
        reviewNote: typeof req.body?.reviewNote === 'string' ? req.body.reviewNote.trim().slice(0, 2000) || null : null,
      }).where(and(
        eq(hrLeaveRequests.id, requestId),
        eq(hrLeaveRequests.workspaceId, workspaceId),
        eq(hrLeaveRequests.status, 'pending'),
      )).returning({ id: hrLeaveRequests.id })
    })

    if (!request) return res.status(404).json({ error: 'Pending leave request not found' })
    await recordAudit(req, { workspaceId, action: `leave.${status}`, entityType: 'leave_request', entityId: requestId, after: { status } })
    return res.json({ updated: true })
  } catch (error: any) {
    if (error instanceof LeaveBalanceError) return res.status(error.status).json({ error: error.message })
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to update leave request' })
  }
})

workspaceRoutes.get('/hr/payroll-runs', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const bounds = monthBounds(month)
    if (!bounds) return res.status(400).json({ error: 'month must be in YYYY-MM format' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.payroll.view')
    const runs = await db.select({
      id: hrPayrollRuns.id,
      periodMonth: hrPayrollRuns.periodMonth,
      currency: hrPayrollRuns.currency,
      status: hrPayrollRuns.status,
      totalGross: hrPayrollRuns.totalGross,
      approvedAt: hrPayrollRuns.approvedAt,
      paidAt: hrPayrollRuns.paidAt,
      createdAt: hrPayrollRuns.createdAt,
    }).from(hrPayrollRuns)
      .where(and(eq(hrPayrollRuns.workspaceId, workspaceId), eq(hrPayrollRuns.periodMonth, bounds.start)))
      .orderBy(hrPayrollRuns.currency)

    const compensationCurrencies = await db.select({
      currency: employeeCompensation.currency,
    }).from(employeeCompensation)
      .innerJoin(employees, and(
        eq(employees.id, employeeCompensation.employeeId),
        eq(employees.workspaceId, workspaceId),
        eq(employees.status, 'active'),
      ))
      .where(and(
        eq(employeeCompensation.workspaceId, workspaceId),
        eq(employeeCompensation.effectiveMonth, bounds.start),
      ))

    const runIds = runs.map((run: { id: string }) => run.id)
    const items = runIds.length > 0
      ? await db.select({
          id: hrPayrollItems.id,
          payrollRunId: hrPayrollItems.payrollRunId,
          employeeId: hrPayrollItems.employeeId,
          employeeName: hrPayrollItems.employeeName,
          employeeNumber: hrPayrollItems.employeeNumber,
          grossAmount: hrPayrollItems.grossAmount,
          currency: hrPayrollItems.currency,
          payFrequency: hrPayrollItems.payFrequency,
          deductionAmount: hrPayrollItems.deductionAmount,
        }).from(hrPayrollItems)
          .where(and(eq(hrPayrollItems.workspaceId, workspaceId), inArray(hrPayrollItems.payrollRunId, runIds)))
          .orderBy(hrPayrollItems.employeeName)
      : []

    return res.json({
      runs: runs.map((run: { id: string }) => ({
        ...run,
        items: items.filter((item: { payrollRunId: string }) => item.payrollRunId === run.id),
      })),
      availableCurrencies: [...new Set(compensationCurrencies.map((row: { currency: string }) => row.currency))],
      canManage: context.permissions.includes('hr.payroll.manage'),
    })
  } catch (error: any) {
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to fetch payroll drafts' })
  }
})

workspaceRoutes.post('/hr/payroll-runs', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const month = typeof req.body?.month === 'string' ? req.body.month.trim() : ''
    const currency = typeof req.body?.currency === 'string' ? req.body.currency.trim().toUpperCase() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const bounds = monthBounds(month)
    if (!bounds) return res.status(400).json({ error: 'month must be in YYYY-MM format' })
    if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'Currency must be a three-letter code' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.payroll.manage')
    const compensationRows = await db.select({
      employeeId: employeeCompensation.employeeId,
      employeeName: employees.name,
      employeeNumber: employees.employeeNumber,
      grossAmount: employeeCompensation.grossAmount,
      currency: employeeCompensation.currency,
      payFrequency: employeeCompensation.payFrequency,
    }).from(employeeCompensation)
      .innerJoin(employees, and(
        eq(employees.id, employeeCompensation.employeeId),
        eq(employees.workspaceId, workspaceId),
        eq(employees.status, 'active'),
      ))
      .where(and(
        eq(employeeCompensation.workspaceId, workspaceId),
        eq(employeeCompensation.effectiveMonth, bounds.start),
        eq(employeeCompensation.currency, currency),
      ))
      .orderBy(employees.name)

    if (compensationRows.length === 0) {
      return res.status(400).json({ error: `No active employee compensation exists for ${month} in ${currency}` })
    }

    if (compensationRows.some((row: { payFrequency: string }) => row.payFrequency !== 'monthly')) {
      return res.status(400).json({
        error: 'Draft payroll currently supports monthly compensation only. Other pay frequencies require validated period calculations before processing.',
      })
    }

    const grossCents = compensationRows.reduce(
      (sum: number, row: { grossAmount: string }) => sum + Math.round(Number(row.grossAmount) * 100),
      0,
    )
    if (!Number.isSafeInteger(grossCents) || grossCents <= 0) {
      return res.status(400).json({ error: 'Total gross compensation is outside the supported amount range' })
    }
    const totalGross = (grossCents / 100).toFixed(2)

    const result = await db.transaction(async (tx: any) => {
      const [run] = await tx.insert(hrPayrollRuns).values({
        workspaceId,
        periodMonth: bounds.start,
        currency,
        status: 'draft',
        totalGross,
        createdByUserId: context.userId,
      }).returning({ id: hrPayrollRuns.id })
      if (!run) throw new Error('Payroll draft could not be created')

      const createdItems = await tx.insert(hrPayrollItems).values(compensationRows.map((row: {
        employeeId: string;
        employeeName: string;
        employeeNumber: string | null;
        grossAmount: string;
        currency: string;
        payFrequency: string;
      }) => ({
        workspaceId,
        payrollRunId: run.id,
        employeeId: row.employeeId,
        employeeName: row.employeeName,
        employeeNumber: row.employeeNumber,
        grossAmount: row.grossAmount,
        currency: row.currency,
        payFrequency: row.payFrequency,
      }))).returning({ id: hrPayrollItems.id, employeeId: hrPayrollItems.employeeId, grossAmount: hrPayrollItems.grossAmount })

      // Take this month's installment of any salary advance that has been disbursed to the person, never more than their gross pay.
      // Advance rows are locked so two drafts made at once cannot both schedule the same installment.
      for (const item of createdItems as Array<{ id: string; employeeId: string; grossAmount: string }>) {
        const advances = await tx.select().from(hrAdvances)
          .where(and(eq(hrAdvances.workspaceId, workspaceId), eq(hrAdvances.employeeId, item.employeeId), eq(hrAdvances.currency, currency), eq(hrAdvances.status, 'disbursed')))
          .orderBy(hrAdvances.disbursedAt).for('update')
        let room = BigInt(Math.round(Number(item.grossAmount) * 100))
        let deducted = 0n
        // A person who is leaving and chose to settle from final pay has the WHOLE balance taken, up to this month's gross pay.
        const [settling] = await tx.select({ id: hrOffboardings.id }).from(hrOffboardings)
          .where(and(eq(hrOffboardings.workspaceId, workspaceId), eq(hrOffboardings.employeeId, item.employeeId), eq(hrOffboardings.status, 'initiated'), eq(hrOffboardings.advanceTreatment, 'settle_in_final_pay'))).limit(1)
        for (const advance of advances) {
          const remaining = await remainingToSchedule(tx, advance)
          const installment = settling ? remaining : BigInt(Math.round(Number(advance.installmentAmount) * 100))
          const take = [installment, remaining, room].reduce((least, value) => (value < least ? value : least))
          if (take <= 0n) continue
          await tx.insert(hrPayrollDeductions).values({ workspaceId, payrollRunId: run.id, payrollItemId: item.id, advanceId: advance.id, amount: (Number(take) / 100).toFixed(2) })
          room -= take
          deducted += take
        }
        if (deducted > 0n) await tx.update(hrPayrollItems).set({ deductionAmount: (Number(deducted) / 100).toFixed(2) }).where(eq(hrPayrollItems.id, item.id))
      }
      return run
    })

    await recordAudit(req, { workspaceId, action: 'payroll.created', entityType: 'payroll_run', entityId: result.id, after: { month, currency, totalGross, status: 'draft' } })
    return res.status(201).json({ created: true, runId: result.id, status: 'draft' })
  } catch (error: any) {
    if (isUniqueViolation(error)) {
      return res.status(409).json({ error: 'A payroll draft already exists for this workspace, month, and currency' })
    }
    const status = error?.message === 'Authentication required'
      ? 401
      : error?.message?.startsWith('Permission denied') ||
        error?.message === 'Active workspace membership required' ||
        error?.message === 'No active RBAC role is assigned to this workspace membership'
        ? 403
        : 500
    return res.status(status).json({ error: error?.message || 'Failed to create payroll draft' })
  }
})

// Drizzle wraps driver errors, so the PostgreSQL error code can sit on `cause`.
function isUniqueViolation(error: any): boolean {
  return error?.code === '23505' || error?.cause?.code === '23505'
}

function authzErrorStatus(error: any): number {
  const message: string = error?.message || ''
  if (message === 'Authentication required') return 401
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return 403
  return 500
}

const PAYROLL_TRANSITIONS: Record<string, string[]> = {
  draft: ['approved', 'cancelled'],
  approved: ['paid', 'cancelled'],
}

workspaceRoutes.patch('/hr/payroll-runs/:runId', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const runId = typeof req.params.runId === 'string' ? req.params.runId.trim() : ''
    const nextStatus = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : ''
    if (!workspaceId || !runId) return res.status(400).json({ error: 'workspaceId and runId are required' })
    if (!['approved', 'paid', 'cancelled'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Status must be approved, paid, or cancelled' })
    }

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.payroll.manage')
    const [run] = await db.select({ id: hrPayrollRuns.id, status: hrPayrollRuns.status })
      .from(hrPayrollRuns)
      .where(and(eq(hrPayrollRuns.id, runId), eq(hrPayrollRuns.workspaceId, workspaceId)))
      .limit(1)
    if (!run) return res.status(404).json({ error: 'Payroll run not found' })
    if (!(PAYROLL_TRANSITIONS[run.status] || []).includes(nextStatus)) {
      return res.status(409).json({ error: `A ${run.status} payroll run cannot be changed to ${nextStatus}` })
    }

    // Paying records the outflow in the company ledger, in one transaction with the status change.
    if (nextStatus === 'paid') {
      assertPermission(context, 'finance.manage')
      await payPayrollRun({ workspaceId, runId, accountId: req.body?.accountId, userId: context.userId })
      await recordAudit(req, { workspaceId, action: 'payroll.paid', entityType: 'payroll_run', entityId: runId, before: { status: run.status }, after: { status: 'paid', accountId: req.body.accountId.trim() } })
      return res.json({ updated: true, status: 'paid' })
    }

    const now = new Date()
    const changes: Record<string, unknown> = { status: nextStatus }
    if (nextStatus === 'approved') Object.assign(changes, { approvedByUserId: context.userId, approvedAt: now })
    if (nextStatus === 'paid') Object.assign(changes, { paidByUserId: context.userId, paidAt: now })
    const [updated] = await db.update(hrPayrollRuns).set(changes).where(and(
      eq(hrPayrollRuns.id, runId),
      eq(hrPayrollRuns.workspaceId, workspaceId),
      eq(hrPayrollRuns.status, run.status),
    )).returning({ id: hrPayrollRuns.id })
    if (!updated) return res.status(409).json({ error: 'Payroll run was changed by someone else. Refresh and try again.' })
    await recordAudit(req, { workspaceId, action: `payroll.${nextStatus}`, entityType: 'payroll_run', entityId: runId, before: { status: run.status }, after: { status: nextStatus } })
    return res.json({ updated: true, status: nextStatus })
  } catch (error: any) {
    if (error instanceof PayrollPostingError) return res.status(error.status).json({ error: error.message })
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to update payroll run' })
  }
})

workspaceRoutes.post('/hr/me/clock', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const action = typeof req.body?.action === 'string' ? req.body.action.trim().toLowerCase() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    if (action !== 'in' && action !== 'out') return res.status(400).json({ error: 'action must be in or out' })

    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'hr.attendance.self_manage')
    const ownEmployees = await db.select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, context.userId), eq(employees.status, 'active')))
      .limit(2)
    if (ownEmployees.length === 0) return res.status(404).json({ error: 'Active employee record not found for this account' })
    if (ownEmployees.length > 1) return res.status(409).json({ error: 'Multiple active employee records are linked to this account' })

    const employeeId = ownEmployees[0].id
    const now = new Date()
    const today = now.toISOString().slice(0, 10)
    const [existing] = await db.select({ id: hrAttendance.id, clockIn: hrAttendance.clockIn, clockOut: hrAttendance.clockOut })
      .from(hrAttendance)
      .where(and(eq(hrAttendance.workspaceId, workspaceId), eq(hrAttendance.employeeId, employeeId), eq(hrAttendance.attendanceDate, today)))
      .limit(1)

    if (action === 'in') {
      if (existing?.clockIn) return res.status(409).json({ error: 'You have already clocked in today' })
      if (existing) {
        await db.update(hrAttendance).set({ clockIn: now }).where(eq(hrAttendance.id, existing.id))
        return res.json({ clockedIn: true, clockIn: now.toISOString() })
      }
      await db.insert(hrAttendance).values({
        workspaceId, employeeId, attendanceDate: today, status: 'present', clockIn: now, recordedByUserId: context.userId,
      })
      return res.status(201).json({ clockedIn: true, clockIn: now.toISOString() })
    }

    if (!existing?.clockIn) return res.status(409).json({ error: 'Clock in before clocking out' })
    if (existing.clockOut) return res.status(409).json({ error: 'You have already clocked out today' })
    await db.update(hrAttendance).set({ clockOut: now }).where(eq(hrAttendance.id, existing.id))
    return res.json({ clockedOut: true, clockOut: now.toISOString() })
  } catch (error: any) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: 'Attendance is already recorded for today' })
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to record attendance' })
  }
})

workspaceRoutes.get('/departments', async (req, res) => {
  try {
    const userId = requireUser(req)
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    const membership = await getMembership(userId, workspaceId)
    if (!membership) {
      return res.status(403).json({ error: 'Workspace access denied' })
    }

    let rows = await db
      .select({
        id: departments.id,
        workspaceId: departments.workspaceId,
        name: departments.name,
        code: departments.code,
        description: departments.description,
        managerUserId: departments.managerUserId,
        status: departments.status,
      })
      .from(departments)
      .where(eq(departments.workspaceId, workspaceId))
      .orderBy(departments.name)

    if (rows.length === 0) {
      const defaults = [
        { workspaceId, name: 'Pre-Construction', code: 'PRE', description: 'Pre-construction & bidding', status: 'active' },
        { workspaceId, name: 'Estimating', code: 'EST', description: 'Quantity takeoff & cost estimation', status: 'active' },
        { workspaceId, name: 'Virtual Design & Construction', code: 'VDC', description: 'BIM & 3D modeling', status: 'active' },
        { workspaceId, name: 'Client Relations', code: 'CR', description: 'Sales & business development', status: 'active' },
      ]
      await db.insert(departments).values(defaults).onConflictDoNothing()
      rows = await db
        .select({
          id: departments.id,
          workspaceId: departments.workspaceId,
          name: departments.name,
          code: departments.code,
          description: departments.description,
          managerUserId: departments.managerUserId,
          status: departments.status,
        })
        .from(departments)
        .where(eq(departments.workspaceId, workspaceId))
        .orderBy(departments.name)
    }

    return res.json({ departments: rows })
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch workspace departments' })
  }
})

workspaceRoutes.post('/departments', async (req, res) => {
try {
    const userId = requireUser(req)

    const workspaceId =
      typeof req.body?.workspaceId === 'string'
        ? req.body.workspaceId.trim()
        : ''

    const name =
      typeof req.body?.name === 'string'
        ? req.body.name.trim()
        : ''

    const code =
      typeof req.body?.code === 'string'
        ? req.body.code.trim()
        : ''

    const description =
      typeof req.body?.description === 'string'
        ? req.body.description.trim()
        : ''

    const managerUserId =
      typeof req.body?.managerUserId === 'string'
        ? req.body.managerUserId.trim()
        : ''

    const status =
      typeof req.body?.status === 'string'
        ? req.body.status.trim()
        : 'active'

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    if (!name) {
      return res.status(400).json({ error: 'Department name is required' })
    }

    if (!['active', 'inactive'].includes(status)) {
      return res.status(400).json({ error: 'Invalid department status' })
    }

    // People & Access permission decides who manages departments (owners and admins hold it by default).
    await requireWorkspaceRoleAccess(req, workspaceId)

const [department] = await db
  .insert(departments)
  .values({
    workspaceId,
    name,
    code: code || null,
    description: description || null,
    managerUserId: managerUserId || null,
    status,
  })
  .returning({
    id: departments.id,
    workspaceId: departments.workspaceId,
    name: departments.name,
    code: departments.code,
    description: departments.description,
    managerUserId: departments.managerUserId,
    status: departments.status,
  })

await recordAudit(req, { workspaceId, action: 'department.created', entityType: 'department', entityId: department.id, after: department })
return res.status(201).json({ department })
} catch (error: any) {
    { const authzStatus = authzErrorStatus(error); if (authzStatus !== 500) return res.status(authzStatus).json({ error: error?.message }) }
  if (isUniqueViolation(error)) {
    return res.status(409).json({
      error: 'A department with this name already exists in this workspace',
    })
  }

  return res.status(500).json({
    error: error?.message || 'Failed to create department',
  })
}
})
workspaceRoutes.patch('/departments/:id', async (req, res) => {
  try {
    const userId = requireUser(req)

    const departmentId =
      typeof req.params.id === 'string' ? req.params.id.trim() : ''

    const workspaceId =
      typeof req.body?.workspaceId === 'string'
        ? req.body.workspaceId.trim()
        : ''

    if (!departmentId || !workspaceId) {
      return res.status(400).json({
        error: 'department id and workspaceId are required',
      })
    }

    // People & Access permission decides who manages departments (owners and admins hold it by default).
    await requireWorkspaceRoleAccess(req, workspaceId)

    const existing = await db
      .select({
        id: departments.id,
        workspaceId: departments.workspaceId,
      })
      .from(departments)
      .where(
        and(
          eq(departments.id, departmentId),
          eq(departments.workspaceId, workspaceId),
        ),
      )
      .limit(1)

    if (existing.length === 0) {
      return res.status(404).json({ error: 'Department not found' })
    }

    const updates: Record<string, unknown> = {}

    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim()

      if (!name) {
        return res.status(400).json({
          error: 'Department name cannot be empty',
        })
      }

      updates.name = name
    }

    if (typeof req.body?.code === 'string') {
      updates.code = req.body.code.trim() || null
    }

    if (typeof req.body?.description === 'string') {
      updates.description = req.body.description.trim() || null
    }

    if (typeof req.body?.managerUserId === 'string') {
      updates.managerUserId = req.body.managerUserId.trim() || null
    }

    if (typeof req.body?.status === 'string') {
      const status = req.body.status.trim()

      if (!['active', 'inactive'].includes(status)) {
        return res.status(400).json({
          error: 'Invalid department status',
        })
      }

      updates.status = status
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        error: 'No department changes were provided',
      })
    }

    const [department] = await db
      .update(departments)
      .set(updates)
      .where(
        and(
          eq(departments.id, departmentId),
          eq(departments.workspaceId, workspaceId),
        ),
      )
      .returning({
        id: departments.id,
        workspaceId: departments.workspaceId,
        name: departments.name,
        code: departments.code,
        description: departments.description,
        managerUserId: departments.managerUserId,
        status: departments.status,
      })

    await recordAudit(req, { workspaceId, action: 'department.updated', entityType: 'department', entityId: departmentId, after: department })
    return res.json({ department })
  } catch (error: any) {
    { const authzStatus = authzErrorStatus(error); if (authzStatus !== 500) return res.status(authzStatus).json({ error: error?.message }) }
    if (isUniqueViolation(error)) {
      return res.status(409).json({
        error: 'A department with this name already exists in this workspace',
      })
    }

    return res.status(500).json({
      error: error?.message || 'Failed to update department',
    })
  }
})

workspaceRoutes.delete('/departments/:id', async (req, res) => {
try {
    const userId = requireUser(req)

    const departmentId =
      typeof req.params.id === 'string' ? req.params.id.trim() : ''

    const workspaceId =
      typeof req.query.workspaceId === 'string'
        ? req.query.workspaceId.trim()
        : ''

    if (!departmentId || !workspaceId) {
      return res.status(400).json({
        error: 'department id and workspaceId are required',
      })
    }

    // People & Access permission decides who manages departments (owners and admins hold it by default).
    await requireWorkspaceRoleAccess(req, workspaceId)

    const existing = await db
      .select({
        id: departments.id,
      })
      .from(departments)
      .where(
        and(
          eq(departments.id, departmentId),
          eq(departments.workspaceId, workspaceId),
        ),
      )
      .limit(1)

    if (existing.length === 0) {
      return res.status(404).json({ error: 'Department not found' })
    }

    await db
      .update(departments)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(departments.id, departmentId),
          eq(departments.workspaceId, workspaceId),
        ),
      )

    await recordAudit(req, { workspaceId, action: 'department.deleted', entityType: 'department', entityId: departmentId })
    return res.json({
      ok: true,
      message: 'Department deactivated',
    })
  } catch (error: any) {
    { const authzStatus = authzErrorStatus(error); if (authzStatus !== 500) return res.status(authzStatus).json({ error: error?.message }) }
    return res.status(500).json({
      error: error?.message || 'Failed to remove department',
    })
  }
})

workspaceRoutes.get('/permissions', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    await requireWorkspaceRolesManage(req, workspaceId)

    const permissionRows = await db.select({
      id: permissions.id,
      code: permissions.code,
      name: permissions.name,
      module: permissions.module,
      description: permissions.description,
    }).from(permissions).orderBy(permissions.module, permissions.name)

    return res.json({ permissions: permissionRows })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to fetch permissions' })
  }
})

workspaceRoutes.get('/roles', async (req, res) => { try { const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''; if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' }); const context = await requireWorkspaceRolesManage(req, workspaceId); const roleRows = await db.select({ id: roles.id, workspaceId: roles.workspaceId, name: roles.name, code: roles.code, description: roles.description, scope: roles.scope, isSystemRole: roles.isSystemRole, status: roles.status }).from(roles).where(eq(roles.status, 'active')); const workspaceRoles = roleRows.filter((role: any) => role.workspaceId === workspaceId || role.workspaceId === null); const permissionRows = await db.select({ roleId: rolePermissions.roleId, permissionId: rolePermissions.permissionId }).from(rolePermissions); const allPermissions = await db.select({ id: permissions.id, code: permissions.code, name: permissions.name, module: permissions.module, description: permissions.description }).from(permissions); const permissionMap = new Map(allPermissions.map((permission: any) => [permission.id, permission])); const result = workspaceRoles.map((role: any) => ({ ...role, permissions: permissionRows.filter((link: any) => link.roleId === role.id).map((link: any) => permissionMap.get(link.permissionId)).filter(Boolean) })); return res.json({ roles: result, authorization: { realRole: context.realRole, simulation: context.simulation } }); } catch (error: any) { const status = authzErrorStatus(error); return res.status(status).json({ error: error?.message || 'Failed to fetch workspace roles' }); } })

workspaceRoutes.post('/roles', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : ''

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    if (!name) {
      return res.status(400).json({ error: 'Role name is required' })
    }

    const normalizedCode = normalizeRoleCode(code)
    if (SYSTEM_ROLE_CODES.has(normalizedCode)) {
      return res.status(400).json({ error: 'This role code is reserved for a system role' })
    }

    await requireWorkspaceRolesManage(req, workspaceId)

    const roleExists = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.code, normalizedCode))).limit(1)
    if (roleExists.length > 0) {
      return res.status(409).json({ error: 'A role with this code already exists in this workspace' })
    }

    const [createdRole] = await db.insert(roles).values({
      workspaceId,
      name,
      code: normalizedCode,
      description: description || null,
      scope: 'workspace',
      isSystemRole: false,
      status: 'active',
    }).returning({
      id: roles.id,
      workspaceId: roles.workspaceId,
      name: roles.name,
      code: roles.code,
      description: roles.description,
      scope: roles.scope,
      isSystemRole: roles.isSystemRole,
      status: roles.status,
    })

    await recordAudit(req, { workspaceId, action: 'role.created', entityType: 'role', entityId: createdRole.id, after: createdRole })
    return res.status(201).json({ role: createdRole })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to create workspace role' })
  }
})

workspaceRoutes.patch('/roles/:roleId', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const roleId = typeof req.params?.roleId === 'string' ? req.params.roleId.trim() : ''

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    if (!roleId) {
      return res.status(400).json({ error: 'roleId is required' })
    }

    await requireWorkspaceRolesManage(req, workspaceId)

    const existingRoles = await db.select({
      id: roles.id,
      workspaceId: roles.workspaceId,
      name: roles.name,
      code: roles.code,
      description: roles.description,
      scope: roles.scope,
      isSystemRole: roles.isSystemRole,
      status: roles.status,
    }).from(roles).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId))).limit(1)

    const existingRole = existingRoles[0]
    if (!existingRole) {
      return res.status(404).json({ error: 'Role not found in this workspace' })
    }

    const nextName = typeof req.body?.name === 'string' ? req.body.name.trim() : existingRole.name
    const nextDescription = typeof req.body?.description === 'string' ? req.body.description.trim() : existingRole.description || null
    const nextStatus = existingRole.isSystemRole
      ? existingRole.status
      : typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : existingRole.status
    const nextCode = existingRole.isSystemRole
      ? existingRole.code
      : typeof req.body?.code === 'string' ? req.body.code.trim() : existingRole.code

    if (!nextName) {
      return res.status(400).json({ error: 'Role name is required' })
    }

    if (!['active', 'inactive'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Invalid role status' })
    }

    const normalizedCode = normalizeRoleCode(nextCode)
    if (SYSTEM_ROLE_CODES.has(normalizedCode) && normalizedCode !== existingRole.code) {
      return res.status(400).json({ error: 'This role code is reserved for a system role' })
    }

    if (normalizedCode !== existingRole.code) {
      const roleExists = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.code, normalizedCode))).limit(1)
      if (roleExists.length > 0) {
        return res.status(409).json({ error: 'A role with this code already exists in this workspace' })
      }
    }

    const [updatedRole] = await db.update(roles).set({
      name: nextName,
      code: normalizedCode,
      description: nextDescription,
      status: nextStatus,
    }).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId))).returning({
      id: roles.id,
      workspaceId: roles.workspaceId,
      name: roles.name,
      code: roles.code,
      description: roles.description,
      scope: roles.scope,
      isSystemRole: roles.isSystemRole,
      status: roles.status,
    })

    await recordAudit(req, { workspaceId, action: 'role.updated', entityType: 'role', entityId: roleId, after: updatedRole })
    return res.json({ role: updatedRole })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to update workspace role' })
  }
})

workspaceRoutes.post('/roles/:roleId/permissions', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const roleId = typeof req.params?.roleId === 'string' ? req.params.roleId.trim() : ''
    const permissionCodes = Array.isArray(req.body?.permissionCodes)
      ? req.body.permissionCodes.map((item: unknown) => typeof item === 'string' ? item.trim() : '').filter(Boolean)
      : []
    const permissionIds = Array.isArray(req.body?.permissionIds)
      ? req.body.permissionIds.map((item: unknown) => typeof item === 'string' ? item.trim() : '').filter(Boolean)
      : []

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    if (!roleId) {
      return res.status(400).json({ error: 'roleId is required' })
    }

    if (!Array.isArray(req.body?.permissionCodes) && !Array.isArray(req.body?.permissionIds)) {
      return res.status(400).json({ error: 'permissionCodes or permissionIds must be provided as an array' })
    }

    await requireWorkspaceRolesManage(req, workspaceId)

    const existingRoleRows = await db.select({
      id: roles.id,
      workspaceId: roles.workspaceId,
      isSystemRole: roles.isSystemRole,
      status: roles.status,
    }).from(roles).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId))).limit(1)

    const existingRole = existingRoleRows[0]
    if (!existingRole) {
      return res.status(404).json({ error: 'Role not found in this workspace' })
    }

    const catalogRows = await db.select({
      id: permissions.id,
      code: permissions.code,
      name: permissions.name,
      module: permissions.module,
      description: permissions.description,
    }).from(permissions)

    const catalogById = new Map<string, any>(catalogRows.map((item: any) => [String(item.id), item]))
    const catalogByCode = new Map<string, any>(catalogRows.map((item: any) => [String(item.code), item]))

    const requestedPermissionIds = new Set<string>()

    for (const permissionCode of permissionCodes) {
      const match = catalogByCode.get(permissionCode)
      if (!match) {
        return res.status(400).json({ error: `Permission code not found: ${permissionCode}` })
      }
      requestedPermissionIds.add(String(match.id))
    }

    for (const permissionId of permissionIds) {
      const match = catalogById.get(String(permissionId))
      if (!match) {
        return res.status(400).json({ error: `Permission not found: ${permissionId}` })
      }
      requestedPermissionIds.add(String(permissionId))
    }

    const updatedLinks = await db.transaction(async (tx: any) => {
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId))
      if (requestedPermissionIds.size > 0) {
        await tx.insert(rolePermissions).values(Array.from(requestedPermissionIds).map((permissionId) => ({
          roleId,
          permissionId,
        }))).onConflictDoNothing()
      }
      return tx.select({
        roleId: rolePermissions.roleId,
        permissionId: rolePermissions.permissionId,
      }).from(rolePermissions).where(eq(rolePermissions.roleId, roleId))
    })

    await recordAudit(req, { workspaceId, action: 'role.permissions_changed', entityType: 'role', entityId: roleId, after: { permissionCodes: req.body?.permissionCodes ?? req.body?.permissions ?? null } })
    return res.json({
      roleId,
      permissions: updatedLinks.map((link: any) => catalogById.get(link.permissionId)).filter(Boolean),
    })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to update role permissions' })
  }
})

workspaceRoutes.post('/roles/restore-defaults', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })

    const userId = requireUser(req)
    try {
      await requireWorkspaceRolesManage(req, workspaceId)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Permission denied')) throw error
      const membership = await getMembership(userId, workspaceId)
      if (!membership || membership.role !== 'owner') throw error
    }

    await db.transaction(async (tx: any) => {
      await restoreWorkspaceRbacDefaults(tx, workspaceId)
    })

    await recordAudit(req, { workspaceId, action: 'role.defaults_restored', entityType: 'role' })
    return res.json({ ok: true, message: 'Default workspace roles and permissions have been restored.' })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to restore default role permissions' })
  }
})

workspaceRoutes.delete('/roles/:roleId', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    const roleId = typeof req.params?.roleId === 'string' ? req.params.roleId.trim() : ''

    if (!workspaceId) {
      return res.status(400).json({ error: 'workspaceId is required' })
    }

    if (!roleId) {
      return res.status(400).json({ error: 'roleId is required' })
    }

    await requireWorkspaceRolesManage(req, workspaceId)

    const row = await db.select({
      id: roles.id,
      workspaceId: roles.workspaceId,
      isSystemRole: roles.isSystemRole,
      status: roles.status,
    }).from(roles).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId))).limit(1)

    if (!row[0]) {
      return res.status(404).json({ error: 'Role not found in this workspace' })
    }

    if (row[0].isSystemRole) {
      return res.status(403).json({ error: 'System roles are protected and cannot be deleted' })
    }

    await db.update(roles).set({ status: 'inactive' }).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId)))

    await recordAudit(req, { workspaceId, action: 'role.deactivated', entityType: 'role', entityId: roleId })
    return res.json({ ok: true, status: 'inactive' })
  } catch (error: any) {
    const status = authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to deactivate workspace role' })
  }
})

workspaceRoutes.post('/invitations', async (req, res) => {
  try {
    const userId = requireUser(req)
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : ''
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : ''
    const department = typeof req.body?.department === 'string' ? req.body.department.trim() : ''
    const portalRole = typeof req.body?.portalRole === 'string' ? req.body.portalRole.trim() : ''

    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    await requireWorkspaceRoleAccess(req, workspaceId)

    if (!email) return res.status(400).json({ error: 'Email is required' })
    if (!['employee', 'client'].includes(role)) return res.status(400).json({ error: 'Invalid invitation role' })

    if (role === 'client' && (department || portalRole)) {
      return res.status(400).json({ error: 'Department and portalRole are only valid for employee invitations' })
    }

    // With limits on, a company at its plan's seat limit cannot invite another employee (people already in plus invitations still waiting).
    if (role === 'employee') await assertSeatAvailable(workspaceId)

    const token = randomBytes(32).toString('base64url')
    const [invite] = await db.insert(workspaceInvitations).values({
      workspaceId,
      invitedByUserId: userId,
      email,
      role,
      department: role === 'employee' && department ? department : null,
      portalRole: role === 'employee' && portalRole ? portalRole : null,
      name: name || null,
      tokenHash: hashSessionToken(token),
      status: 'pending',
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    }).returning({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      department: workspaceInvitations.department,
      portalRole: workspaceInvitations.portalRole,
      name: workspaceInvitations.name,
      status: workspaceInvitations.status,
      expiresAt: workspaceInvitations.expiresAt,
      createdAt: workspaceInvitations.createdAt,
    })

    await recordAudit(req, { workspaceId, action: 'invitation.created', entityType: 'invitation', entityId: invite.id, after: { email, role, department, portalRole } })
    return res.status(201).json({ invitation: invite, inviteToken: token })
  } catch (error: any) {
    const status = error?.status === 403 || error?.status === 409 ? error.status : authzErrorStatus(error)
    return res.status(status).json({ error: error?.message || 'Failed to create invitation' })
  }
})

workspaceRoutes.post('/invitations/:id/revoke', async (req, res) => {
  try {
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    const invitationId = typeof req.params.id === 'string' ? req.params.id.trim() : ''
    if (!workspaceId || !invitationId) return res.status(400).json({ error: 'workspaceId and invitation id are required' })
    await requireWorkspaceRoleAccess(req, workspaceId)

    const [revoked] = await db.update(workspaceInvitations)
      .set({ status: 'revoked' })
      .where(and(
        eq(workspaceInvitations.id, invitationId),
        eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.status, 'pending'),
      ))
      .returning({ id: workspaceInvitations.id })
    if (!revoked) return res.status(404).json({ error: 'Pending invitation not found' })
    await recordAudit(req, { workspaceId, action: 'invitation.revoked', entityType: 'invitation', entityId: invitationId })
    return res.json({ revoked: true })
  } catch (error: any) {
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to revoke invitation' })
  }
})

/** What an employee invitation's chosen function turns into. Only these three carry rights beyond the everyday employee's; the rest stay Employee. */
const INVITE_ROLE_CODES: Record<string, string> = { sales: 'SALES', hr: 'HR', finance: 'FINANCE' }

/** True when the person who sent the invitation currently holds every permission of the role code being granted. */
async function inviterMayGrant(tx: any, workspaceId: string, inviterId: string, roleCode: string): Promise<boolean> {
  const permissionCodes = async (roleIds: string[]) => {
    if (!roleIds.length) return new Set<string>()
    const rows = await tx.select({ code: permissions.code }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(inArray(rolePermissions.roleId, roleIds))
    return new Set<string>(rows.map((r: { code: string }) => r.code))
  }
  const [target] = await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.code, roleCode), eq(roles.status, 'active'))).limit(1)
  if (!target) return false
  const held = await tx.select({ roleId: userRoles.roleId }).from(userRoles).where(and(eq(userRoles.workspaceId, workspaceId), eq(userRoles.userId, inviterId), eq(userRoles.status, 'active')))
  const inviter = await permissionCodes(held.map((r: { roleId: string }) => r.roleId))
  for (const code of await permissionCodes([target.id])) if (!inviter.has(code)) return false
  return true
}

workspaceRoutes.post('/invitations/:id/accept', async (req, res) => {
  try {
    const userId = requireUser(req)
    const invitationId = typeof req.params.id === 'string' ? req.params.id.trim() : ''
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''

    if (!invitationId || !token) {
      return res.status(400).json({ error: 'Invitation ID and token are required' })
    }

    const tokenHash = hashSessionToken(token)
    const invitationRows = await db.select().from(workspaceInvitations)
      .where(and(
        eq(workspaceInvitations.id, invitationId),
        eq(workspaceInvitations.tokenHash, tokenHash),
      ))
      .limit(1)

    const invitation = invitationRows[0]

    if (!invitation) {
      return res.status(400).json({ error: 'Invalid invitation or token' })
    }

    if (invitation.status !== 'pending') {
      return res.status(409).json({ error: 'Invitation is no longer pending' })
    }

    if (new Date(invitation.expiresAt).getTime() <= Date.now()) {
      await db.update(workspaceInvitations)
        .set({ status: 'expired' })
        .where(and(
          eq(workspaceInvitations.id, invitation.id),
          eq(workspaceInvitations.status, 'pending'),
        ))
      return res.status(410).json({ error: 'Invitation has expired' })
    }

    const userRows = await db.select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      status: users.status,
    }).from(users).where(eq(users.id, userId)).limit(1)

    const user = userRows[0]

    if (!user || user.status !== 'active') {
      return res.status(403).json({ error: 'An active user account is required' })
    }

    if (normalizeEmail(user.email) !== normalizeEmail(invitation.email)) {
      return res.status(403).json({
        error: 'Sign in with the email address that received this invitation',
      })
    }

    const invitedRole = String(invitation.role).toLowerCase()

    if (invitedRole !== 'employee' && invitedRole !== 'client') {
      return res.status(400).json({ error: 'Unsupported invitation role' })
    }

    const result = await db.transaction(async (tx: any) => {
      const claimedRows = await tx.update(workspaceInvitations)
        .set({
          status: 'accepted',
          acceptedByUserId: userId,
          acceptedAt: new Date(),
        })
        .where(and(
          eq(workspaceInvitations.id, invitation.id),
          eq(workspaceInvitations.tokenHash, tokenHash),
          eq(workspaceInvitations.status, 'pending'),
          gt(workspaceInvitations.expiresAt, new Date()),
        ))
        .returning({
          workspaceId: workspaceInvitations.workspaceId,
          invitedByUserId: workspaceInvitations.invitedByUserId,
          clientId: workspaceInvitations.clientId,
          projectIds: workspaceInvitations.projectIds,
          role: workspaceInvitations.role,
          department: workspaceInvitations.department,
          portalRole: workspaceInvitations.portalRole,
          name: workspaceInvitations.name,
          email: workspaceInvitations.email,
        })

      const claimed = claimedRows[0]

      if (!claimed) {
        const error: any = new Error('Invitation was already used or has expired')
        error.status = 409
        throw error
      }

      const membershipRows = await tx.select()
        .from(memberships)
        .where(and(
          eq(memberships.workspaceId, claimed.workspaceId),
          eq(memberships.userId, userId),
        ))
        .limit(1)

      const membership = membershipRows[0]

      if (membership && (
        membership.status !== 'active' ||
        String(membership.role).toLowerCase() !== invitedRole
      )) {
        const error: any = new Error(
          'An existing workspace membership conflicts with this invitation'
        )
        error.status = 409
        throw error
      }

      if (!membership) {
        await tx.insert(memberships).values({
          workspaceId: claimed.workspaceId,
          userId,
          role: invitedRole,
          status: 'active',
        })
      }

      await initializeWorkspaceRbac(tx, claimed.workspaceId)

      let roleCode = invitedRole === 'employee' ? 'EMPLOYEE' : 'CLIENT'
      // The role the owner picked when inviting (Sales, HR, Finance) is granted, so the person can do their job on first sign-in. It is granted
      // only if the person who invited them holds every permission that role carries: an invitation can never hand out more than its sender has.
      const picked = invitedRole === 'employee' ? INVITE_ROLE_CODES[String(claimed.portalRole ?? '').trim().toLowerCase()] : undefined
      if (picked && await inviterMayGrant(tx, claimed.workspaceId, claimed.invitedByUserId, picked)) roleCode = picked

      const roleRows = await tx.select({
        id: roles.id,
      }).from(roles).where(and(
        eq(roles.workspaceId, claimed.workspaceId),
        eq(roles.code, roleCode),
        eq(roles.status, 'active'),
      )).limit(1)

      const workspaceRole = roleRows[0]

      if (!workspaceRole) {
        const error: any = new Error(
          'The required workspace role is not configured'
        )
        error.status = 500
        throw error
      }

      await tx.insert(userRoles).values({
        workspaceId: claimed.workspaceId,
        userId,
        roleId: workspaceRole.id,
        status: 'active',
      }).onConflictDoNothing()

      if (invitedRole === 'employee') {
        const employeeRows = await tx.select({
          id: employees.id,
          userId: employees.userId,
        }).from(employees).where(and(
          eq(employees.workspaceId, claimed.workspaceId),
          or(
            eq(employees.userId, userId),
            eq(employees.email, user.email),
          ),
        )).limit(1)

        const employee = employeeRows[0]
        const employeeValues = {
          userId,
          name: claimed.name || user.displayName,
          department: claimed.department || null,
          portalRole: claimed.portalRole || null,
          email: user.email,
          status: 'active',
        }

        if (employee) {
          await tx.update(employees)
            .set(employeeValues)
            .where(and(
              eq(employees.id, employee.id),
              eq(employees.workspaceId, claimed.workspaceId),
            ))
        } else {
          await tx.insert(employees).values({
            workspaceId: claimed.workspaceId,
            ...employeeValues,
          })
        }
      } else if (claimed.clientId) {
        // Invited as a contact of a specific client: link them to that client and give access to exactly the invited projects.
        const [linkedClient] = await tx.select({ id: clients.id, name: clients.name, status: clients.status }).from(clients)
          .where(and(eq(clients.id, claimed.clientId), eq(clients.workspaceId, claimed.workspaceId))).limit(1)
        if (!linkedClient || linkedClient.status !== 'active') {
          const error: any = new Error('The client this invitation belongs to is no longer active')
          error.status = 409
          throw error
        }
        const invitedProjectIds = (Array.isArray(claimed.projectIds) ? claimed.projectIds : []).filter((id: unknown): id is string => typeof id === 'string')
        const stillTheirs = invitedProjectIds.length
          ? await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, claimed.workspaceId), eq(projects.clientId, linkedClient.id), inArray(projects.id, invitedProjectIds)))
          : []
        for (const project of stillTheirs) {
          await tx.insert(projectAccess).values({ workspaceId: claimed.workspaceId, projectId: project.id, userId, accessRole: 'client' }).onConflictDoNothing()
        }
        await tx.insert(notifications).values([claimed.invitedByUserId].map((recipientUserId: string) => ({
          workspaceId: claimed.workspaceId, recipientUserId, type: 'client_onboarded', title: 'A client joined the portal',
          body: `${claimed.name || user.displayName} (${linkedClient.name}) accepted the portal invitation and can now see ${stillTheirs.length} project(s).`,
          entityType: 'client', entityId: linkedClient.id,
        })))
      } else {
        const clientRows = await tx.select({
          id: clients.id,
        }).from(clients).where(and(
          eq(clients.workspaceId, claimed.workspaceId),
          eq(clients.email, user.email),
        )).limit(1)

        const client = clientRows[0]
        const clientValues = {
          name: claimed.name || user.displayName,
          email: user.email,
          ownerUserId: userId,
          status: 'active',
        }

        if (client) {
          await tx.update(clients)
            .set(clientValues)
            .where(and(
              eq(clients.id, client.id),
              eq(clients.workspaceId, claimed.workspaceId),
            ))
        } else {
          await tx.insert(clients).values({
            workspaceId: claimed.workspaceId,
            ...clientValues,
          })
        }
      }

      return {
        workspaceId: claimed.workspaceId,
        role: invitedRole,
        personName: String(claimed.name || user.displayName || '').slice(0, 120),
      }
    })

    await recordAudit(req, { workspaceId: result.workspaceId, action: 'invitation.accepted', entityType: 'invitation', entityId: invitationId, after: { role: result.role, name: result.personName } })
    return res.json({ accepted: true, ...result })
  } catch (error: any) {
    const status = error?.status ||
      (error?.message === 'Permission denied' ? 403 : 500)

    return res.status(status).json({
      error: error?.message || 'Failed to accept invitation',
    })
  }
})

workspaceRoutes.get('/audit-logs', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'security.audit')

    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50))
    const conditions = [eq(auditLogs.workspaceId, workspaceId)]
    if (typeof req.query.action === 'string' && req.query.action.trim()) conditions.push(eq(auditLogs.action, req.query.action.trim()))
    if (typeof req.query.entityType === 'string' && req.query.entityType.trim()) conditions.push(eq(auditLogs.entityType, req.query.entityType.trim()))
    if (typeof req.query.before === 'string' && !Number.isNaN(new Date(req.query.before).getTime())) conditions.push(lt(auditLogs.createdAt, new Date(req.query.before)))
    if (typeof req.query.source === 'string' && ['human', 'automation', 'admin'].includes(req.query.source)) conditions.push(eq(auditLogs.source, req.query.source))
    if (typeof req.query.correlationId === 'string' && req.query.correlationId.trim()) conditions.push(eq(auditLogs.correlationId, req.query.correlationId.trim()))
    if (typeof req.query.actorUserId === 'string' && req.query.actorUserId.trim()) conditions.push(eq(auditLogs.actorUserId, req.query.actorUserId.trim()))

    const rows = await db.select({
      id: auditLogs.id,
      actorUserId: auditLogs.actorUserId,
      actorName: users.displayName,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      beforeData: auditLogs.beforeData,
      afterData: auditLogs.afterData,
      createdAt: auditLogs.createdAt,
      sequence: auditLogs.sequence,
      actorRole: auditLogs.actorRole,
      correlationId: auditLogs.correlationId,
      source: auditLogs.source,
      reason: auditLogs.reason,
    }).from(auditLogs)
      .leftJoin(users, sql`${users.id}::text = ${auditLogs.actorUserId}`)
      .where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit + 1)

    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    return res.json({ logs: page, nextBefore: hasMore ? page[page.length - 1].createdAt : null })
  } catch (error: any) {
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to fetch audit logs' })
  }
})

// Re-computes the company's audit hash chain. Anyone who can read the log can check that it has not been altered.
workspaceRoutes.get('/audit-logs/verify', async (req, res) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'security.audit')
    const report = await verifyAuditChain(workspaceId)
    await recordAudit(req, { workspaceId, action: 'audit.chain_verified', entityType: 'audit_log', after: { ok: report.ok, checked: report.checked } })
    return res.json(report)
  } catch (error: any) {
    return res.status(authzErrorStatus(error)).json({ error: error?.message || 'Failed to verify the audit log' })
  }
})

workspaceRoutes.get('/invitations', async (req, res) => {
  try {
    requireUser(req)
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!workspaceId) return res.status(400).json( { error: 'workspaceId is required' })
    await requireWorkspaceRoleAccess(req, workspaceId)
    const rows = await db.select({ id: workspaceInvitations.id, workspaceId: workspaceInvitations.workspaceId, invitedByUserId: workspaceInvitations.invitedByUserId, email: workspaceInvitations.email, role: workspaceInvitations.role, department: workspaceInvitations.department, portalRole: workspaceInvitations.portalRole, name: workspaceInvitations.name, status: workspaceInvitations.status, expiresAt: workspaceInvitations.expiresAt, acceptedByUserId: workspaceInvitations.acceptedByUserId, acceptedAt: workspaceInvitations.acceptedAt, createdAt: workspaceInvitations.createdAt }).from(workspaceInvitations).where(eq(workspaceInvitations.workspaceId, workspaceId)).orderBy(desc(workspaceInvitations.createdAt))
    return res.json( { invitations: rows })
  } catch (error: any) {
    const message: string = error?.message || ''
    const denied = message.startsWith('Permission denied') || message.startsWith('Active workspace membership required') || message.startsWith('No active RBAC role')
    return res.status(denied ? 403 : 500).json( { error: message || 'Failed to fetch invitations' })
  }
})
