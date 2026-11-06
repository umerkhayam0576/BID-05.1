import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import {
  employees, financeInvoices, financePayments, hrLeaveRequests, memberships, projectAccess, projectDeliverables, projectEvents,
  projectSettings, projectTasks, projects, timeEntries, users,
} from '../db/app-schema'
import { fromCents, toCents } from '../commissions/engine'
import { addWorkingDays, deadlineStatus, DEFAULT_WORK_SETTINGS, isValidTimezone, localNow } from './deadline'
import type { WorkSettings } from './deadline'
import { BLOCKED_EXTENSIONS, EXTENSION_PRESETS, defaultExtensions, normalizeExtensionList } from './fileStorage'

/**
 * Project operations: the start rule, activation, assignment (automatic recommendation and manual),
 * the assignment queue, deadlines and workload. Mounted BEFORE the main project router so fixed paths such as
 * /workload are not mistaken for a project id.
 */
export const projectOpsRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const START_RULES = ['none', 'deposit', 'full_payment', 'purchase_order', 'credit_terms'] as const
type StartRule = typeof START_RULES[number]
const OPEN_TASK = ['todo', 'in_progress', 'in_review', 'changes_requested']
const UNESTIMATED_TASK_HOURS = 4
const DEFAULT_WEEKLY_CAPACITY = 40

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

function workspaceOf(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const id = raw.trim()
  if (!id) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(id)) throw new HttpError(403, 'Active workspace membership required')
  return id
}

const idParam = (value: unknown, label: string) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(v)) throw new HttpError(404, label)
  return v
}

async function ctxFor(req: Request) {
  const workspaceId = workspaceOf(req)
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  return { workspaceId, ctx, isClient: ctx.membershipRole === 'client', canManage: ctx.permissions.includes('projects.manage') }
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

async function loadSettings(workspaceId: string) {
  const [row] = await db.select().from(projectSettings).where(eq(projectSettings.workspaceId, workspaceId)).limit(1)
  return row ?? null
}

function workSettingsFrom(row: typeof projectSettings.$inferSelect | null): WorkSettings {
  if (!row) return DEFAULT_WORK_SETTINGS
  return { workingDays: row.workingDays as number[], holidays: row.holidays as string[], timezone: row.timezone }
}

async function projectInWorkspace(workspaceId: string, projectId: string) {
  const [project] = await db.select().from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).limit(1)
  if (!project) throw new HttpError(404, 'Project not found')
  return project
}

/** Managers of the company, or a person with manager access on this project. Everyone else sees the project as missing. */
async function requireProjectManager(workspaceId: string, projectId: string, ctx: Awaited<ReturnType<typeof ctxFor>>['ctx']) {
  const project = await projectInWorkspace(workspaceId, projectId)
  if (ctx.permissions.includes('projects.manage')) return project
  throw new HttpError(403, 'Permission denied: projects.manage')
}

/* ------------------------------------------------------------------ settings */

/* ------------------------------------------------------------------ wording */

// The words a company uses for the things the Studio shows. Only these keys; each is a singular and a plural.
export const TERM_DEFAULTS: Record<string, { one: string; many: string }> = {
  project: { one: 'Project', many: 'Projects' }, deliverable: { one: 'Deliverable', many: 'Deliverables' }, client: { one: 'Client', many: 'Clients' },
  rfi: { one: 'RFI', many: 'RFIs' }, contract: { one: 'Contract', many: 'Contracts' },
}

projectOpsRoutes.get('/terminology', async (req, res) => {
  try {
    const { workspaceId } = await ctxFor(req)
    const row = await loadSettings(workspaceId)
    const saved = (row?.terminology ?? {}) as Record<string, { one?: string; many?: string }>
    const terms = Object.fromEntries(Object.entries(TERM_DEFAULTS).map(([key, d]) => [key, { one: saved[key]?.one || d.one, many: saved[key]?.many || d.many }]))
    return res.json({ terms, defaults: TERM_DEFAULTS, custom: Boolean(row?.terminology) })
  } catch (error) { return fail(res, error, 'Could not load the wording') }
})

