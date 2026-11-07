import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { getAuthenticatedUserId } from '../auth/middleware'
import { resolveAuthorizationContext } from '../auth/authorization'
import { auditLogs, securityEvents, supportAccessGrants } from '../db/app-schema'
import { recordAudit } from '../audit/auditLog'
import { ApprovalError, cancelRequest } from '../approvals/engine'
import { listEffective, PLATFORM, resetSettings, saveSettings } from '../security/automations'
import { platformIdentityWithMfa } from '../platform/access'
import { diagnostics, isPlatformSupport, requestSupportAccess } from './service'

/** Platform support access. Mounted at /api/support-access. */
export const supportRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function supportUser(req: Request) {
  const userId = getAuthenticatedUserId(req)
  // Either listed by the operator (PLATFORM_SUPPORT_USER_IDS) or holding a platform role with two-step sign-in set up.
  if (!isPlatformSupport(userId) && !(await platformIdentityWithMfa(userId))) throw new ApprovalError(403, 'Permission denied: platform support only')
  return userId
}

async function companyOversight(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!UUID.test(workspaceId)) throw new ApprovalError(400, 'workspaceId is required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (!(ctx.permissions.includes('governance.manage') || ctx.permissions.includes('security.audit'))) throw new ApprovalError(403, 'Permission denied: governance.manage')
  return { workspaceId, ctx }
}

// --- the support person's side

// Platform-level record of refused requests by people outside the company they aimed at, and probing patterns found by the scheduled watcher.
supportRoutes.get('/security-events', async (req, res) => {
  try {
    await supportUser(req)
    const type = typeof req.query.eventType === 'string' && ['access_denied', 'probing_pattern'].includes(req.query.eventType) ? req.query.eventType : null
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500)
    const events = await db.select().from(securityEvents).where(type ? eq(securityEvents.eventType, type) : undefined).orderBy(desc(securityEvents.createdAt)).limit(limit)
    return res.json({ events })
  } catch (error) { return fail(res, error, 'Could not load security events') }
})

// Platform-wide automation settings (for example how many companies count as probing). Platform support only.
supportRoutes.get('/automation-settings', async (req, res) => {
  try { await supportUser(req); return res.json({ automations: await listEffective(PLATFORM, 'platform') }) } catch (error) { return fail(res, error, 'Could not load settings') }
})

supportRoutes.put('/automation-settings/:key', async (req, res) => {
  try {
    const userId = await supportUser(req)
    if (!['probing'].includes(req.params.key)) throw new ApprovalError(404, 'Unknown automation')
    return res.json({ automation: await saveSettings(PLATFORM, req.params.key, { enabled: req.body?.enabled, params: req.body?.params }, userId) })
  } catch (error) {
    const e = error as { status?: number; message?: string }
    if (!(error instanceof ApprovalError) && typeof e?.status === 'number' && e.status < 500) return res.status(e.status).json({ error: e.message })
    return fail(res, error, 'Could not save the setting')
  }
})

supportRoutes.delete('/automation-settings/:key', async (req, res) => {
  try {
    await supportUser(req)
    if (!['probing'].includes(req.params.key)) throw new ApprovalError(404, 'Unknown automation')
    await resetSettings(PLATFORM, req.params.key)
    return res.json({ reset: true })
  } catch (error) { return fail(res, error, 'Could not reset the setting') }
})

supportRoutes.get('/mine', async (req, res) => {
  try {
    const userId = await supportUser(req)
    return res.json({ grants: await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.supportUserId, userId)).orderBy(desc(supportAccessGrants.createdAt)).limit(100) })
  } catch (error) { return fail(res, error, 'Could not load your requests') }
})

supportRoutes.post('/requests', async (req, res) => {
  try {
    const userId = await supportUser(req)
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : ''
    if (!UUID.test(workspaceId)) throw new ApprovalError(400, 'workspaceId is required')
    return res.status(201).json(await requestSupportAccess({ supportUserId: userId, workspaceId, reason: req.body?.reason, hours: req.body?.hours, actor: { userId, role: 'PLATFORM_SUPPORT', req } }))
  } catch (error) { return fail(res, error, 'Could not request access') }
})

