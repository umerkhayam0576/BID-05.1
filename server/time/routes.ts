import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { projectAccess, projectTasks, projects, timeEntries } from '../db/app-schema'

/**
 * Project time clock. A timer is a database row; elapsed time is always computed from server timestamps,
 * so refreshing the page, signing out, or switching device cannot lose or distort it. One running-or-paused
 * timer per person is enforced by a unique index, so timers cannot overlap.
 *
 * Tracked time is not payroll approval and not billable by default: those are separate decisions.
 */
export const timeRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ENTRY_SECONDS = 24 * 3600

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string; extra?: Record<string, unknown>; code?: string; cause?: { code?: string } }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message, ...(err.extra ?? {}) })
  return res.status(500).json({ error: fallback })
}

function workspaceOf(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const id = raw.trim()
  if (!id) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(id)) throw new HttpError(403, 'Active workspace membership required')
  return id
}

async function staffContext(req: Request) {
  const workspaceId = workspaceOf(req)
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new HttpError(403, 'Permission denied: staff only')
  return { workspaceId, ctx, canManage: ctx.permissions.includes('projects.manage') }
}

type Entry = typeof timeEntries.$inferSelect

/** Whole seconds worked so far, from server timestamps only. */
export function elapsedSeconds(entry: Pick<Entry, 'status' | 'accumulatedSeconds' | 'lastResumedAt'>, now: Date): number {
  if (entry.status === 'running' && entry.lastResumedAt) return entry.accumulatedSeconds + Math.max(0, Math.floor((now.getTime() - entry.lastResumedAt.getTime()) / 1000))
  return entry.accumulatedSeconds
}

const view = (entry: Entry, now: Date) => ({ ...entry, elapsedSeconds: elapsedSeconds(entry, now) })
const isUniqueViolation = (error: unknown) => (error as { code?: string })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505'
const note = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null)

async function activeEntry(tx: any, workspaceId: string, userId: string, lock = false): Promise<Entry | null> {
  const query = tx.select().from(timeEntries).where(and(eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.userId, userId), inArray(timeEntries.status, ['running', 'paused']))).limit(1)
  const [row] = lock ? await query.for('update') : await query
  return row ?? null
}

timeRoutes.get('/active', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    const now = new Date()
    const entry = await activeEntry(db, workspaceId, ctx.userId)
    return res.json({ serverNow: now.toISOString(), entry: entry ? view(entry, now) : null })
  } catch (error) { return fail(res, error, 'Could not load the timer') }
})

timeRoutes.post('/start', async (req, res) => {
  try {
    const { workspaceId, ctx, canManage } = await staffContext(req)
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : ''
    if (!UUID.test(projectId)) throw new HttpError(400, 'Choose a project')
    const [project] = await db.select().from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).limit(1)
    const [access] = await db.select({ role: projectAccess.accessRole }).from(projectAccess).where(and(eq(projectAccess.projectId, projectId), eq(projectAccess.userId, ctx.userId))).limit(1)
    // A project you are not on looks like it does not exist.
    if (!project || (!canManage && (!access || access.role === 'client'))) throw new HttpError(404, 'Project not found')
    if (project.status !== 'active') throw new HttpError(409, 'Time can only be tracked on an active project')
    let taskId: string | null = null
    if (req.body?.taskId) {
      taskId = String(req.body.taskId)
      const [task] = UUID.test(taskId) ? await db.select({ id: projectTasks.id }).from(projectTasks).where(and(eq(projectTasks.id, taskId), eq(projectTasks.projectId, projectId), eq(projectTasks.workspaceId, workspaceId))).limit(1) : []
      if (!task) throw new HttpError(400, 'That task does not belong to this project')
    }
    const now = new Date()
    try {
      const [created] = await db.insert(timeEntries).values({ workspaceId, userId: ctx.userId, projectId, taskId, note: note(req.body?.note), status: 'running', startedAt: now, lastResumedAt: now }).returning()
      return res.status(201).json({ serverNow: now.toISOString(), entry: view(created, now) })
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // A double click or a second tab: report the timer that is already counting instead of starting another.
      const existing = await activeEntry(db, workspaceId, ctx.userId)
      throw new HttpError(409, 'You already have a timer running. Stop it before starting another.', { entry: existing ? view(existing, new Date()) : null })
    }
  } catch (error) { return fail(res, error, 'Could not start the timer') }
})