projectOpsRoutes.put('/terminology', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.override')
    const input = req.body?.terms
    let terminology: Record<string, { one: string; many: string }> | null = null
    if (input !== null) {
      if (!input || typeof input !== 'object') throw new HttpError(400, 'terms must be an object, or null to go back to the standard words')
      terminology = {}
      for (const [key, value] of Object.entries(input as Record<string, { one?: unknown; many?: unknown }>)) {
        if (!TERM_DEFAULTS[key]) throw new HttpError(400, `Unknown term: ${key}`)
        const one = text(value?.one, 30)
        const many = text(value?.many, 30)
        if (!one || !many) throw new HttpError(400, `${key} needs a singular and a plural word`)
        if (/[<>]/.test(one + many)) throw new HttpError(400, 'Words cannot contain < or >')
        terminology[key] = { one, many }
      }
    }
    const before = await loadSettings(workspaceId)
    await db.insert(projectSettings).values({ workspaceId, terminology, updatedByUserId: ctx.userId }).onConflictDoUpdate({ target: projectSettings.workspaceId, set: { terminology, updatedByUserId: ctx.userId, updatedAt: new Date() } })
    await recordAudit(req, { workspaceId, action: 'project.terminology_changed', entityType: 'project_settings', before: { terminology: before?.terminology ?? null }, after: { terminology } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not save the wording') }
})

projectOpsRoutes.get('/settings', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient } = await ctxFor(req)
    if (isClient) throw new HttpError(403, 'Permission denied: projects.view')
    const row = await loadSettings(workspaceId)
    const settings = workSettingsFrom(row)
    return res.json({
      startRule: row?.startRule ?? 'none', depositPercent: row?.depositPercent ?? null, ...settings, configured: Boolean(row),
      qaRequired: row?.qaRequired ?? false, notifyClientsByEmail: row?.notifyClientsByEmail ?? true, acceptanceReminderDays: row?.acceptanceReminderDays ?? null, remindClients: row?.remindClients ?? false,
      deliveryDays: row?.deliveryDays ?? null, paymentReminderDays: row?.paymentReminderDays ?? null, smsClients: row?.smsClients ?? false,
      allowedFileExtensions: row?.allowedFileExtensions ?? null, defaultFileExtensions: defaultExtensions(), blockedFileExtensions: Array.from(BLOCKED_EXTENSIONS).sort(),
      fileTypePresets: Object.entries(EXTENSION_PRESETS).map(([id, p]) => ({ id, label: p.label, extensions: p.extensions })),
      canConfigure: ctx.permissions.includes('projects.override'),
    })
  } catch (error) { return fail(res, error, 'Could not load project settings') }
})

projectOpsRoutes.put('/settings', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.override')
    const body = req.body ?? {}
    const startRule = START_RULES.find((r) => r === body.startRule)
    if (!startRule) throw new HttpError(400, `startRule must be one of ${START_RULES.join(', ')}`)
    let depositPercent: string | null = null
    if (startRule === 'deposit') {
      const raw = String(body.depositPercent ?? '')
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > 100) throw new HttpError(400, 'depositPercent must be above 0 and at most 100')
      depositPercent = raw
    }
    const workingDays = Array.isArray(body.workingDays) ? body.workingDays : [1, 2, 3, 4, 5]
    if (!workingDays.length || !workingDays.every((d: unknown) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) || new Set(workingDays).size !== workingDays.length) {
      throw new HttpError(400, 'workingDays must be distinct numbers 0 (Sunday) to 6 (Saturday), at least one')
    }
    const holidays = Array.isArray(body.holidays) ? body.holidays : []
    const validDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d
    if (!holidays.every(validDate) || holidays.length > 400) throw new HttpError(400, 'holidays must be valid YYYY-MM-DD dates')
    const timezone = body.timezone === undefined ? 'UTC' : String(body.timezone)
    if (!isValidTimezone(timezone)) throw new HttpError(400, 'Unknown time zone')
    const before = await loadSettings(workspaceId)
    // Quality and delivery policy. Anything not sent keeps its current value, so saving the start rule never silently changes it.
    const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
    let acceptanceReminderDays: number | null = before?.acceptanceReminderDays ?? null
    if (body.acceptanceReminderDays !== undefined) {
      if (body.acceptanceReminderDays === null || body.acceptanceReminderDays === '') acceptanceReminderDays = null
      else {
        const days = Number(body.acceptanceReminderDays)
        if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'acceptanceReminderDays must be a whole number of days between 1 and 365, or empty to turn it off')
        acceptanceReminderDays = days
      }
    }
    // Whole days between 1 and 365, or empty to turn it off; not sent keeps the current value.
    const dayCount = (value: unknown, current: number | null, name: string) => {
      if (value === undefined) return current
      if (value === null || value === '') return null
      const days = Number(value)
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, `${name} must be a whole number of days between 1 and 365, or empty to turn it off`)
      return days
    }
    const deliveryDays = dayCount(body.deliveryDays, before?.deliveryDays ?? null, 'deliveryDays')
    const paymentReminderDays = dayCount(body.paymentReminderDays, before?.paymentReminderDays ?? null, 'paymentReminderDays')
    // File types: not sent keeps the current choice, null goes back to the standard list, a list replaces it.
    let allowedFileExtensions: string[] | null = (before?.allowedFileExtensions as string[] | null | undefined) ?? null
    if (body.allowedFileExtensions !== undefined) {
      if (body.allowedFileExtensions === null) allowedFileExtensions = null
      else {
        try { allowedFileExtensions = normalizeExtensionList(body.allowedFileExtensions) } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Invalid file types') }
      }
    }
    const values = {
      allowedFileExtensions,
      startRule, depositPercent, workingDays: [...workingDays].sort(), holidays: [...new Set(holidays as string[])].sort(), timezone,
      qaRequired: flag(body.qaRequired, before?.qaRequired ?? false), notifyClientsByEmail: flag(body.notifyClientsByEmail, before?.notifyClientsByEmail ?? true),
      acceptanceReminderDays, deliveryDays, paymentReminderDays, smsClients: flag(body.smsClients, before?.smsClients ?? false), remindClients: flag(body.remindClients, before?.remindClients ?? false), updatedByUserId: ctx.userId, updatedAt: new Date(),
    }
    await db.insert(projectSettings).values({ workspaceId, ...values }).onConflictDoUpdate({ target: projectSettings.workspaceId, set: values })
    await recordAudit(req, {
      workspaceId, action: 'project.settings_changed', entityType: 'project_settings',
      before: before ? { startRule: before.startRule, depositPercent: before.depositPercent, timezone: before.timezone } : undefined,
      after: { startRule, depositPercent, fileTypes: allowedFileExtensions ?? 'standard list', workingDays: values.workingDays, holidays: values.holidays.length, timezone, qaRequired: values.qaRequired, notifyClientsByEmail: values.notifyClientsByEmail, acceptanceReminderDays, deliveryDays, paymentReminderDays, smsClients: values.smsClients, remindClients: values.remindClients },
    })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not save project settings') }
})

