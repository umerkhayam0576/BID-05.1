import { Router } from 'express'
import { effective } from '../security/automations'
import type { Request, Response } from 'express'
import { randomBytes } from 'node:crypto'
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { clients, memberships, notifications, projectAccess, projects, salesActivities, salesLeadOwnershipEvents, salesLeads, salesQuoteItems, salesQuotes, services, projectTemplates, telephonyCalls, users, workspaces } from '../db/app-schema'
import { findDuplicateLeads, isEmail, normalizeEmail } from './leadMatching'
import { normalizePhone } from '../telephony/adapters'
import { recordClientAcquisition } from '../commissions/engine'
import { notifyUsers } from '../communications/routes'
import { applyTemplate } from '../services/catalog'

export const salesRoutes = Router()

type QuoteRow = typeof salesQuotes.$inferSelect
type QuoteItemRow = typeof salesQuoteItems.$inferSelect

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STAGES = ['new', 'qualified', 'discovery', 'proposal', 'negotiation', 'won', 'lost'] as const
const DEFAULT_STAGES = STAGES.map((key) => ({ key, label: key.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) }))
type SalesStage = { key: string; label: string }
const TEMPERATURES = ['cold', 'warm', 'hot'] as const
const ACTIVITY_TYPES = ['call', 'email', 'meeting', 'task', 'note'] as const

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

function workspaceIdFrom(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string'
    ? req.query.workspaceId
    : typeof req.body?.workspaceId === 'string'
      ? req.body.workspaceId
      : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  return workspaceId
}

function idParam(value: unknown, label: string): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(id)) throw new HttpError(404, label)
  return id
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A quotation line may name a service from the catalog. Then the description and price default to the service's own, the service must belong to
 * this company, be active, and be priced in the quotation's currency (currencies are never mixed). A line the person typed by hand is untouched.
 */
async function fillFromCatalog(workspaceId: string, currency: string, rawItems: unknown[]): Promise<Array<Record<string, unknown> & { serviceId: string | null }>> {
  const rows = rawItems.map((item) => {
    if (!item || typeof item !== 'object') throw new HttpError(400, 'Invalid quotation line item')
    return item as Record<string, unknown>
  })
  const ids = [...new Set(rows.map((r) => r.serviceId).filter((v) => v !== undefined && v !== null && v !== ''))]
  if (ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) throw new HttpError(400, 'A quotation line names a service that does not exist')
  const found = ids.length ? await db.select().from(services).where(and(eq(services.workspaceId, workspaceId), inArray(services.id, ids as string[]))) : []
  return rows.map((row) => {
    const serviceId = typeof row.serviceId === 'string' && row.serviceId ? row.serviceId : null
    if (!serviceId) return { ...row, serviceId: null }
    const service = found.find((s: { id: string }) => s.id === serviceId)
    if (!service) throw new HttpError(400, 'A quotation line names a service that does not exist in this company')
    if (service.status !== 'active') throw new HttpError(409, `The service "${service.name}" is archived and cannot be quoted`)
    if (service.currency && service.currency !== currency) throw new HttpError(409, `The service "${service.name}" is priced in ${service.currency}, but this quotation is in ${currency}`)
    const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim())
    if (blank(row.unitPrice) && service.defaultPrice === null) throw new HttpError(400, `The service "${service.name}" has no standard price, so enter one`)
    return {
      ...row, serviceId,
      description: blank(row.description) ? service.name : row.description,
      unitPrice: blank(row.unitPrice) ? service.defaultPrice : row.unitPrice,
      quantity: blank(row.quantity) ? '1' : row.quantity,
    }
  })
}

async function applyServiceTemplates(input: { workspaceId: string; quoteId: string; projectId: string; userId: string }) {
  const lines = await db.select({ serviceId: salesQuoteItems.serviceId }).from(salesQuoteItems).where(and(eq(salesQuoteItems.workspaceId, input.workspaceId), eq(salesQuoteItems.quoteId, input.quoteId)))
  const serviceIds = [...new Set(lines.map((l: { serviceId: string | null }) => l.serviceId).filter((id: string | null): id is string => !!id))] as string[]
  const applied: Array<{ template: string; tasks: number; deliverables: number }> = []
  const skipped: Array<{ service: string; reason: string }> = []
  if (!serviceIds.length) return { applied, skipped }
  const templates = await db.select().from(projectTemplates).where(and(eq(projectTemplates.workspaceId, input.workspaceId), inArray(projectTemplates.serviceId, serviceIds), eq(projectTemplates.status, 'active')))
  const names = await db.select({ id: services.id, name: services.name }).from(services).where(inArray(services.id, serviceIds))
  for (const id of serviceIds) {
    const mine = templates.filter((t: { serviceId: string }) => t.serviceId === id)
    const name = names.find((n: { id: string }) => n.id === id)?.name ?? 'A service'
    if (!mine.length) { skipped.push({ service: name, reason: 'It has no project template' }); continue }
    for (const template of mine) {
      try {
        const r = await applyTemplate({ workspaceId: input.workspaceId, projectId: input.projectId, templateId: template.id, startDate: new Date().toISOString().slice(0, 10), createdByUserId: input.userId, allowRepeat: false })
        applied.push({ template: r.templateName, tasks: r.tasks, deliverables: r.deliverables })
      } catch (error) { skipped.push({ service: name, reason: error instanceof Error ? error.message : 'The template could not be applied' }) }
    }
  }
  return { applied, skipped }
}

function requiredText(value: unknown, label: string, max = 200): string {
  const result = typeof value === 'string' ? value.trim() : ''
  if (!result) throw new HttpError(400, `${label} is required`)
  if (result.length > max) throw new HttpError(400, `${label} is too long`)
  return result
}

function optionalText(value: unknown, label: string, max = 2000): string | null {
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text`)
  const result = value.trim()
  if (result.length > max) throw new HttpError(400, `${label} is too long`)
  return result || null
}

function enumValue<const T extends readonly string[]>(value: unknown, values: T, label: string): T[number] {
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${label}`)
  const match = values.find((item) => item === value)
  if (!match) throw new HttpError(400, `Invalid ${label}`)
  return match
}

function money(value: unknown): string {
  const result = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(result)) {
    throw new HttpError(400, 'estimatedValue must be a non-negative amount with at most two decimal places')
  }
  return result
}

function currencyCode(value: unknown): string {
  const currency = requiredText(value, 'currency', 3).toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'currency must be a three-letter code')
  return currency
}

async function salesStagesFor(workspaceId: string): Promise<SalesStage[]> {
  const [workspace] = await db.select({ metadata: workspaces.metadata }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  const configured = (workspace?.metadata as Record<string, unknown> | undefined)?.salesStages
  if (configured === undefined) return DEFAULT_STAGES
  if (!Array.isArray(configured) || configured.length < 2 || configured.length > 20) throw new HttpError(500, 'Company sales stage configuration is invalid')
  const stages = configured.map((item) => {
    if (!item || typeof item !== 'object' || !('key' in item) || !('label' in item) ||
      typeof item.key !== 'string' || typeof item.label !== 'string') throw new HttpError(500, 'Company sales stage configuration is invalid')
    return { key: item.key, label: item.label }
  })
  if (stages.some((stage) => !/^[a-z][a-z0-9_]{0,39}$/.test(stage.key) || !stage.label.trim() || stage.label.length > 60) ||
    new Set(stages.map((stage) => stage.key)).size !== stages.length || !stages.some((stage) => stage.key === 'won') || !stages.some((stage) => stage.key === 'lost')) {
    throw new HttpError(500, 'Company sales stage configuration is invalid')
  }
  return stages
}

function emailAddress(value: unknown): string {
  const email = requiredText(value, 'clientEmail', 254).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'clientEmail must be a valid email address')
  return email
}

