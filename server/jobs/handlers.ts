import { and, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import { deliveryEvents, entityInvitations, jobs, memberships, notifications, projectAccess, users, workspaceInvitations, workspaces } from '../db/app-schema'
import { BlockedError, enqueue, registerHandler } from './queue'
import { MAX_EMAIL_ATTACHMENT_BYTES, emailConfigured, isDeliverableAddress, sendEmail } from './email'
import type { EmailAttachment } from './email'
import { deliverableVersions } from '../db/app-schema'
import { mediaTypeForFileName, openStoredFile } from '../projects/fileStorage'
import { decryptSecret } from '../telephony/crypto'
import { runExecution } from '../approvals/engine'
import { pushToUsers } from '../mobile/push'
import { deliveryPlan } from '../communications/preferences'
import { sendSms, smsConfigured, toE164 } from './sms'
import { registerStatementHandler } from '../statements/service'
import { registerPersonalStatementHandler } from '../statements/personal'
import { userProfiles } from '../db/app-schema'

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

/** The file of a delivered version, read for attaching to an email, or nothing when it is too big or missing. */
async function deliveredFile(workspaceId: string, deliverableId: string, version: number): Promise<EmailAttachment[]> {
  const [row] = await db.select().from(deliverableVersions).where(and(eq(deliverableVersions.workspaceId, workspaceId), eq(deliverableVersions.deliverableId, deliverableId), eq(deliverableVersions.version, version))).limit(1)
  if (!row?.storageRef || (row.fileSizeBytes ?? 0) > MAX_EMAIL_ATTACHMENT_BYTES) return []
  try {
    const chunks: Buffer[] = []
    for await (const chunk of await openStoredFile(row.storageRef)) chunks.push(Buffer.from(chunk))
    return [{ filename: row.fileName, content: Buffer.concat(chunks), contentType: row.mediaType ?? mediaTypeForFileName(row.fileName) }]
  } catch { return [] }
}

async function activeStaff(workspaceId: string, userIds: string[]): Promise<string[]> {
  if (!userIds.length) return []
  const rows = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client'), inArray(memberships.userId, userIds)))
  return rows.map((row: { userId: string }) => row.userId)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerJobHandlers() {
  registerStatementHandler()
  registerPersonalStatementHandler()
  registerHandler('notify', async (job) => {
    const payload = job.payload as unknown as NotifyPayload
    if (!job.workspaceId) throw Object.assign(new Error('A notification job needs a workspace'), { fatal: true })
    const everyone = await activeStaff(job.workspaceId, Array.from(new Set(payload.recipientUserIds ?? [])))
    // Each person's own choices for this kind of notice (in the app, push to the phone, email).
    const plan = await deliveryPlan(job.workspaceId, everyone, payload.type)
    const recipients = plan.inApp
    if (!recipients.length && !(payload.email && plan.email.length)) return
    if (recipients.length) await db.insert(notifications).values(recipients.map((recipientUserId) => ({
      workspaceId: job.workspaceId,
      recipientUserId,
      type: payload.type,
      title: payload.title.slice(0, 200),
      body: payload.body.slice(0, 500),
      entityType: payload.entityType ?? null,
      entityId: payload.entityId && UUID.test(payload.entityId) ? payload.entityId : null,
    })))
    await pushToUsers(plan.push, { title: payload.title, type: payload.type, entityType: payload.entityType })
    if (payload.email) {
      const base = (process.env.APP_URL || '').replace(/\/+$/, '')
      for (const userId of plan.email) {
        // Deterministic key: if this handler is retried after a partial failure, no second email is queued.
        await enqueue({
          workspaceId: job.workspaceId, kind: 'email', dedupeKey: `email:${job.dedupeKey}:${userId}`,
          payload: { userId, subject: payload.title, text: `${payload.body}${base ? `\n\nOpen the portal: ${base}` : ''}` },
        })
      }
    }
  })

  // Client portal invitation. The one-time link is carried encrypted and erased from the queue as soon as the email is sent,
  // so the database never holds a usable link. No password or file is ever put in this email.
  registerHandler('invitation_email', async (job) => {
    const payload = job.payload as { invitationId?: string; tokenEnc?: string }
    if (!job.workspaceId || !payload.invitationId) throw Object.assign(new Error('An invitation job needs a workspace and an invitation'), { fatal: true })
    const scrub = () => db.update(jobs).set({ payload: { invitationId: payload.invitationId } }).where(eq(jobs.id, job.id))
    const [invitation] = await db.select().from(workspaceInvitations).where(and(eq(workspaceInvitations.id, payload.invitationId), eq(workspaceInvitations.workspaceId, job.workspaceId))).limit(1)
    // Revoked, replaced, used or expired invitations are never emailed.
    if (!invitation || invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now() || !payload.tokenEnc) { await scrub(); return }
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    const base = (process.env.APP_URL || '').replace(/\/+$/, '')
    if (!base) throw new BlockedError('APP_URL is not configured, so the invitation link cannot be built')
    if (!isDeliverableAddress(invitation.email)) throw new BlockedError('The invitation address is not valid')
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, job.workspaceId)).limit(1)
    const [inviter] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, invitation.invitedByUserId)).limit(1)
    const token = decryptSecret(payload.tokenEnc)
    const expires = invitation.expiresAt.toISOString().slice(0, 10)
    await sendEmail({
      to: invitation.email,
      subject: `${company?.name ?? 'Your supplier'} invited you to their client portal`,
      text: [
        `${invitation.name ? `Hello ${invitation.name},` : 'Hello,'}`,
        '',
        `${inviter?.name ?? 'Someone'} at ${company?.name ?? 'a company'} has invited you to their client portal, where you can follow your projects and review and approve deliveries.`,
        '',
        `Set up your access here: ${base}/?invite=${encodeURIComponent(token)}`,
        '',
        `Use this email address (${invitation.email}) when you create your account. The link works once and expires on ${expires}.`,
        'We never send passwords by email. If you were not expecting this invitation, you can ignore this message.',
      ].join('\n'),
    })
    await scrub()
  })

  // Partner invitation. Same rules as the client one: the link is carried encrypted and erased once sent; no password is ever emailed.
  registerHandler('partner_invitation_email', async (job) => {
    const payload = job.payload as { invitationId?: string; tokenEnc?: string }
    if (!job.workspaceId || !payload.invitationId) throw Object.assign(new Error('An invitation job needs a workspace and an invitation'), { fatal: true })
    const scrub = () => db.update(jobs).set({ payload: { invitationId: payload.invitationId } }).where(eq(jobs.id, job.id))
    const [invitation] = await db.select().from(entityInvitations).where(and(eq(entityInvitations.id, payload.invitationId), eq(entityInvitations.workspaceId, job.workspaceId))).limit(1)
    if (!invitation || invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now() || !payload.tokenEnc) { await scrub(); return }
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    const base = (process.env.APP_URL || '').replace(/\/+$/, '')
    if (!base) throw new BlockedError('APP_URL is not configured, so the invitation link cannot be built')
    if (!isDeliverableAddress(invitation.email)) throw new BlockedError('The invitation address is not valid')
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, job.workspaceId)).limit(1)
    const [inviter] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, invitation.invitedByUserId)).limit(1)
    const token = decryptSecret(payload.tokenEnc)
    await sendEmail({
      to: invitation.email,
      subject: `${inviter?.name ?? 'Someone'} invited you to join ${company?.name ?? 'a company'}`,
      text: [
        'Hello,',
        '',
        `${inviter?.name ?? 'Someone'} has invited you to join ${company?.name ?? 'a company'} as a ${invitation.role}.`,
        invitation.message ? `\nMessage: ${invitation.message}\n` : '',
        `Review and respond here: ${base}/?invite=${encodeURIComponent(token)}`,
        '',
        `Use this email address (${invitation.email}) when you sign in. The link works once and expires on ${invitation.expiresAt.toISOString().slice(0, 10)}.`,
        'Joining gives you access to the company. Any ownership or profit share is decided separately and only after the existing partners approve it.',
        'We never send passwords by email. If you were not expecting this, you can ignore this message.',
      ].join('\n'),
    })
    await scrub()
  })

  // Messages to CLIENT contacts (delivery notices, reminders). Only active client members who still have access to the project
  // receive anything. An email never carries a file, a permanent file link or a password: it points to the signed-in portal.
  registerHandler('client_notify', async (job) => {
    const p = job.payload as {
      recipientUserIds?: string[]; projectId?: string; inApp?: boolean; email?: boolean; type?: string; title?: string; body?: string
      entityType?: string; entityId?: string; emailSubject?: string; emailText?: string; emailFooter?: string; deliveryId?: string; eventType?: string
      attach?: { deliverableId: string; version: number }
    }
    if (!job.workspaceId || !p.projectId || !p.recipientUserIds?.length) throw Object.assign(new Error('A client notification needs a workspace, a project and recipients'), { fatal: true })
    const eligible = await db.select({ userId: memberships.userId }).from(memberships)
      .innerJoin(projectAccess, and(eq(projectAccess.userId, memberships.userId), eq(projectAccess.projectId, p.projectId), eq(projectAccess.accessRole, 'client')))
      .where(and(eq(memberships.workspaceId, job.workspaceId), eq(memberships.status, 'active'), eq(memberships.role, 'client'), inArray(memberships.userId, p.recipientUserIds)))
    const everyone = eligible.map((row: { userId: string }) => row.userId)
    // A client can also choose what they hear about, and how.
    const plan = await deliveryPlan(job.workspaceId, everyone, p.type ?? 'delivery')
    const recipients = everyone
    if (!recipients.length) return
    if (p.inApp && plan.inApp.length) {
      await db.insert(notifications).values(plan.inApp.map((recipientUserId: string) => ({
        workspaceId: job.workspaceId, recipientUserId, type: p.type ?? 'delivery', title: (p.title ?? 'Update on your project').slice(0, 200), body: (p.body ?? '').slice(0, 500),
        entityType: p.entityType ?? null, entityId: p.entityId && UUID.test(p.entityId) ? p.entityId : null,
      })))
      await pushToUsers(plan.push, { title: p.title ?? 'Update on your project', type: p.type ?? 'delivery', entityType: p.entityType })
    }
    if (p.email) {
      if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
      const base = (process.env.APP_URL || '').replace(/\/+$/, '')
      if (!base) throw new BlockedError('APP_URL is not configured, so the portal link cannot be built')
      // The delivered file goes with the email when it is small enough; a bigger one waits in the portal.
      const attachments = p.attach ? await deliveredFile(job.workspaceId, p.attach.deliverableId, p.attach.version) : []
      for (const userId of plan.email) {
        const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
        if (!user?.email || !isDeliverableAddress(user.email)) throw new BlockedError('A client contact has no valid email address on file')
        await sendEmail({ to: user.email, subject: p.emailSubject ?? 'An update on your project', text: `${p.emailText ?? ''}\n\n${p.emailFooter ?? (attachments.length ? 'The delivered file is attached. You can also open it, accept it or ask for changes in your project portal' : 'Sign in to your project portal to see and download it')}: ${base}\nWe never send passwords by email.`, attachments })
        // Recorded only after the mail server accepted it. "Sent" is not "seen".
        if (p.deliveryId) await db.insert(deliveryEvents).values({ workspaceId: job.workspaceId, deliveryId: p.deliveryId, eventType: p.eventType ?? 'email_sent', actorUserId: userId, detail: { channel: 'email' } })
      }
    }
  })

  // Carries out an approved request. Re-checks that it is still approved and not already executed; a retry can never act twice.
  registerHandler('approval_execute', async (job) => {
    const requestId = (job.payload as { requestId?: string }).requestId
    if (!requestId) throw Object.assign(new Error('An approval job needs a request id'), { fatal: true })
    await runExecution(requestId)
  })

  // One text message to one active member of the company (a client contact or a colleague). A person with no phone number on file is skipped:
  // there is nothing to retry. A server without text-message settings blocks the job until an administrator adds them.
  registerHandler('sms', async (job) => {
    const payload = job.payload as { userId: string; text: string }
    if (!job.workspaceId) throw Object.assign(new Error('A text message job needs a workspace'), { fatal: true })
    const [member] = await db.select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.workspaceId, job.workspaceId), eq(memberships.status, 'active'), eq(memberships.userId, payload.userId))).limit(1)
    if (!member) return
    const [profile] = await db.select({ phone: userProfiles.phone }).from(userProfiles).where(eq(userProfiles.userId, payload.userId)).limit(1)
    const phone = toE164(profile?.phone)
    if (!phone) return
    if (!smsConfigured()) throw new BlockedError('Text messages are not configured on the server (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM)')
    await sendSms(phone, payload.text)
  })

  // A plain email to an address (a payment link to a client). Nothing is sent until email is configured; then the job is re-queued.
  registerHandler('plain_email', async (job) => {
    const payload = job.payload as { to: string; subject: string; text: string }
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    if (!isDeliverableAddress(payload.to)) throw Object.assign(new Error('The address is not valid'), { fatal: true })
    await sendEmail({ to: payload.to, subject: payload.subject, text: payload.text })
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