/* ------------------------------------------------------------------ start rule and activation */

interface Readiness {
  rule: StartRule
  satisfied: boolean
  missing: string | null
  budget: string
  currency: string | null
  collected: string
  required: string | null
  purchaseOrder: string | null
  creditApproved: boolean
}

async function evaluateStartRule(workspaceId: string, project: typeof projects.$inferSelect): Promise<Readiness> {
  const settings = await loadSettings(workspaceId)
  const rule = (settings?.startRule ?? 'none') as StartRule
  const currency = (project.metadata as { currency?: string } | null)?.currency ?? null
  const paymentRows = await db.select({ amount: financePayments.amount, currency: financePayments.currency })
    .from(financePayments)
    .innerJoin(financeInvoices, and(eq(financeInvoices.id, financePayments.invoiceId), eq(financeInvoices.workspaceId, financePayments.workspaceId)))
    .where(and(eq(financePayments.workspaceId, workspaceId), eq(financePayments.status, 'recorded'), eq(financeInvoices.projectId, project.id)))
  // Only money in the project's own currency counts toward its requirement; mixed currencies are never added together.
  const counted = paymentRows.filter((p: { currency: string }) => !currency || p.currency === currency)
  const collectedCents = counted.reduce((sum: bigint, p: { amount: string }) => sum + toCents(p.amount), 0n)
  const budgetCents = toCents(project.budget)

  const events = await db.select({ eventType: projectEvents.eventType, detail: projectEvents.detail }).from(projectEvents)
    .where(and(eq(projectEvents.workspaceId, workspaceId), eq(projectEvents.projectId, project.id), inArray(projectEvents.eventType, ['purchase_order_recorded', 'credit_approved'])))
    .orderBy(desc(projectEvents.createdAt))
  const po = events.find((e: { eventType: string }) => e.eventType === 'purchase_order_recorded')
  const credit = events.find((e: { eventType: string }) => e.eventType === 'credit_approved')

  let satisfied = true
  let missing: string | null = null
  let required: string | null = null
  if (rule === 'deposit' || rule === 'full_payment') {
    if (budgetCents <= 0n) { satisfied = false; missing = 'The project has no budget, so the required payment cannot be calculated' } else {
      const percent = rule === 'deposit' ? BigInt(Math.round(Number(settings?.depositPercent ?? 0) * 100)) : 10_000n
      const requiredCents = (budgetCents * percent + 5_000n) / 10_000n
      required = fromCents(requiredCents)
      if (collectedCents < requiredCents) { satisfied = false; missing = `${fromCents(requiredCents - collectedCents)} more must be collected (${fromCents(collectedCents)} of ${required} received)` }
    }
  } else if (rule === 'purchase_order' && !po) { satisfied = false; missing = 'A client purchase order reference has not been recorded' }
  else if (rule === 'credit_terms' && !credit) { satisfied = false; missing = 'Credit terms have not been approved for this project' }

  return {
    rule, satisfied, missing, budget: project.budget, currency, collected: fromCents(collectedCents), required,
    purchaseOrder: po ? String((po.detail as { reference?: string }).reference ?? '') : null, creditApproved: Boolean(credit),
  }
}

projectOpsRoutes.get('/:projectId/readiness', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    const project = await requireProjectManager(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx)
    const readiness = await evaluateStartRule(workspaceId, project)
    const events = await db.select().from(projectEvents).where(and(eq(projectEvents.workspaceId, workspaceId), eq(projectEvents.projectId, project.id))).orderBy(desc(projectEvents.createdAt)).limit(50)
    return res.json({ status: project.status, readiness, events, canOverride: ctx.permissions.includes('projects.override') })
  } catch (error) { return fail(res, error, 'Could not check the project') }
})

projectOpsRoutes.post('/:projectId/purchase-order', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    const project = await requireProjectManager(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx)
    const reference = text(req.body?.reference, 120)
    if (!reference) throw new HttpError(400, 'A purchase order reference is required')
    await db.insert(projectEvents).values({ workspaceId, projectId: project.id, eventType: 'purchase_order_recorded', actorUserId: ctx.userId, detail: { reference } })
    await recordAudit(req, { workspaceId, action: 'project.purchase_order_recorded', entityType: 'project', entityId: project.id, after: { reference } })
    return res.status(201).json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not record the purchase order') }
})

