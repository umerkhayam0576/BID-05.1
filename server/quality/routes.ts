import { Router } from 'express'
import type { Request, Response } from 'express'
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import {
  deliverableDefects, deliverableReviews, deliverableVersions, deliveries, jobs, projectDeliverables, projects, qaTemplates,
} from '../db/app-schema'
import { accessUserIds, context, fail, HttpError, loadDeliverable, names } from '../projects/routes'
import { deliveryEventsFor, parseDefects, QualityError, recordDefects } from './gates'

/**
 * Review standards (checklist templates), per-deliverable review checklists, defects and the delivery timeline.
 * Mounted at /api/projects, before the main project router.
 *
 * Separation of duties: only the assigned reviewer, who must not be the person responsible for the work, runs the checklist and
 * verifies fixes. A client never sees checklists, defects or internal review history.
 */
export const qualityRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESULTS = ['pending', 'pass', 'fail', 'na'] as const

interface ChecklistItem { id: string; text: string; required: boolean; result?: typeof RESULTS[number]; note?: string }

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function parseItems(value: unknown): Array<{ id: string; text: string; required: boolean }> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 60) throw new HttpError(400, 'A checklist needs between 1 and 60 items')
  return value.map((raw) => {
    const item = raw as { id?: unknown; text?: unknown; required?: unknown }
    const label = text(item?.text, 300)
    if (!label) throw new HttpError(400, 'Every checklist item needs text')
    return { id: typeof item.id === 'string' && item.id ? item.id.slice(0, 60) : randomUUID(), text: label, required: item.required !== false }
  })
}

function guard(res: Response, error: unknown, fallback: string) {
  if (error instanceof QualityError) return res.status(error.status).json({ error: error.message })
  return fail(res, error, fallback)
}

async function staffContext(req: Request) {
  const base = await context(req)
  if (base.isClient) throw new HttpError(403, 'Permission denied: staff only')
  return base
}

/** The reviewer assigned to this deliverable, who is not also the person who did the work. */
function assertIndependentReviewer(deliverable: typeof projectDeliverables.$inferSelect, userId: string) {
  if (deliverable.reviewerUserId !== userId || deliverable.responsibleUserId === userId) throw new HttpError(403, 'Permission denied: only the assigned reviewer can do this')
}

/* ------------------------------------------------------------------ templates */

qualityRoutes.get('/qa-templates', async (req, res) => {
  try {
    const { workspaceId } = await staffContext(req)
    const rows = await db.select().from(qaTemplates).where(eq(qaTemplates.workspaceId, workspaceId)).orderBy(asc(qaTemplates.name))
    return res.json({ templates: rows })
  } catch (error) { return guard(res, error, 'Could not load review standards') }
})

qualityRoutes.post('/qa-templates', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    assertPermission(ctx, 'projects.override')
    const name = text(req.body?.name, 120)
    if (!name) throw new HttpError(400, 'A review standard needs a name')
    const items = parseItems(req.body?.items)
    const [row] = await db.insert(qaTemplates).values({ workspaceId, name, description: text(req.body?.description, 500) || null, items, createdByUserId: ctx.userId }).returning()
    await recordAudit(req, { workspaceId, action: 'qa.template_created', entityType: 'qa_template', entityId: row.id, after: { name, items: items.length } })
    return res.status(201).json({ template: row })
  } catch (error) { return guard(res, error, 'Could not create the review standard') }
})

