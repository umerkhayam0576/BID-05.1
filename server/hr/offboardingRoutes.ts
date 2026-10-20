import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { employees, hrOffboardings, memberships } from '../db/app-schema'
import { ApprovalError } from '../approvals/engine'
import { checklistFor, completeOffboarding, writeOffAdvance } from './offboarding'

/** Offboarding and final settlement. Mounted at /api/workspace/hr/offboarding. */
export const offboardingRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TREATMENTS = ['none', 'settle_in_final_pay'] as const
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function load(workspaceId: string, id: string) {
  const [row] = await db.select().from(hrOffboardings).where(and(eq(hrOffboardings.id, id), eq(hrOffboardings.workspaceId, workspaceId))).limit(1)
  if (!row) throw new ApprovalError(404, 'Not found')
  return row as typeof hrOffboardings.$inferSelect
}

offboardingRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.view')
    const rows = await db.select({ off: hrOffboardings, employeeName: employees.name }).from(hrOffboardings)
      .innerJoin(employees, and(eq(employees.id, hrOffboardings.employeeId), eq(employees.workspaceId, hrOffboardings.workspaceId)))
      .where(eq(hrOffboardings.workspaceId, workspaceId)).orderBy(desc(hrOffboardings.createdAt)).limit(200)
    const offboardings = []
    for (const { off, employeeName } of rows as Array<{ off: typeof hrOffboardings.$inferSelect; employeeName: string }>) {
      const checklist = off.status === 'initiated' ? await checklistFor(off) : null
      offboardings.push({ id: off.id, employeeId: off.employeeId, employeeName, lastWorkingDay: off.lastWorkingDay, reason: off.reason, status: off.status, advanceTreatment: off.advanceTreatment, writeOffReason: off.writeOffReason, completedAt: off.completedAt, checklist })
    }
    return res.json({ canManage: ctx.permissions.includes('hr.employees.manage'), canWriteOff: ctx.permissions.includes('finance.manage'), offboardings })
  } catch (error) { return fail(res, error, 'Could not load offboardings') }
})

offboardingRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const employeeId = idParam(req.body?.employeeId)
    const lastWorkingDay = typeof req.body?.lastWorkingDay === 'string' ? req.body.lastWorkingDay.trim() : ''
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : ''
    if (!isDate(lastWorkingDay)) throw new ApprovalError(400, 'lastWorkingDay must be a date as YYYY-MM-DD')
    if (!reason) throw new ApprovalError(400, 'Say why the person is leaving')
    const [employee] = await db.select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId))).limit(1)
    if (!employee) throw new ApprovalError(404, 'Employee record not found')
    if (employee.status !== 'active') throw new ApprovalError(409, `This employee is already ${employee.status}`)
    if (employee.userId === ctx.userId) throw new ApprovalError(403, 'You cannot offboard your own record')
    if (employee.userId) {
      const [membership] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, employee.userId), eq(memberships.status, 'active'))).limit(1)
      if (membership?.role === 'owner') throw new ApprovalError(403, 'A company owner cannot be offboarded here. Change ownership through the governance process first.')
    }
    let created
    try {
      ;[created] = await db.insert(hrOffboardings).values({ workspaceId, employeeId, lastWorkingDay, reason, initiatedByUserId: ctx.userId }).returning()
    } catch (error) {
      if ((error as { code?: string; cause?: { code?: string } })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505') throw new ApprovalError(409, 'An offboarding is already in progress for this employee')
      throw error
    }
    await recordAudit(req, { workspaceId, action: 'offboarding.started', entityType: 'employee', entityId: employeeId, after: { lastWorkingDay }, reason })
    return res.status(201).json({ offboarding: { id: created.id, status: created.status }, checklist: await checklistFor(created) })
  } catch (error) { return fail(res, error, 'Could not start the offboarding') }
})

// 'none' (decide later) or 'settle_in_final_pay'. Writing off is a separate, finance-only step because it gives up company money.
offboardingRoutes.put('/:id/advance-treatment', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const treatment = req.body?.treatment
    if (!(TREATMENTS as readonly string[]).includes(treatment)) throw new ApprovalError(400, `treatment must be one of ${TREATMENTS.join(', ')}`)
    const off = await load(workspaceId, idParam(req.params.id))
    if (off.status !== 'initiated') throw new ApprovalError(409, `An offboarding that is ${off.status} cannot change`)
    if (off.advanceTreatment === 'write_off') throw new ApprovalError(409, 'The advance balance was already written off')
    await db.update(hrOffboardings).set({ advanceTreatment: treatment, updatedAt: new Date() }).where(eq(hrOffboardings.id, off.id))
    await recordAudit(req, { workspaceId, action: 'offboarding.advance_treatment', entityType: 'employee', entityId: off.employeeId, after: { treatment } })
    return res.json({ treatment })
  } catch (error) { return fail(res, error, 'Could not change the advance treatment') }
})

offboardingRoutes.post('/:id/write-off', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const result = await writeOffAdvance({ workspaceId, offboardingId: idParam(req.params.id), reason: typeof req.body?.reason === 'string' ? req.body.reason : '', actorUserId: ctx.userId })
    return res.json(result)
  } catch (error) { return fail(res, error, 'Could not write off the advance') }
})

offboardingRoutes.post('/:id/complete', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    return res.json(await completeOffboarding({ workspaceId, offboardingId: idParam(req.params.id), actorUserId: ctx.userId }))
  } catch (error) { return fail(res, error, 'Could not complete the offboarding') }
})

offboardingRoutes.post('/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const off = await load(workspaceId, idParam(req.params.id))
    if (off.status !== 'initiated') throw new ApprovalError(409, `An offboarding that is ${off.status} cannot be cancelled`)
    if (off.advanceTreatment === 'write_off') throw new ApprovalError(409, 'The advance balance was already written off, so this offboarding cannot be cancelled')
    await db.update(hrOffboardings).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(hrOffboardings.id, off.id))
    await recordAudit(req, { workspaceId, action: 'offboarding.cancelled', entityType: 'employee', entityId: off.employeeId })
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the offboarding') }
})
