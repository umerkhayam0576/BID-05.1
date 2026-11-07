import { Router } from 'express'
import type { Request, Response } from 'express'
import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { hashSessionToken, normalizeEmail } from '../auth/service'
import { clients, jobs, memberships, projectAccess, projects, users, workspaceInvitations } from '../db/app-schema'
import { enqueue } from '../jobs/queue'
import { isDeliverableAddress } from '../jobs/email'
import { assertCompanyActive, CompanyNotApprovedError } from '../platform/companyStatus'
import { encryptSecret, secretStorageAvailable } from '../telephony/crypto'

/**
 * Client portal onboarding: invite a client contact to a client record, see who is invited / active, resend, revoke.
 * The invitation is the existing secure one (random token, only its hash is stored, single use, 7 days) tied to a client
 * and to specific projects, so a contact only ever receives access to what they were invited to.
 * Mounted at /api/clients.
 */
export const clientPortalRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INVITE_DAYS = 7

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof CompanyNotApprovedError) return res.status(403).json({ error: error.message, code: error.code })
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function context(req: Request, write: boolean) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new HttpError(403, 'Permission denied: staff only')
  if (write) assertPermission(ctx, 'clients.manage')
  else if (!ctx.permissions.includes('clients.view') && !ctx.permissions.includes('clients.manage')) throw new HttpError(403, 'Permission denied: clients.view')
  return { workspaceId, ctx }
}

const idParam = (value: unknown, label: string) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(v)) throw new HttpError(404, label)
  return v
}

async function clientOf(workspaceId: string, clientId: string) {
  const [client] = await db.select().from(clients).where(and(eq(clients.workspaceId, workspaceId), eq(clients.id, clientId))).limit(1)
  if (!client) throw new HttpError(404, 'Client not found')
  return client
}

/** Stops an invitation's email from being sent and removes the stored (encrypted) link from the queue. */
async function cancelInvitationEmail(executor: any, workspaceId: string, invitationId: string) {
  await executor.update(jobs).set({ status: 'dead', payload: { invitationId, cancelled: true }, lastError: 'Invitation was replaced or revoked', finishedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.dedupeKey, `invite-email:${invitationId}`), inArray(jobs.status, ['queued', 'failed', 'blocked'])))
}

type EmailState = 'sent' | 'waiting' | 'failed' | 'not_queued' | 'cancelled'

function emailState(job: { status: string; lastError: string | null } | undefined): EmailState {
  if (!job) return 'not_queued'
  if (job.status === 'succeeded') return 'sent'
  if (job.status === 'dead') return job.lastError?.includes('replaced or revoked') ? 'cancelled' : 'failed'
  if (job.status === 'blocked') return 'waiting'
  return 'waiting'
}

interface Created { invitation: typeof workspaceInvitations.$inferSelect; token: string; emailQueued: boolean; emailNote: string | null }

async function createInvitation(args: { workspaceId: string; clientId: string; email: string; name: string | null; projectIds?: string[]; invitedByUserId: string }): Promise<Created> {
  const { workspaceId, clientId } = args
  const clientProjects = await db.select({ id: projects.id, status: projects.status }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.clientId, clientId), ne(projects.status, 'cancelled')))
  const allowed = new Set(clientProjects.map((p: { id: string }) => p.id))
  const wanted = args.projectIds && args.projectIds.length ? args.projectIds : Array.from(allowed)
  if (wanted.some((id) => !allowed.has(id))) throw new HttpError(400, 'Every project must belong to this client')

  const token = randomBytes(32).toString('base64url')
  const created = await db.transaction(async (tx: any) => {
    // One live invitation per contact: a new one (resend) replaces any pending one.
    const [accepted] = await tx.select({ id: workspaceInvitations.id }).from(workspaceInvitations).where(and(
      eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, clientId), eq(workspaceInvitations.email, args.email), eq(workspaceInvitations.status, 'accepted'),
    )).limit(1)
    if (accepted) throw new HttpError(409, 'This contact already has portal access. Change their project access instead of inviting again.')
    const pending = await tx.update(workspaceInvitations).set({ status: 'revoked' }).where(and(
      eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, clientId), eq(workspaceInvitations.email, args.email), eq(workspaceInvitations.status, 'pending'),
    )).returning({ id: workspaceInvitations.id })
    for (const old of pending) await cancelInvitationEmail(tx, workspaceId, old.id)
    const [invitation] = await tx.insert(workspaceInvitations).values({
      workspaceId, invitedByUserId: args.invitedByUserId, email: args.email, role: 'client', name: args.name, clientId, projectIds: wanted,
      tokenHash: hashSessionToken(token), status: 'pending', expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
    }).returning()
    let emailQueued = false
    let emailNote: string | null = null
    if (secretStorageAvailable()) {
      // The link travels to the job worker encrypted and is erased once the email is sent; it is never stored in plain text.
      emailQueued = await enqueue({ workspaceId, kind: 'invitation_email', dedupeKey: `invite-email:${invitation.id}`, payload: { invitationId: invitation.id, tokenEnc: encryptSecret(token) } }, tx)
    } else {
      emailNote = 'The server has no INTEGRATION_ENCRYPTION_KEY, so the invitation email cannot be queued safely. Share the link yourself.'
    }
    return { invitation, emailQueued, emailNote }
  })
  return { ...created, token }
}