// Credit is a finance decision, so it needs finance.manage rather than project management.
projectOpsRoutes.post('/:projectId/credit-approval', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'finance.manage')
    const project = await projectInWorkspace(workspaceId, idParam(req.params.projectId, 'Project not found'))
    const note = text(req.body?.note, 500)
    if (!note) throw new HttpError(400, 'A note explaining the credit terms is required')
    await db.insert(projectEvents).values({ workspaceId, projectId: project.id, eventType: 'credit_approved', actorUserId: ctx.userId, detail: { note } })
    await recordAudit(req, { workspaceId, action: 'project.credit_approved', entityType: 'project', entityId: project.id, after: { note } })
    return res.status(201).json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not record the credit approval') }
})

async function staffOnProject(projectId: string): Promise<string[]> {
  const rows = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, projectId), eq(projectAccess.accessRole, 'member')))
  return rows.map((r: { userId: string }) => r.userId)
}

async function notifyAssignmentNeeded(workspaceId: string, project: typeof projects.$inferSelect, reason: string) {
  const managers = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, project.id), eq(projectAccess.accessRole, 'manager')))
  await notifyUsers(workspaceId, managers.map((m: { userId: string }) => m.userId), { type: 'job', title: 'Project needs someone assigned', body: `${project.name}: ${reason}`, entityType: 'project', entityId: project.id })
}

/**
 * Starts a project by itself when the money that was asked for (deposit or full payment) has arrived. It never overrides a rule: if the rule is
 * not met, or the company has no payment rule, nothing happens. The project is given its delivery date from the company's delivery time when it has none.
 */
export async function autoActivateProject(workspaceId: string, projectId: string, actorUserId: string): Promise<{ activated: boolean; dueDate: string | null }> {
  const settings = await loadSettings(workspaceId)
  const rule = settings?.startRule
  if (rule !== 'deposit' && rule !== 'full_payment') return { activated: false, dueDate: null }
  const outcome = await db.transaction(async (tx: any) => {
    const [project] = await tx.select().from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).for('update').limit(1)
    if (!project || (project.status !== 'planning' && project.status !== 'on_hold')) return null
    const readiness = await evaluateStartRule(workspaceId, project)
    if (!readiness.satisfied) return null
    const startDate = project.startDate ?? new Date().toISOString().slice(0, 10)
    const dueDate = project.dueDate ?? (settings?.deliveryDays ? addWorkingDays(startDate, settings.deliveryDays, workSettingsFrom(settings)) : null)
    await tx.update(projects).set({ status: 'active', startDate, dueDate, updatedAt: new Date() }).where(eq(projects.id, project.id))
    await tx.insert(projectEvents).values({ workspaceId, projectId, eventType: 'activated', actorUserId, detail: { rule: readiness.rule, collected: readiness.collected, required: readiness.required, automatic: true, dueDate } })
    return { project, dueDate, readiness }
  })
  if (!outcome) return { activated: false, dueDate: null }
  const { recordSystemAudit } = await import('../audit/auditLog')
  await recordSystemAudit({ workspaceId, action: 'project.activated', entityType: 'project', entityId: projectId, before: { status: outcome.project.status }, after: { status: 'active', rule: outcome.readiness.rule, automatic: true, dueDate: outcome.dueDate } })
  if ((await staffOnProject(projectId)).length === 0) {
    await db.insert(projectEvents).values({ workspaceId, projectId, eventType: 'queued', actorUserId, detail: { reason: 'Activated with nobody assigned' } })
    await notifyAssignmentNeeded(workspaceId, outcome.project, 'it is active but nobody is assigned yet')
  }
  return { activated: true, dueDate: outcome.dueDate }
}

projectOpsRoutes.post('/:projectId/activate', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.manage')
    const projectId = idParam(req.params.projectId, 'Project not found')
    const wantsOverride = req.body?.override === true
    const reason = text(req.body?.reason, 500)
    if (wantsOverride) {
      assertPermission(ctx, 'projects.override')
      if (!reason) throw new HttpError(400, 'A reason is required to start a project that does not meet the start rule')
    }
    const outcome = await db.transaction(async (tx: any) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).for('update').limit(1)
      if (!project) throw new HttpError(404, 'Project not found')
      if (project.status === 'active') throw new HttpError(409, 'The project is already active')
      if (project.status !== 'planning' && project.status !== 'on_hold') throw new HttpError(409, `A ${project.status} project cannot be started`)
      const readiness = await evaluateStartRule(workspaceId, project)
      if (!readiness.satisfied && !wantsOverride) {
        throw Object.assign(new HttpError(409, `The start rule (${readiness.rule.replace('_', ' ')}) is not met: ${readiness.missing}`), { readiness })
      }
      const overridden = !readiness.satisfied
      await tx.update(projects).set({ status: 'active', startDate: project.startDate ?? new Date().toISOString().slice(0, 10), updatedAt: new Date() }).where(eq(projects.id, project.id))
      await tx.insert(projectEvents).values({
        workspaceId, projectId, eventType: overridden ? 'activation_override' : 'activated', actorUserId: ctx.userId,
        detail: { rule: readiness.rule, collected: readiness.collected, required: readiness.required, missing: overridden ? readiness.missing : null, reason: overridden ? reason : null },
      })
      return { project, readiness, overridden }
    })
    await recordAudit(req, {
      workspaceId, action: outcome.overridden ? 'project.activated_with_override' : 'project.activated', entityType: 'project', entityId: projectId,
      before: { status: outcome.project.status }, after: { status: 'active', rule: outcome.readiness.rule, reason: outcome.overridden ? reason : undefined },
    })
    const staff = await staffOnProject(projectId)
    if (staff.length === 0) {
      await db.insert(projectEvents).values({ workspaceId, projectId, eventType: 'queued', actorUserId: ctx.userId, detail: { reason: 'Activated with nobody assigned' } })
      await notifyAssignmentNeeded(workspaceId, outcome.project, 'it is active but nobody is assigned yet')
    }
    return res.json({ ok: true, status: 'active', overridden: outcome.overridden, needsAssignment: staff.length === 0 })
  } catch (error) {
    const readiness = (error as { readiness?: Readiness }).readiness
    if (readiness) return res.status(409).json({ error: (error as Error).message, readiness })
    return fail(res, error, 'Could not start the project')
  }
})