function decimalParts(value: unknown, label: string, maxWholeDigits: number, allowZero: boolean) {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  const pattern = new RegExp(`^(?:0|[1-9]\\d{0,${maxWholeDigits - 1}})(?:\\.(\\d{1,2}))?$`)
  const match = pattern.exec(raw)
  if (!match) throw new HttpError(400, `${label} must be a valid amount with at most two decimal places`)
  const [whole, fraction = ''] = raw.split('.')
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')
  if (!allowZero && cents === 0n) throw new HttpError(400, `${label} must be greater than zero`)
  return { raw: centsToDecimal(cents), cents }
}

function centsToDecimal(cents: bigint): string {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}

function optionalDate(value: unknown, label: string): Date | null {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) {
    throw new HttpError(400, `${label} must be a valid date`)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00.000Z`)
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new HttpError(400, `${label} must be a valid date`)
    }
  }
  const result = new Date(value)
  if (Number.isNaN(result.getTime())) throw new HttpError(400, `${label} must be a valid date`)
  return result
}

function optionalEmail(value: unknown): string | null {
  const text = optionalText(value, 'email', 254)
  if (!text) return null
  const email = normalizeEmail(text)
  if (!isEmail(email)) throw new HttpError(400, 'email must be a valid email address')
  return email
}

function optionalPhone(value: unknown): string | null {
  const text = optionalText(value, 'phone', 40)
  if (!text) return null
  const phone = normalizePhone(text)
  if (!phone) throw new HttpError(400, 'phone must be an international number such as +15551234567')
  return phone
}

function optionalWebsite(value: unknown): string | null {
  const text = optionalText(value, 'website', 300)
  if (!text) return null
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    if (!url.hostname.includes('.')) throw new Error('bad host')
    return url.toString()
  } catch {
    throw new HttpError(400, 'website must be a valid web address')
  }
}

function errorResponse(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' ||
      message === 'No active RBAC role is assigned to this workspace membership') {
    return res.status(403).json({ error: message })
  }
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function authorize(req: Request, permission: 'sales.view' | 'sales.manage' | 'sales.quotes.approve' | 'sales.leads.assign' | 'projects.manage') {
  const workspaceId = workspaceIdFrom(req)
  const context = await resolveAuthorizationContext(req, workspaceId)
  assertPermission(context, permission)
  return { workspaceId, context }
}

async function authorizeClient(req: Request) {
  const workspaceId = workspaceIdFrom(req)
  const context = await resolveAuthorizationContext(req, workspaceId)
  if (context.membershipRole.toLowerCase() !== 'client') throw new HttpError(403, 'Client account required')
  const [user] = await db.select({ email: users.email }).from(users)
    .where(sql`${users.id}::text = ${context.userId}`).limit(1)
  if (!user?.email) throw new HttpError(403, 'A verified client email is required')
  return { workspaceId, context, email: user.email.trim().toLowerCase() }
}

async function requireActiveMember(workspaceId: string, userId: string) {
  const [member] = await db.select({ role: memberships.role }).from(memberships)
    .where(and(
      eq(memberships.workspaceId, workspaceId),
      eq(memberships.userId, userId),
      eq(memberships.status, 'active'),
    )).limit(1)
  if (!member || member.role === 'client') throw new HttpError(400, 'Lead owner must be an active internal workspace member')
}

async function ownedLead(workspaceId: string, leadId: string) {
  const [lead] = await db.select().from(salesLeads)
    .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId), isNull(salesLeads.mergedIntoLeadId))).limit(1)
  if (!lead) throw new HttpError(404, 'Lead not found')
  return lead
}

salesRoutes.get('/stages', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.view')
    return res.json({ stages: await salesStagesFor(workspaceId), canManage: context.permissions.includes('sales.manage') })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load sales stages')
  }
})

salesRoutes.put('/stages', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const raw = req.body?.stages
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 20) throw new HttpError(400, 'Provide between 2 and 20 sales stages')
    const stages = raw.map((item: unknown) => {
      if (!item || typeof item !== 'object') throw new HttpError(400, 'Invalid sales stage')
      const value = item as Record<string, unknown>
      const key = typeof value.key === 'string' ? value.key.trim() : ''
      const label = typeof value.label === 'string' ? value.label.trim() : ''
      if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) throw new HttpError(400, 'Stage keys must use lowercase letters, numbers, and underscores')
      if (!label || label.length > 60) throw new HttpError(400, 'Stage labels must be between 1 and 60 characters')
      return { key, label }
    })
    if (new Set(stages.map((stage) => stage.key)).size !== stages.length) throw new HttpError(400, 'Stage keys must be unique')
    if (new Set(stages.map((stage) => stage.label.toLowerCase())).size !== stages.length) throw new HttpError(400, 'Stage labels must be unique')
    if (!stages.some((stage) => stage.key === 'won') || !stages.some((stage) => stage.key === 'lost')) {
      throw new HttpError(400, 'Keep both Won and Lost stages so completed sales remain distinguishable')
    }

    const current = await salesStagesFor(workspaceId)
    const removed = current.map((stage) => stage.key).filter((key) => !stages.some((stage) => stage.key === key))
    for (const key of removed) {
      const [lead] = await db.select({ id: salesLeads.id }).from(salesLeads)
        .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.stage, key))).limit(1)
      if (lead) throw new HttpError(409, `Move leads out of "${current.find((stage) => stage.key === key)?.label ?? key}" before removing that stage`)
    }
    await db.update(workspaces).set({
      metadata: sql`jsonb_set(coalesce(${workspaces.metadata}, '{}'::jsonb), '{salesStages}', ${JSON.stringify(stages)}::jsonb, true)`,
    }).where(eq(workspaces.id, workspaceId))
    await recordAudit(req, { workspaceId, action: 'sales.stages_updated', entityType: 'workspace', entityId: workspaceId, before: current, after: stages })
    return res.json({ stages })
  } catch (error) {
    return errorResponse(res, error, 'Failed to save sales stages')
  }
})

salesRoutes.get('/leads', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.view')
    const stages = await salesStagesFor(workspaceId)
    const rawStage = typeof req.query.stage === 'string' ? req.query.stage : ''
    if (rawStage && rawStage !== 'all' && !stages.some((stage) => stage.key === rawStage)) {
      throw new HttpError(400, 'Invalid lead stage')
    }
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50
    const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100 ||
        !Number.isInteger(rawOffset) || rawOffset < 0) {
      throw new HttpError(400, 'Invalid pagination')
    }
    const filters = [eq(salesLeads.workspaceId, workspaceId), isNull(salesLeads.mergedIntoLeadId)]
    if (rawStage && rawStage !== 'all') filters.push(eq(salesLeads.stage, rawStage))
    if (typeof req.query.ownerUserId === 'string' && req.query.ownerUserId) filters.push(eq(salesLeads.ownerUserId, req.query.ownerUserId))
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const escaped = req.query.q.trim().slice(0, 100).replace(/[\\%_]/g, (c) => '\\' + c)
      const term = `%${escaped}%`
      filters.push(or(ilike(salesLeads.companyName, term), ilike(salesLeads.clientName, term), ilike(salesLeads.email, term), ilike(salesLeads.phone, term))!)
    }
    const leads = await db.select().from(salesLeads).where(and(...filters))
      .orderBy(desc(salesLeads.updatedAt)).limit(rawLimit).offset(rawOffset)
    return res.json({ leads, canManage: context.permissions.includes('sales.manage'), canAssign: context.permissions.includes('sales.leads.assign') })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load sales leads')
  }
})

salesRoutes.post('/leads', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const stages = await salesStagesFor(workspaceId)
    const body = req.body ?? {}
    if (body.ownerUserId != null && body.ownerUserId !== context.userId) {
      assertPermission(context, 'sales.leads.assign')
    }
    const ownerUserId = body.ownerUserId == null ? context.userId : requiredText(body.ownerUserId, 'ownerUserId', 200)
    await requireActiveMember(workspaceId, ownerUserId)
    const stage = body.stage == null ? (stages.find((item) => !['won', 'lost'].includes(item.key))?.key ?? 'new') : requiredText(body.stage, 'lead stage', 40)
    if (!stages.some((item) => item.key === stage)) throw new HttpError(400, 'Invalid lead stage')
    const temperature = body.temperature == null ? 'warm' : enumValue(body.temperature, TEMPERATURES, 'lead temperature')

    const email = optionalEmail(body.email)
    const phone = optionalPhone(body.phone)
    const website = optionalWebsite(body.website)
    const companyName = requiredText(body.companyName, 'companyName')
    const duplicates = await findDuplicateLeads(workspaceId, { email, phone, companyName })
    if (duplicates.length && body.confirmDuplicate !== true) {
      return res.status(409).json({ error: 'Possible duplicate lead', code: 'duplicate_lead', duplicates })
    }

    const lead = await db.transaction(async (tx: any) => {
    const [created] = await tx.insert(salesLeads).values({
      workspaceId,
      email, phone, website,
      createdByUserId: context.userId,
      companyName,
      clientName: requiredText(body.clientName, 'clientName'),
      companyDescription: optionalText(body.companyDescription, 'companyDescription'),
      scopeOfWork: optionalText(body.scopeOfWork, 'scopeOfWork'),
      source: optionalText(body.source, 'source', 120),
      stage,
      temperature,
      estimatedValue: body.estimatedValue == null ? '0' : money(body.estimatedValue),
      ownerUserId,
      teamLeadUserId: body.teamLeadUserId == null ? null : requiredText(body.teamLeadUserId, 'teamLeadUserId', 200),
      nextFollowUpAt: optionalDate(body.nextFollowUpAt, 'nextFollowUpAt'),
      notes: optionalText(body.notes, 'notes'),
    }).returning()
    await tx.insert(salesLeadOwnershipEvents).values({
      workspaceId, leadId: created.id, eventType: 'created', toOwnerUserId: ownerUserId, changedByUserId: context.userId,
      reason: duplicates.length ? 'Created after duplicate warning was confirmed' : null,
    })
    return created
    })
    await recordAudit(req, {
      workspaceId,
      action: 'sales.lead_created',
      entityType: 'sales_lead',
      entityId: lead.id,
      after: { companyName: lead.companyName, stage: lead.stage, estimatedValue: lead.estimatedValue, ownerUserId, duplicateOverrideOf: duplicates.map((d) => d.id) },
    })
    return res.status(201).json(lead)
  } catch (error) {
    return errorResponse(res, error, 'Failed to create sales lead')
  }
})

salesRoutes.patch('/leads/:leadId', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const stages = await salesStagesFor(workspaceId)
    const leadId = idParam(req.params.leadId, 'Lead not found')
    const lead = await ownedLead(workspaceId, leadId)
    const body = req.body ?? {}
    const updates: Partial<typeof salesLeads.$inferInsert> = { updatedAt: new Date() }

    if (Object.prototype.hasOwnProperty.call(body, 'companyName')) updates.companyName = requiredText(body.companyName, 'companyName')
    if (Object.prototype.hasOwnProperty.call(body, 'clientName')) updates.clientName = requiredText(body.clientName, 'clientName')
    if (Object.prototype.hasOwnProperty.call(body, 'companyDescription')) updates.companyDescription = optionalText(body.companyDescription, 'companyDescription')
    if (Object.prototype.hasOwnProperty.call(body, 'scopeOfWork')) updates.scopeOfWork = optionalText(body.scopeOfWork, 'scopeOfWork')
    if (Object.prototype.hasOwnProperty.call(body, 'source')) updates.source = optionalText(body.source, 'source', 120)
    if (Object.prototype.hasOwnProperty.call(body, 'notes')) updates.notes = optionalText(body.notes, 'notes')
    if (Object.prototype.hasOwnProperty.call(body, 'estimatedValue')) updates.estimatedValue = money(body.estimatedValue)
    if (Object.prototype.hasOwnProperty.call(body, 'stage')) {
      const stage = requiredText(body.stage, 'lead stage', 40)
      if (!stages.some((item) => item.key === stage)) throw new HttpError(400, 'Invalid lead stage')
      updates.stage = stage
    }
    if (Object.prototype.hasOwnProperty.call(body, 'temperature')) {
      updates.temperature = enumValue(body.temperature, TEMPERATURES, 'lead temperature')
    }
    if (Object.prototype.hasOwnProperty.call(body, 'ownerUserId') && body.ownerUserId !== lead.ownerUserId) {
      throw new HttpError(400, 'Use POST /leads/:leadId/reassign to change the lead owner')
    }
    if (Object.prototype.hasOwnProperty.call(body, 'email')) updates.email = optionalEmail(body.email)
    if (Object.prototype.hasOwnProperty.call(body, 'phone')) updates.phone = optionalPhone(body.phone)
    if (Object.prototype.hasOwnProperty.call(body, 'website')) updates.website = optionalWebsite(body.website)
    if (updates.email || updates.phone) {
      const dupes = (await findDuplicateLeads(workspaceId, { email: updates.email, phone: updates.phone }, leadId)).filter((d) => d.strength === 'strong')
      if (dupes.length && body.confirmDuplicate !== true) {
        return res.status(409).json({ error: 'Possible duplicate lead', code: 'duplicate_lead', duplicates: dupes })
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'teamLeadUserId')) {
      updates.teamLeadUserId = body.teamLeadUserId == null || body.teamLeadUserId === ''
        ? null
        : requiredText(body.teamLeadUserId, 'teamLeadUserId', 200)
      if (updates.teamLeadUserId) await requireActiveMember(workspaceId, updates.teamLeadUserId)
    }
    if (Object.prototype.hasOwnProperty.call(body, 'nextFollowUpAt')) updates.nextFollowUpAt = optionalDate(body.nextFollowUpAt, 'nextFollowUpAt')

    if (Object.keys(updates).length === 1) throw new HttpError(400, 'At least one lead field is required')
    const changed = Object.fromEntries(Object.entries(updates).filter(([key]) => key !== 'updatedAt'))
    const [updated] = await db.update(salesLeads).set(updates)
      .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId))).returning()
    await recordAudit(req, {
      workspaceId,
      action: 'sales.lead_updated',
      entityType: 'sales_lead',
      entityId: leadId,
      before: { stage: lead.stage, ownerUserId: lead.ownerUserId },
      after: changed,
    })
    return res.json(updated)
  } catch (error) {
    return errorResponse(res, error, 'Failed to update sales lead')
  }
})

// People a lead can be assigned to. Names are only returned to holders of the assign permission.
salesRoutes.get('/assignees', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.leads.assign')
    const rows = await db.select({ userId: memberships.userId, role: memberships.role, name: users.displayName, email: users.email })
      .from(memberships)
      .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active')))
    return res.json({ assignees: rows.filter((row: { role: string }) => row.role !== 'client') })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load assignees')
  }
})

// Everything that needs a human touch soon: leads whose follow-up date has arrived (or is within a week) and quotes
// that were sent but have had no answer for the company's "quote_follow_up" setting (3 days unless changed). Salespeople see their own; people who can assign leads
// (owners, managers) can ask for the whole team with scope=all. Times are returned raw so each browser buckets them in its own timezone.
salesRoutes.get('/follow-ups', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.view')
    const scope = req.query.scope === 'all' ? 'all' : 'mine'
    if (scope === 'all' && !context.permissions.includes('sales.leads.assign') && !context.permissions.includes('sales.calls.view_all')) {
      throw new HttpError(403, 'Permission denied: team follow-ups')
    }
    const now = new Date()
    const horizon = new Date(now.getTime() + 7 * 86_400_000)
    const quoteFollowUpDays = (await effective(workspaceId, 'quote_follow_up')).params.afterDays
    const quoteCutoff = new Date(now.getTime() - quoteFollowUpDays * 86_400_000)
    const leadFilters = [
      eq(salesLeads.workspaceId, workspaceId), isNull(salesLeads.mergedIntoLeadId),
      sql`${salesLeads.nextFollowUpAt} is not null`, sql`${salesLeads.nextFollowUpAt} <= ${horizon.toISOString()}`,
      sql`${salesLeads.stage} not in ('won', 'lost')`,
    ]
    if (scope === 'mine') leadFilters.push(eq(salesLeads.ownerUserId, context.userId))
    const leads = await db.select({
      id: salesLeads.id, companyName: salesLeads.companyName, clientName: salesLeads.clientName, phone: salesLeads.phone, email: salesLeads.email,
      stage: salesLeads.stage, temperature: salesLeads.temperature, ownerUserId: salesLeads.ownerUserId, nextFollowUpAt: salesLeads.nextFollowUpAt,
    }).from(salesLeads).where(and(...leadFilters)).orderBy(salesLeads.nextFollowUpAt).limit(200)
    const quoteFilters = [
      eq(salesQuotes.workspaceId, workspaceId), eq(salesQuotes.status, 'sent'), sql`${salesQuotes.sentAt} <= ${quoteCutoff.toISOString()}`,
    ]
    if (scope === 'mine') quoteFilters.push(eq(salesLeads.ownerUserId, context.userId))
    const quotesAwaiting = await db.select({
      id: salesQuotes.id, quoteNumber: salesQuotes.quoteNumber, title: salesQuotes.title, sentAt: salesQuotes.sentAt,
      leadId: salesQuotes.leadId, companyName: salesLeads.companyName, ownerUserId: salesLeads.ownerUserId, phone: salesLeads.phone,
    }).from(salesQuotes)
      .innerJoin(salesLeads, and(eq(salesLeads.id, salesQuotes.leadId), eq(salesLeads.workspaceId, salesQuotes.workspaceId)))
      .where(and(...quoteFilters)).orderBy(salesQuotes.sentAt).limit(100)
    return res.json({ scope, now: now.toISOString(), quoteFollowUpDays, leads, quotes: quotesAwaiting })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load follow-ups')
  }
})

salesRoutes.post('/leads/check-duplicates', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.view')
    const body = req.body ?? {}
    const duplicates = await findDuplicateLeads(workspaceId, {
      email: optionalEmail(body.email), phone: optionalPhone(body.phone), companyName: optionalText(body.companyName, 'companyName'),
    })
    return res.json({ duplicates })
  } catch (error) {
    return errorResponse(res, error, 'Failed to check for duplicates')
  }
})

salesRoutes.get('/leads/:leadId/ownership-history', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.view')
    const leadId = idParam(req.params.leadId, 'Lead not found')
    await ownedLead(workspaceId, leadId)
    const events = await db.select().from(salesLeadOwnershipEvents).where(and(
      eq(salesLeadOwnershipEvents.workspaceId, workspaceId),
      or(eq(salesLeadOwnershipEvents.leadId, leadId), eq(salesLeadOwnershipEvents.relatedLeadId, leadId)),
    )).orderBy(desc(salesLeadOwnershipEvents.createdAt))
    return res.json({ events })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load ownership history')
  }
})

salesRoutes.post('/leads/:leadId/reassign', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.leads.assign')
    const leadId = idParam(req.params.leadId, 'Lead not found')
    const body = req.body ?? {}
    const toUserId = requiredText(body.toUserId, 'toUserId', 200)
    const reason = requiredText(body.reason, 'reason', 500)
    // Historical commission rights are never moved silently: the default is "unchanged", and a manager
    // must explicitly flag the change for review under the commission policy.
    const attribution = body.commissionAttribution == null
      ? 'unchanged'
      : enumValue(body.commissionAttribution, ['unchanged', 'review_required'] as const, 'commissionAttribution')
    await requireActiveMember(workspaceId, toUserId)
    const result = await db.transaction(async (tx: any) => {
      const [lead] = await tx.select().from(salesLeads).where(and(
        eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId), isNull(salesLeads.mergedIntoLeadId),
      )).for('update').limit(1)
      if (!lead) throw new HttpError(404, 'Lead not found')
      if (lead.ownerUserId === toUserId) throw new HttpError(409, 'The lead is already assigned to this person')
      const [updated] = await tx.update(salesLeads).set({ ownerUserId: toUserId, updatedAt: new Date() })
        .where(eq(salesLeads.id, leadId)).returning()
      await tx.insert(salesLeadOwnershipEvents).values({
        workspaceId, leadId, eventType: 'reassigned', fromOwnerUserId: lead.ownerUserId, toOwnerUserId: toUserId,
        changedByUserId: context.userId, reason, commissionAttribution: attribution,
      })
      await tx.insert(notifications).values({
        workspaceId, recipientUserId: toUserId, type: 'lead_assigned', title: 'Lead assigned to you',
        body: `${lead.companyName} (${lead.clientName}) was assigned to you.`, entityType: 'sales_lead', entityId: leadId,
      })
      return { updated, previousOwner: lead.ownerUserId }
    })
    await recordAudit(req, {
      workspaceId, action: 'sales.lead_reassigned', entityType: 'sales_lead', entityId: leadId,
      before: { ownerUserId: result.previousOwner }, after: { ownerUserId: toUserId, reason, commissionAttribution: attribution },
    })
    return res.json(result.updated)
  } catch (error) {
    return errorResponse(res, error, 'Failed to reassign the lead')
  }
})

// Merge a duplicate (source) into the surviving lead (target). Nothing is deleted: the source stays,
// hidden, pointing at the survivor; activities, quotes and calls move over; the survivor keeps its owner.
salesRoutes.post('/leads/:leadId/merge', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.leads.assign')
    const sourceId = idParam(req.params.leadId, 'Lead not found')
    const body = req.body ?? {}
    const targetId = idParam(body.intoLeadId, 'Target lead not found')
    const reason = requiredText(body.reason, 'reason', 500)
    if (sourceId === targetId) throw new HttpError(400, 'A lead cannot be merged into itself')
    const merged = await db.transaction(async (tx: any) => {
      // Lock in a fixed order so two opposite merges cannot deadlock.
      const ids = [sourceId, targetId].sort()
      const locked = await tx.select().from(salesLeads).where(and(
        eq(salesLeads.workspaceId, workspaceId), inArray(salesLeads.id, ids), isNull(salesLeads.mergedIntoLeadId),
      )).orderBy(salesLeads.id).for('update')
      const source = locked.find((l: { id: string }) => l.id === sourceId)
      const target = locked.find((l: { id: string }) => l.id === targetId)
      if (!source || !target) throw new HttpError(404, 'Lead not found')
      const [wonQuote] = await tx.select({ id: salesQuotes.id }).from(salesQuotes).where(and(
        eq(salesQuotes.workspaceId, workspaceId), eq(salesQuotes.leadId, sourceId), inArray(salesQuotes.status, ['accepted', 'converted']),
      )).limit(1)
      if (wonQuote) throw new HttpError(409, 'A lead with an accepted quotation cannot be merged away')
      await tx.update(salesActivities).set({ leadId: targetId }).where(and(eq(salesActivities.workspaceId, workspaceId), eq(salesActivities.leadId, sourceId)))
      await tx.update(salesQuotes).set({ leadId: targetId }).where(and(eq(salesQuotes.workspaceId, workspaceId), eq(salesQuotes.leadId, sourceId)))
      await tx.update(telephonyCalls).set({ leadId: targetId }).where(and(eq(telephonyCalls.workspaceId, workspaceId), eq(telephonyCalls.leadId, sourceId)))
      // Fill gaps in the survivor only; never overwrite what it already has.
      const fill: Partial<typeof salesLeads.$inferInsert> = { updatedAt: new Date() }
      for (const field of ['email', 'phone', 'website', 'notes', 'source', 'companyDescription', 'scopeOfWork'] as const) {
        if (!target[field] && source[field]) fill[field] = source[field]
      }
      if (!target.nextFollowUpAt && source.nextFollowUpAt) fill.nextFollowUpAt = source.nextFollowUpAt
      const [survivor] = await tx.update(salesLeads).set(fill).where(eq(salesLeads.id, targetId)).returning()
      await tx.update(salesLeads).set({ mergedIntoLeadId: targetId, mergedAt: new Date(), updatedAt: new Date() }).where(eq(salesLeads.id, sourceId))
      const ownersDiffer = source.ownerUserId !== target.ownerUserId
      await tx.insert(salesLeadOwnershipEvents).values({
        workspaceId, leadId: targetId, relatedLeadId: sourceId, eventType: 'merged',
        fromOwnerUserId: source.ownerUserId, toOwnerUserId: target.ownerUserId, changedByUserId: context.userId, reason,
        // If the two records had different owners, the original acquirer's credit needs an explicit decision.
        commissionAttribution: ownersDiffer ? 'review_required' : 'unchanged',
      })
      return survivor
    })
    await recordAudit(req, {
      workspaceId, action: 'sales.lead_merged', entityType: 'sales_lead', entityId: targetId,
      before: { mergedLeadId: sourceId }, after: { survivorId: targetId, reason },
    })
    return res.json(merged)
  } catch (error) {
    return errorResponse(res, error, 'Failed to merge the leads')
  }
})

salesRoutes.get('/leads/:leadId/activities', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.view')
    const leadId = idParam(req.params.leadId, 'Lead not found')
    await ownedLead(workspaceId, leadId)
    const activities = await db.select().from(salesActivities)
      .where(and(eq(salesActivities.workspaceId, workspaceId), eq(salesActivities.leadId, leadId)))
      .orderBy(desc(salesActivities.createdAt))
    return res.json({ activities })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load lead activities')
  }
})

salesRoutes.post('/leads/:leadId/activities', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const leadId = idParam(req.params.leadId, 'Lead not found')
    await ownedLead(workspaceId, leadId)
    const body = req.body ?? {}
    const activityType = enumValue(body.activityType, ACTIVITY_TYPES, 'activity type')
    const [activity] = await db.insert(salesActivities).values({
      workspaceId,
      leadId,
      ownerUserId: context.userId,
      activityType,
      subject: requiredText(body.subject, 'subject'),
      notes: optionalText(body.notes, 'notes'),
      scheduledAt: optionalDate(body.scheduledAt, 'scheduledAt'),
      completedAt: optionalDate(body.completedAt, 'completedAt'),
      outcome: optionalText(body.outcome, 'outcome', 500),
    }).returning()
    await db.update(salesLeads).set({ updatedAt: new Date() })
      .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId)))
    await recordAudit(req, {
      workspaceId,
      action: 'sales.activity_created',
      entityType: 'sales_activity',
      entityId: activity.id,
      after: { leadId, activityType, subject: activity.subject },
    })
    return res.status(201).json(activity)
  } catch (error) {
    return errorResponse(res, error, 'Failed to create lead activity')
  }
})

salesRoutes.patch('/leads/:leadId/activities/:activityId', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const leadId = idParam(req.params.leadId, 'Lead not found')
    const activityId = idParam(req.params.activityId, 'Activity not found')
    await ownedLead(workspaceId, leadId)
    const [activity] = await db.select().from(salesActivities).where(and(
      eq(salesActivities.id, activityId),
      eq(salesActivities.leadId, leadId),
      eq(salesActivities.workspaceId, workspaceId),
    )).limit(1)
    if (!activity) throw new HttpError(404, 'Activity not found')

    const body = req.body ?? {}
    const updates: Partial<typeof salesActivities.$inferInsert> = {}
    if (Object.prototype.hasOwnProperty.call(body, 'subject')) updates.subject = requiredText(body.subject, 'subject')
    if (Object.prototype.hasOwnProperty.call(body, 'notes')) updates.notes = optionalText(body.notes, 'notes')
    if (Object.prototype.hasOwnProperty.call(body, 'scheduledAt')) updates.scheduledAt = optionalDate(body.scheduledAt, 'scheduledAt')
    if (Object.prototype.hasOwnProperty.call(body, 'completedAt')) updates.completedAt = optionalDate(body.completedAt, 'completedAt')
    if (Object.prototype.hasOwnProperty.call(body, 'outcome')) updates.outcome = optionalText(body.outcome, 'outcome', 500)
    if (Object.keys(updates).length === 0) throw new HttpError(400, 'At least one activity field is required')
    const [updated] = await db.update(salesActivities).set(updates)
      .where(and(eq(salesActivities.id, activityId), eq(salesActivities.workspaceId, workspaceId))).returning()
    await recordAudit(req, {
      workspaceId,
      action: 'sales.activity_updated',
      entityType: 'sales_activity',
      entityId: activityId,
      before: { completedAt: activity.completedAt, outcome: activity.outcome },
      after: updates,
    })
    return res.json(updated)
  } catch (error) {
    return errorResponse(res, error, 'Failed to update lead activity')
  }
})

salesRoutes.get('/quotes', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.view')
    const quotes = await db.select().from(salesQuotes).where(eq(salesQuotes.workspaceId, workspaceId))
      .orderBy(desc(salesQuotes.updatedAt)).limit(100)
    const quoteIds = quotes.map((quote: QuoteRow) => quote.id)
    const items = quoteIds.length
      ? await db.select().from(salesQuoteItems).where(and(eq(salesQuoteItems.workspaceId, workspaceId), inArray(salesQuoteItems.quoteId, quoteIds))).orderBy(salesQuoteItems.sortOrder)
      : []
    return res.json({
      quotes: quotes.map((quote: QuoteRow) => ({ ...quote, items: items.filter((item: QuoteItemRow) => item.quoteId === quote.id) })),
      canManage: context.permissions.includes('sales.manage'),
      canApprove: context.permissions.includes('sales.quotes.approve'),
      canConvert: context.permissions.includes('projects.manage'),
    })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load quotations')
  }
})

salesRoutes.post('/quotes', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const body = req.body ?? {}
    const leadId = idParam(body.leadId, 'Lead not found')
    await ownedLead(workspaceId, leadId)
    const title = requiredText(body.title, 'title')
    const clientEmail = emailAddress(body.clientEmail)
    const currency = currencyCode(body.currency)
    const validUntil = body.validUntil == null || body.validUntil === '' ? null : optionalDate(`${body.validUntil}T00:00:00.000Z`, 'validUntil')
    if (validUntil && validUntil.toISOString().slice(0, 10) !== body.validUntil) throw new HttpError(400, 'validUntil must be a valid YYYY-MM-DD date')
    const notes = optionalText(body.notes, 'notes')
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
      throw new HttpError(400, 'A quotation must have between 1 and 100 line items')
    }

    const catalogLines = await fillFromCatalog(workspaceId, currency, body.items)
    const items = catalogLines.map((row: Record<string, unknown> & { serviceId: string | null }, sortOrder: number) => {
      const description = requiredText(row.description, 'item description')
      const quantity = decimalParts(row.quantity, 'quantity', 8, false)
      const unitPrice = decimalParts(row.unitPrice, 'unitPrice', 12, true)
      const amountCents = (quantity.cents * unitPrice.cents + 50n) / 100n
      if (amountCents > 99999999999999n) throw new HttpError(400, 'Quotation line amount exceeds the supported amount')
      return {
        workspaceId,
        serviceId: row.serviceId,
        description,
        quantity: quantity.raw,
        unitPrice: unitPrice.raw,
        amount: centsToDecimal(amountCents),
        amountCents,
        sortOrder,
      }
    })
    const subtotalCents = items.reduce((sum: bigint, item: { amountCents: bigint }) => sum + item.amountCents, 0n)
    if (subtotalCents > 99999999999999n) throw new HttpError(400, 'Quotation subtotal exceeds the supported amount')
    const quote = await db.transaction(async (tx: any) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId + ':quote-number'}))`)
      const [{ issued }] = await tx.select({ issued: sql<number>`count(*)::int` }).from(salesQuotes).where(eq(salesQuotes.workspaceId, workspaceId))
      const quoteNumber = `Q-${new Date().getUTCFullYear()}-${String(issued + 1).padStart(4, '0')}`
      const [created] = await tx.insert(salesQuotes).values({
        workspaceId,
        leadId,
        quoteNumber,
        title,
        clientEmail,
        currency,
        validUntil: validUntil ? validUntil.toISOString().slice(0, 10) : null,
        subtotal: centsToDecimal(subtotalCents),
        notes,
        createdByUserId: context.userId,
      }).returning()
      const createdItems = await tx.insert(salesQuoteItems).values(items.map(({ amountCents: _cents, ...item }: { amountCents: bigint; [k: string]: unknown }) => ({
        ...item,
        quoteId: created.id,
      }))).returning()
      return { ...created, items: createdItems }
    })
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_created',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber, leadId, currency, subtotal: quote.subtotal },
    })
    return res.status(201).json(quote)
  } catch (error) {
    return errorResponse(res, error, 'Failed to create quotation')
  }
})

