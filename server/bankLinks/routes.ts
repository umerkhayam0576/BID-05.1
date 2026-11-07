import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, ne } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { bankLinks } from '../db/app-schema'
import { requireStepUp } from '../mobile/service'
import { rateLimit } from '../middleware/rateLimit'
import { plaidConfigured } from './plaid'
import { assertCompanyActive, CompanyNotApprovedError } from '../platform/companyStatus'
import { BankLinkError, completeLink, disconnectLink, safeRedirect, startLink, syncLink } from './service'

/** Live bank connections. Mounted at /api/bank-links. Connecting or removing a bank needs integration rights; looking needs finance rights. */
export const bankLinkRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof CompanyNotApprovedError) return res.status(403).json({ error: error.message, code: error.code })
  if (error instanceof BankLinkError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function access(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new BankLinkError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new BankLinkError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new BankLinkError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}

async function loadLink(req: Request, workspaceId: string) {
  const id = String(req.params.id)
  if (!UUID.test(id)) throw new BankLinkError(404, 'Bank connection not found')
  const [row] = await db.select().from(bankLinks).where(and(eq(bankLinks.id, id), eq(bankLinks.workspaceId, workspaceId))).limit(1)
  if (!row) throw new BankLinkError(404, 'Bank connection not found')
  return row
}

const publicLink = (l: typeof bankLinks.$inferSelect) => ({ id: l.id, institutionName: l.institutionName, status: l.status, lastSyncAt: l.lastSyncAt, lastError: l.lastError, lastAdded: l.lastAdded, createdAt: l.createdAt })

bankLinkRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    if (!['finance.view', 'finance.manage'].some((p) => ctx.permissions.includes(p))) throw new BankLinkError(403, 'Permission denied: finance.view')
    const rows = await db.select().from(bankLinks).where(and(eq(bankLinks.workspaceId, workspaceId), ne(bankLinks.status, 'disconnected'), ne(bankLinks.status, 'pending'))).orderBy(desc(bankLinks.createdAt))
    return res.json({ configured: plaidConfigured(), canManage: ctx.permissions.includes('integrations.manage'), links: rows.map(publicLink) })
  } catch (error) { return fail(res, error, 'Could not load bank connections') }
})

bankLinkRoutes.post('/link-token', requireStepUp, rateLimit({ name: 'bank-link', windowMs: 3_600_000, max: 10 }), async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    assertPermission(ctx, 'integrations.manage')
    await assertCompanyActive(workspaceId, 'connect a bank')
    const out = await startLink({ workspaceId, userId: ctx.userId, redirect: safeRedirect(req.body?.redirect) })
    await recordAudit(req, { workspaceId, action: 'bank_link.started', entityType: 'bank_link', entityId: out.linkId })
    return res.json(out)
  } catch (error) { return fail(res, error, 'Could not start the bank connection') }
})

/** The person is back from the bank's page. If they finished, the connection becomes live and the first payments are fetched. */
bankLinkRoutes.post('/:id/complete', async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    assertPermission(ctx, 'integrations.manage')
    const link = await loadLink(req, workspaceId)
    const done = await completeLink(link, ctx.userId)
    if (!done.connected) return res.json({ connected: false })
    let synced: { added: number; skipped: number } | null = null
    try { synced = await syncLink(done.link) } catch { /* the schedule will try again; connecting itself worked */ }
    return res.json({ connected: true, link: publicLink((await loadLink(req, workspaceId))), synced })
  } catch (error) { return fail(res, error, 'Could not finish the bank connection') }
})

bankLinkRoutes.post('/:id/sync', rateLimit({ name: 'bank-sync', windowMs: 3_600_000, max: 30 }), async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    assertPermission(ctx, 'finance.manage')
    const link = await loadLink(req, workspaceId)
    const result = await syncLink(link)
    return res.json({ ...result, link: publicLink(await loadLink(req, workspaceId)) })
  } catch (error) { return fail(res, error, 'Could not fetch the latest payments') }
})

bankLinkRoutes.post('/:id/disconnect', requireStepUp, async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    assertPermission(ctx, 'integrations.manage')
    const link = await loadLink(req, workspaceId)
    await disconnectLink(link, ctx.userId)
    await recordAudit(req, { workspaceId, action: 'bank_link.removed', entityType: 'bank_link', entityId: link.id, after: { institution: link.institutionName } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not disconnect the bank') }
})