type Move = 'pause' | 'resume' | 'stop'
async function move(req: Request, res: Response, action: Move) {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    const now = new Date()
    const result = await db.transaction(async (tx: any) => {
      const entry = await activeEntry(tx, workspaceId, ctx.userId, true)
      if (!entry) {
        // A repeated stop (double click, retry after a network error) is safe: report the entry that was already stopped.
        if (action === 'stop' && typeof req.body?.entryId === 'string' && UUID.test(req.body.entryId)) {
          const [done] = await tx.select().from(timeEntries).where(and(eq(timeEntries.id, req.body.entryId), eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.userId, ctx.userId), eq(timeEntries.status, 'stopped'))).limit(1)
          if (done) return { entry: done as Entry, repeated: true }
        }
        throw new HttpError(409, 'You have no timer running')
      }
      if (action === 'pause') {
        if (entry.status === 'paused') return { entry, repeated: true }
        const [row] = await tx.update(timeEntries).set({ status: 'paused', accumulatedSeconds: elapsedSeconds(entry, now), lastResumedAt: null, updatedAt: now }).where(eq(timeEntries.id, entry.id)).returning()
        return { entry: row as Entry, repeated: false }
      }
      if (action === 'resume') {
        if (entry.status === 'running') return { entry, repeated: true }
        const [row] = await tx.update(timeEntries).set({ status: 'running', lastResumedAt: now, updatedAt: now }).where(eq(timeEntries.id, entry.id)).returning()
        return { entry: row as Entry, repeated: false }
      }
      const finalNote = note(req.body?.note) ?? entry.note
      const [row] = await tx.update(timeEntries).set({ status: 'stopped', accumulatedSeconds: Math.min(elapsedSeconds(entry, now), MAX_ENTRY_SECONDS), lastResumedAt: null, stoppedAt: now, note: finalNote, updatedAt: now }).where(eq(timeEntries.id, entry.id)).returning()
      return { entry: row as Entry, repeated: false }
    })
    return res.json({ serverNow: now.toISOString(), entry: view(result.entry, now), repeated: result.repeated })
  } catch (error) { return fail(res, error, `Could not ${action} the timer`) }
}
timeRoutes.post('/pause', (req, res) => move(req, res, 'pause'))
timeRoutes.post('/resume', (req, res) => move(req, res, 'resume'))
timeRoutes.post('/stop', (req, res) => move(req, res, 'stop'))

