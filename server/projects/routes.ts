import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { pipeline } from 'node:stream/promises'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext, type AuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { applyTemplate, CatalogError } from '../services/catalog'
import { companyAllowedExtensions } from './fileTypes'
import { assertReadyForReview, assertReadyToApprove, parseDefects, qualitySettings, recordDefects, recordDelivery, recordDeliveryEvent, currentDelivery } from '../quality/gates'
import { notifyUsers } from '../communications/routes'
import {
  clients, deliverableVersions, financeInvoices, memberships, messagePolicies, projectAccess, projectDeliverables, projectMessages,
  projectTasks, projects, securityAlerts, users, workspaces,
} from '../db/app-schema'
import { DEFAULT_RULES, ruleLabels, scanWithRules, severityOf, type RuleToggles } from '../../src/shared/messagePolicy'
import { storageQuotaFor } from '../platform/limits'
import { FileTooLargeError, InvalidFileError, maxFileBytes, mediaTypeForFileName, openStoredFile, removeStoredFile, safeFileName, storageProviderName, storeFile, workspaceQuotaBytes } from './fileStorage'

/**
 * Projects, tasks, deliverables and the client conversation.
 *
 * Visibility: staff see projects they are assigned to (or all, with projects.manage); client users see only
 * projects they were given 'client' access to, and only what has been handed to them. Internal tasks, internal
 * messages, costs and staff identities never reach a client.
 *
 * Separation of duties: nobody reviews or approves their own task or deliverable.
 */
export const projectRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  if ((error as { code?: string; cause?: { code?: string } })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505') return res.status(409).json({ error: 'That value already exists' })
  return res.status(500).json({ error: fallback })
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
/** A real calendar date in YYYY-MM-DD form (2026-02-31 is rejected). */
function validDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null
}

const optionalUuid = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value.trim()) ? value.trim() : null)

function workspaceOf(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  return workspaceId
}

function idParam(value: unknown, label = 'Not found'): string {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(v)) throw new HttpError(404, label)
  return v
}

export async function context(req: Request) {
  const workspaceId = workspaceOf(req)
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  return { workspaceId, ctx, isClient: ctx.membershipRole === 'client', canManage: ctx.permissions.includes('projects.manage') }
}

interface ProjectView {
  project: typeof projects.$inferSelect
  accessRole: string | null
  isManager: boolean
  isClientUser: boolean
}

/** Loads a project the caller may see. Anything else looks like it does not exist. */
export async function loadProject(workspaceId: string, projectId: string, ctx: AuthorizationContext, isClient: boolean, canManage: boolean): Promise<ProjectView> {
  const [project] = await db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1)
  if (!project) throw new HttpError(404, 'Project not found')
  const [access] = await db.select({ accessRole: projectAccess.accessRole }).from(projectAccess)
    .where(and(eq(projectAccess.projectId, projectId), eq(projectAccess.userId, ctx.userId))).limit(1)
  const accessRole = access?.accessRole ?? null
  if (isClient) {
    if (accessRole !== 'client') throw new HttpError(404, 'Project not found')
    return { project, accessRole, isManager: false, isClientUser: true }
  }
  if (!canManage && !accessRole) throw new HttpError(404, 'Project not found')
  if (accessRole === 'client') throw new HttpError(404, 'Project not found')
  return { project, accessRole, isManager: canManage || accessRole === 'manager', isClientUser: false }
}

async function internalMemberIds(workspaceId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client'), inArray(memberships.userId, ids)))
  return new Set(rows.map((row: { userId: string }) => row.userId))
}

export async function accessUserIds(projectId: string, roles: string[]): Promise<string[]> {
  const rows = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, projectId), inArray(projectAccess.accessRole, roles)))
  return rows.map((row: { userId: string }) => row.userId)
}

async function grantAccess(workspaceId: string, projectId: string, userId: string, accessRole: string) {
  await db.insert(projectAccess).values({ workspaceId, projectId, userId, accessRole })
    .onConflictDoNothing()
}

export async function names(workspaceId: string, ids: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (unique.length === 0) return new Map()
  const rows = await db.select({ userId: memberships.userId, name: users.displayName }).from(memberships)
    .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, unique)))
  return new Map(rows.map((row: { userId: string; name: string }) => [row.userId, row.name]))
}

const CLIENT_VISIBLE = ['submitted', 'revision_requested', 'accepted']
const OPEN_TASK = ['todo', 'in_progress', 'in_review', 'changes_requested']
const OPEN_DELIVERABLE = ['draft', 'internal_review', 'approved_for_submission', 'submitted', 'revision_requested']

/* ------------------------------------------------------------------ people picker */

/** Who can be put on a project: employees, and client accounts (kept apart). Project managers only. */
projectRoutes.get('/people', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'projects.manage')
    const rows = await db.select({ userId: memberships.userId, role: memberships.role, name: users.displayName })
      .from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'))).orderBy(asc(users.displayName))
    return res.json({
      staff: rows.filter((r: { role: string }) => r.role !== 'client').map((r: { userId: string; name: string }) => ({ userId: r.userId, name: r.name })),
      clientUsers: rows.filter((r: { role: string }) => r.role === 'client').map((r: { userId: string; name: string }) => ({ userId: r.userId, name: r.name })),
    })
  } catch (error) { return fail(res, error, 'Failed to load people') }
})

/* ------------------------------------------------------------------ client records */

projectRoutes.post('/clients', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'clients.manage')
    const name = text(req.body?.name, 160)
    if (!name) throw new HttpError(400, 'A client needs a name')
    const [client] = await db.insert(clients).values({
      workspaceId, name, company: text(req.body?.company, 160) || null, email: text(req.body?.email, 254) || null, phone: text(req.body?.phone, 60) || null, ownerUserId: ctx.userId,
      metadata: {
        ...(text(req.body?.agreementTier, 60) ? { agreementTier: text(req.body.agreementTier, 60) } : {}),
        ...(text(req.body?.division, 120) ? { division: text(req.body.division, 120) } : {}),
        ...(text(req.body?.contactTitle, 120) ? { contactTitle: text(req.body.contactTitle, 120) } : {}),
      },
    }).returning()
    await recordAudit(req, { workspaceId, action: 'client.created', entityType: 'client', entityId: client.id, after: { name } })
    return res.status(201).json({ id: client.id })
  } catch (error) { return fail(res, error, 'Failed to create the client') }
})

