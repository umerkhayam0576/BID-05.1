import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { projectTemplates, serviceCategories, services } from '../db/app-schema'
import { CatalogError, checkCategory, checkService, cleanDeliverables, cleanTasks, price, PRICING_UNITS, text } from './catalog'

/** Service catalog, categories and project templates. Mounted at /api/services. Staff only: it holds internal prices. */
export const serviceRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new CatalogError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new CatalogError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new CatalogError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new CatalogError(404, 'Not found'); return id }
const optionalId = (v: unknown, label: string) => { if (v === undefined || v === null || v === '') return null; if (typeof v !== 'string' || !UUID.test(v.trim())) throw new CatalogError(400, `Invalid ${label}`); return v.trim() }
const isDuplicate = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505'

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof CatalogError) return res.status(error.status).json({ error: error.message })
  if (isDuplicate(error)) return res.status(409).json({ error: 'Something with that name already exists' })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const requiredName = (v: unknown, label: string) => { const name = text(v, 120); if (!name) throw new CatalogError(400, `${label} needs a name`); return name }
const statusOf = (v: unknown) => { if (v === undefined) return undefined; if (v !== 'active' && v !== 'archived') throw new CatalogError(400, 'status must be active or archived'); return v }

/* ------------------------------------------------------------------ categories */

serviceRoutes.get('/categories', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.view')
    const rows = await db.select().from(serviceCategories).where(eq(serviceCategories.workspaceId, workspaceId)).orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.name))
    return res.json({ canManage: ctx.permissions.includes('services.manage'), categories: rows })
  } catch (error) { return fail(res, error, 'Could not load categories') }
})

serviceRoutes.post('/categories', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const sortOrder = req.body?.sortOrder === undefined ? 0 : Number(req.body.sortOrder)
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) throw new CatalogError(400, 'sortOrder must be a whole number from 0 to 10000')
    const [row] = await db.insert(serviceCategories).values({ workspaceId, name: requiredName(req.body?.name, 'A category'), sortOrder }).returning()
    await recordAudit(req, { workspaceId, action: 'service_category.created', entityType: 'service_category', entityId: row.id, after: { name: row.name } })
    return res.status(201).json({ category: row })
  } catch (error) { return fail(res, error, 'Could not create the category') }
})

serviceRoutes.patch('/categories/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const id = idParam(req.params.id)
    const changes: Record<string, unknown> = { updatedAt: new Date() }
    if (req.body?.name !== undefined) changes.name = requiredName(req.body.name, 'A category')
    if (req.body?.sortOrder !== undefined) {
      const n = Number(req.body.sortOrder)
      if (!Number.isInteger(n) || n < 0 || n > 10000) throw new CatalogError(400, 'sortOrder must be a whole number from 0 to 10000')
      changes.sortOrder = n
    }
    if (req.body?.status !== undefined) changes.status = statusOf(req.body.status)
    const [row] = await db.update(serviceCategories).set(changes).where(and(eq(serviceCategories.id, id), eq(serviceCategories.workspaceId, workspaceId))).returning()
    if (!row) throw new CatalogError(404, 'Not found')
    await recordAudit(req, { workspaceId, action: 'service_category.updated', entityType: 'service_category', entityId: id, after: { name: row.name, status: row.status } })
    return res.json({ category: row })
  } catch (error) { return fail(res, error, 'Could not update the category') }
})

/* ------------------------------------------------------------------ services */

serviceRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.view')
    const rows = await db.select().from(services).where(eq(services.workspaceId, workspaceId)).orderBy(asc(services.name))
    const includeArchived = req.query.includeArchived === 'true'
    return res.json({ canManage: ctx.permissions.includes('services.manage'), pricingUnits: PRICING_UNITS, services: rows.filter((s: { status: string }) => includeArchived || s.status === 'active') })
  } catch (error) { return fail(res, error, 'Could not load services') }
})

function serviceFields(body: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {}
  if (!partial || body.name !== undefined) out.name = requiredName(body.name, 'A service')
  if (body.description !== undefined) out.description = text(body.description, 2000) || null
  if (body.pricingUnit !== undefined) {
    if (!(PRICING_UNITS as readonly string[]).includes(body.pricingUnit as string)) throw new CatalogError(400, `pricingUnit must be one of ${PRICING_UNITS.join(', ')}`)
    out.pricingUnit = body.pricingUnit
  }
  if (body.defaultPrice !== undefined || body.currency !== undefined) {
    const amount = price(body.defaultPrice)
    const currency = text(body.currency, 3).toUpperCase()
    if (amount === null) { out.defaultPrice = null; out.currency = null }
    else {
      if (!/^[A-Z]{3}$/.test(currency)) throw new CatalogError(400, 'A price needs a three-letter currency code')
      out.defaultPrice = amount; out.currency = currency
    }
  }
  if (body.defaultDurationDays !== undefined) {
    if (body.defaultDurationDays === null || body.defaultDurationDays === '') out.defaultDurationDays = null
    else {
      const n = Number(body.defaultDurationDays)
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw new CatalogError(400, 'defaultDurationDays must be a whole number from 1 to 3650')
      out.defaultDurationDays = n
    }
  }
  return out
}

serviceRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const fields = serviceFields(req.body ?? {}, false)
    const categoryId = await checkCategory(workspaceId, optionalId(req.body?.categoryId, 'category'))
    const [row] = await db.insert(services).values({ workspaceId, categoryId, createdByUserId: ctx.userId, ...fields } as typeof services.$inferInsert).returning()
    await recordAudit(req, { workspaceId, action: 'service.created', entityType: 'service', entityId: row.id, after: { name: row.name, price: row.defaultPrice, currency: row.currency } })
    return res.status(201).json({ service: row })
  } catch (error) { return fail(res, error, 'Could not create the service') }
})

serviceRoutes.patch('/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const id = idParam(req.params.id)
    const [before] = await db.select().from(services).where(and(eq(services.id, id), eq(services.workspaceId, workspaceId))).limit(1)
    if (!before) throw new CatalogError(404, 'Not found')
    const changes: Record<string, unknown> = { ...serviceFields(req.body ?? {}, true), updatedAt: new Date() }
    if (req.body?.categoryId !== undefined) changes.categoryId = await checkCategory(workspaceId, optionalId(req.body.categoryId, 'category'))
    if (req.body?.status !== undefined) changes.status = statusOf(req.body.status)
    const [row] = await db.update(services).set(changes).where(eq(services.id, id)).returning()
    await recordAudit(req, { workspaceId, action: 'service.updated', entityType: 'service', entityId: id, before: { name: before.name, price: before.defaultPrice, currency: before.currency, status: before.status }, after: { name: row.name, price: row.defaultPrice, currency: row.currency, status: row.status } })
    return res.json({ service: row })
  } catch (error) { return fail(res, error, 'Could not update the service') }
})

/* ------------------------------------------------------------------ project templates */

serviceRoutes.get('/templates/list', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.view')
    const rows = await db.select().from(projectTemplates).where(eq(projectTemplates.workspaceId, workspaceId)).orderBy(asc(projectTemplates.name))
    const includeArchived = req.query.includeArchived === 'true'
    return res.json({ canManage: ctx.permissions.includes('services.manage'), templates: rows.filter((t: { status: string }) => includeArchived || t.status === 'active') })
  } catch (error) { return fail(res, error, 'Could not load templates') }
})

serviceRoutes.post('/templates', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const serviceId = await checkService(workspaceId, optionalId(req.body?.serviceId, 'service'))
    const [row] = await db.insert(projectTemplates).values({
      workspaceId, serviceId, name: requiredName(req.body?.name, 'A template'), description: text(req.body?.description, 2000) || null,
      tasks: cleanTasks(req.body?.tasks), deliverables: cleanDeliverables(req.body?.deliverables), createdByUserId: ctx.userId,
    }).returning()
    await recordAudit(req, { workspaceId, action: 'project_template.created', entityType: 'project_template', entityId: row.id, after: { name: row.name, tasks: (row.tasks as unknown[]).length, deliverables: (row.deliverables as unknown[]).length } })
    return res.status(201).json({ template: row })
  } catch (error) { return fail(res, error, 'Could not create the template') }
})

serviceRoutes.patch('/templates/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'services.manage')
    const id = idParam(req.params.id)
    const changes: Record<string, unknown> = { updatedAt: new Date() }
    if (req.body?.name !== undefined) changes.name = requiredName(req.body.name, 'A template')
    if (req.body?.description !== undefined) changes.description = text(req.body.description, 2000) || null
    if (req.body?.serviceId !== undefined) changes.serviceId = await checkService(workspaceId, optionalId(req.body.serviceId, 'service'))
    if (req.body?.tasks !== undefined) changes.tasks = cleanTasks(req.body.tasks)
    if (req.body?.deliverables !== undefined) changes.deliverables = cleanDeliverables(req.body.deliverables)
    if (req.body?.status !== undefined) changes.status = statusOf(req.body.status)
    const [row] = await db.update(projectTemplates).set(changes).where(and(eq(projectTemplates.id, id), eq(projectTemplates.workspaceId, workspaceId))).returning()
    if (!row) throw new CatalogError(404, 'Not found')
    await recordAudit(req, { workspaceId, action: 'project_template.updated', entityType: 'project_template', entityId: id, after: { name: row.name, status: row.status, tasks: (row.tasks as unknown[]).length, deliverables: (row.deliverables as unknown[]).length } })
    return res.json({ template: row })
  } catch (error) { return fail(res, error, 'Could not update the template') }
})