qualityRoutes.patch('/qa-templates/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await staffContext(req)
    assertPermission(ctx, 'projects.override')
    const id = UUID.test(String(req.params.id)) ? String(req.params.id) : ''
    const [before] = await db.select().from(qaTemplates).where(and(eq(qaTemplates.id, id), eq(qaTemplates.workspaceId, workspaceId))).limit(1)
    if (!before) throw new HttpError(404, 'Review standard not found')
    const changes: Record<string, unknown> = { updatedAt: new Date() }
    if (req.body?.name !== undefined) { const name = text(req.body.name, 120); if (!name) throw new HttpError(400, 'A review standard needs a name'); changes.name = name }
    if (req.body?.description !== undefined) changes.description = text(req.body.description, 500) || null
    // Editing a standard never changes a review already in progress: reviews keep their own copy of the items.
    if (req.body?.items !== undefined) changes.items = parseItems(req.body.items)
    if (typeof req.body?.active === 'boolean') changes.active = req.body.active
    if (Object.keys(changes).length === 1) throw new HttpError(400, 'Nothing to change')
    const [row] = await db.update(qaTemplates).set(changes).where(eq(qaTemplates.id, id)).returning()
    await recordAudit(req, { workspaceId, action: 'qa.template_updated', entityType: 'qa_template', entityId: id, before: { name: before.name, active: before.active }, after: { name: row.name, active: row.active } })
    return res.json({ template: row })
  } catch (error) { return guard(res, error, 'Could not update the review standard') }
})

/* ------------------------------------------------------------------ review checklist */

async function latestReview(deliverableId: string, version?: number) {
  const conditions = [eq(deliverableReviews.deliverableId, deliverableId)]
  if (version !== undefined) conditions.push(eq(deliverableReviews.version, version))
  const [row] = await db.select().from(deliverableReviews).where(and(...conditions)).orderBy(desc(deliverableReviews.version)).limit(1)
  return row ?? null
}

qualityRoutes.get('/deliverables/:deliverableId/review', async (req, res) => {
  try {
    const { deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    const reviews = await db.select().from(deliverableReviews).where(eq(deliverableReviews.deliverableId, deliverable.id)).orderBy(desc(deliverableReviews.version))
    return res.json({ currentVersion: deliverable.currentVersion, reviews })
  } catch (error) { return guard(res, error, 'Could not load the review') }
})

qualityRoutes.post('/deliverables/:deliverableId/review/start', async (req, res) => {
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    assertIndependentReviewer(deliverable, ctx.userId)
    if (deliverable.status !== 'internal_review') throw new HttpError(409, 'Only a deliverable that is in internal review can be reviewed')
    let templateId: string | null = null
    let templateName: string | null = null
    let items: Array<{ id: string; text: string; required: boolean }>
    if (req.body?.templateId) {
      const id = String(req.body.templateId)
      const [template] = UUID.test(id) ? await db.select().from(qaTemplates).where(and(eq(qaTemplates.id, id), eq(qaTemplates.workspaceId, workspaceId), eq(qaTemplates.active, true))).limit(1) : []
      if (!template) throw new HttpError(404, 'Review standard not found')
      templateId = template.id; templateName = template.name; items = (template.items as ChecklistItem[]).map(({ id: itemId, text: label, required }) => ({ id: itemId, text: label, required }))
    } else {
      items = parseItems(req.body?.items)
    }
    const snapshot: ChecklistItem[] = items.map((item) => ({ ...item, result: 'pending', note: '' }))
    const inserted = await db.insert(deliverableReviews).values({
      workspaceId, deliverableId: deliverable.id, version: deliverable.currentVersion, templateId, templateName, items: snapshot, reviewerUserId: ctx.userId,
    }).onConflictDoNothing().returning()
    if (!inserted.length) throw new HttpError(409, 'A review already exists for this version')
    await recordAudit(req, { workspaceId, action: 'qa.review_started', entityType: 'deliverable', entityId: deliverable.id, after: { version: deliverable.currentVersion, template: templateName, items: snapshot.length } })
    return res.status(201).json({ review: inserted[0] })
  } catch (error) { return guard(res, error, 'Could not start the review') }
})