projectRoutes.get('/clients', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!ctx.permissions.includes('clients.view') && !ctx.permissions.includes('clients.manage')) throw new HttpError(403, 'Permission denied: clients.view')
    const rows = await db.select({ id: clients.id, name: clients.name, company: clients.company, email: clients.email, phone: clients.phone, status: clients.status })
      .from(clients).where(eq(clients.workspaceId, workspaceId)).orderBy(asc(clients.name))
    return res.json({ clients: rows })
  } catch (error) { return fail(res, error, 'Failed to load clients') }
})

/** Client accounts with their live numbers: open projects and what has been invoiced and paid, per currency (never mixed). */
projectRoutes.get('/clients/accounts', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    if (!ctx.permissions.includes('clients.view') && !ctx.permissions.includes('clients.manage')) throw new HttpError(403, 'Permission denied: clients.view')
    const rows = await db.select().from(clients).where(eq(clients.workspaceId, workspaceId)).orderBy(asc(clients.name))
    const projectRows = await db.select({ clientId: projects.clientId, name: projects.name, status: projects.status })
      .from(projects).where(and(eq(projects.workspaceId, workspaceId), ne(projects.status, 'cancelled')))
    const money = await db.select({
      clientId: financeInvoices.clientId, currency: financeInvoices.currency,
      invoiced: sql<string>`coalesce(sum(${financeInvoices.totalAmount}), 0)`, paid: sql<string>`coalesce(sum(${financeInvoices.paidAmount}), 0)`,
      overdue: sql<number>`count(*) filter (where ${financeInvoices.dueDate} < current_date and ${financeInvoices.status} not in ('paid'))::int`,
    }).from(financeInvoices)
      .where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled')`))
      .groupBy(financeInvoices.clientId, financeInvoices.currency)
    return res.json({
      canManage: ctx.permissions.includes('clients.manage'),
      accounts: rows.map((client: typeof rows[number]) => {
        const meta = (client.metadata ?? {}) as { agreementTier?: string; division?: string; contactTitle?: string }
        const open = projectRows.filter((p: { clientId: string | null; status: string }) => p.clientId === client.id && p.status !== 'completed')
        return {
          id: client.id, name: client.name, company: client.company, email: client.email, phone: client.phone, status: client.status,
          agreementTier: meta.agreementTier ?? null, division: meta.division ?? null, contactTitle: meta.contactTitle ?? null,
          activeProjects: open.length, activeProjectNames: open.slice(0, 3).map((p: { name: string }) => p.name),
          money: money.filter((m: { clientId: string | null }) => m.clientId === client.id)
            .map((m: { currency: string; invoiced: string; paid: string; overdue: number }) => ({ currency: m.currency, invoiced: Number(m.invoiced), paid: Number(m.paid), overdueInvoices: m.overdue })),
        }
      }),
    })
  } catch (error) { return fail(res, error, 'Failed to load client accounts') }
})

/* ------------------------------------------------------------------ projects */

projectRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'projects.manage')
    const name = text(req.body?.name, 160)
    if (!name) throw new HttpError(400, 'A project needs a name')
    const clientId = req.body?.clientId ? optionalUuid(req.body.clientId) : null
    if (req.body?.clientId && !clientId) throw new HttpError(400, 'Invalid client')
    if (clientId) {
      const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), eq(clients.workspaceId, workspaceId))).limit(1)
      if (!client) throw new HttpError(400, 'That client is not part of this company')
    }
    const budget = req.body?.budget === undefined || req.body.budget === '' ? 0 : Number(req.body.budget)
    if (!Number.isFinite(budget) || budget < 0) throw new HttpError(400, 'Budget must be zero or more')
    const startDate = req.body?.startDate ? validDate(req.body.startDate) : null
    const dueDate = req.body?.dueDate ? validDate(req.body.dueDate) : null
    if ((req.body?.startDate && !startDate) || (req.body?.dueDate && !dueDate)) throw new HttpError(400, 'Dates must be valid YYYY-MM-DD')
    if (startDate && dueDate && dueDate < startDate) throw new HttpError(400, 'The due date cannot be before the start date')

    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(projects).where(eq(projects.workspaceId, workspaceId))
    const projectNumber = text(req.body?.projectNumber, 40) || `PRJ-${String(count + 1).padStart(4, '0')}`
    const [project] = await db.insert(projects).values({
      workspaceId, clientId, name, projectNumber, status: 'planning', startDate, dueDate, budget: budget.toFixed(2), ownerUserId: ctx.userId,
    }).returning()
    await grantAccess(workspaceId, project.id, ctx.userId, 'manager')
    await recordAudit(req, { workspaceId, action: 'project.created', entityType: 'project', entityId: project.id, after: { name, projectNumber, clientId } })
    return res.status(201).json({ id: project.id, projectNumber })
  } catch (error) { return fail(res, error, 'Failed to create the project') }
})

projectRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const base = db.select({ project: projects, accessRole: projectAccess.accessRole }).from(projects)
      .leftJoin(projectAccess, and(eq(projectAccess.projectId, projects.id), eq(projectAccess.userId, ctx.userId)))
    const rows = await base.where(eq(projects.workspaceId, workspaceId)).orderBy(desc(projects.createdAt))
    const visible = rows.filter((row: { accessRole: string | null }) => (isClient ? row.accessRole === 'client' : canManage || (row.accessRole !== null && row.accessRole !== 'client')))
    const ids = visible.map((row: { project: { id: string } }) => row.project.id)
    const tasks = ids.length ? await db.select({ projectId: projectTasks.projectId, status: projectTasks.status }).from(projectTasks).where(inArray(projectTasks.projectId, ids)) : []
    const deliverables = ids.length ? await db.select({ projectId: projectDeliverables.projectId, status: projectDeliverables.status }).from(projectDeliverables).where(inArray(projectDeliverables.projectId, ids)) : []
    return res.json({
      projects: visible.map((row: { project: typeof projects.$inferSelect }) => {
        const p = row.project
        const myTasks = tasks.filter((t: { projectId: string }) => t.projectId === p.id)
        const myDeliverables = deliverables.filter((d: { projectId: string }) => d.projectId === p.id)
        const base = { id: p.id, name: p.name, projectNumber: p.projectNumber, status: p.status, dueDate: p.dueDate }
        if (isClient) {
          const shown = myDeliverables.filter((d: { status: string }) => CLIENT_VISIBLE.includes(d.status))
          return { ...base, deliverables: { total: shown.length, accepted: shown.filter((d: { status: string }) => d.status === 'accepted').length, awaitingYou: shown.filter((d: { status: string }) => d.status === 'submitted').length } }
        }
        const done = myTasks.filter((t: { status: string }) => t.status === 'done').length
        const counted = myTasks.filter((t: { status: string }) => t.status !== 'cancelled').length
        return {
          ...base,
          startDate: p.startDate,
          budget: canManage ? p.budget : undefined,
          tasks: { total: myTasks.length, open: myTasks.filter((t: { status: string }) => OPEN_TASK.includes(t.status)).length, done },
          deliverables: { total: myDeliverables.length, accepted: myDeliverables.filter((d: { status: string }) => d.status === 'accepted' || d.status === 'archived').length, open: myDeliverables.filter((d: { status: string }) => OPEN_DELIVERABLE.includes(d.status)).length },
          progressPercent: counted === 0 ? 0 : Math.round((done / counted) * 100),
        }
      }),
    })
  } catch (error) { return fail(res, error, 'Failed to load projects') }
})

