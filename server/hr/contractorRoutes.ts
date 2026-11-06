import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { contractorInvoices, contractors, projects } from '../db/app-schema'

export const contractorRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TAX_FORM_STATUSES = ['missing', 'received', 'expired']
const INVOICE_NEXT: Record<string, string[]> = {
  submitted: ['approved', 'rejected'],
  approved: ['paid', 'rejected'],
  rejected: [],
  paid: [],
}

class ContractorError extends Error { constructor(public status: number, message: string) { super(message) } }

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ContractorError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ContractorError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ContractorError) return res.status(error.status).json({ error: error.message })
  if (error instanceof Error && error.message === 'Authentication required') return res.status(401).json({ error: error.message })
  if (error instanceof Error && (error.message.startsWith('Permission denied') || error.message === 'Active workspace membership required')) return res.status(403).json({ error: error.message })
  console.error('[contractors]', fallback, error instanceof Error ? error.message : error)
  return res.status(500).json({ error: fallback })
}

function text(value: unknown, label: string, max: number, required = false): string | null {
  if (value == null || value === '') {
    if (required) throw new ContractorError(400, `${label} is required`)
    return null
  }
  if (typeof value !== 'string') throw new ContractorError(400, `${label} must be text`)
  const trimmed = value.trim()
  if (required && !trimmed) throw new ContractorError(400, `${label} is required`)
  if (trimmed.length > max) throw new ContractorError(400, `${label} is too long`)
  return trimmed || null
}

function money(value: unknown, label: string, { allowZero = false } = {}): string {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || (!allowZero && number === 0) || number > 1e11) {
    throw new ContractorError(400, `${label} must be ${allowZero ? 'zero or more' : 'more than zero'}`)
  }
  return number.toFixed(2)
}

function currency(value: unknown): string {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(code)) throw new ContractorError(400, 'currency must be a 3-letter code')
  return code
}

function date(value: unknown, label: string, required = false): string | null {
  if (value == null || value === '') {
    if (required) throw new ContractorError(400, `${label} is required`)
    return null
  }
  const day = typeof value === 'string' ? value.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new ContractorError(400, `${label} must be a valid YYYY-MM-DD date`)
  return day
}

function id(value: unknown, label: string): string {
  const found = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(found)) throw new ContractorError(404, `${label} not found`)
  return found
}

contractorRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.view')
    const people = await db.select().from(contractors).where(eq(contractors.workspaceId, workspaceId)).orderBy(desc(contractors.createdAt)).limit(500)
    const invoices = await db.select().from(contractorInvoices).where(eq(contractorInvoices.workspaceId, workspaceId)).orderBy(desc(contractorInvoices.invoiceDate), desc(contractorInvoices.createdAt)).limit(1000)
    const projectRows = await db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.workspaceId, workspaceId))
    const projectNames = new Map(projectRows.map((row: { id: string; name: string }) => [row.id, row.name]))
    res.json({
      canManage: ctx.permissions.includes('hr.employees.manage'),
      contractors: people,
      invoices: invoices.map((invoice: typeof contractorInvoices.$inferSelect) => ({ ...invoice, projectName: invoice.projectId ? projectNames.get(invoice.projectId) ?? null : null })),
    })
  } catch (error) {
    fail(res, error, 'Could not load contractors')
  }
})

contractorRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const taxFormStatus = typeof req.body?.taxFormStatus === 'string' ? req.body.taxFormStatus : 'missing'
    if (!TAX_FORM_STATUSES.includes(taxFormStatus)) throw new ContractorError(400, 'Invalid tax form status')
    const [created] = await db.insert(contractors).values({
      workspaceId,
      name: text(req.body?.name, 'Name', 160, true)!,
      discipline: text(req.body?.discipline, 'Specialty', 200) ?? '',
      activeProject: text(req.body?.activeProject, 'Active project', 200),
      email: text(req.body?.email, 'Email', 200),
      phone: text(req.body?.phone, 'Phone', 60),
      hourlyRate: money(req.body?.hourlyRate ?? 0, 'Hourly rate', { allowZero: true }),
      currency: currency(req.body?.currency ?? 'USD'),
      taxFormStatus,
      taxFormExpiresOn: date(req.body?.taxFormExpiresOn, 'Tax form expiry'),
      notes: text(req.body?.notes, 'Notes', 2000),
      createdByUserId: ctx.userId,
      updatedByUserId: ctx.userId,
    }).returning()
    await recordAudit(req, { workspaceId, action: 'contractor.created', entityType: 'contractor', entityId: created.id, after: { name: created.name, hourlyRate: created.hourlyRate, currency: created.currency } })
    res.status(201).json(created)
  } catch (error) {
    fail(res, error, 'Could not add the contractor')
  }
})