qualityRoutes.patch('/deliverables/:deliverableId/review/items/:itemId', async (req, res) => {
  try {
    const { ctx, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    assertIndependentReviewer(deliverable, ctx.userId)
    const result = RESULTS.find((r) => r === req.body?.result)
    if (!result || result === 'pending') throw new HttpError(400, 'result must be pass, fail or na')
    const note = text(req.body?.note, 500)
    if (result === 'fail' && !note) throw new HttpError(400, 'Say what is wrong with a failed item')
    const updated = await db.transaction(async (tx: any) => {
      const [review] = await tx.select().from(deliverableReviews).where(and(eq(deliverableReviews.deliverableId, deliverable.id), eq(deliverableReviews.version, deliverable.currentVersion))).for('update').limit(1)
      if (!review) throw new HttpError(404, 'Start the review first')
      if (review.status !== 'in_progress') throw new HttpError(409, 'This review is already complete')
      const items = review.items as ChecklistItem[]
      const index = items.findIndex((i) => i.id === req.params.itemId)
      if (index < 0) throw new HttpError(404, 'Checklist item not found')
      if (result === 'na' && items[index].required) throw new HttpError(400, 'A required item cannot be marked not applicable')
      items[index] = { ...items[index], result, note }
      const [row] = await tx.update(deliverableReviews).set({ items }).where(eq(deliverableReviews.id, review.id)).returning()
      return row
    })
    return res.json({ review: updated })
  } catch (error) { return guard(res, error, 'Could not record the result') }
})

// Completing the checklist either passes it or fails it. Failed items become defects so they cannot be forgotten.
qualityRoutes.post('/deliverables/:deliverableId/review/complete', async (req, res) => {
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    assertIndependentReviewer(deliverable, ctx.userId)
    const outcome = await db.transaction(async (tx: any) => {
      const [review] = await tx.select().from(deliverableReviews).where(and(eq(deliverableReviews.deliverableId, deliverable.id), eq(deliverableReviews.version, deliverable.currentVersion))).for('update').limit(1)
      if (!review) throw new HttpError(404, 'Start the review first')
      if (review.status !== 'in_progress') throw new HttpError(409, 'This review is already complete')
      const items = review.items as ChecklistItem[]
      const unfinished = items.filter((i) => i.required && (i.result ?? 'pending') === 'pending')
      if (unfinished.length) throw new HttpError(409, `${unfinished.length} required item${unfinished.length === 1 ? ' is' : 's are'} not checked yet`)
      const failed = items.filter((i) => i.result === 'fail')
      const status = failed.length ? 'failed' : 'passed'
      const [row] = await tx.update(deliverableReviews).set({ status, completedAt: new Date() }).where(eq(deliverableReviews.id, review.id)).returning()
      if (failed.length) {
        await tx.insert(deliverableDefects).values(failed.map((item) => ({
          workspaceId, deliverableId: deliverable.id, reviewId: review.id, reviewItemId: item.id, foundInVersion: deliverable.currentVersion,
          description: `${item.text}${item.note ? ` — ${item.note}` : ''}`.slice(0, 1000), severity: item.required ? 'major' : 'minor', foundByUserId: ctx.userId,
        }))).onConflictDoNothing()
      }
      return { review: row, failedCount: failed.length }
    })
    await recordAudit(req, { workspaceId, action: `qa.review_${outcome.review.status}`, entityType: 'deliverable', entityId: deliverable.id, after: { version: deliverable.currentVersion, failed: outcome.failedCount } })
    return res.json(outcome)
  } catch (error) { return guard(res, error, 'Could not complete the review') }
})

/* ------------------------------------------------------------------ defects */