projectRoutes.get('/:projectId', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const { project, isManager, isClientUser } = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)

    let deliverableRows = await db.select().from(projectDeliverables).where(eq(projectDeliverables.projectId, project.id)).orderBy(asc(projectDeliverables.createdAt))
    if (isClientUser) {
      deliverableRows = deliverableRows.filter((d: { status: string }) => CLIENT_VISIBLE.includes(d.status))
      // Opening the project while a delivery is waiting counts as having seen it (once per person).
      for (const waiting of deliverableRows.filter((d: { status: string }) => d.status === 'submitted')) {
        await recordDeliveryEvent(workspaceId, waiting.id, 'viewed', ctx.userId, {}, true).catch(() => null)
      }
    }
    const versions = deliverableRows.length
      ? await db.select().from(deliverableVersions).where(inArray(deliverableVersions.deliverableId, deliverableRows.map((d: { id: string }) => d.id))).orderBy(asc(deliverableVersions.version))
      : []
    const messageRows = await db.select().from(projectMessages)
      .where(isClientUser ? and(eq(projectMessages.projectId, project.id), eq(projectMessages.audience, 'client')) : eq(projectMessages.projectId, project.id))
      .orderBy(asc(projectMessages.createdAt)).limit(300)

    if (isClientUser) {
      return res.json({
        view: 'client',
        project: { id: project.id, name: project.name, projectNumber: project.projectNumber, status: project.status, dueDate: project.dueDate },
        deliverables: deliverableRows.map((d: any) => ({
          id: d.id, title: d.title, description: d.description, status: d.status, dueDate: d.dueDate, currentVersion: d.clientVisibleVersion, submittedAt: d.submittedAt, acceptedAt: d.acceptedAt,
          versions: versions.filter((v: any) => v.deliverableId === d.id && v.version === d.clientVisibleVersion).map((v: any) => ({
            version: v.version, fileName: v.fileName, note: v.note, uploadedAt: v.createdAt,
            fileSizeBytes: v.fileSizeBytes, mediaType: v.mediaType, sha256: v.sha256, hasFile: !!v.storageRef,
          })),
        })),
        messages: messageRows.map((m: any) => ({ id: m.id, mine: m.authorUserId === ctx.userId, kind: m.kind, body: m.body, deliverableId: m.deliverableId, at: m.createdAt, from: m.authorUserId === ctx.userId ? 'You' : 'Project team' })),
      })
    }

    const taskRows = await db.select().from(projectTasks).where(eq(projectTasks.projectId, project.id)).orderBy(asc(projectTasks.createdAt))
    const accessRows = await db.select({ userId: projectAccess.userId, accessRole: projectAccess.accessRole }).from(projectAccess).where(eq(projectAccess.projectId, project.id))
    const nameMap = await names(workspaceId, [
      ...accessRows.map((a: any) => a.userId), ...taskRows.flatMap((t: any) => [t.assigneeUserId, t.reviewerUserId]),
      ...deliverableRows.flatMap((d: any) => [d.responsibleUserId, d.reviewerUserId]), ...messageRows.map((m: any) => m.authorUserId),
    ])
    const n = (id: string | null) => (id ? nameMap.get(id) ?? 'Unknown' : null)
    return res.json({
      view: 'staff',
      canManage: isManager,
      project: { ...project, budget: canManage ? project.budget : undefined },
      people: accessRows.map((a: any) => ({ userId: a.userId, name: n(a.userId), accessRole: a.accessRole })),
      tasks: taskRows.map((t: any) => ({ ...t, assigneeName: n(t.assigneeUserId), reviewerName: n(t.reviewerUserId) })),
      deliverables: deliverableRows.map((d: any) => ({
        ...d, responsibleName: n(d.responsibleUserId), reviewerName: n(d.reviewerUserId),
        versions: versions.filter((v: any) => v.deliverableId === d.id).map((v: any) => ({
          version: v.version, fileName: v.fileName, note: v.note, uploadedAt: v.createdAt,
          uploadedByName: n(v.uploadedByUserId), fileSizeBytes: v.fileSizeBytes,
          mediaType: v.mediaType, sha256: v.sha256, hasFile: !!v.storageRef,
        })),
      })),
      messages: messageRows.map((m: any) => ({ id: m.id, audience: m.audience, kind: m.kind, body: m.body, deliverableId: m.deliverableId, at: m.createdAt, authorName: n(m.authorUserId), mine: m.authorUserId === ctx.userId })),
    })
  } catch (error) { return fail(res, error, 'Failed to load the project') }
})

const PROJECT_STATUSES = ['planning', 'active', 'on_hold', 'completed', 'cancelled']