const publicInvitation = (row: typeof workspaceInvitations.$inferSelect) => ({
  id: row.id, email: row.email, name: row.name, status: row.status, expiresAt: row.expiresAt, createdAt: row.createdAt, acceptedAt: row.acceptedAt, projectIds: row.projectIds,
})

function appLink(token: string) {
  const base = (process.env.APP_URL || '').replace(/\/+$/, '')
  return base ? `${base}/?invite=${encodeURIComponent(token)}` : `/?invite=${encodeURIComponent(token)}`
}

// Portal status for every client, for the clients list.
clientPortalRoutes.get('/portal-status', async (req, res) => {
  try {
    const { workspaceId } = await context(req, false)
    const rows = await db.select().from(workspaceInvitations).where(and(eq(workspaceInvitations.workspaceId, workspaceId), sql`${workspaceInvitations.clientId} is not null`)).orderBy(desc(workspaceInvitations.createdAt))
    const now = Date.now()
    const byClient: Record<string, { status: string; contacts: number; active: number }> = {}
    for (const row of rows as Array<typeof workspaceInvitations.$inferSelect>) {
      const entry = (byClient[row.clientId!] ??= { status: 'not_invited', contacts: 0, active: 0 })
      entry.contacts += 1
      if (row.status === 'accepted') entry.active += 1
      const live = row.status === 'pending' && row.expiresAt.getTime() > now
      if (entry.active > 0) entry.status = 'active'
      else if (live) entry.status = 'invited'
      else if (entry.status === 'not_invited') entry.status = row.status === 'revoked' ? 'revoked' : 'expired'
    }
    return res.json({ statuses: byClient })
  } catch (error) { return fail(res, error, 'Could not load portal status') }
})

clientPortalRoutes.get('/:clientId/portal', async (req, res) => {
  try {
    const { workspaceId } = await context(req, false)
    const client = await clientOf(workspaceId, idParam(req.params.clientId, 'Client not found'))
    const invitations = await db.select().from(workspaceInvitations).where(and(eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, client.id))).orderBy(desc(workspaceInvitations.createdAt))
    const jobRows = invitations.length ? await db.select({ key: jobs.dedupeKey, status: jobs.status, lastError: jobs.lastError }).from(jobs)
      .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.dedupeKey, invitations.map((i: { id: string }) => `invite-email:${i.id}`)))) : []
    const clientProjects = await db.select({ id: projects.id, name: projects.name, status: projects.status }).from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.clientId, client.id)))
    const accepted = invitations.filter((i: typeof workspaceInvitations.$inferSelect) => i.status === 'accepted' && i.acceptedByUserId)
    const activeMembers = accepted.length ? await db.select({ userId: memberships.userId, status: memberships.status }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, accepted.map((i: typeof workspaceInvitations.$inferSelect) => i.acceptedByUserId!)))) : []
    const access = accepted.length ? await db.select({ userId: projectAccess.userId, projectId: projectAccess.projectId }).from(projectAccess)
      .where(and(eq(projectAccess.workspaceId, workspaceId), eq(projectAccess.accessRole, 'client'), inArray(projectAccess.userId, accepted.map((i: typeof workspaceInvitations.$inferSelect) => i.acceptedByUserId!)))) : []
    const now = Date.now()
    return res.json({
      client: { id: client.id, name: client.name, company: client.company, email: client.email },
      projects: clientProjects,
      contacts: invitations.map((i: typeof workspaceInvitations.$inferSelect) => {
        const member = activeMembers.find((m: { userId: string }) => m.userId === i.acceptedByUserId)
        const expired = i.status === 'pending' && i.expiresAt.getTime() <= now
        return {
          ...publicInvitation(i),
          state: i.status === 'accepted' ? (member?.status === 'active' ? 'active' : 'access_removed') : expired ? 'expired' : i.status,
          userId: i.acceptedByUserId,
          grantedProjectIds: i.acceptedByUserId ? access.filter((a: { userId: string }) => a.userId === i.acceptedByUserId).map((a: { projectId: string }) => a.projectId) : [],
          email_delivery: emailState(jobRows.find((j: { key: string }) => j.key === `invite-email:${i.id}`)),
        }
      }),
    })
  } catch (error) { return fail(res, error, 'Could not load the client portal') }
})