function parseRange(req: Request) {
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00.000Z`) : null)
  const from = date(req.query.from ?? req.body?.from)
  const toRaw = date(req.query.to ?? req.body?.to)
  return { from, to: toRaw ? new Date(toRaw.getTime() + 86_400_000) : null }
}

timeRoutes.get('/entries', async (req, res) => {
  try {
    const { workspaceId, ctx, canManage } = await staffContext(req)
    const conditions = [eq(timeEntries.workspaceId, workspaceId)]
    const wanted = typeof req.query.userId === 'string' && req.query.userId ? req.query.userId : ctx.userId
    // Other people's time is a manager's view; everyone else only ever sees their own.
    if (wanted !== ctx.userId && !canManage) throw new HttpError(403, 'Permission denied: projects.manage')
    if (!(canManage && req.query.userId === 'all')) conditions.push(eq(timeEntries.userId, wanted))
    if (typeof req.query.projectId === 'string' && UUID.test(req.query.projectId)) conditions.push(eq(timeEntries.projectId, req.query.projectId))
    if (typeof req.query.approvalStatus === 'string' && ['open', 'submitted', 'approved', 'rejected'].includes(req.query.approvalStatus)) conditions.push(eq(timeEntries.approvalStatus, req.query.approvalStatus))
    const { from, to } = parseRange(req)
    if (from) conditions.push(gte(timeEntries.startedAt, from))
    if (to) conditions.push(lte(timeEntries.startedAt, to))
    const rows = await db.select({ entry: timeEntries, projectName: projects.name }).from(timeEntries)
      .leftJoin(projects, eq(projects.id, timeEntries.projectId)).where(and(...conditions)).orderBy(desc(timeEntries.startedAt)).limit(200)
    const now = new Date()
    return res.json({ serverNow: now.toISOString(), entries: rows.map((r: { entry: Entry; projectName: string | null }) => ({ ...view(r.entry, now), projectName: r.projectName })) })
  } catch (error) { return fail(res, error, 'Could not load time entries') }
})

// Submitting a timesheet hands the person's finished entries to a manager. It does not approve anything.
timeRoutes.post('/entries/submit', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    const { from, to } = parseRange(req)
    const ids = Array.isArray(req.body?.entryIds) ? req.body.entryIds.filter((i: unknown) => typeof i === 'string' && UUID.test(i)) : []
    if (!ids.length && !(from && to)) throw new HttpError(400, 'Choose entries or a date range to submit')
    const conditions = [eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.userId, ctx.userId), eq(timeEntries.status, 'stopped'), inArray(timeEntries.approvalStatus, ['open', 'rejected'])]
    if (ids.length) conditions.push(inArray(timeEntries.id, ids))
    else { conditions.push(gte(timeEntries.startedAt, from!)); conditions.push(lte(timeEntries.startedAt, to!)) }
    const submitted = await db.update(timeEntries).set({ approvalStatus: 'submitted', reviewNote: null, updatedAt: new Date() }).where(and(...conditions)).returning({ id: timeEntries.id, seconds: timeEntries.accumulatedSeconds })
    if (!submitted.length) throw new HttpError(409, 'There is nothing finished to submit. Stop your timer first, and note that approved entries are final.')
    await recordAudit(req, { workspaceId, action: 'time.submitted', entityType: 'time_entry', after: { entries: submitted.length, seconds: submitted.reduce((n: number, e: { seconds: number }) => n + e.seconds, 0) } })
    return res.json({ submitted: submitted.length })
  } catch (error) { return fail(res, error, 'Could not submit time') }
})

timeRoutes.post('/entries/:id/review', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    assertPermission(ctx, 'projects.manage')
    const id = UUID.test(String(req.params.id)) ? String(req.params.id) : ''
    const decision = req.body?.decision
    if (decision !== 'approved' && decision !== 'rejected') throw new HttpError(400, 'decision must be approved or rejected')
    const reviewNote = note(req.body?.note)
    if (decision === 'rejected' && !reviewNote) throw new HttpError(400, 'Say why the time is rejected')
    const result = await db.transaction(async (tx: any) => {
      const [entry] = await tx.select().from(timeEntries).where(and(eq(timeEntries.id, id), eq(timeEntries.workspaceId, workspaceId))).for('update').limit(1)
      if (!entry) throw new HttpError(404, 'Time entry not found')
      if (entry.userId === ctx.userId) throw new HttpError(403, 'You cannot review your own time')
      if (entry.approvalStatus !== 'submitted') throw new HttpError(409, `Only submitted time can be reviewed (this entry is ${entry.approvalStatus})`)
      const [row] = await tx.update(timeEntries).set({ approvalStatus: decision, reviewedByUserId: ctx.userId, reviewedAt: new Date(), reviewNote, updatedAt: new Date() }).where(eq(timeEntries.id, id)).returning()
      return row as Entry
    })
    await recordAudit(req, { workspaceId, action: `time.${decision}`, entityType: 'time_entry', entityId: id, after: { seconds: result.accumulatedSeconds, note: reviewNote } })
    await notifyUsers(workspaceId, [result.userId], { type: 'time', title: decision === 'approved' ? 'Your time was approved' : 'Your time was returned', body: reviewNote ?? `${Math.round(result.accumulatedSeconds / 60)} minutes`, entityType: 'time_entry', entityId: id })
    return res.json({ entry: view(result, new Date()) })
  } catch (error) { return fail(res, error, 'Could not review time') }
})

// A manager can correct a person's submitted or returned time. The original value is kept and the change is audited with the reason.
timeRoutes.patch('/entries/:id/correct', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    assertPermission(ctx, 'projects.manage')
    const id = UUID.test(String(req.params.id)) ? String(req.params.id) : ''
    const seconds = Number(req.body?.seconds)
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > MAX_ENTRY_SECONDS) throw new HttpError(400, 'seconds must be a whole number between 0 and 86400')
    const reason = note(req.body?.note)
    if (!reason) throw new HttpError(400, 'A reason for the correction is required')
    const result = await db.transaction(async (tx: any) => {
      const [entry] = await tx.select().from(timeEntries).where(and(eq(timeEntries.id, id), eq(timeEntries.workspaceId, workspaceId))).for('update').limit(1)
      if (!entry) throw new HttpError(404, 'Time entry not found')
      if (entry.userId === ctx.userId) throw new HttpError(403, 'You cannot correct your own time')
      if (entry.status !== 'stopped') throw new HttpError(409, 'Only a stopped entry can be corrected')
      if (entry.approvalStatus === 'approved') throw new HttpError(409, 'Approved time is final')
      const [row] = await tx.update(timeEntries).set({ accumulatedSeconds: seconds, originalSeconds: entry.originalSeconds ?? entry.accumulatedSeconds, reviewNote: reason, updatedAt: new Date() }).where(eq(timeEntries.id, id)).returning()
      return { row: row as Entry, before: entry.accumulatedSeconds }
    })
    await recordAudit(req, { workspaceId, action: 'time.corrected', entityType: 'time_entry', entityId: id, before: { seconds: result.before }, after: { seconds, reason } })
    await notifyUsers(workspaceId, [result.row.userId], { type: 'time', title: 'A manager corrected your time', body: reason, entityType: 'time_entry', entityId: id })
    return res.json({ entry: view(result.row, new Date()) })
  } catch (error) { return fail(res, error, 'Could not correct time') }
})

// Totals per person and project for a period; a manager's timesheet overview.
timeRoutes.get('/summary', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    assertPermission(ctx, 'projects.manage')
    const { from, to } = parseRange(req)
    const conditions = [eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.status, 'stopped')]
    if (from) conditions.push(gte(timeEntries.startedAt, from))
    if (to) conditions.push(lte(timeEntries.startedAt, to))
    const rows = await db.select({
      userId: timeEntries.userId, projectId: timeEntries.projectId, approvalStatus: timeEntries.approvalStatus,
      seconds: sql<string>`sum(${timeEntries.accumulatedSeconds})::text`, entries: sql<number>`count(*)::int`,
    }).from(timeEntries).where(and(...conditions)).groupBy(timeEntries.userId, timeEntries.projectId, timeEntries.approvalStatus)
    return res.json({ rows: rows.map((r: { userId: string; projectId: string; approvalStatus: string; seconds: string; entries: number }) => ({ ...r, hours: Math.round((Number(r.seconds) / 3600) * 100) / 100 })) })
  } catch (error) { return fail(res, error, 'Could not load the summary') }
})
