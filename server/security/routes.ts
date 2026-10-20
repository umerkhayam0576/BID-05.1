import { Router } from 'express'
import type { Request, Response } from 'express'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { ApprovalError } from '../approvals/engine'
import { AUTOMATIONS, definition, listEffective, resetSettings, saveSettings, view } from './automations'

/** Company automation settings: what runs, and with which numbers. Mounted at /api/automations. Reading needs security.audit or governance.manage; changing needs governance.manage. */
export const automationRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request, write: boolean) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ApprovalError(403, 'Permission denied: staff only')
  if (write) assertPermission(ctx, 'governance.manage')
  else if (!(ctx.permissions.includes('governance.manage') || ctx.permissions.includes('security.audit'))) throw new ApprovalError(403, 'Permission denied: governance.manage')
  return { workspaceId, ctx }
}

function fail(res: Response, error: unknown, fallback: string) {
  const e = error as { status?: number; message?: string }
  if (error instanceof ApprovalError || (typeof e?.status === 'number' && e.status < 500)) return res.status(e.status as number).json({ error: e.message })
  const message = e?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

automationRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, false)
    return res.json({ automations: await listEffective(workspaceId, 'company'), canEdit: ctx.permissions.includes('governance.manage') })
  } catch (error) { return fail(res, error, 'Could not load automation settings') }
})

automationRoutes.put('/:key', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, true)
    const def = definition(req.params.key)
    if (!def || def.scope !== 'company') throw new ApprovalError(404, 'Unknown automation')
    const before = (await listEffective(workspaceId, 'company')).find((a) => a.key === def.key)
    const saved = await saveSettings(workspaceId, def.key, { enabled: req.body?.enabled, params: req.body?.params }, ctx.userId)
    await recordAudit(req, { workspaceId, action: 'automation.settings_changed', entityType: 'automation', actorRole: ctx.role.code, before: { enabled: before?.enabled, params: before?.params }, after: { key: def.key, enabled: saved.enabled, params: saved.params }, reason: 'Automation settings changed' })
    return res.json({ automation: view(def, saved) })
  } catch (error) { return fail(res, error, 'Could not save the automation') }
})

// Back to the built-in defaults.
automationRoutes.delete('/:key', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, true)
    const def = definition(req.params.key)
    if (!def || def.scope !== 'company') throw new ApprovalError(404, 'Unknown automation')
    await resetSettings(workspaceId, def.key)
    await recordAudit(req, { workspaceId, action: 'automation.settings_reset', entityType: 'automation', actorRole: ctx.role.code, after: { key: def.key }, reason: 'Automation settings returned to the defaults' })
    return res.json({ reset: true })
  } catch (error) { return fail(res, error, 'Could not reset the automation') }
})

export const automationKeys = AUTOMATIONS.map((a) => a.key)