/* ------------------------------------------------------------------ skills and assignment */

projectOpsRoutes.put('/people/:userId/skills', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.manage')
    const userId = text(req.params.userId, 100)
    const skills: string[] = Array.isArray(req.body?.skills) ? req.body.skills.map((s: unknown) => text(s, 60).toLowerCase()).filter(Boolean) : []
    if (skills.length > 40) throw new HttpError(400, 'At most 40 skills')
    const capacity = req.body?.weeklyCapacityHours === undefined ? DEFAULT_WEEKLY_CAPACITY : Number(req.body.weeklyCapacityHours)
    if (!Number.isFinite(capacity) || capacity < 1 || capacity > 100) throw new HttpError(400, 'weeklyCapacityHours must be between 1 and 100')
    const [employee] = await db.select().from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, userId))).limit(1)
    if (!employee) throw new HttpError(404, 'No employee record is linked to that person')
    const metadata = { ...(employee.metadata as Record<string, unknown>), skills: [...new Set(skills)], weeklyCapacityHours: capacity }
    await db.update(employees).set({ metadata, updatedAt: new Date() }).where(and(eq(employees.id, employee.id), eq(employees.workspaceId, workspaceId)))
    await recordAudit(req, { workspaceId, action: 'employee.skills_updated', entityType: 'employee', entityId: employee.id, after: { skills: metadata.skills, weeklyCapacityHours: capacity } })
    return res.json({ ok: true, skills: metadata.skills, weeklyCapacityHours: capacity })
  } catch (error) { return fail(res, error, 'Could not save skills') }
})

interface Candidate {
  userId: string
  name: string
  department: string | null
  eligible: boolean
  score: number
  reasons: string[]
  blockers: string[]
  skills: string[]
  skillMatch: number
  openHours: number
  capacityHours: number
  alreadyAssigned: boolean
}

/** Ranks real, current staff for a project: skills, open workload against capacity, and approved leave. */
async function rankCandidates(workspaceId: string, project: typeof projects.$inferSelect, requiredSkills: string[], today: string): Promise<Candidate[]> {
  const people = await db.select({ userId: memberships.userId, role: memberships.role, name: users.displayName, employeeId: employees.id, department: employees.department, metadata: employees.metadata, employeeStatus: employees.status })
    .from(memberships)
    .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .leftJoin(employees, and(eq(employees.workspaceId, memberships.workspaceId), eq(employees.userId, memberships.userId)))
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client')))
  const staff = people.filter((p: { employeeStatus: string | null }) => p.employeeStatus === 'active')
  if (!staff.length) return []

  const userIds = staff.map((p: { userId: string }) => p.userId)
  const tasks = await db.select({ assignee: projectTasks.assigneeUserId, hours: projectTasks.estimatedHours }).from(projectTasks)
    .where(and(eq(projectTasks.workspaceId, workspaceId), inArray(projectTasks.assigneeUserId, userIds), inArray(projectTasks.status, OPEN_TASK)))
  const weekEnd = new Date(`${today}T00:00:00Z`); weekEnd.setUTCDate(weekEnd.getUTCDate() + 7)
  const leaves = await db.select({ employeeId: hrLeaveRequests.employeeId, start: hrLeaveRequests.startDate, end: hrLeaveRequests.endDate }).from(hrLeaveRequests)
    .where(and(eq(hrLeaveRequests.workspaceId, workspaceId), eq(hrLeaveRequests.status, 'approved'), lte(hrLeaveRequests.startDate, weekEnd.toISOString().slice(0, 10)), gte(hrLeaveRequests.endDate, today)))
  const assigned = new Set(await staffOnProject(project.id))
  const managers = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, project.id), eq(projectAccess.accessRole, 'manager')))
  const managerIds = new Set(managers.map((m: { userId: string }) => m.userId))

  const required = requiredSkills.map((s) => s.toLowerCase())
  return staff.map((p: any): Candidate => {
    const meta = (p.metadata ?? {}) as { skills?: string[]; weeklyCapacityHours?: number }
    const skills = (meta.skills ?? []).map((s) => s.toLowerCase())
    const matched = required.filter((s) => skills.includes(s))
    const skillMatch = required.length === 0 ? 1 : matched.length / required.length
    const openHours = tasks.filter((t: { assignee: string }) => t.assignee === p.userId).reduce((sum: number, t: { hours: string | null }) => sum + (t.hours === null ? UNESTIMATED_TASK_HOURS : Number(t.hours)), 0)
    const capacityHours = meta.weeklyCapacityHours ?? DEFAULT_WEEKLY_CAPACITY
    const freeHours = Math.max(0, capacityHours - openHours)
    const myLeave = leaves.filter((l: { employeeId: string }) => l.employeeId === p.employeeId)
    const onLeaveNow = myLeave.some((l: { start: string; end: string }) => l.start <= today && l.end >= today)
    const reasons: string[] = []
    const blockers: string[] = []
    if (required.length) reasons.push(`Matches ${matched.length} of ${required.length} required skills${matched.length ? ` (${matched.join(', ')})` : ''}`)
    else reasons.push('No specific skills required')
    reasons.push(`${openHours}h of ${capacityHours}h weekly capacity already committed (${Math.round((openHours / capacityHours) * 100)}%)`)
    if (required.length && matched.length === 0) blockers.push('Has none of the required skills')
    if (onLeaveNow) blockers.push('On approved leave today')
    else if (myLeave.length) reasons.push('Has approved leave later this week')
    if (openHours >= capacityHours) blockers.push('Already at or over capacity')
    const alreadyAssigned = assigned.has(p.userId) || managerIds.has(p.userId)
    if (alreadyAssigned) blockers.push('Already on this project')
    const score = Math.round(100 * (0.5 * skillMatch + 0.5 * Math.min(1, freeHours / capacityHours)))
    return { userId: p.userId, name: p.name, department: p.department, eligible: blockers.length === 0, score, reasons, blockers, skills, skillMatch, openHours, capacityHours, alreadyAssigned }
  }).sort((a: Candidate, b: Candidate) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.name.localeCompare(b.name))
}