qualityRoutes.get('/deliverables/:deliverableId/defects', async (req, res) => {
  try {
    const { workspaceId, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    const rows = await db.select().from(deliverableDefects).where(and(eq(deliverableDefects.workspaceId, workspaceId), eq(deliverableDefects.deliverableId, deliverable.id))).orderBy(asc(deliverableDefects.createdAt))
    const people = await names(workspaceId, rows.flatMap((d: typeof deliverableDefects.$inferSelect) => [d.foundByUserId, d.fixedByUserId ?? '', d.verifiedByUserId ?? '', d.waivedByUserId ?? '']))
    return res.json({ defects: rows.map((d: typeof deliverableDefects.$inferSelect) => ({ ...d, foundByName: people.get(d.foundByUserId) ?? null, fixedByName: d.fixedByUserId ? people.get(d.fixedByUserId) ?? null : null, verifiedByName: d.verifiedByUserId ? people.get(d.verifiedByUserId) ?? null : null })) })
  } catch (error) { return guard(res, error, 'Could not load defects') }
})

qualityRoutes.post('/deliverables/:deliverableId/defects', async (req, res) => {
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    if (view.isClientUser) throw new HttpError(404, 'Deliverable not found')
    const isReviewer = deliverable.reviewerUserId === ctx.userId && deliverable.responsibleUserId !== ctx.userId
    if (!isReviewer && !view.isManager) throw new HttpError(403, 'Permission denied: only the reviewer or a project manager can log a defect')
    if (deliverable.status !== 'internal_review' && deliverable.status !== 'draft') throw new HttpError(409, 'Defects are logged during internal review; after delivery use the client revision request')
    const defects = parseDefects([{ description: req.body?.description, severity: req.body?.severity }])
    await recordDefects(workspaceId, deliverable, ctx.userId, defects)
    await recordAudit(req, { workspaceId, action: 'qa.defect_logged', entityType: 'deliverable', entityId: deliverable.id, after: { version: deliverable.currentVersion, severity: defects[0].severity } })
    return res.status(201).json({ ok: true })
  } catch (error) { return guard(res, error, 'Could not log the defect') }
})

async function loadDefect(req: Request) {
  const base = await staffContext(req)
  const id = UUID.test(String(req.params.defectId)) ? String(req.params.defectId) : ''
  const [defect] = await db.select().from(deliverableDefects).where(and(eq(deliverableDefects.id, id), eq(deliverableDefects.workspaceId, base.workspaceId))).limit(1)
  if (!defect) throw new HttpError(404, 'Defect not found')
  const [deliverable] = await db.select().from(projectDeliverables).where(eq(projectDeliverables.id, defect.deliverableId)).limit(1)
  // Reuses the project visibility rules: someone who cannot see the project cannot see its defects.
  req.params.deliverableId = defect.deliverableId
  const loaded = await loadDeliverable(req)
  return { ...base, defect, deliverable: deliverable as typeof projectDeliverables.$inferSelect, view: loaded.view }
}

// The person responsible says it is fixed. It must be in a newer version than the one the defect was found in.
qualityRoutes.post('/defects/:defectId/fix', async (req, res) => {
  try {
    const { workspaceId, ctx, defect, deliverable, view } = await loadDefect(req)
    if (deliverable.responsibleUserId !== ctx.userId && !view.isManager) throw new HttpError(403, 'Permission denied: only the person responsible can mark a defect fixed')
    if (deliverable.currentVersion <= defect.foundInVersion) throw new HttpError(409, 'Upload a new version that fixes this before marking it fixed')
    const note = text(req.body?.note, 500)
    const [row] = await db.update(deliverableDefects).set({ status: 'fixed', fixedInVersion: deliverable.currentVersion, fixedByUserId: ctx.userId, fixNote: note || null, updatedAt: new Date() })
      .where(and(eq(deliverableDefects.id, defect.id), eq(deliverableDefects.status, 'open'))).returning()
    if (!row) throw new HttpError(409, `A ${defect.status} defect cannot be marked fixed`)
    await recordAudit(req, { workspaceId, action: 'qa.defect_fixed', entityType: 'defect', entityId: defect.id, after: { version: deliverable.currentVersion } })
    if (deliverable.reviewerUserId) await notifyUsers(workspaceId, [deliverable.reviewerUserId], { type: 'approval', title: 'A defect was fixed and needs your check', body: `${deliverable.title}: ${defect.description.slice(0, 120)}`, entityType: 'deliverable', entityId: deliverable.id })
    return res.json({ defect: row })
  } catch (error) { return guard(res, error, 'Could not mark the defect fixed') }
})