supportRoutes.post('/grants/:id/cancel', async (req, res) => {
  try {
    const userId = await supportUser(req)
    const [grant] = await db.select().from(supportAccessGrants).where(and(eq(supportAccessGrants.id, idParam(req.params.id)), eq(supportAccessGrants.supportUserId, userId))).limit(1)
    if (!grant || !grant.approvalRequestId) throw new ApprovalError(404, 'Not found')
    if (grant.status !== 'requested') throw new ApprovalError(409, `A request that is ${grant.status} cannot be cancelled`)
    await cancelRequest({ workspaceId: grant.workspaceId, requestId: grant.approvalRequestId, actorUserId: userId, reason: 'Cancelled by support' }, { userId, role: 'PLATFORM_SUPPORT', req })
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel') }
})

// Allowed only while the company's grant is active and unexpired. Every call is written to the company's audit trail.
supportRoutes.get('/grants/:id/diagnostics', async (req, res) => {
  try {
    const userId = await supportUser(req)
    const [grant] = await db.select().from(supportAccessGrants).where(and(eq(supportAccessGrants.id, idParam(req.params.id)), eq(supportAccessGrants.supportUserId, userId))).limit(1)
    if (!grant) throw new ApprovalError(404, 'Not found')
    if (grant.status !== 'active' || !grant.expiresAt || grant.expiresAt <= new Date()) throw new ApprovalError(403, 'This access is not active. The company has not approved it, or it has ended or been revoked.')
    await recordAudit(req, { workspaceId: grant.workspaceId, action: 'support_access.used', entityType: 'support_grant', entityId: grant.id, actorRole: 'PLATFORM_SUPPORT', source: 'admin', correlationId: grant.approvalRequestId, reason: 'Viewed technical diagnostics' })
    return res.json({ expiresAt: grant.expiresAt, diagnostics: await diagnostics(grant.workspaceId) })
  } catch (error) { return fail(res, error, 'Could not load diagnostics') }
})

// --- the company's side

supportRoutes.get('/grants', async (req, res) => {
  try {
    const { workspaceId } = await companyOversight(req)
    const grants = await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.workspaceId, workspaceId)).orderBy(desc(supportAccessGrants.createdAt)).limit(100) as Array<typeof supportAccessGrants.$inferSelect>
    const uses = await db.select({ correlationId: auditLogs.correlationId, count: sql<number>`count(*)::int`, last: sql<string>`max(${auditLogs.createdAt})` }).from(auditLogs).where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, 'support_access.used'))).groupBy(auditLogs.correlationId)
    return res.json({ grants: grants.map((g) => ({ ...g, uses: uses.find((u: { correlationId: string | null }) => u.correlationId === g.approvalRequestId)?.count ?? 0, lastUsedAt: uses.find((u: { correlationId: string | null }) => u.correlationId === g.approvalRequestId)?.last ?? null })) })
  } catch (error) { return fail(res, error, 'Could not load support access') }
})

// The company can end support access at any moment.
supportRoutes.post('/grants/:id/revoke', async (req, res) => {
  try {
    const { workspaceId, ctx } = await companyOversight(req)
    const [row] = await db.update(supportAccessGrants).set({ status: 'revoked', revokedByUserId: ctx.userId, revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(supportAccessGrants.id, idParam(req.params.id)), eq(supportAccessGrants.workspaceId, workspaceId), sql`${supportAccessGrants.status} in ('active', 'requested')`)).returning()
    if (!row) throw new ApprovalError(404, 'Active or pending access not found')
    await recordAudit(req, { workspaceId, action: 'support_access.revoked', entityType: 'support_grant', entityId: row.id, actorRole: ctx.role.code, correlationId: row.approvalRequestId, reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : null })
    return res.json({ grant: row })
  } catch (error) { return fail(res, error, 'Could not revoke access') }
})