function requiredSkillsFor(project: typeof projects.$inferSelect, requested: unknown): string[] {
  // Accepts a comma-separated query string or a JSON array in the request body.
  const list = Array.isArray(requested) ? requested.map((s) => String(s)) : typeof requested === 'string' ? requested.split(',') : []
  const cleaned = list.map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 20)
  if (cleaned.length) return cleaned
  const fromProject = (project.metadata as { requiredSkills?: string[] } | null)?.requiredSkills
  return Array.isArray(fromProject) ? fromProject.map((s) => String(s).toLowerCase()) : []
}

projectOpsRoutes.get('/:projectId/assignment-recommendations', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    const project = await requireProjectManager(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx)
    const settings = workSettingsFrom(await loadSettings(workspaceId))
    const candidates = await rankCandidates(workspaceId, project, requiredSkillsFor(project, req.query.skills), localNow(new Date(), settings.timezone).date)
    return res.json({ requiredSkills: requiredSkillsFor(project, req.query.skills), candidates, anyEligible: candidates.some((c) => c.eligible) })
  } catch (error) { return fail(res, error, 'Could not rank candidates') }
})

async function assignUsers(args: {
  req: Request; workspaceId: string; project: typeof projects.$inferSelect; actorUserId: string; picks: Candidate[]; mode: 'automatic' | 'manual'; overrideReason: string | null; topUserId: string | null
}) {
  const { workspaceId, project } = args
  await db.transaction(async (tx: any) => {
    for (const pick of args.picks) {
      await tx.insert(projectAccess).values({ workspaceId, projectId: project.id, userId: pick.userId, accessRole: 'member' }).onConflictDoNothing()
      await tx.insert(projectEvents).values({
        workspaceId, projectId: project.id, eventType: 'assigned', actorUserId: args.actorUserId, subjectUserId: pick.userId,
        detail: { mode: args.mode, score: pick.score, reasons: pick.reasons, blockers: pick.blockers, wasTopRecommendation: pick.userId === args.topUserId, overrideReason: args.overrideReason },
      })
    }
  })
  await notifyUsers(workspaceId, args.picks.map((p) => p.userId), { type: 'job', title: 'You were assigned to a project', body: project.name, entityType: 'project', entityId: project.id })
  await recordAudit(args.req, {
    workspaceId, action: `project.assigned_${args.mode}`, entityType: 'project', entityId: project.id,
    after: { assignees: args.picks.map((p) => ({ userId: p.userId, score: p.score })), overrideReason: args.overrideReason },
  })
}