projectRoutes.patch('/:projectId', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const view = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    if (!view.isManager) throw new HttpError(403, 'Permission denied: only a project manager can change the project')
    const { project } = view
    const changes: Record<string, unknown> = { updatedAt: new Date() }
    if (req.body?.name !== undefined) {
      const name = text(req.body.name, 160)
      if (!name) throw new HttpError(400, 'A project needs a name')
      changes.name = name
    }
    if (req.body?.dueDate !== undefined) {
      const due = req.body.dueDate === null || req.body.dueDate === '' ? null : validDate(req.body.dueDate)
      if (req.body.dueDate && !due) throw new HttpError(400, 'Dates must be valid YYYY-MM-DD')
      changes.dueDate = due
    }
    if (req.body?.status !== undefined) {
      const status = String(req.body.status)
      if (!PROJECT_STATUSES.includes(status)) throw new HttpError(400, 'Unknown project status')
      if (project.status === 'completed' || project.status === 'cancelled') throw new HttpError(409, `A ${project.status} project cannot be changed`)
      if (status === 'completed') {
        const [{ openTasks }] = await db.select({ openTasks: sql<number>`count(*)::int` }).from(projectTasks).where(and(eq(projectTasks.projectId, project.id), inArray(projectTasks.status, OPEN_TASK)))
        const [{ openDeliverables }] = await db.select({ openDeliverables: sql<number>`count(*)::int` }).from(projectDeliverables).where(and(eq(projectDeliverables.projectId, project.id), inArray(projectDeliverables.status, OPEN_DELIVERABLE)))
        if (openTasks > 0 || openDeliverables > 0) throw new HttpError(409, `The project still has ${openTasks} open task(s) and ${openDeliverables} deliverable(s) not yet accepted`)
      }
      // Starting work goes through POST /:projectId/activate so the company's start rule (deposit, purchase order, credit) is checked and the decision recorded.
      if (status === 'active' && project.status !== 'active') throw new HttpError(409, 'Use the Start project action: it checks the start rule and records who approved it')
      changes.status = status
    }
    if (Object.keys(changes).length === 1) throw new HttpError(400, 'Nothing to change')
    await db.update(projects).set(changes).where(eq(projects.id, project.id))
    await recordAudit(req, { workspaceId, action: 'project.updated', entityType: 'project', entityId: project.id, before: { status: project.status, name: project.name }, after: changes })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to update the project') }
})

projectRoutes.post('/:projectId/access', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    assertPermission(ctx, 'projects.manage')
    const { project } = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    const userId = text(req.body?.userId, 100)
    const accessRole = req.body?.accessRole
    if (!['manager', 'member', 'client'].includes(accessRole)) throw new HttpError(400, 'accessRole must be manager, member or client')
    const [member] = await db.select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active'))).limit(1)
    if (!member) throw new HttpError(404, 'That person is not in this company')
    if ((accessRole === 'client') !== (member.role === 'client')) throw new HttpError(400, accessRole === 'client' ? 'Only client accounts can be given client access' : 'Client accounts can only be given client access')
    await db.insert(projectAccess).values({ workspaceId, projectId: project.id, userId, accessRole })
      .onConflictDoUpdate({ target: [projectAccess.projectId, projectAccess.userId], set: { accessRole } })
    await recordAudit(req, { workspaceId, action: 'project.access_granted', entityType: 'project', entityId: project.id, after: { userId, accessRole } })
    await notifyUsers(workspaceId, [userId], { audience: 'any', type: 'job', title: accessRole === 'client' ? 'You were given access to a project' : 'You were added to a project', body: project.name, entityType: 'project', entityId: project.id })
    return res.status(201).json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to grant access') }
})

projectRoutes.delete('/:projectId/access/:userId', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    assertPermission(ctx, 'projects.manage')
    const { project } = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    const removed = await db.delete(projectAccess).where(and(eq(projectAccess.projectId, project.id), eq(projectAccess.userId, String(req.params.userId)))).returning({ id: projectAccess.id })
    if (removed.length === 0) throw new HttpError(404, 'Access not found')
    await recordAudit(req, { workspaceId, action: 'project.access_revoked', entityType: 'project', entityId: project.id, after: { userId: String(req.params.userId) } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to revoke access') }
})

/* ------------------------------------------------------------------ tasks */

// Copies a project template's tasks and deliverables into this project, due dates counted from the start date. Project managers only.
projectRoutes.post('/:projectId/apply-template', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const view = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    if (!view.isManager) throw new HttpError(403, 'Permission denied: only a project manager can apply a template')
    assertPermission(ctx, 'services.view')
    const templateId = optionalUuid(req.body?.templateId)
    if (!templateId) throw new HttpError(400, 'Choose a template')
    const startDate = req.body?.startDate ? validDate(req.body.startDate) : (view.project.startDate ?? new Date().toISOString().slice(0, 10))
    if (!startDate) throw new HttpError(400, 'startDate must be a valid YYYY-MM-DD date')
    const result = await applyTemplate({ workspaceId, projectId: view.project.id, templateId, startDate, createdByUserId: ctx.userId, allowRepeat: req.body?.allowRepeat === true })
    await recordAudit(req, { workspaceId, action: 'project.template_applied', entityType: 'project', entityId: view.project.id, after: { template: result.templateName, tasks: result.tasks, deliverables: result.deliverables, startDate } })
    return res.status(201).json(result)
  } catch (error) {
    if (error instanceof CatalogError) return res.status(error.status).json({ error: error.message })
    return fail(res, error, 'Failed to apply the template')
  }
})

projectRoutes.post('/:projectId/tasks', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const view = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    if (!view.isManager) throw new HttpError(403, 'Permission denied: only a project manager can create tasks')
    if (['completed', 'cancelled'].includes(view.project.status)) throw new HttpError(409, `A ${view.project.status} project cannot take new tasks`)
    const title = text(req.body?.title, 200)
    if (!title) throw new HttpError(400, 'A task needs a title')
    const assignee = req.body?.assigneeUserId ? text(req.body.assigneeUserId, 100) : null
    const reviewer = req.body?.reviewerUserId ? text(req.body.reviewerUserId, 100) : null
    if (assignee && reviewer && assignee === reviewer) throw new HttpError(400, 'The reviewer must be a different person from the assignee')
    const valid = await internalMemberIds(workspaceId, [assignee, reviewer].filter((v): v is string => !!v))
    if ((assignee && !valid.has(assignee)) || (reviewer && !valid.has(reviewer))) throw new HttpError(400, 'Assignee and reviewer must be employees of this company')
    const priority = ['low', 'normal', 'high', 'urgent'].includes(req.body?.priority) ? req.body.priority : 'normal'
    const dueDate = req.body?.dueDate ? validDate(req.body.dueDate) : null
    if (req.body?.dueDate && !dueDate) throw new HttpError(400, 'Dates must be valid YYYY-MM-DD')
    const estimate = req.body?.estimatedHours === undefined || req.body.estimatedHours === '' ? null : Number(req.body.estimatedHours)
    if (estimate !== null && (!Number.isFinite(estimate) || estimate < 0)) throw new HttpError(400, 'Estimated hours must be zero or more')

    const [task] = await db.insert(projectTasks).values({
      workspaceId, projectId: view.project.id, title, description: text(req.body?.description, 2000) || null,
      assigneeUserId: assignee, reviewerUserId: reviewer, priority, dueDate, estimatedHours: estimate === null ? null : estimate.toFixed(2), createdByUserId: ctx.userId,
    }).returning()
    for (const person of [assignee, reviewer]) if (person) await grantAccess(workspaceId, view.project.id, person, 'member')
    if (assignee) await notifyUsers(workspaceId, [assignee], { type: 'job', title: 'New task assigned to you', body: `${view.project.name}: ${title}`, entityType: 'project', entityId: view.project.id })
    await recordAudit(req, { workspaceId, action: 'task.created', entityType: 'task', entityId: task.id, after: { projectId: view.project.id, title, assignee, reviewer } })
    return res.status(201).json({ id: task.id })
  } catch (error) { return fail(res, error, 'Failed to create the task') }
})