qualityRoutes.post('/defects/:defectId/verify', async (req, res) => {
  try {
    const { workspaceId, ctx, defect, deliverable } = await loadDefect(req)
    assertIndependentReviewer(deliverable, ctx.userId)
    const [row] = await db.update(deliverableDefects).set({ status: 'verified', verifiedByUserId: ctx.userId, resolutionNote: text(req.body?.note, 500) || null, updatedAt: new Date() })
      .where(and(eq(deliverableDefects.id, defect.id), eq(deliverableDefects.status, 'fixed'))).returning()
    if (!row) throw new HttpError(409, `A ${defect.status} defect cannot be verified`)
    await recordAudit(req, { workspaceId, action: 'qa.defect_verified', entityType: 'defect', entityId: defect.id })
    return res.json({ defect: row })
  } catch (error) { return guard(res, error, 'Could not verify the defect') }
})

// The reviewer is not satisfied: the defect goes back to open.
qualityRoutes.post('/defects/:defectId/reopen', async (req, res) => {
  try {
    const { workspaceId, ctx, defect, deliverable } = await loadDefect(req)
    assertIndependentReviewer(deliverable, ctx.userId)
    const note = text(req.body?.note, 500)
    if (!note) throw new HttpError(400, 'Say what is still wrong')
    const [row] = await db.update(deliverableDefects).set({ status: 'open', resolutionNote: note, fixedInVersion: null, updatedAt: new Date() })
      .where(and(eq(deliverableDefects.id, defect.id), eq(deliverableDefects.status, 'fixed'))).returning()
    if (!row) throw new HttpError(409, `A ${defect.status} defect cannot be reopened`)
    await recordAudit(req, { workspaceId, action: 'qa.defect_reopened', entityType: 'defect', entityId: defect.id, after: { note } })
    if (deliverable.responsibleUserId) await notifyUsers(workspaceId, [deliverable.responsibleUserId], { type: 'approval', title: 'A defect was sent back', body: `${deliverable.title}: ${note}`, entityType: 'deliverable', entityId: deliverable.id })
    return res.json({ defect: row })
  } catch (error) { return guard(res, error, 'Could not reopen the defect') }
})

// Accepting a known defect is a management decision and needs a reason on the record.
qualityRoutes.post('/defects/:defectId/waive', async (req, res) => {
  try {
    const { workspaceId, ctx, defect, view } = await loadDefect(req)
    if (!view.isManager) throw new HttpError(403, 'Permission denied: only a project manager can waive a defect')
    const reason = text(req.body?.reason, 500)
    if (!reason) throw new HttpError(400, 'A reason is required to waive a defect')
    const [row] = await db.update(deliverableDefects).set({ status: 'waived', waivedByUserId: ctx.userId, resolutionNote: reason, updatedAt: new Date() })
      .where(and(eq(deliverableDefects.id, defect.id), inArray(deliverableDefects.status, ['open', 'fixed']))).returning()
    if (!row) throw new HttpError(409, `A ${defect.status} defect cannot be waived`)
    await recordAudit(req, { workspaceId, action: 'qa.defect_waived', entityType: 'defect', entityId: defect.id, after: { reason } })
    return res.json({ defect: row })
  } catch (error) { return guard(res, error, 'Could not waive the defect') }
})

/* ------------------------------------------------------------------ delivery timeline */