// Manual assignment. Choosing someone the rules would reject (no skills, on leave, over capacity) is allowed for
// authorised managers, but only with a recorded reason.
projectOpsRoutes.post('/:projectId/assign', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    const project = await requireProjectManager(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx)
    if (project.status === 'completed' || project.status === 'cancelled') throw new HttpError(409, `A ${project.status} project cannot be staffed`)
    const userIds: string[] = Array.isArray(req.body?.userIds) ? [...new Set<string>(req.body.userIds.map((u: unknown) => text(u, 100)).filter(Boolean))] : []
    if (!userIds.length || userIds.length > 10) throw new HttpError(400, 'Choose between 1 and 10 people')
    const overrideReason = text(req.body?.overrideReason, 500) || null
    const settings = workSettingsFrom(await loadSettings(workspaceId))
    const ranked = await rankCandidates(workspaceId, project, requiredSkillsFor(project, req.body?.skills), localNow(new Date(), settings.timezone).date)
    const picks = userIds.map((id) => ranked.find((c) => c.userId === id))
    if (picks.some((p) => !p)) throw new HttpError(400, 'Only active employees can be assigned')
    const chosen = picks as Candidate[]
    const duplicates = chosen.filter((c) => c.alreadyAssigned)
    if (duplicates.length) throw new HttpError(409, `${duplicates.map((d) => d.name).join(', ')} already on this project`)
    const flagged = chosen.filter((c) => !c.eligible)
    if (flagged.length && !overrideReason) {
      throw new HttpError(409, `${flagged.map((c) => `${c.name} (${c.blockers.join('; ')})`).join(', ')} would normally not be assigned. Add an override reason to continue.`)
    }
    const top = ranked.find((c) => c.eligible)?.userId ?? null
    await assignUsers({ req, workspaceId, project, actorUserId: ctx.userId, picks: chosen, mode: 'manual', overrideReason: flagged.length ? overrideReason : null, topUserId: top })
    return res.status(201).json({ assigned: chosen.map((c) => ({ userId: c.userId, name: c.name, score: c.score })) })
  } catch (error) { return fail(res, error, 'Could not assign') }
})

// Automatic assignment: the best eligible people from real current data. With nobody suitable, the project waits in the queue and the managers are told.
projectOpsRoutes.post('/:projectId/auto-assign', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    const project = await requireProjectManager(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx)
    if (project.status === 'completed' || project.status === 'cancelled') throw new HttpError(409, `A ${project.status} project cannot be staffed`)
    const count = Math.min(Math.max(Number(req.body?.count) || 1, 1), 5)
    const settings = workSettingsFrom(await loadSettings(workspaceId))
    const ranked = await rankCandidates(workspaceId, project, requiredSkillsFor(project, req.body?.skills), localNow(new Date(), settings.timezone).date)
    const picks = ranked.filter((c) => c.eligible).slice(0, count)
    if (!picks.length) {
      const reason = ranked.length ? 'No eligible employee (skills, capacity or leave)' : 'The company has no active employees to assign'
      await db.insert(projectEvents).values({ workspaceId, projectId: project.id, eventType: 'queued', actorUserId: ctx.userId, detail: { reason, considered: ranked.map((c) => ({ name: c.name, blockers: c.blockers })) } })
      await notifyAssignmentNeeded(workspaceId, project, reason)
      return res.json({ assigned: [], queued: true, reason, considered: ranked.map((c) => ({ userId: c.userId, name: c.name, blockers: c.blockers })) })
    }
    await assignUsers({ req, workspaceId, project, actorUserId: ctx.userId, picks, mode: 'automatic', overrideReason: null, topUserId: picks[0].userId })
    return res.status(201).json({ assigned: picks.map((c) => ({ userId: c.userId, name: c.name, score: c.score, reasons: c.reasons })), queued: false })
  } catch (error) { return fail(res, error, 'Could not assign automatically') }
})

// Active projects nobody is working on yet.
projectOpsRoutes.get('/assignment-queue', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.manage')
    const rows = await db.select({ id: projects.id, name: projects.name, projectNumber: projects.projectNumber, dueDate: projects.dueDate, activatedAt: projects.updatedAt }).from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.status, 'active'),
        sql`not exists (select 1 from ${projectAccess} pa where pa.project_id = ${projects.id} and pa.access_role = 'member')`))
      .orderBy(projects.dueDate)
    return res.json({ queue: rows })
  } catch (error) { return fail(res, error, 'Could not load the assignment queue') }
})

/* ------------------------------------------------------------------ deadlines and workload */

async function awaitingClientProjectIds(workspaceId: string): Promise<Set<string>> {
  const rows = await db.select({ projectId: projectDeliverables.projectId }).from(projectDeliverables)
    .where(and(eq(projectDeliverables.workspaceId, workspaceId), inArray(projectDeliverables.status, ['submitted'])))
  return new Set(rows.map((r: { projectId: string }) => r.projectId))
}

// Deadline status for every project the caller may see. Clients get only what is theirs: state, date and wording.
projectOpsRoutes.get('/deadlines', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await ctxFor(req)
    const settings = workSettingsFrom(await loadSettings(workspaceId))
    const rows = await db.select({ project: projects, accessRole: projectAccess.accessRole }).from(projects)
      .leftJoin(projectAccess, and(eq(projectAccess.projectId, projects.id), eq(projectAccess.userId, ctx.userId)))
      .where(eq(projects.workspaceId, workspaceId))
    const visible = rows.filter((r: { accessRole: string | null }) => (isClient ? r.accessRole === 'client' : canManage || (r.accessRole !== null && r.accessRole !== 'client')))
    const awaiting = await awaitingClientProjectIds(workspaceId)
    const now = new Date()
    return res.json({
      timezone: settings.timezone,
      deadlines: visible.map((r: { project: typeof projects.$inferSelect }) => {
        const status = deadlineStatus({ dueDate: r.project.dueDate, projectStatus: r.project.status, awaitingClient: awaiting.has(r.project.id), now, settings })
        return { projectId: r.project.id, ...(isClient ? { state: status.state, dueDate: status.dueDate, text: status.text } : status) }
      }),
    })
  } catch (error) { return fail(res, error, 'Could not load deadlines') }
})

