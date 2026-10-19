import { and, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import { memberships, notifications, users } from '../db/app-schema'
import { BlockedError, enqueue, registerHandler } from './queue'
import { emailConfigured, isDeliverableAddress, sendEmail } from './email'

/**
 * Job handlers.
 *  notify: writes the in-app notification (always) and, when asked, queues one email per recipient.
 *  email:  sends one email. The in-app notification never depends on it, so an email outage loses nothing important.
 * Both only ever reach ACTIVE INTERNAL members of the job's own company; a person who left or a client is skipped.
 */

export interface NotifyPayload {
  recipientUserIds: string[]
  type: string
  title: string
  body: string
  entityType?: string
  entityId?: string
  email?: boolean
}

async function activeStaff(workspaceId: string, userIds: string[]): Promise<string[]> {
  if (!userIds.length) return []
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client'), inArray(memberships.userId, userIds)))
  return rows.map((row: { userId: string }) => row.userId)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerJobHandlers() {
  registerHandler('notify', async (job) => {
    const payload = job.payload as unknown as NotifyPayload
    if (!job.workspaceId) throw Object.assign(new Error('A notification job needs a workspace'), { fatal: true })
    const recipients = await activeStaff(job.workspaceId, Array.from(new Set(payload.recipientUserIds ?? [])))
    if (!recipients.length) return
    await db.insert(notifications).values(recipients.map((recipientUserId) => ({
      workspaceId: job.workspaceId,
      recipientUserId,
      type: payload.type,
      title: payload.title.slice(0, 200),
      body: payload.body.slice(0, 500),
      entityType: payload.entityType ?? null,
      entityId: payload.entityId && UUID.test(payload.entityId) ? payload.entityId : null,
    })))
    if (payload.email) {
      const base = (process.env.APP_URL || '').replace(/\/+$/, '')
      for (const userId of recipients) {
        // Deterministic key: if this handler is retried after a partial failure, no second email is queued.
        await enqueue({
          workspaceId: job.workspaceId, kind: 'email', dedupeKey: `email:${job.dedupeKey}:${userId}`,
          payload: { userId, subject: payload.title, text: `${payload.body}${base ? `\n\nOpen the portal: ${base}` : ''}` },
        })
      }
    }
  })

  registerHandler('email', async (job) => {
    const payload = job.payload as { userId: string; subject: string; text: string }
    if (!job.workspaceId) throw Object.assign(new Error('An email job needs a workspace'), { fatal: true })
    if (!(await activeStaff(job.workspaceId, [payload.userId])).length) return
    // Nothing is sent, and nothing is lost: the job waits until an administrator configures email, then can be re-queued.
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, payload.userId)).limit(1)
    if (!user?.email || !isDeliverableAddress(user.email)) throw new BlockedError('This person has no valid email address on file')
    await sendEmail({ to: user.email, subject: payload.subject, text: payload.text })
  })
}
