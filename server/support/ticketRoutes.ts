import { Router } from 'express'
import type { Request, Response } from 'express'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { rateLimit } from '../middleware/rateLimit'
import { companyReply, companySetClosed, createTicket, getForCompany, listForCompany, TicketError } from './tickets'

/**
 * A company's help requests to Refay Management. Any employee may ask; owners and admins see all of their company's requests, everyone else only their own.
 * Clients of a company never use this. Mounted at /api/support-requests.
 */
export const supportRequestRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new TicketError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new TicketError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (String(ctx.membershipRole).toLowerCase() === 'client') throw new TicketError(403, 'Permission denied: staff only')
  const sees: 'all' | 'own' = ['owner', 'admin'].includes(String(ctx.membershipRole).toLowerCase()) ? 'all' : 'own'
  return { workspaceId, userId: ctx.userId, sees }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof TicketError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[support]', message)
  return res.status(500).json({ error: fallback })
}

const byUser = (req: Request) => req.auth?.userId ?? ''

supportRequestRoutes.get('/', async (req, res) => {
  try { const c = await context(req); res.json({ requests: await listForCompany(c.workspaceId, c.userId, c.sees), seesAll: c.sees === 'all' }) } catch (error) { fail(res, error, 'Could not load your requests') }
})

supportRequestRoutes.post('/', rateLimit({ name: 'support-create', windowMs: 3_600_000, max: 10, keyOf: byUser }), async (req, res) => {
  try {
    const c = await context(req)
    const ticket = await createTicket(c.workspaceId, c.userId, { subject: req.body?.subject, category: req.body?.category, body: req.body?.body })
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'support.request_created', entityType: 'support_request', entityId: ticket.id, after: { subject: ticket.subject, category: ticket.category } })
    res.status(201).json({ id: ticket.id })
  } catch (error) { fail(res, error, 'Could not send your request') }
})

supportRequestRoutes.get('/:id', async (req, res) => {
  try { const c = await context(req); res.json(await getForCompany(c.workspaceId, req.params.id, c.userId, c.sees)) } catch (error) { fail(res, error, 'Could not load the request') }
})

supportRequestRoutes.post('/:id/reply', rateLimit({ name: 'support-reply', windowMs: 3_600_000, max: 60, keyOf: byUser }), async (req, res) => {
  try { const c = await context(req); res.status(201).json(await companyReply(c.workspaceId, req.params.id, c.userId, c.sees, req.body?.body)) } catch (error) { fail(res, error, 'Could not send your reply') }
})

supportRequestRoutes.post('/:id/close', async (req, res) => {
  try {
    const c = await context(req)
    const result = await companySetClosed(c.workspaceId, req.params.id, c.userId, c.sees, true)
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'support.request_closed', entityType: 'support_request', entityId: req.params.id })
    res.json(result)
  } catch (error) { fail(res, error, 'Could not close the request') }
})

supportRequestRoutes.post('/:id/reopen', async (req, res) => {
  try { const c = await context(req); res.json(await companySetClosed(c.workspaceId, req.params.id, c.userId, c.sees, false)) } catch (error) { fail(res, error, 'Could not reopen the request') }
})