contractorRoutes.patch('/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const contractorId = id(req.params.id, 'Contractor')
    const [existing] = await db.select().from(contractors).where(and(eq(contractors.id, contractorId), eq(contractors.workspaceId, workspaceId))).limit(1)
    if (!existing) throw new ContractorError(404, 'Contractor not found')
    const body = req.body ?? {}
    const patch: Partial<typeof contractors.$inferInsert> = { updatedByUserId: ctx.userId, updatedAt: new Date() }
    if ('name' in body) patch.name = text(body.name, 'Name', 160, true)!
    if ('discipline' in body) patch.discipline = text(body.discipline, 'Specialty', 200) ?? ''
    if ('activeProject' in body) patch.activeProject = text(body.activeProject, 'Active project', 200)
    if ('email' in body) patch.email = text(body.email, 'Email', 200)
    if ('phone' in body) patch.phone = text(body.phone, 'Phone', 60)
    if ('notes' in body) patch.notes = text(body.notes, 'Notes', 2000)
    if ('hourlyRate' in body) patch.hourlyRate = money(body.hourlyRate, 'Hourly rate', { allowZero: true })
    if ('currency' in body) patch.currency = currency(body.currency)
    if ('taxFormExpiresOn' in body) patch.taxFormExpiresOn = date(body.taxFormExpiresOn, 'Tax form expiry')
    if ('taxFormStatus' in body) {
      if (!TAX_FORM_STATUSES.includes(body.taxFormStatus)) throw new ContractorError(400, 'Invalid tax form status')
      patch.taxFormStatus = body.taxFormStatus
    }
    if ('status' in body) {
      if (body.status !== 'active' && body.status !== 'ended') throw new ContractorError(400, 'Status must be active or ended')
      patch.status = body.status
    }
    const [updated] = await db.update(contractors).set(patch).where(and(eq(contractors.id, contractorId), eq(contractors.workspaceId, workspaceId))).returning()
    await recordAudit(req, { workspaceId, action: 'contractor.updated', entityType: 'contractor', entityId: contractorId, before: { status: existing.status, hourlyRate: existing.hourlyRate, taxFormStatus: existing.taxFormStatus }, after: { status: updated.status, hourlyRate: updated.hourlyRate, taxFormStatus: updated.taxFormStatus } })
    res.json(updated)
  } catch (error) {
    fail(res, error, 'Could not update the contractor')
  }
})

contractorRoutes.post('/:id/invoices', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const contractorId = id(req.params.id, 'Contractor')
    const [contractor] = await db.select().from(contractors).where(and(eq(contractors.id, contractorId), eq(contractors.workspaceId, workspaceId))).limit(1)
    if (!contractor) throw new ContractorError(404, 'Contractor not found')
    if (contractor.status === 'ended') throw new ContractorError(409, 'This contractor has ended; reactivate them before adding an invoice')
    const hours = req.body?.hours == null || req.body.hours === '' ? '0.00' : money(req.body.hours, 'Hours', { allowZero: true })
    const amount = req.body?.amount == null || req.body.amount === ''
      ? (Number(hours) > 0 ? (Number(hours) * Number(contractor.hourlyRate)).toFixed(2) : '')
      : money(req.body.amount, 'Amount')
    if (!amount || Number(amount) <= 0) throw new ContractorError(400, 'Amount must be more than zero')
    let projectId: string | null = null
    if (req.body?.projectId) {
      projectId = id(req.body.projectId, 'Project')
      const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1)
      if (!project) throw new ContractorError(404, 'Project not found')
    }
    const [created] = await db.insert(contractorInvoices).values({
      workspaceId,
      contractorId,
      projectId,
      invoiceNumber: text(req.body?.invoiceNumber, 'Invoice number', 80),
      description: text(req.body?.description, 'Description', 500) ?? '',
      hours,
      amount,
      currency: req.body?.currency ? currency(req.body.currency) : contractor.currency,
      invoiceDate: date(req.body?.invoiceDate, 'Invoice date', true)!,
      createdByUserId: ctx.userId,
    }).returning()
    await recordAudit(req, { workspaceId, action: 'contractor.invoice_added', entityType: 'contractor_invoice', entityId: created.id, after: { contractorId, amount: created.amount, currency: created.currency, hours: created.hours } })
    res.status(201).json(created)
  } catch (error) {
    fail(res, error, 'Could not add the invoice')
  }
})

contractorRoutes.patch('/invoices/:invoiceId', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const invoiceId = id(req.params.invoiceId, 'Invoice')
    const next = typeof req.body?.status === 'string' ? req.body.status : ''
    const [existing] = await db.select().from(contractorInvoices).where(and(eq(contractorInvoices.id, invoiceId), eq(contractorInvoices.workspaceId, workspaceId))).limit(1)
    if (!existing) throw new ContractorError(404, 'Invoice not found')
    if (!(INVOICE_NEXT[existing.status] ?? []).includes(next)) throw new ContractorError(409, `An invoice that is ${existing.status} cannot become ${next || 'that'}`)
    const [updated] = await db.update(contractorInvoices).set({
      status: next,
      approvedByUserId: next === 'approved' ? ctx.userId : existing.approvedByUserId,
      paidAt: next === 'paid' ? new Date() : existing.paidAt,
      updatedAt: new Date(),
    }).where(and(eq(contractorInvoices.id, invoiceId), eq(contractorInvoices.workspaceId, workspaceId), eq(contractorInvoices.status, existing.status))).returning()
    if (!updated) throw new ContractorError(409, 'This invoice was just changed by someone else; reload and try again')
    await recordAudit(req, { workspaceId, action: `contractor.invoice_${next}`, entityType: 'contractor_invoice', entityId: invoiceId, before: { status: existing.status }, after: { status: next, amount: existing.amount, currency: existing.currency } })
    res.json(updated)
  } catch (error) {
    fail(res, error, 'Could not update the invoice')
  }
})