salesRoutes.patch('/quotes/:quoteId', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const body = req.body ?? {}
    const [current] = await db.select().from(salesQuotes).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
    )).limit(1)
    if (!current) throw new HttpError(404, 'Quotation not found')
    if (!['draft', 'changes_requested'].includes(current.status)) {
      throw new HttpError(409, 'Only draft quotations or quotations returned for changes can be edited')
    }

    const updates: Partial<typeof salesQuotes.$inferInsert> = { updatedAt: new Date() }
    if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = requiredText(body.title, 'title')
    if (Object.prototype.hasOwnProperty.call(body, 'clientEmail')) updates.clientEmail = emailAddress(body.clientEmail)
    if (Object.prototype.hasOwnProperty.call(body, 'currency')) {
      updates.currency = currencyCode(body.currency)
    }
    if (Object.prototype.hasOwnProperty.call(body, 'notes')) updates.notes = optionalText(body.notes, 'notes')
    if (Object.prototype.hasOwnProperty.call(body, 'validUntil')) {
      if (body.validUntil == null || body.validUntil === '') updates.validUntil = null
      else {
        if (typeof body.validUntil !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.validUntil)) {
          throw new HttpError(400, 'validUntil must be a valid YYYY-MM-DD date')
        }
        const date = new Date(`${body.validUntil}T00:00:00.000Z`)
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== body.validUntil) {
          throw new HttpError(400, 'validUntil must be a valid YYYY-MM-DD date')
        }
        updates.validUntil = body.validUntil
      }
    }

    let items: Array<{
      workspaceId: string
      serviceId: string | null
      description: string
      quantity: string
      unitPrice: string
      amount: string
      sortOrder: number
      amountCents: bigint
    }> | null = null
    if (Object.prototype.hasOwnProperty.call(body, 'items')) {
      if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
        throw new HttpError(400, 'A quotation must have between 1 and 100 line items')
      }
      const patchLines = await fillFromCatalog(workspaceId, updates.currency ?? current.currency, body.items)
      items = patchLines.map((row: Record<string, unknown> & { serviceId: string | null }, sortOrder: number) => {
        const quantity = decimalParts(row.quantity, 'quantity', 8, false)
        const unitPrice = decimalParts(row.unitPrice, 'unitPrice', 12, true)
        const amountCents = (quantity.cents * unitPrice.cents + 50n) / 100n
        if (amountCents > 99999999999999n) throw new HttpError(400, 'Quotation line amount exceeds the supported amount')
        return {
          workspaceId,
          serviceId: row.serviceId,
          description: requiredText(row.description, 'item description'),
          quantity: quantity.raw,
          unitPrice: unitPrice.raw,
          amount: centsToDecimal(amountCents),
          amountCents,
          sortOrder,
        }
      })
      const subtotalCents = (items as Array<{ amountCents: bigint }>).reduce((sum: bigint, item) => sum + item.amountCents, 0n)
      if (subtotalCents > 99999999999999n) throw new HttpError(400, 'Quotation subtotal exceeds the supported amount')
      updates.subtotal = centsToDecimal(subtotalCents)
    }
    if (Object.keys(updates).length === 1 && items === null) {
      throw new HttpError(400, 'At least one quotation field is required')
    }

    const updated = await db.transaction(async (tx: any) => {
      const [saved] = await tx.update(salesQuotes).set(updates).where(and(
        eq(salesQuotes.id, quoteId),
        eq(salesQuotes.workspaceId, workspaceId),
        inArray(salesQuotes.status, ['draft', 'changes_requested']),
      )).returning()
      if (!saved) throw new HttpError(409, 'Quotation status changed; reload before editing')
      if (items) {
        await tx.delete(salesQuoteItems).where(and(
          eq(salesQuoteItems.workspaceId, workspaceId),
          eq(salesQuoteItems.quoteId, quoteId),
        ))
        const savedItems = await tx.insert(salesQuoteItems).values(items.map(({ amountCents: _cents, ...item }: { amountCents: bigint; [k: string]: unknown }) => ({
          ...item,
          quoteId,
        }))).returning()
        return { ...saved, items: savedItems }
      }
      const savedItems = await tx.select().from(salesQuoteItems).where(and(
        eq(salesQuoteItems.workspaceId, workspaceId),
        eq(salesQuoteItems.quoteId, quoteId),
      )).orderBy(salesQuoteItems.sortOrder)
      return { ...saved, items: savedItems }
    })
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_updated',
      entityType: 'sales_quote',
      entityId: quoteId,
      before: { title: current.title, currency: current.currency, subtotal: current.subtotal },
      after: { title: updated.title, currency: updated.currency, subtotal: updated.subtotal, clientEmail: updated.clientEmail },
    })
    return res.json(updated)
  } catch (error) {
    return errorResponse(res, error, 'Failed to update quotation')
  }
})