const TASK_FLOW: Record<string, { from: string[]; to: string; who: 'assignee' | 'reviewer' | 'manager'; note?: boolean }> = {
  start: { from: ['todo', 'changes_requested'], to: 'in_progress', who: 'assignee' },
  submit: { from: ['in_progress'], to: 'in_review', who: 'assignee' },
  approve: { from: ['in_review'], to: 'done', who: 'reviewer' },
  return: { from: ['in_review'], to: 'changes_requested', who: 'reviewer', note: true },
  cancel: { from: ['todo', 'in_progress', 'in_review', 'changes_requested'], to: 'cancelled', who: 'manager' },
}

projectRoutes.post('/tasks/:taskId/transition', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    if (isClient) throw new HttpError(404, 'Task not found')
    const [task] = await db.select().from(projectTasks).where(and(eq(projectTasks.id, idParam(req.params.taskId, 'Task not found')), eq(projectTasks.workspaceId, workspaceId))).limit(1)
    if (!task) throw new HttpError(404, 'Task not found')
    const view = await loadProject(workspaceId, task.projectId, ctx, isClient, canManage)
    const action = String(req.body?.action ?? '')
    const rule = TASK_FLOW[action]
    if (!rule) throw new HttpError(400, `action must be one of ${Object.keys(TASK_FLOW).join(', ')}`)
    const note = text(req.body?.note, 1000)
    if (rule.note && !note) throw new HttpError(400, 'Say what needs to change')
    const allowed = rule.who === 'assignee' ? task.assigneeUserId === ctx.userId : rule.who === 'reviewer' ? task.reviewerUserId === ctx.userId && task.assigneeUserId !== ctx.userId : view.isManager
    if (!allowed) throw new HttpError(403, `Permission denied: only the ${rule.who} can ${action} this task`)
    if (action === 'submit' && !task.reviewerUserId) throw new HttpError(409, 'Assign a reviewer before submitting this task for review')

    const [updated] = await db.update(projectTasks)
      .set({ status: rule.to, completedAt: rule.to === 'done' ? new Date() : null, updatedAt: new Date() })
      .where(and(eq(projectTasks.id, task.id), inArray(projectTasks.status, rule.from)))
      .returning({ id: projectTasks.id })
    if (!updated) throw new HttpError(409, `A task that is ${task.status.replace('_', ' ')} cannot be ${action === 'start' ? 'started' : action === 'submit' ? 'submitted' : action === 'approve' ? 'approved' : action === 'return' ? 'returned' : 'cancelled'}`)

    const notify = action === 'submit' ? [task.reviewerUserId] : action === 'approve' || action === 'return' ? [task.assigneeUserId] : action === 'cancel' ? [task.assigneeUserId] : []
    await notifyUsers(workspaceId, notify.filter((id): id is string => !!id && id !== ctx.userId), {
      type: 'approval', title: action === 'submit' ? 'A task is waiting for your review' : action === 'approve' ? 'Your task was approved' : action === 'return' ? 'Your task needs changes' : 'A task was cancelled',
      body: `${view.project.name}: ${task.title}${note ? ` — ${note}` : ''}`, entityType: 'project', entityId: view.project.id,
    })
    if (note) await db.insert(projectMessages).values({ workspaceId, projectId: view.project.id, authorUserId: ctx.userId, audience: 'internal', kind: 'system', body: `Task "${task.title}" ${action}: ${note}` })
    await recordAudit(req, { workspaceId, action: `task.${action}`, entityType: 'task', entityId: task.id, before: { status: task.status }, after: { status: rule.to, note: note || undefined } })
    return res.json({ ok: true, status: rule.to })
  } catch (error) { return fail(res, error, 'Failed to update the task') }
})

/* ------------------------------------------------------------------ deliverables */

projectRoutes.post('/:projectId/deliverables', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const view = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    if (!view.isManager) throw new HttpError(403, 'Permission denied: only a project manager can create deliverables')
    if (['completed', 'cancelled'].includes(view.project.status)) throw new HttpError(409, `A ${view.project.status} project cannot take new deliverables`)
    const title = text(req.body?.title, 200)
    if (!title) throw new HttpError(400, 'A deliverable needs a title')
    const responsible = req.body?.responsibleUserId ? text(req.body.responsibleUserId, 100) : null
    const reviewer = req.body?.reviewerUserId ? text(req.body.reviewerUserId, 100) : null
    if (responsible && reviewer && responsible === reviewer) throw new HttpError(400, 'The reviewer must be a different person from the person responsible')
    const valid = await internalMemberIds(workspaceId, [responsible, reviewer].filter((v): v is string => !!v))
    if ((responsible && !valid.has(responsible)) || (reviewer && !valid.has(reviewer))) throw new HttpError(400, 'Responsible person and reviewer must be employees of this company')
    const taskId = req.body?.taskId ? optionalUuid(req.body.taskId) : null
    if (req.body?.taskId) {
      const [task] = taskId ? await db.select({ id: projectTasks.id }).from(projectTasks).where(and(eq(projectTasks.id, taskId), eq(projectTasks.projectId, view.project.id))).limit(1) : []
      if (!task) throw new HttpError(400, 'That task is not part of this project')
    }
    const dueDate = req.body?.dueDate ? validDate(req.body.dueDate) : null
    if (req.body?.dueDate && !dueDate) throw new HttpError(400, 'Dates must be valid YYYY-MM-DD')
    const [deliverable] = await db.insert(projectDeliverables).values({
      workspaceId, projectId: view.project.id, taskId, title, description: text(req.body?.description, 2000) || null,
      responsibleUserId: responsible, reviewerUserId: reviewer, dueDate, createdByUserId: ctx.userId,
    }).returning()
    for (const person of [responsible, reviewer]) if (person) await grantAccess(workspaceId, view.project.id, person, 'member')
    await recordAudit(req, { workspaceId, action: 'deliverable.created', entityType: 'deliverable', entityId: deliverable.id, after: { projectId: view.project.id, title, responsible, reviewer } })
    return res.status(201).json({ id: deliverable.id })
  } catch (error) { return fail(res, error, 'Failed to create the deliverable') }
})