clientPortalRoutes.post('/:clientId/invite', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, true)
    await assertCompanyActive(workspaceId, 'invite clients')
    const client = await clientOf(workspaceId, idParam(req.params.clientId, 'Client not found'))
    if (client.status !== 'active') throw new HttpError(409, 'The client record is not active')
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : ''
    if (!email || !isDeliverableAddress(email)) throw new HttpError(400, 'A valid email address is required')
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 160) : null
    const projectIds = Array.isArray(req.body?.projectIds) ? req.body.projectIds.filter((p: unknown): p is string => typeof p === 'string' && UUID.test(p)) : undefined
    if (Array.isArray(req.body?.projectIds) && projectIds && projectIds.length !== req.body.projectIds.length) throw new HttpError(400, 'Invalid project selection')
    // Staff cannot be turned into clients by invitation.
    const [existingUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
    if (existingUser) {
      const [member] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, existingUser.id), eq(memberships.status, 'active'))).limit(1)
      if (member && member.role !== 'client') throw new HttpError(409, 'That email belongs to a member of your company, not a client')
    }
    const created = await createInvitation({ workspaceId, clientId: client.id, email, name, projectIds, invitedByUserId: ctx.userId })
    await recordAudit(req, { workspaceId, action: 'client.portal_invited', entityType: 'client', entityId: client.id, after: { email, projectIds: created.invitation.projectIds, emailQueued: created.emailQueued } })
    return res.status(201).json({
      invitation: publicInvitation(created.invitation),
      emailQueued: created.emailQueued,
      // Only handed back when the system cannot email it: a link nobody can receive would be useless.
      inviteUrl: created.emailQueued ? null : appLink(created.token),
      note: created.emailNote ?? 'The invitation email is queued. If email is not configured yet it waits, and nothing is lost.',
    })
  } catch (error) { return fail(res, error, 'Could not create the invitation') }
})

clientPortalRoutes.post('/:clientId/invitations/:id/resend', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, true)
    await assertCompanyActive(workspaceId, 'invite clients')
    const client = await clientOf(workspaceId, idParam(req.params.clientId, 'Client not found'))
    const [old] = await db.select().from(workspaceInvitations).where(and(eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, client.id), eq(workspaceInvitations.id, idParam(req.params.id, 'Invitation not found')))).limit(1)
    if (!old) throw new HttpError(404, 'Invitation not found')
    if (old.status === 'accepted') throw new HttpError(409, 'This contact has already joined')
    const created = await createInvitation({ workspaceId, clientId: client.id, email: old.email, name: old.name, projectIds: (old.projectIds as string[]).filter((p) => UUID.test(p)), invitedByUserId: ctx.userId })
    await recordAudit(req, { workspaceId, action: 'client.portal_reinvited', entityType: 'client', entityId: client.id, after: { email: old.email, replaced: old.id } })
    return res.status(201).json({ invitation: publicInvitation(created.invitation), emailQueued: created.emailQueued, inviteUrl: created.emailQueued ? null : appLink(created.token), note: created.emailNote })
  } catch (error) { return fail(res, error, 'Could not resend the invitation') }
})

clientPortalRoutes.post('/:clientId/invitations/:id/revoke', async (req, res) => {
  try {
    const { workspaceId } = await context(req, true)
    const client = await clientOf(workspaceId, idParam(req.params.clientId, 'Client not found'))
    const id = idParam(req.params.id, 'Invitation not found')
    const revoked = await db.transaction(async (tx: any) => {
      const [row] = await tx.update(workspaceInvitations).set({ status: 'revoked' }).where(and(
        eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, client.id), eq(workspaceInvitations.id, id), eq(workspaceInvitations.status, 'pending'),
      )).returning({ id: workspaceInvitations.id })
      if (row) await cancelInvitationEmail(tx, workspaceId, id)
      return row
    })
    if (!revoked) throw new HttpError(404, 'Pending invitation not found')
    await recordAudit(req, { workspaceId, action: 'client.portal_invitation_revoked', entityType: 'client', entityId: client.id, after: { invitationId: id } })
    return res.json({ revoked: true })
  } catch (error) { return fail(res, error, 'Could not revoke the invitation') }
})

// Removes a joined contact's access to this client's projects. Their account, and anything else in the company, is untouched.
clientPortalRoutes.post('/:clientId/contacts/:userId/revoke-access', async (req, res) => {
  try {
    const { workspaceId } = await context(req, true)
    const client = await clientOf(workspaceId, idParam(req.params.clientId, 'Client not found'))
    const userId = String(req.params.userId)
    const [joined] = await db.select({ id: workspaceInvitations.id }).from(workspaceInvitations).where(and(
      eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.clientId, client.id), eq(workspaceInvitations.acceptedByUserId, userId), eq(workspaceInvitations.status, 'accepted'),
    )).limit(1)
    if (!joined) throw new HttpError(404, 'Contact not found')
    const clientProjectIds = (await db.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.clientId, client.id)))).map((p: { id: string }) => p.id)
    const removed = clientProjectIds.length ? await db.delete(projectAccess).where(and(eq(projectAccess.workspaceId, workspaceId), eq(projectAccess.userId, userId), eq(projectAccess.accessRole, 'client'), inArray(projectAccess.projectId, clientProjectIds))).returning({ id: projectAccess.id }) : []
    await recordAudit(req, { workspaceId, action: 'client.portal_access_removed', entityType: 'client', entityId: client.id, after: { userId, projectsRemoved: removed.length } })
    return res.json({ projectsRemoved: removed.length })
  } catch (error) { return fail(res, error, 'Could not remove access') }
})