salesRoutes.post('/quotes/:quoteId/submit-for-approval', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const [quote] = await db.update(salesQuotes).set({
      status: 'pending_approval',
      submittedAt: new Date(),
      approvedByUserId: null,
      approvedAt: null,
      reviewNote: null,
      updatedAt: new Date(),
    }).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
      inArray(salesQuotes.status, ['draft', 'changes_requested']),
    )).returning()
    if (!quote) throw new HttpError(409, 'Only draft quotations or quotations returned for changes can be submitted')
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_submitted_for_approval',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber },
    })
    return res.json(quote)
  } catch (error) {
    return errorResponse(res, error, 'Failed to submit quotation')
  }
})

salesRoutes.post('/quotes/:quoteId/approve', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.quotes.approve')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const [quote] = await db.update(salesQuotes).set({
      status: 'approved',
      approvedByUserId: context.userId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
      eq(salesQuotes.status, 'pending_approval'),
    )).returning()
    if (!quote) throw new HttpError(409, 'Only a quotation awaiting approval can be approved')
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_approved',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber },
    })
    return res.json(quote)
  } catch (error) {
    return errorResponse(res, error, 'Failed to approve quotation')
  }
})

salesRoutes.post('/quotes/:quoteId/request-changes', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.quotes.approve')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const reason = requiredText(req.body?.reason, 'reason', 1000)
    const [quote] = await db.update(salesQuotes).set({
      status: 'changes_requested',
      approvedByUserId: context.userId,
      approvedAt: new Date(),
      reviewNote: reason,
      updatedAt: new Date(),
    }).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
      eq(salesQuotes.status, 'pending_approval'),
    )).returning()
    if (!quote) throw new HttpError(409, 'Only a quotation awaiting approval can be returned for changes')
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_changes_requested',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber, reason },
    })
    return res.json(quote)
  } catch (error) {
    return errorResponse(res, error, 'Failed to return quotation for changes')
  }
})

