import { createReadStream } from 'node:fs'
import { Router } from 'express'
import type { Request, Response } from 'express'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { verifyPassword } from '../auth/service'
import { recordAudit } from '../audit/auditLog'
import { userCredentials, workspaces } from '../db/app-schema'
import { rateLimit } from '../middleware/rateLimit'
import { cancelDeletion, currentDeletion, graceDays, requestDeletion } from './deletion'
import { DataRightsError, exportKeepDays, listExports, openExport, startExport } from './export'

/**
 * A company's rights over its own data: take a complete copy, and have the company erased. Only the company's OWNER may do either, and each needs the owner's
 * password again (so a signed-in laptop left open is not enough). Mounted at /api/data-rights.
 */
export const dataRightsRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const byUser = (req: Request) => req.auth?.userId ?? ''
const tries = rateLimit({ name: 'data-rights', windowMs: 900_000, max: 10, keyOf: byUser })

async function ownerContext(req: Request, { asOwner = true } = {}) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new DataRightsError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new DataRightsError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  const role = String(ctx.membershipRole).toLowerCase()
  if (asOwner ? role !== 'owner' : !['owner', 'admin'].includes(role)) throw new DataRightsError(403, 'Only the owner of the company can do this')
  return { workspaceId, userId: ctx.userId, isOwner: role === 'owner' }
}

async function confirmPassword(userId: string, password: unknown) {
  const [credential] = typeof password === 'string' && password ? await db.select({ hash: userCredentials.passwordHash }).from(userCredentials).where(eq(userCredentials.userId, userId)).limit(1) : []
  if (!credential || !(await verifyPassword(password as string, credential.hash))) throw new DataRightsError(403, 'Your password is not right.')
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof DataRightsError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[data-rights]', message)
  return res.status(500).json({ error: fallback })
}

// What is going on: the copies made, and any deletion waiting. Owners and admins may look (admins are told if a deletion is coming); only owners may act.
dataRightsRoutes.get('/', async (req, res) => {
  try {
    const c = await ownerContext(req, { asOwner: false })
    const deletion = await currentDeletion(c.workspaceId)
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, c.workspaceId)).limit(1)
    res.json({
      companyName: company?.name ?? '', canAct: c.isOwner, graceDays: graceDays(), keepDays: exportKeepDays(),
      exports: c.isOwner ? await listExports(c.workspaceId) : [],
      deletion: deletion ? { id: deletion.id, requestedAt: deletion.requestedAt, scheduledFor: deletion.scheduledFor, onHold: deletion.onHold, reason: deletion.reason } : null,
    })
  } catch (error) { fail(res, error, 'Could not load your data settings') }
})

dataRightsRoutes.post('/exports', tries, async (req, res) => {
  try {
    const c = await ownerContext(req)
    await confirmPassword(c.userId, req.body?.password)
    const row = await startExport(c.workspaceId, c.userId)
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'data.export_requested', entityType: 'company_export', entityId: row.id })
    res.status(202).json({ id: row.id })
  } catch (error) { fail(res, error, 'Could not start the copy') }
})

dataRightsRoutes.get('/exports/:id/download', async (req, res) => {
  try {
    const c = await ownerContext(req)
    const { file, name, row } = await openExport(c.workspaceId, req.params.id)
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'data.export_downloaded', entityType: 'company_export', entityId: row.id })
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
    res.setHeader('Cache-Control', 'no-store')
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  } catch (error) { fail(res, error, 'Could not download the copy') }
})

dataRightsRoutes.post('/deletion', tries, async (req, res) => {
  try {
    const c = await ownerContext(req)
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, c.workspaceId)).limit(1)
    const typed = typeof req.body?.confirmName === 'string' ? req.body.confirmName.trim().toLowerCase() : ''
    if (!company || typed !== company.name.trim().toLowerCase()) throw new DataRightsError(400, 'Type the company name exactly as shown to confirm.')
    await confirmPassword(c.userId, req.body?.password)
    const row = await requestDeletion(c.workspaceId, c.userId, req.body?.reason)
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'data.deletion_requested', entityType: 'company_deletion', entityId: row.id, after: { scheduledFor: row.scheduledFor } })
    res.status(201).json({ id: row.id, scheduledFor: row.scheduledFor })
  } catch (error) { fail(res, error, 'Could not schedule the deletion') }
})

dataRightsRoutes.post('/deletion/cancel', tries, async (req, res) => {
  try {
    const c = await ownerContext(req)
    await confirmPassword(c.userId, req.body?.password)
    const result = await cancelDeletion(c.workspaceId, c.userId)
    await recordAudit(req, { workspaceId: c.workspaceId, action: 'data.deletion_cancelled', entityType: 'company_deletion' })
    res.json(result)
  } catch (error) { fail(res, error, 'Could not cancel the deletion') }
})
