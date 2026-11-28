import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { memberships, notifications, platformAnnouncements, users, workspaces } from '../db/app-schema'
import { isDeliverableAddress } from '../jobs/email'
import { enqueue } from '../jobs/queue'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * Notices from the platform to companies: planned maintenance, a new feature. Each person gets an ordinary notification in their company (and, if the
 * sender chooses, an email). Only active companies are written to, and clients are never included. Who received it is recorded as counts; the notice
 * itself and the sender are kept in the platform's own trail.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const MAX_RECIPIENTS = 20_000
const CHUNK = 1000

export type Scope = 'all' | 'company'
export type Audience = 'owners' | 'staff'

interface Input { title: unknown; body: unknown; scope: unknown; companyId: unknown; audience: unknown; sendEmail: unknown }
interface Clean { title: string; body: string; scope: Scope; companyId: string | null; audience: Audience; sendEmail: boolean }

function clean(input: Partial<Input>, forPreview = false): Clean {
  const scope = input.scope === 'company' ? 'company' : input.scope === 'all' ? 'all' : null
  if (!scope) throw new PlatformActionError(400, 'Choose who it goes to: every company or one company')
  const audience = input.audience === 'staff' ? 'staff' : input.audience === 'owners' ? 'owners' : null
  if (!audience) throw new PlatformActionError(400, 'Choose which people in each company: owners and admins, or all staff')
  const companyId = scope === 'company' ? (typeof input.companyId === 'string' && UUID.test(input.companyId) ? input.companyId : null) : null
  if (scope === 'company' && !companyId) throw new PlatformActionError(400, 'Choose the company')
  const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : ''
  const body = typeof input.body === 'string' ? input.body.trim() : ''
  if (!forPreview) {
    if (title.length < 3 || title.length > 120) throw new PlatformActionError(400, 'The headline must be 3 to 120 characters')
    if (body.length < 1 || body.length > 2000) throw new PlatformActionError(400, 'The message must be 1 to 2000 characters')
  }
  if (input.sendEmail !== undefined && typeof input.sendEmail !== 'boolean') throw new PlatformActionError(400, 'Say whether to also send it by email')
  return { title, body, scope, companyId, audience, sendEmail: input.sendEmail === true }
}

/** Everyone who would receive it: active people in active companies, owners and admins or all staff. Never clients. */
export async function recipientsFor(c: Pick<Clean, 'scope' | 'companyId' | 'audience'>) {
  const roleFilter = c.audience === 'owners' ? inArray(memberships.role, ['owner', 'admin']) : sql`${memberships.role} <> 'client'`
  const where = and(eq(workspaces.status, 'active'), eq(memberships.status, 'active'), eq(users.status, 'active'), roleFilter, c.scope === 'company' ? eq(workspaces.id, c.companyId!) : sql`true`)
  return db.select({ workspaceId: memberships.workspaceId, userId: users.id, email: users.email })
    .from(memberships).innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId)).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(where).limit(MAX_RECIPIENTS + 1) as Promise<Array<{ workspaceId: string; userId: string; email: string }>>
}

/** How many companies and people a notice would reach, before it is sent. */
export async function previewAnnouncement(input: Partial<Input>) {
  const c = clean(input, true)
  const rows = await recipientsFor(c)
  return { companies: new Set(rows.map((r) => r.workspaceId)).size, people: Math.min(rows.length, MAX_RECIPIENTS), tooMany: rows.length > MAX_RECIPIENTS }
}

export async function sendAnnouncement(actor: PlatformIdentity, input: Partial<Input>) {
  const c = clean(input)
  if (c.scope === 'company') {
    const [company] = await db.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, c.companyId!)).limit(1)
    if (!company) throw new PlatformActionError(404, 'Company not found')
    if (company.status !== 'active') throw new PlatformActionError(409, 'Only an active company can be sent a notice')
  }
  const rows = await recipientsFor(c)
  if (rows.length === 0) throw new PlatformActionError(409, 'Nobody would receive this: there is no matching active person')
  if (rows.length > MAX_RECIPIENTS) throw new PlatformActionError(409, `That is more than ${MAX_RECIPIENTS} people; send it to a smaller group`)
  const companyCount = new Set(rows.map((r) => r.workspaceId)).size
  const emailable = c.sendEmail ? [...new Map(rows.filter((r) => isDeliverableAddress(r.email)).map((r) => [r.userId, r])).values()] : []

  const announcement = await db.transaction(async (tx: any) => {
    const [row] = await tx.insert(platformAnnouncements).values({ title: c.title, body: c.body, scope: c.scope, workspaceId: c.companyId, audience: c.audience, sendEmail: c.sendEmail, createdByUserId: actor.userId, companyCount, recipientCount: rows.length, emailCount: emailable.length }).returning()
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx.insert(notifications).values(rows.slice(i, i + CHUNK).map((r) => ({ workspaceId: r.workspaceId, recipientUserId: r.userId, type: 'platform_announcement', title: c.title.slice(0, 200), body: c.body.slice(0, 500), entityType: 'platform_announcement', entityId: row.id })))
    }
    for (const r of emailable) {
      await enqueue({ kind: 'plain_email', dedupeKey: `announcement:${row.id}:${r.userId}`, payload: { to: r.email, subject: c.title, text: `${c.body}\n\n--\nA notice from the Refay Management team.` } }, tx)
    }
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.announcement_sent', targetType: c.scope === 'company' ? 'company' : 'platform', targetId: c.companyId ?? null, details: { announcementId: row.id, title: c.title, scope: c.scope, audience: c.audience, companies: companyCount, people: rows.length, emailed: emailable.length } }, tx)
    return row
  })
  return { id: announcement.id as string, companies: companyCount, people: rows.length, emailed: emailable.length }
}

export async function listAnnouncements() {
  const rows = await db.select().from(platformAnnouncements).orderBy(desc(platformAnnouncements.createdAt)).limit(50) as Array<typeof platformAnnouncements.$inferSelect>
  const company = rows.length ? new Map<string, string>((await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, rows.map((r) => r.workspaceId).filter((v): v is string => Boolean(v))))).map((w: { id: string; name: string }) => [w.id, w.name] as [string, string])) : new Map<string, string>()
  const senders = rows.length ? new Map<string, string>((await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.createdByUserId))]))).map((u: { id: string; name: string }) => [u.id, u.name] as [string, string])) : new Map<string, string>()
  return rows.map((r) => ({
    id: r.id, title: r.title, body: r.body, scope: r.scope, company: r.workspaceId ? company.get(r.workspaceId) ?? 'A company' : null, audience: r.audience, sendEmail: r.sendEmail,
    sentBy: senders.get(r.createdByUserId) ?? 'Unknown', companies: r.companyCount, people: r.recipientCount, emailed: r.emailCount, createdAt: r.createdAt,
  }))
}