projectOpsRoutes.get('/workload', async (req, res) => {
  try {
    const { workspaceId, ctx } = await ctxFor(req)
    assertPermission(ctx, 'projects.manage')
    const settings = workSettingsFrom(await loadSettings(workspaceId))
    const now = new Date()
    const all = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId))
    const awaiting = await awaitingClientProjectIds(workspaceId)
    const live = all.filter((p: { status: string }) => p.status === 'active' || p.status === 'on_hold' || p.status === 'planning')
    const statuses = live.map((p: typeof projects.$inferSelect) => ({ p, d: deadlineStatus({ dueDate: p.dueDate, projectStatus: p.status, awaitingClient: awaiting.has(p.id), now, settings }) }))
    const internalReview = await db.select({ n: sql<number>`count(*)::int` }).from(projectDeliverables).where(and(eq(projectDeliverables.workspaceId, workspaceId), eq(projectDeliverables.status, 'internal_review')))
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const completedThisMonth = all.filter((p: { status: string; updatedAt: Date }) => p.status === 'completed' && p.updatedAt >= monthStart).length

    const taskHours = await db.select({ projectId: projectTasks.projectId, hours: sql<string>`coalesce(sum(${projectTasks.estimatedHours}), 0)::text` }).from(projectTasks)
      .where(and(eq(projectTasks.workspaceId, workspaceId), sql`${projectTasks.status} <> 'cancelled'`)).groupBy(projectTasks.projectId)
    const actual = await db.select({
      projectId: timeEntries.projectId,
      seconds: sql<string>`coalesce(sum(${timeEntries.accumulatedSeconds}), 0)::text`,
      approved: sql<string>`coalesce(sum(${timeEntries.accumulatedSeconds}) filter (where ${timeEntries.approvalStatus} = 'approved'), 0)::text`,
    }).from(timeEntries).where(and(eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.status, 'stopped'))).groupBy(timeEntries.projectId)
    const hours = (seconds: string) => Math.round((Number(seconds) / 3600) * 100) / 100

    const staff = await rankCandidates(workspaceId, { id: '00000000-0000-0000-0000-000000000000', metadata: {} } as typeof projects.$inferSelect, [], localNow(now, settings.timezone).date)
    const running = await db.select({ userId: timeEntries.userId, projectId: timeEntries.projectId, status: timeEntries.status }).from(timeEntries)
      .where(and(eq(timeEntries.workspaceId, workspaceId), inArray(timeEntries.status, ['running', 'paused'])))

    return res.json({
      timezone: settings.timezone,
      definitions: {
        active: 'Projects in the active status', dueToday: 'Open projects whose due date is today in the company time zone', dueThisWeek: 'Open projects due within the next 7 days',
        overdue: 'Open projects past their due date and not waiting on the client', awaitingClient: 'Projects with a deliverable handed to the client and not yet accepted',
        awaitingInternalReview: 'Deliverables in internal review', estimatedHours: 'Sum of task estimates (cancelled tasks excluded)', actualHours: 'Stopped time entries, all approval states', approvedHours: 'Stopped time entries a manager approved',
        committedHours: 'Estimated hours of open tasks assigned to the person; tasks without an estimate count as 4h',
      },
      counts: {
        active: live.filter((x: typeof projects.$inferSelect) => x.status === 'active').length,
        dueToday: statuses.filter((s: { d: { state: string } }) => s.d.state === 'due_today').length,
        dueThisWeek: statuses.filter((s: { d: { state: string; calendarDaysRemaining: number | null } }) => (s.d.state === 'due_today' || s.d.state === 'due_soon' || s.d.state === 'on_track') && (s.d.calendarDaysRemaining ?? 0) <= 7).length,
        overdue: statuses.filter((s: { d: { state: string } }) => s.d.state === 'overdue').length,
        onHold: live.filter((x: typeof projects.$inferSelect) => x.status === 'on_hold').length,
        awaitingClient: awaiting.size,
        awaitingInternalReview: internalReview[0]?.n ?? 0,
        completedThisMonth,
      },
      overdueProjects: statuses.filter((s: { d: { state: string } }) => s.d.state === 'overdue').map((s: { p: typeof projects.$inferSelect; d: { text: string } }) => ({ id: s.p.id, name: s.p.name, text: s.d.text })),
      projects: live.map((x: typeof projects.$inferSelect) => ({
        id: x.id, name: x.name, status: x.status, dueDate: x.dueDate,
        estimatedHours: Number(taskHours.find((t: { projectId: string }) => t.projectId === x.id)?.hours ?? 0),
        actualHours: hours(actual.find((a: { projectId: string }) => a.projectId === x.id)?.seconds ?? '0'),
        approvedHours: hours(actual.find((a: { projectId: string }) => a.projectId === x.id)?.approved ?? '0'),
      })),
      people: staff.map((c) => ({ userId: c.userId, name: c.name, committedHours: c.openHours, capacityHours: c.capacityHours, utilisationPercent: Math.round((c.openHours / c.capacityHours) * 100), activeTimer: running.find((r: { userId: string }) => r.userId === c.userId) ?? null })),
    })
  } catch (error) { return fail(res, error, 'Could not load workload') }
})