salesRoutes.post('/quotes/:quoteId/send', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.manage')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const [quote] = await db.update(salesQuotes).set({
      status: 'sent',
      sentAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
      eq(salesQuotes.status, 'approved'),
    )).returning()
    if (!quote) throw new HttpError(409, 'Quotation must be approved before it can be marked as sent')
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_sent',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber },
    })
    // If the client already has an account for this company, they are told in the app as well. (Sending the quotation itself stays manual.)
    const [clientUser] = await db.select({ userId: users.id }).from(users).innerJoin(memberships, sql`${memberships.userId} = ${users.id}::text`)
      .where(and(sql`lower(${users.email}) = ${quote.clientEmail.toLowerCase()}`, eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), eq(memberships.role, 'client'))).limit(1)
    if (clientUser) await notifyUsers(workspaceId, [clientUser.userId], { audience: 'client', type: 'sales', title: 'You have a new quotation', body: `${quote.quoteNumber}: ${quote.title}`, entityType: 'sales_quote', entityId: quote.id })
    return res.json({ ...quote, delivery: 'manual' })
  } catch (error) {
    return errorResponse(res, error, 'Failed to mark quotation as sent')
  }
})

salesRoutes.get('/client/quotes', async (req, res) => {
  try {
    const { workspaceId, email } = await authorizeClient(req)
    const quotes = await db.select().from(salesQuotes).where(and(
      eq(salesQuotes.workspaceId, workspaceId),
      eq(salesQuotes.clientEmail, email),
      inArray(salesQuotes.status, ['sent', 'accepted', 'declined', 'converted']),
    )).orderBy(desc(salesQuotes.sentAt))
    const quoteIds = quotes.map((quote: QuoteRow) => quote.id)
    const items = quoteIds.length
      ? await db.select().from(salesQuoteItems).where(and(
        eq(salesQuoteItems.workspaceId, workspaceId),
        inArray(salesQuoteItems.quoteId, quoteIds),
      )).orderBy(salesQuoteItems.sortOrder)
      : []
    return res.json({ quotes: quotes.map((quote: QuoteRow) => ({
      id: quote.id,
      quoteNumber: quote.quoteNumber,
      title: quote.title,
      currency: quote.currency,
      status: quote.status,
      validUntil: quote.validUntil,
      subtotal: quote.subtotal,
      notes: quote.notes,
      sentAt: quote.sentAt,
      acceptedAt: quote.acceptedAt,
      clientResponseNote: quote.clientResponseNote,
      items: items.filter((item: QuoteItemRow) => item.quoteId === quote.id).map((item: QuoteItemRow) => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        amount: item.amount,
      })),
    })) })
  } catch (error) {
    return errorResponse(res, error, 'Failed to load client quotations')
  }
})