export async function loadDeliverable(req: Request) {
  const { workspaceId, ctx, isClient, canManage } = await context(req)
  const [deliverable] = await db.select().from(projectDeliverables)
    .where(and(eq(projectDeliverables.id, idParam(req.params.deliverableId, 'Deliverable not found')), eq(projectDeliverables.workspaceId, workspaceId))).limit(1)
  if (!deliverable) throw new HttpError(404, 'Deliverable not found')
  const view = await loadProject(workspaceId, deliverable.projectId, ctx, isClient, canManage)
  // A client can only ever see what has been handed over.
  if (view.isClientUser && !CLIENT_VISIBLE.includes(deliverable.status)) throw new HttpError(404, 'Deliverable not found')
  return { workspaceId, ctx, deliverable, view }
}

projectRoutes.post('/deliverables/:deliverableId/versions', async (req, res) => {
  let stored: Awaited<ReturnType<typeof storeFile>> | null = null
  let committed = false
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    if (!(deliverable.responsibleUserId === ctx.userId || view.isManager)) throw new HttpError(403, 'Permission denied: only the responsible person or a project manager can upload')
    if (!req.is('application/octet-stream')) throw new HttpError(415, 'Upload the file as application/octet-stream')
    let fileName: string
    let note: string
    try {
      fileName = safeFileName(decodeURIComponent(String(req.header('x-file-name') ?? '')), await companyAllowedExtensions(workspaceId))
      note = decodeURIComponent(String(req.header('x-file-note') ?? ''))
    } catch (error) {
      if (error instanceof InvalidFileError || error instanceof URIError) throw new HttpError(400, error.message)
      throw error
    }
    if (note.length > 1000) throw new HttpError(400, 'The version note is too long')
    const limit = maxFileBytes()
    const contentLength = req.header('content-length')
    if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > limit)) throw new HttpError(413, 'File exceeds the configured upload limit')

    stored = await storeFile(workspaceId, req, limit)
    const result = await db.transaction(async (tx: any) => {
      await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update')
      const [locked] = await tx.select().from(projectDeliverables).where(eq(projectDeliverables.id, deliverable.id)).limit(1).for('update')
      if (!['draft', 'revision_requested'].includes(locked.status)) throw new HttpError(409, `A deliverable that is ${locked.status.replace(/_/g, ' ')} cannot take a new version`)
      const [usage] = await tx.select({ bytes: sql<string>`COALESCE(SUM(${deliverableVersions.fileSizeBytes}), 0)::text` })
        .from(deliverableVersions).where(and(eq(deliverableVersions.workspaceId, workspaceId), sql`${deliverableVersions.storageRef} IS NOT NULL`))
      if (Number(usage?.bytes ?? 0) + stored!.sizeBytes > await storageQuotaFor(workspaceId)) throw new HttpError(413, 'Workspace storage quota would be exceeded')
      const [duplicate] = await tx.select({ version: deliverableVersions.version }).from(deliverableVersions)
        .where(and(eq(deliverableVersions.deliverableId, locked.id), eq(deliverableVersions.sha256, stored!.sha256))).limit(1)
      if (duplicate) throw new HttpError(409, `This file already exists as version ${duplicate.version}`)
      const version = locked.currentVersion + 1
      await tx.insert(deliverableVersions).values({
        workspaceId, deliverableId: locked.id, version, fileName, fileSizeBytes: stored!.sizeBytes,
        storageRef: stored!.storageRef, sha256: stored!.sha256, mediaType: mediaTypeForFileName(fileName),
        note: note || null, uploadedByUserId: ctx.userId,
      })
      await tx.update(projectDeliverables).set({ currentVersion: version, status: 'draft', updatedAt: new Date() }).where(eq(projectDeliverables.id, locked.id))
      return version
    })
    committed = true
    await recordAudit(req, { workspaceId, action: 'deliverable.version_uploaded', entityType: 'deliverable', entityId: deliverable.id, after: { version: result, fileName, sizeBytes: stored.sizeBytes, sha256: stored.sha256 } })
    return res.status(201).json({ version: result, fileSizeBytes: stored.sizeBytes, sha256: stored.sha256 })
  } catch (error) {
    if (stored && !committed) {
      try { await removeStoredFile(stored.storageRef) }
      catch (cleanupError) { console.error('[projects] failed to remove an uncommitted uploaded file:', cleanupError instanceof Error ? cleanupError.message : cleanupError) }
    }
    if (error instanceof FileTooLargeError) return res.status(413).json({ error: error.message })
    if (error instanceof InvalidFileError) return res.status(400).json({ error: error.message })
    return fail(res, error, 'Failed to upload the version')
  }
})