// Each milestone is a separate fact with its own time. "Emailed" never implies "seen", and "seen" never implies "accepted".
qualityRoutes.get('/deliverables/:deliverableId/timeline', async (req, res) => {
  try {
    const { workspaceId, ctx, deliverable, view } = await loadDeliverable(req)
    const [project] = await db.select({ id: projects.id, status: projects.status }).from(projects).where(eq(projects.id, deliverable.projectId)).limit(1)
    const delivered = await db.select().from(deliveries).where(and(eq(deliveries.workspaceId, workspaceId), eq(deliveries.deliverableId, deliverable.id))).orderBy(desc(deliveries.publishedAt))
    const events = await deliveryEventsFor(workspaceId, delivered.map((d: typeof deliveries.$inferSelect) => d.id))
    const latest = delivered[0] ?? null
    const mine = (type: string) => events.filter((e: { deliveryId: string; eventType: string; actorUserId: string | null }) => latest && e.deliveryId === latest.id && e.eventType === type)
    const first = (type: string, onlyMine = false) => (mine(type).filter((e: { actorUserId: string | null }) => !onlyMine || e.actorUserId === ctx.userId)[0]?.createdAt ?? null)

    if (view.isClientUser) {
      return res.json({
        deliverable: { id: deliverable.id, title: deliverable.title, status: deliverable.status },
        milestones: [
          { key: 'delivered', label: 'Delivered to you', at: latest?.publishedAt ?? null, detail: latest ? { version: latest.version } : null },
          { key: 'viewed', label: 'You opened it', at: first('viewed', true) },
          { key: 'downloaded', label: 'You downloaded the file', at: first('downloaded', true) },
          { key: 'responded', label: first('accepted') ? 'You accepted it' : first('revision_requested') ? 'You asked for a revision' : 'Your response', at: first('accepted') ?? first('revision_requested') },
        ],
      })
    }

    const firstVersion = await db.select({ createdAt: deliverableVersions.createdAt, version: deliverableVersions.version }).from(deliverableVersions).where(eq(deliverableVersions.deliverableId, deliverable.id)).orderBy(desc(deliverableVersions.version)).limit(1)
    const emailJobs = latest ? await db.select({ key: jobs.dedupeKey, status: jobs.status, lastError: jobs.lastError }).from(jobs).where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.dedupeKey, (await accessUserIds(deliverable.projectId, ['client'])).map((u) => `client-notify:delivery:${latest.id}:${u}`)))) : []
    const emailsSent = mine('email_sent').length
    const emailState = !latest ? 'not_delivered' : emailJobs.length === 0 ? 'not_queued' : emailJobs.every((j: { status: string }) => j.status === 'succeeded') ? 'sent' : emailJobs.some((j: { status: string }) => j.status === 'dead') ? 'failed' : 'waiting'
    const reviews = await db.select({ status: deliverableReviews.status, version: deliverableReviews.version }).from(deliverableReviews).where(eq(deliverableReviews.deliverableId, deliverable.id))
    return res.json({
      deliverable: { id: deliverable.id, title: deliverable.title, status: deliverable.status, currentVersion: deliverable.currentVersion },
      milestones: [
        { key: 'uploaded', label: 'File uploaded', at: firstVersion[0]?.createdAt ?? null, detail: firstVersion[0] ? { version: firstVersion[0].version } : null },
        { key: 'review_passed', label: 'Internal review passed', at: deliverable.approvedAt ?? null, detail: { checklist: reviews.find((r: { version: number }) => r.version === deliverable.currentVersion)?.status ?? 'not used' } },
        { key: 'published', label: 'Delivered to the client', at: latest?.publishedAt ?? null, detail: latest ? { version: latest.version, deliveries: delivered.length } : null },
        { key: 'client_emailed', label: 'Client emailed', at: first('email_sent'), detail: { state: emailState, sent: emailsSent } },
        { key: 'viewed', label: 'Client opened it', at: first('viewed') },
        { key: 'downloaded', label: 'Client downloaded the file', at: first('downloaded') },
        { key: 'accepted', label: 'Client accepted', at: first('accepted') },
        { key: 'revision_requested', label: 'Client asked for a revision', at: first('revision_requested') },
        { key: 'closed', label: 'Closed', at: deliverable.status === 'archived' || project?.status === 'completed' ? deliverable.updatedAt : null },
      ],
      note: 'Each line is recorded separately. An email being sent does not mean the client saw it, and seeing it does not mean they accepted it.',
    })
  } catch (error) { return guard(res, error, 'Could not load the timeline') }
})