salesRoutes.post('/client/quotes/:quoteId/decision', async (req, res) => {
  try {
    const { workspaceId, context, email } = await authorizeClient(req)
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const decision = enumValue(req.body?.decision, ['accepted', 'declined'] as const, 'quotation decision')
    const note = decision === 'declined' ? requiredText(req.body?.note, 'note', 1000) : optionalText(req.body?.note, 'note', 1000)
    const [quote] = await db.update(salesQuotes).set({
      status: decision,
      acceptedByUserId: decision === 'accepted' ? context.userId : null,
      acceptedAt: decision === 'accepted' ? new Date() : null,
      clientResponseNote: note,
      updatedAt: new Date(),
    }).where(and(
      eq(salesQuotes.id, quoteId),
      eq(salesQuotes.workspaceId, workspaceId),
      eq(salesQuotes.clientEmail, email),
      eq(salesQuotes.status, 'sent'),
    )).returning()
    if (!quote) throw new HttpError(404, 'Quotation not found or no longer awaiting a client decision')
    await recordAudit(req, {
      workspaceId,
      action: decision === 'accepted' ? 'sales.quote_client_accepted' : 'sales.quote_client_declined',
      entityType: 'sales_quote',
      entityId: quote.id,
      after: { quoteNumber: quote.quoteNumber, decision, note },
    })
    // The people who wrote and approved the quotation, and who owns the lead, hear about the decision straight away.
    const [lead] = quote.leadId ? await db.select({ ownerUserId: salesLeads.ownerUserId }).from(salesLeads).where(eq(salesLeads.id, quote.leadId)).limit(1) : []
    const team = [...new Set([quote.createdByUserId, quote.approvedByUserId, lead?.ownerUserId].filter((id): id is string => !!id && id !== context.userId))]
    await notifyUsers(workspaceId, team, { type: 'sales', title: decision === 'accepted' ? 'A client accepted a quotation' : 'A client declined a quotation', body: `${quote.quoteNumber}: ${quote.title}${decision === 'declined' && note ? ` (${note})` : ''}`, entityType: 'sales_quote', entityId: quote.id })
    return res.json({ id: quote.id, status: quote.status, acceptedAt: quote.acceptedAt })
  } catch (error) {
    return errorResponse(res, error, 'Failed to record client quotation decision')
  }
})