projectRoutes.get('/deliverables/:deliverableId/versions/:version/download', async (req, res) => {
  try {
    const { workspaceId, deliverable, view } = await loadDeliverable(req)
    const versionNumber = Number(req.params.version)
    if (!Number.isSafeInteger(versionNumber) || versionNumber < 1) throw new HttpError(404, 'File not found')
    if (view.isClientUser && versionNumber !== deliverable.clientVisibleVersion) throw new HttpError(404, 'File not found')
    const [version] = await db.select().from(deliverableVersions)
      .where(and(
        eq(deliverableVersions.workspaceId, workspaceId),
        eq(deliverableVersions.deliverableId, deliverable.id),
        eq(deliverableVersions.version, versionNumber),
      )).limit(1)
    if (!version?.storageRef) throw new HttpError(404, 'File not found')
    const file = await openStoredFile(version.storageRef)
    const downloadName = encodeURIComponent(version.fileName).replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    if (view.isClientUser) await recordDeliveryEvent(workspaceId, deliverable.id, 'downloaded', (await context(req)).ctx.userId, { version: versionNumber })
    await recordAudit(req, {
      workspaceId, action: 'deliverable.file_downloaded', entityType: 'deliverable',
      entityId: deliverable.id, after: { version: versionNumber, client: view.isClientUser },
    })
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Length': String(version.fileSizeBytes),
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${downloadName}`,
      'Content-Type': version.mediaType || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    })
    await pipeline(file, res)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return res.status(404).json({ error: 'File not found' })
    if (res.headersSent) {
      console.error('[projects] failed while streaming a deliverable download:', error instanceof Error ? error.message : error)
      return res.destroy(error instanceof Error ? error : undefined)
    }
    return fail(res, error, 'Failed to download the file')
  }
})

projectRoutes.get('/storage/usage', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient } = await context(req)
    if (isClient) throw new HttpError(404, 'Not found')
    assertPermission(ctx, 'projects.manage')
    const [usage] = await db.select({ bytes: sql<string>`COALESCE(SUM(${deliverableVersions.fileSizeBytes}), 0)::text` })
      .from(deliverableVersions).where(and(eq(deliverableVersions.workspaceId, workspaceId), sql`${deliverableVersions.storageRef} IS NOT NULL`))
    const usedBytes = Number(usage?.bytes ?? 0)
    const quotaBytes = await storageQuotaFor(workspaceId)
    return res.json({
      provider: storageProviderName(), usedBytes, quotaBytes, maxFileBytes: maxFileBytes(),
      percentUsed: Math.min(100, Math.round((usedBytes / quotaBytes) * 100)),
    })
  } catch (error) { return fail(res, error, 'Failed to load storage usage') }
})

const DELIVERABLE_FLOW: Record<string, { from: string[]; to: string; who: 'responsible' | 'reviewer' | 'manager' | 'client'; note?: boolean }> = {
  submit_review: { from: ['draft'], to: 'internal_review', who: 'responsible' },
  approve: { from: ['internal_review'], to: 'approved_for_submission', who: 'reviewer' },
  return: { from: ['internal_review'], to: 'draft', who: 'reviewer', note: true },
  submit_client: { from: ['approved_for_submission'], to: 'submitted', who: 'manager' },
  accept: { from: ['submitted'], to: 'accepted', who: 'client' },
  request_revision: { from: ['submitted'], to: 'revision_requested', who: 'client', note: true },
  archive: { from: ['accepted'], to: 'archived', who: 'manager' },
}

projectRoutes.post('/deliverables/:deliverableId/transition', async (req, res) => {
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    const action = String(req.body?.action ?? '')
    const rule = DELIVERABLE_FLOW[action]
    if (!rule) throw new HttpError(400, `action must be one of ${Object.keys(DELIVERABLE_FLOW).join(', ')}`)
    const note = text(req.body?.note, 1000)
    if (rule.note && !note) throw new HttpError(400, action === 'return' ? 'Say what needs to change' : 'Say what you would like revised')

    const allowed =
      rule.who === 'client' ? view.isClientUser
      : view.isClientUser ? false
      : rule.who === 'responsible' ? (deliverable.responsibleUserId === ctx.userId || view.isManager)
      : rule.who === 'reviewer' ? (deliverable.reviewerUserId === ctx.userId && deliverable.responsibleUserId !== ctx.userId)
      : view.isManager
    if (!allowed) {
      if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
      throw new HttpError(403, `Permission denied: you cannot ${action.replace(/_/g, ' ')} this deliverable`)
    }
    // Quality gates: earlier defects must be dealt with before another review, and approval needs them verified (and a passed checklist if the company requires one).
    if (action === 'submit_review') await assertReadyForReview(deliverable)
    if (action === 'approve') await assertReadyToApprove(deliverable, await qualitySettings(workspaceId))
    const defectsInput = action === 'return' ? parseDefects(req.body?.defects) : []
    if (action === 'submit_review') {
      if (deliverable.currentVersion < 1) throw new HttpError(409, 'Upload a version before sending it for review')
      if (!deliverable.reviewerUserId) throw new HttpError(409, 'Assign a reviewer before sending it for review')
      const [currentVersion] = await db.select({ storageRef: deliverableVersions.storageRef }).from(deliverableVersions)
        .where(and(eq(deliverableVersions.deliverableId, deliverable.id), eq(deliverableVersions.version, deliverable.currentVersion))).limit(1)
      if (!currentVersion?.storageRef) throw new HttpError(409, 'The latest version does not have a stored file')
    }

    const patch: Record<string, unknown> = { status: rule.to, updatedAt: new Date() }
    if (action === 'submit_client') patch.submittedAt = new Date()
    if (action === 'approve') { patch.approvedAt = new Date(); patch.approvedByUserId = ctx.userId }
    if (action === 'return') { patch.approvedAt = null; patch.approvedByUserId = null }
    if (action === 'submit_client') patch.clientVisibleVersion = deliverable.currentVersion
    if (action === 'accept') {
      patch.acceptedAt = new Date()
      patch.acceptedByUserId = ctx.userId
      patch.acceptedVersion = deliverable.clientVisibleVersion
    }
    const [updated] = await db.update(projectDeliverables).set(patch)
      .where(and(eq(projectDeliverables.id, deliverable.id), inArray(projectDeliverables.status, rule.from))).returning({ id: projectDeliverables.id })
    if (!updated) throw new HttpError(409, `A deliverable that is ${deliverable.status.replace(/_/g, ' ')} cannot be moved that way`)

    if (defectsInput.length) await recordDefects(workspaceId, deliverable, ctx.userId, defectsInput)
    const managers = await accessUserIds(view.project.id, ['manager'])
    const clientUsers = await accessUserIds(view.project.id, ['client'])
    // The delivery record keeps each fact apart: published, emailed, viewed, downloaded, accepted. Acceptance is the client's act alone.
    if (action === 'submit_client') await recordDelivery({ workspaceId, projectId: view.project.id, projectName: view.project.name, projectNumber: view.project.projectNumber, deliverable: { ...deliverable, currentVersion: deliverable.currentVersion }, publishedByUserId: ctx.userId, clientUserIds: clientUsers })
    if (action === 'accept') await recordDeliveryEvent(workspaceId, deliverable.id, 'accepted', ctx.userId, { version: deliverable.clientVisibleVersion })
    if (action === 'request_revision') await recordDeliveryEvent(workspaceId, deliverable.id, 'revision_requested', ctx.userId, { note })
    let recipients: string[] = []
    let title = ''
    if (action === 'submit_review') { recipients = [deliverable.reviewerUserId ?? '']; title = 'A deliverable is waiting for your review' }
    else if (action === 'approve') { recipients = [deliverable.responsibleUserId ?? '', ...managers]; title = 'A deliverable was approved internally' }
    else if (action === 'return') { recipients = [deliverable.responsibleUserId ?? '']; title = 'A deliverable needs changes' }
    else if (action === 'submit_client') { recipients = clientUsers; title = 'A deliverable is ready for your review' }
    else if (action === 'accept') { recipients = [deliverable.responsibleUserId ?? '', ...managers]; title = 'The client accepted a deliverable' }
    else if (action === 'request_revision') { recipients = [deliverable.responsibleUserId ?? '', ...managers]; title = 'The client asked for a revision' }
    await notifyUsers(workspaceId, recipients.filter((id) => id && id !== ctx.userId), { audience: action === 'submit_client' ? 'client' : 'staff', type: 'approval', title, body: `${view.project.name}: ${deliverable.title}${note ? ` — ${note}` : ''}`, entityType: 'project', entityId: view.project.id })

    if (action === 'request_revision') {
      await db.insert(projectMessages).values({ workspaceId, projectId: view.project.id, deliverableId: deliverable.id, authorUserId: ctx.userId, audience: 'client', kind: 'change_request', body: note })
    }
    if (action === 'accept') {
      await db.insert(projectMessages).values({ workspaceId, projectId: view.project.id, deliverableId: deliverable.id, authorUserId: ctx.userId, audience: 'client', kind: 'system', body: `Accepted version ${deliverable.currentVersion} of "${deliverable.title}".` })
    }
    await recordAudit(req, { workspaceId, action: `deliverable.${action}`, entityType: 'deliverable', entityId: deliverable.id, before: { status: deliverable.status }, after: { status: rule.to, version: deliverable.currentVersion, note: note || undefined } })
    return res.json({ ok: true, status: rule.to })
  } catch (error) { return fail(res, error, 'Failed to update the deliverable') }
})

/* ------------------------------------------------------------------ project conversation */

async function loadPolicy(workspaceId: string) {
  const [row] = await db.select().from(messagePolicies).where(eq(messagePolicies.workspaceId, workspaceId)).limit(1)
  return { rules: { ...DEFAULT_RULES, ...((row?.rules ?? {}) as Partial<RuleToggles>) } as RuleToggles, mode: (row?.mode === 'block' ? 'block' : 'flag') as 'flag' | 'block', extra: ((row?.alertRecipientUserIds ?? []) as string[]) }
}

projectRoutes.post('/:projectId/messages', async (req, res) => {
  try {
    const { workspaceId, ctx, isClient, canManage } = await context(req)
    const view = await loadProject(workspaceId, idParam(req.params.projectId, 'Project not found'), ctx, isClient, canManage)
    const body = text(req.body?.body, 4000)
    if (!body) throw new HttpError(400, 'Write a message first')
    const audience = view.isClientUser ? 'client' : req.body?.audience === 'client' ? 'client' : 'internal'
    const kind = ['message', 'change_request', 'addendum'].includes(req.body?.kind) ? req.body.kind : 'message'
    if (kind !== 'message' && !view.isClientUser && audience === 'internal') throw new HttpError(400, 'Change requests and addenda come from the client')
    let deliverableId: string | null = null
    if (req.body?.deliverableId) {
      deliverableId = optionalUuid(req.body.deliverableId)
      const [d] = deliverableId ? await db.select({ id: projectDeliverables.id, status: projectDeliverables.status }).from(projectDeliverables).where(and(eq(projectDeliverables.id, deliverableId), eq(projectDeliverables.projectId, view.project.id))).limit(1) : []
      if (!d || (view.isClientUser && !CLIENT_VISIBLE.includes(d.status))) throw new HttpError(400, 'That deliverable is not part of this project')
    }

    // Everything staff say to the client is checked against the company's message policy.
    let flagged: ReturnType<typeof scanWithRules> = []
    let policy: Awaited<ReturnType<typeof loadPolicy>> | null = null
    if (!view.isClientUser && audience === 'client') {
      policy = await loadPolicy(workspaceId)
      const authorName = (await names(workspaceId, [ctx.userId])).get(ctx.userId) ?? ''
      flagged = scanWithRules(body, authorName, 'client', policy.rules)
      if (flagged.length > 0 && policy.mode === 'block') {
        await raiseProjectAlert(workspaceId, view.project.id, null, ctx.userId, flagged, body, true, view.project.name, policy.extra)
        throw new HttpError(422, `Not sent. Company policy does not allow sharing ${ruleLabels(flagged).toLowerCase()} in client messages. The owner has been notified.`)
      }
    }

    const [message] = await db.insert(projectMessages).values({ workspaceId, projectId: view.project.id, deliverableId, authorUserId: ctx.userId, audience, kind, body }).returning()
    if (flagged.length > 0 && policy) await raiseProjectAlert(workspaceId, view.project.id, message.id, ctx.userId, flagged, body, false, view.project.name, policy.extra)

    if (view.isClientUser) {
      const team = await accessUserIds(view.project.id, ['manager'])
      const assignees = deliverableId ? (await db.select({ r: projectDeliverables.responsibleUserId }).from(projectDeliverables).where(eq(projectDeliverables.id, deliverableId))).map((r: { r: string | null }) => r.r ?? '') : []
      await notifyUsers(workspaceId, [...team, ...assignees].filter(Boolean), { type: 'message', title: kind === 'change_request' ? 'The client requested a change' : kind === 'addendum' ? 'The client sent an addendum' : 'New client message', body: `${view.project.name}: ${body.slice(0, 120)}`, entityType: 'project', entityId: view.project.id })
    } else if (audience === 'client') {
      await notifyUsers(workspaceId, await accessUserIds(view.project.id, ['client']), { audience: 'client', type: 'message', title: 'New message from the project team', body: `${view.project.name}: ${body.slice(0, 120)}`, entityType: 'project', entityId: view.project.id })
    }
    return res.status(201).json({ id: message.id, flagged: flagged.length > 0 })
  } catch (error) { return fail(res, error, 'Failed to send the message') }
})

async function raiseProjectAlert(workspaceId: string, projectId: string, messageId: string | null, authorUserId: string, ruleIds: ReturnType<typeof scanWithRules>, excerpt: string, blocked: boolean, projectName: string, extraRecipients: string[]) {
  const [alert] = await db.insert(securityAlerts).values({
    workspaceId, source: 'project', projectId, messageId, authorUserId, ruleIds, severity: severityOf(ruleIds), excerpt: excerpt.slice(0, 300), blocked,
  }).returning()
  const owners = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), eq(memberships.role, 'owner')))
  const recipients = Array.from(new Set([...owners.map((o: { userId: string }) => o.userId), ...extraRecipients])).filter((id) => id !== authorUserId)
  const author = (await names(workspaceId, [authorUserId])).get(authorUserId) ?? 'A colleague'
  await notifyUsers(workspaceId, recipients, { type: 'security', title: `${blocked ? 'Blocked' : 'Flagged'} client message: ${ruleLabels(ruleIds)}`, body: `${author} on ${projectName}`, entityType: 'security_alert', entityId: alert.id })
}
