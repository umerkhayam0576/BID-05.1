import { Router } from 'express'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { clients, contracts, projects } from '../db/app-schema'
import { HttpError, context, fail } from './routes'

/** Contracts: the agreement with a client (terms, value, dates) and where it stands. Staff only; writing needs clients.manage. */
export const contractRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const realDate = (value: unknown): string | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const d = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value
}
// Where a contract may go next. Anything not listed is refused, so a contract cannot skip being signed.
const NEXT: Record<string, string[]> = {
  draft: ['sent', 'signed', 'terminated'], sent: ['draft', 'signed', 'terminated'], signed: ['active', 'terminated'],
  active: ['completed', 'terminated'], completed: [], terminated: [],
}

async function canRead(req: Parameters<typeof context>[0]) {
  const c = await context(req)
  if (c.isClient) throw new HttpError(403, 'Permission denied: clients.view')
  const p = c.ctx.permissions
  if (!p.includes('clients.view') && !p.includes('clients.manage') && !p.includes('projects.manage')) throw new HttpError(403, 'Permission denied: clients.view')
  return c
}

async function checkLinks(workspaceId: string, clientId: string | null, projectId: string | null) {
  if (clientId) {
    if (!UUID.test(clientId)) throw new HttpError(400, 'Unknown client')
    const [row] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), eq(clients.workspaceId, workspaceId))).limit(1)
    if (!row) throw new HttpError(400, 'Unknown client')
  }
  if (projectId) {
    if (!UUID.test(projectId)) throw new HttpError(400, 'Unknown project')
    const [row] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1)
    if (!row) throw new HttpError(400, 'Unknown project')
  }
}

contractRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId } = await canRead(req)
    const rows = await db.select({ c: contracts, clientName: clients.name, projectName: projects.name }).from(contracts)
      .leftJoin(clients, eq(clients.id, contracts.clientId)).leftJoin(projects, eq(projects.id, contracts.projectId))
      .where(eq(contracts.workspaceId, workspaceId)).orderBy(desc(contracts.createdAt)).limit(500)
    const today = new Date().toISOString().slice(0, 10)
    const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
    const list = rows.map((r: { c: typeof contracts.$inferSelect; clientName: string | null; projectName: string | null }) => ({
      ...r.c, clientName: r.clientName, projectName: r.projectName,
      pastEnd: r.c.status === 'active' && !!r.c.endDate && r.c.endDate < today,
      endingSoon: r.c.status === 'active' && !!r.c.endDate && r.c.endDate >= today && r.c.endDate <= soon,
    }))
    res.json({ contracts: list, next: NEXT })
  } catch (error) { fail(res, error, 'Unable to load contracts') }
})

function parseFields(body: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {}
  if (!partial || body.title !== undefined) { const t = text(body.title, 200); if (!t) throw new HttpError(400, 'A contract needs a title'); out.title = t }
  if (body.contractNumber !== undefined) out.contractNumber = text(body.contractNumber, 60) || null
  if (body.terms !== undefined) out.terms = text(body.terms, 20000) || null
  if (body.currency !== undefined) { const c = text(body.currency, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(c)) throw new HttpError(400, 'Currency must be a 3-letter code'); out.currency = c }
  if (body.value !== undefined) { const v = Number(body.value); if (!Number.isFinite(v) || v < 0) throw new HttpError(400, 'Value must be zero or more'); out.value = v.toFixed(2) }
  for (const key of ['startDate', 'endDate'] as const) {
    if (body[key] === undefined) continue
    if (body[key] === null || body[key] === '') out[key] = null
    else { const d = realDate(body[key]); if (!d) throw new HttpError(400, `${key} must be a real date (YYYY-MM-DD)`); out[key] = d }
  }
  return out
}

contractRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'clients.manage')
    const fields = parseFields(req.body ?? {}, false)
    const clientId = text(req.body?.clientId, 64) || null
    const projectId = text(req.body?.projectId, 64) || null
    await checkLinks(workspaceId, clientId, projectId)
    if (fields.startDate && fields.endDate && String(fields.endDate) < String(fields.startDate)) throw new HttpError(400, 'The end date cannot be before the start date')
    const [row] = await db.insert(contracts).values({ workspaceId, clientId, projectId, createdByUserId: ctx.userId, ...fields } as typeof contracts.$inferInsert).returning()
    await recordAudit(req, { workspaceId, action: 'contract.created', entityType: 'contract', entityId: row.id, after: { title: row.title, clientId, projectId, value: row.value } })
    res.status(201).json({ contract: { id: row.id, status: row.status } })
  } catch (error) { fail(res, error, 'Unable to create the contract') }
})

async function load(req: Parameters<typeof context>[0]) {
  const c = await context(req)
  assertPermission(c.ctx, 'clients.manage')
  const id = text(req.params.contractId, 64)
  if (!UUID.test(id)) throw new HttpError(404, 'Contract not found')
  const [row] = await db.select().from(contracts).where(and(eq(contracts.id, id), eq(contracts.workspaceId, c.workspaceId))).limit(1)
  if (!row) throw new HttpError(404, 'Contract not found')
  return { ...c, row }
}

contractRoutes.patch('/:contractId', async (req, res) => {
  try {
    const { workspaceId, row } = await load(req)
    // Once signed, the terms are the agreement: they are changed by a new contract, not by editing this one.
    if (!['draft', 'sent'].includes(row.status)) throw new HttpError(409, 'A signed contract cannot be edited. Create a new one for changes.')
    const fields = parseFields(req.body ?? {}, true)
    const clientId = req.body?.clientId !== undefined ? text(req.body.clientId, 64) || null : row.clientId
    const projectId = req.body?.projectId !== undefined ? text(req.body.projectId, 64) || null : row.projectId
    await checkLinks(workspaceId, clientId, projectId)
    const start = (fields.startDate !== undefined ? fields.startDate : row.startDate) as string | null
    const end = (fields.endDate !== undefined ? fields.endDate : row.endDate) as string | null
    if (start && end && end < start) throw new HttpError(400, 'The end date cannot be before the start date')
    await db.update(contracts).set({ ...fields, clientId, projectId, updatedAt: new Date() } as Partial<typeof contracts.$inferInsert>).where(eq(contracts.id, row.id))
    await recordAudit(req, { workspaceId, action: 'contract.updated', entityType: 'contract', entityId: row.id, before: { title: row.title, value: row.value }, after: fields })
    res.json({ contract: { id: row.id } })
  } catch (error) { fail(res, error, 'Unable to update the contract') }
})

contractRoutes.post('/:contractId/status', async (req, res) => {
  try {
    const { workspaceId, row } = await load(req)
    const to = text(req.body?.status, 20)
    if (!(NEXT[row.status] ?? []).includes(to)) throw new HttpError(409, `A ${row.status} contract cannot become ${to || 'that'}`)
    const patch: Partial<typeof contracts.$inferInsert> = { status: to, updatedAt: new Date() }
    if (to === 'signed') {
      const signedBy = text(req.body?.signedByName, 160)
      if (!signedBy) throw new HttpError(400, 'Say who signed it')
      patch.signedAt = new Date(); patch.signedByName = signedBy
    }
    if (to === 'active' && !row.startDate && (!row.endDate || row.endDate >= new Date().toISOString().slice(0, 10))) patch.startDate = new Date().toISOString().slice(0, 10)
    await db.update(contracts).set(patch).where(and(eq(contracts.id, row.id), eq(contracts.status, row.status)))
    await recordAudit(req, { workspaceId, action: `contract.${to}`, entityType: 'contract', entityId: row.id, before: { status: row.status }, after: { status: to, signedByName: patch.signedByName } })
    res.json({ contract: { id: row.id, status: to } })
  } catch (error) { fail(res, error, 'Unable to change the contract') }
})