salesRoutes.post('/quotes/:quoteId/convert-to-project', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'projects.manage')
    const quoteId = idParam(req.params.quoteId, 'Quotation not found')
    const result = await db.transaction(async (tx: any) => {
      const [quote] = await tx.select().from(salesQuotes).where(and(
        eq(salesQuotes.id, quoteId),
        eq(salesQuotes.workspaceId, workspaceId),
      )).limit(1)
      if (!quote) throw new HttpError(404, 'Quotation not found')
      if (quote.status !== 'accepted') throw new HttpError(409, 'Only a client-accepted quotation can create a project')
      if (quote.projectId) throw new HttpError(409, 'This quotation has already created a project')

      const [lead] = await tx.select().from(salesLeads).where(and(
        eq(salesLeads.id, quote.leadId),
        eq(salesLeads.workspaceId, workspaceId),
      )).limit(1)
      if (!lead) throw new HttpError(409, 'The quotation lead no longer exists')

      const [existingClient] = await tx.select({ id: clients.id, status: clients.status }).from(clients)
        .where(and(eq(clients.workspaceId, workspaceId), eq(clients.email, quote.clientEmail))).limit(1)
      if (existingClient && existingClient.status !== 'active') {
        throw new HttpError(409, 'The quotation client record is inactive')
      }
      const isNewClient = !existingClient
      const clientId = existingClient?.id ?? (await tx.insert(clients).values({
        workspaceId,
        name: lead.clientName,
        company: lead.companyName,
        email: quote.clientEmail,
        ownerUserId: context.userId,
      }).returning({ id: clients.id }))[0].id
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId + ':project-number'}))`)
      const [{ existing: projectCount }] = await tx.select({ existing: sql<number>`count(*)::int` }).from(projects).where(eq(projects.workspaceId, workspaceId))
      const projectNumber = `PRJ-${String(projectCount + 1).padStart(4, '0')}`
      const [project] = await tx.insert(projects).values({
        workspaceId,
        clientId,
        name: quote.title,
        projectNumber,
        status: 'planning',
        budget: quote.subtotal,
        ownerUserId: context.userId,
        metadata: { source: 'accepted_quote', quoteId: quote.id, quoteNumber: quote.quoteNumber, currency: quote.currency },
      }).returning()
      // Who won this client is recorded once, here, so later projects and payments can be attributed without guessing.
      // Existing clients without a record are left alone: they predate the commission engine.
      if (isNewClient) {
        await recordClientAcquisition(tx, { workspaceId, clientId, leadId: lead.id, firstProjectId: project.id, fallbackOwnerUserId: lead.ownerUserId })
      }
      await tx.insert(projectAccess).values({
        workspaceId,
        projectId: project.id,
        userId: context.userId,
        accessRole: 'manager',
      })
      const clientUsers = await tx.select({ userId: memberships.userId }).from(memberships)
        .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
        .where(and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.role, 'client'),
          eq(memberships.status, 'active'),
          sql`lower(${users.email}) = ${quote.clientEmail}`,
        ))
      if (!clientUsers.length) throw new HttpError(409, 'The accepted client must have an active portal account before project conversion')
      await tx.insert(projectAccess).values(clientUsers.map((clientUser: { userId: string }) => ({
        workspaceId,
        projectId: project.id,
        userId: clientUser.userId,
        accessRole: 'client',
      }))).onConflictDoNothing()
      const [convertedQuote] = await tx.update(salesQuotes).set({
        status: 'converted',
        clientId,
        projectId: project.id,
        updatedAt: new Date(),
      }).where(and(
        eq(salesQuotes.id, quote.id),
        eq(salesQuotes.workspaceId, workspaceId),
        eq(salesQuotes.status, 'accepted'),
        isNull(salesQuotes.projectId),
      )).returning()
      if (!convertedQuote) throw new HttpError(409, 'Quotation was converted by another request')
      await tx.update(salesLeads).set({ stage: 'won', updatedAt: new Date() })
        .where(and(eq(salesLeads.id, lead.id), eq(salesLeads.workspaceId, workspaceId)))
      return { quote: convertedQuote, project: { id: project.id, projectNumber }, clientId, clientAccessGranted: clientUsers.length > 0 }
    })
    await recordAudit(req, {
      workspaceId,
      action: 'sales.quote_converted_to_project',
      entityType: 'sales_quote',
      entityId: quoteId,
      after: { projectId: result.project.id, clientId: result.clientId, projectNumber: result.project.projectNumber },
    })
    await recordAudit(req, {
      workspaceId,
      action: 'project.created_from_quote',
      entityType: 'project',
      entityId: result.project.id,
      after: { quoteId, clientId: result.clientId, projectNumber: result.project.projectNumber },
    })
    // The services sold on the quotation bring their project templates (tasks and deliverables) with them. A template that cannot be applied
    // (archived, empty) never undoes the conversion: it is reported so someone can add the work by hand.
    const templates = await applyServiceTemplates({ workspaceId, quoteId, projectId: result.project.id, userId: context.userId })
    if (templates.applied.length) {
      await recordAudit(req, { workspaceId, action: 'project.templates_from_quote', entityType: 'project', entityId: result.project.id, after: { quoteId, templates: templates.applied } })
    }
    return res.status(201).json({ ...result, templates })
  } catch (error) {
    return errorResponse(res, error, 'Failed to convert quotation to project')
  }
})
