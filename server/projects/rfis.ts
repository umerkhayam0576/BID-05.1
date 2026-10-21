import { Router } from 'express'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { projectAccess, projectRfis, projects } from '../db/app-schema'
import { HttpError, accessUserIds, context, fail, loadProject, names } from './routes'

/**
 * Project RFIs: a formal question on a project with a number, a responder and a due date. The client asks the company ("from_client") or the
 * company asks the client ("to_client"). The list shows, for the caller, which ones still need THEIR response.
 */
export const rfiRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const realDate = (value: unknown): string | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const d = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value
}
const idParam = (value: unknown) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(v)) throw new HttpError(404, 'RFI not found')
  return v
}

/** Projects the caller may see: everything for a manager, otherwise those they have access to (a client only sees their own). */
async function visibleProjectIds(workspaceId: string, userId: string, isClient: boolean, canManage: boolean): Promise<string[] | 'all'> {
  if (canManage && !isClient) return 'all'
  const rows = await db.select({ projectId: projectAccess.projectId, accessRole: projectAccess.accessRole }).from(projectAccess)
    .where(and(eq(projectAccess.workspaceId, workspaceId), eq(projectAccess.userId, userId)))
  return rows.filter((r: { accessRole: string }) => (isClient ? r.accessRole === 'client' : r.accessRole !== 'client')).map((r: { projectId: string }) => r.projectId)
}

rfiRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const visible = await visibleProjectIds(workspaceId, ctx.userId, isClient, canManage)
    const conditions = [eq(projectRfis.workspaceId, workspaceId)]
    if (visible !== 'all') {
      if (visible.length === 0) return res.json({ rfis: [], summary: { open: 0, needsMyResponse: 0, overdue: 0 } })
      conditions.push(inArray(projectRfis.projectId, visible))
    }
    const projectId = text(req.query.projectId, 64)
    if (projectId) conditions.push(eq(projectRfis.projectId, idParam(projectId)))
    const status = text(req.query.status, 20)
    if (status) conditions.push(eq(projectRfis.status, status))
    const rows = await db.select({ rfi: projectRfis, projectName: projects.name, projectNumber: projects.projectNumber }).from(projectRfis)
      .innerJoin(projects, eq(projects.id, projectRfis.projectId))
      .where(and(...conditions)).orderBy(desc(projectRfis.createdAt)).limit(500)
    const people = await names(workspaceId, rows.flatMap((r: { rfi: typeof projectRfis.$inferSelect }) => [r.rfi.raisedByUserId, r.rfi.assigneeUserId ?? '', r.rfi.respondedByUserId ?? '']))
    const today = new Date().toISOString().slice(0, 10)
    const rfis = rows.map((r: { rfi: typeof projectRfis.$inferSelect; projectName: string; projectNumber: string | null }) => {
      const x = r.rfi
      const needsMyResponse = x.status === 'open' && (isClient ? x.direction === 'to_client' : x.direction === 'from_client' && (x.assigneeUserId === ctx.userId || (canManage && !x.assigneeUserId)))
      const overdue = x.status === 'open' && !!x.dueDate && x.dueDate < today
      return {
        id: x.id, projectId: x.projectId, projectName: r.projectName, projectNumber: r.projectNumber, number: x.number, direction: x.direction,
        subject: x.subject, question: x.question, status: x.status, dueDate: x.dueDate, overdue, needsMyResponse,
        assigneeUserId: x.assigneeUserId, assigneeName: x.assigneeUserId ? people.get(x.assigneeUserId) ?? null : null,
        raisedByName: people.get(x.raisedByUserId) ?? null, response: x.response, respondedByName: x.respondedByUserId ? people.get(x.respondedByUserId) ?? null : null,
        respondedAt: x.respondedAt, createdAt: x.createdAt,
      }
    })
    const summary = {
      open: rfis.filter((r: { status: string }) => r.status === 'open').length,
      needsMyResponse: rfis.filter((r: { needsMyResponse: boolean }) => r.needsMyResponse).length,
      overdue: rfis.filter((r: { overdue: boolean }) => r.overdue).length,
    }
    res.json({ rfis, summary })
  } catch (error) { fail(res, error, 'Unable to load RFIs') }
})

rfiRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const projectId = idParam(req.body?.projectId)
    const view = await loadProject(workspaceId, projectId, ctx, isClient, canManage)
    const subject = text(req.body?.subject, 200)
    const question = text(req.body?.question, 5000)
    if (!subject || !question) throw new HttpError(400, 'A subject and a question are required')
    const dueDate = req.body?.dueDate ? realDate(req.body.dueDate) : null
    if (req.body?.dueDate && !dueDate) throw new HttpError(400, 'dueDate must be a real date (YYYY-MM-DD)')
    const direction = isClient ? 'from_client' : req.body?.direction === 'to_client' ? 'to_client' : 'from_client'
    // A client question is answered by one staff member: the one named, else the project's owner. The company's own question has no single responder.
    let assigneeUserId: string | null = null
    if (direction === 'from_client') {
      const requested = text(req.body?.assigneeUserId, 64)
      const staff = await accessUserIds(projectId, ['manager', 'member'])
      if (requested && !isClient) {
        if (!staff.includes(requested) && requested !== view.project.ownerUserId) throw new HttpError(400, 'The responder must be on the project team')
        assigneeUserId = requested
      } else assigneeUserId = view.project.ownerUserId ?? staff[0] ?? null
    }
    const created = await db.transaction(async (tx: typeof db) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${projectId}))`)
      const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${projectRfis.number}), 0) + 1` }).from(projectRfis).where(eq(projectRfis.projectId, projectId))
      const [row] = await tx.insert(projectRfis).values({ workspaceId, projectId, number: Number(next), direction, subject, question, dueDate, assigneeUserId, raisedByUserId: ctx.userId }).returning()
      return row
    })
    await recordAudit(req, { workspaceId, action: 'rfi.raised', entityType: 'rfi', entityId: created.id, after: { projectId, number: created.number, direction, subject, dueDate, assigneeUserId } })
    const who = direction === 'from_client' ? (assigneeUserId ? [assigneeUserId] : await accessUserIds(projectId, ['manager'])) : await accessUserIds(projectId, ['client'])
    await notifyUsers(workspaceId, who.filter((u) => u !== ctx.userId), { audience: 'any', type: 'job', title: `RFI ${created.number}: a response is needed`, body: `${view.project.name}: ${subject}`, entityType: 'project', entityId: projectId })
    res.status(201).json({ rfi: { id: created.id, number: created.number, direction, status: created.status } })
  } catch (error) { fail(res, error, 'Unable to raise the RFI') }
})

async function loadRfi(req: Parameters<typeof context>[0]) {
  const { workspaceId, ctx, isClient, canManage } = await context(req)
  const id = idParam(req.params.rfiId)
  const [rfi] = await db.select().from(projectRfis).where(and(eq(projectRfis.id, id), eq(projectRfis.workspaceId, workspaceId))).limit(1)
  if (!rfi) throw new HttpError(404, 'RFI not found')
  // Not visible to the caller reads as not found.
  const view = await loadProject(workspaceId, rfi.projectId, ctx, isClient, canManage).catch(() => { throw new HttpError(404, 'RFI not found') })
  return { workspaceId, ctx, isClient, canManage, rfi, view }
}

rfiRoutes.post('/:rfiId/respond', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage, rfi, view } = await loadRfi(req)
    const response = text(req.body?.response, 5000)
    if (!response) throw new HttpError(400, 'A response is required')
    if (rfi.status !== 'open') throw new HttpError(409, 'This RFI has already been answered')
    if (isClient ? rfi.direction !== 'to_client' : rfi.direction !== 'from_client') throw new HttpError(403, 'Permission denied: this question is not waiting on you')
    if (!isClient && !canManage && rfi.assigneeUserId !== ctx.userId) throw new HttpError(403, 'Permission denied: this question is assigned to someone else')
    const [updated] = await db.update(projectRfis).set({ status: 'answered', response, respondedByUserId: ctx.userId, respondedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectRfis.id, rfi.id), eq(projectRfis.status, 'open'))).returning()
    if (!updated) throw new HttpError(409, 'This RFI has already been answered')
    await recordAudit(req, { workspaceId, action: 'rfi.answered', entityType: 'rfi', entityId: rfi.id, after: { projectId: rfi.projectId, number: rfi.number } })
    await notifyUsers(workspaceId, [rfi.raisedByUserId].filter((u) => u !== ctx.userId), { audience: 'any', type: 'job', title: `RFI ${rfi.number} was answered`, body: `${view.project.name}: ${rfi.subject}`, entityType: 'project', entityId: rfi.projectId })
    res.json({ rfi: { id: rfi.id, status: 'answered' } })
  } catch (error) { fail(res, error, 'Unable to answer the RFI') }
})

rfiRoutes.post('/:rfiId/close', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage, rfi } = await loadRfi(req)
    if (rfi.status === 'closed') throw new HttpError(409, 'This RFI is already closed')
    if (isClient || (!canManage && rfi.raisedByUserId !== ctx.userId)) throw new HttpError(403, 'Permission denied: only the person who raised it or a project manager can close an RFI')
    await db.update(projectRfis).set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() }).where(eq(projectRfis.id, rfi.id))
    await recordAudit(req, { workspaceId, action: 'rfi.closed', entityType: 'rfi', entityId: rfi.id, after: { projectId: rfi.projectId, number: rfi.number } })
    res.json({ rfi: { id: rfi.id, status: 'closed' } })
  } catch (error) { fail(res, error, 'Unable to close the RFI') }
})
