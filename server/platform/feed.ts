import { and, desc, eq, gt, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { platformFeed, platformStaffState, users, workspaces } from '../db/app-schema'

/**
 * The platform's activity feed: what is happening across companies, for the people who run the platform. Recording is best effort and
 * never throws, so a problem here can never undo or block what it describes (registering a company, hiring someone).
 */

export type FeedKind = 'company_registered' | 'person_joined' | 'client_joined' | 'employee_added' | 'employee_left'

export interface FeedInput {
  kind: FeedKind
  workspaceId: string
  title: (company: string) => string
  body?: string | null
  details?: Record<string, unknown>
}

const clip = (value: string, max: number) => value.slice(0, max)

export async function recordFeed(input: FeedInput): Promise<void> {
  try {
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, input.workspaceId)).limit(1)
    const name = company?.name ?? 'A company'
    await db.insert(platformFeed).values({ kind: input.kind, workspaceId: input.workspaceId, companyName: name, title: clip(input.title(name), 240), body: input.body ? clip(input.body, 500) : null, details: input.details ?? null })
    if (input.kind === 'company_registered') await emailAdmins(input.workspaceId, name, input.body ?? '')
  } catch (error) {
    console.error('[platform-feed] could not record', input.kind, error instanceof Error ? error.message : error)
  }
}

/** A new company is the one event worth an email as well: it is waiting for someone to look at it. Queued with no company attached. */
async function emailAdmins(workspaceId: string, name: string, detail: string) {
  const admins = await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.platformRole, 'platform_admin'), eq(users.status, 'active')))
  if (admins.length === 0) return
  const { enqueue } = await import('../jobs/queue')
  const link = process.env.APP_URL?.trim()
  for (const admin of admins as Array<{ id: string; email: string }>) {
    await enqueue({
      kind: 'plain_email', dedupeKey: `platform-new-company:${workspaceId}:${admin.id}`,
      payload: { to: admin.email, subject: `New company registered: ${name}`, text: `${name} has registered and is waiting for your approval.${detail ? `\n${detail}` : ''}\n\n${link ? `Open the platform console: ${link}\n\n` : ''}Refay Management` },
    })
  }
}

export async function listFeed(userId: string, opts: { limit?: number; before?: string } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200)
  const before = opts.before && !Number.isNaN(Date.parse(opts.before)) ? new Date(opts.before) : null
  const rows = await db.select().from(platformFeed).where(before ? lt(platformFeed.createdAt, before) : undefined).orderBy(desc(platformFeed.createdAt), desc(platformFeed.id)).limit(limit + 1)
  const seenAt = await feedSeenAt(userId)
  return {
    events: (rows as Array<typeof platformFeed.$inferSelect>).slice(0, limit).map((e) => ({ ...e, unread: e.createdAt > seenAt })),
    more: rows.length > limit,
    unread: await unreadCount(userId),
  }
}

async function feedSeenAt(userId: string): Promise<Date> {
  const [row] = await db.select({ at: platformStaffState.feedSeenAt }).from(platformStaffState).where(eq(platformStaffState.userId, userId)).limit(1)
  // Someone opening the feed for the first time is not shown the whole history as "new".
  if (row) return row.at
  // Stamped by the database, the same clock that stamps each event: mixing the server's clock with the database's could make an event
  // look newer than the moment it was marked as read.
  const [created] = await db.insert(platformStaffState).values({ userId, feedSeenAt: sql`now()` }).onConflictDoNothing().returning({ at: platformStaffState.feedSeenAt })
  if (created) return created.at
  const [existing] = await db.select({ at: platformStaffState.feedSeenAt }).from(platformStaffState).where(eq(platformStaffState.userId, userId)).limit(1)
  return existing?.at ?? new Date()
}

export async function unreadCount(userId: string): Promise<number> {
  const seen = await feedSeenAt(userId)
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(platformFeed).where(gt(platformFeed.createdAt, seen))
  return n
}

export async function markFeedSeen(userId: string): Promise<void> {
  await db.insert(platformStaffState).values({ userId, feedSeenAt: sql`now()` }).onConflictDoUpdate({ target: platformStaffState.userId, set: { feedSeenAt: sql`now()` } })
}

/** The few company events platform staff hear about. Called for every audit event; most are ignored at once. */
export async function feedFromAudit(event: { workspaceId: string; action: string; after?: Record<string, unknown> | null }): Promise<void> {
  const after = event.after ?? {}
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  if (event.action === 'invitation.accepted') {
    const role = text(after.role) ?? 'member'
    const who = text(after.name) ?? 'Someone'
    await recordFeed({ kind: role === 'client' ? 'client_joined' : 'person_joined', workspaceId: event.workspaceId, title: (company) => `${who} joined ${company} as ${role}`, details: { role } })
  } else if (event.action === 'employee.created') {
    const who = text(after.name) ?? 'A person'
    await recordFeed({ kind: 'employee_added', workspaceId: event.workspaceId, title: (company) => `${who} was added to the team at ${company}`, body: text(after.title) ? `Job title: ${text(after.title)}` : null })
  } else if (event.action === 'employee.offboarded') {
    await recordFeed({ kind: 'employee_left', workspaceId: event.workspaceId, title: (company) => `A team member left ${company}`, body: text(after.lastWorkingDay) ? `Last working day ${text(after.lastWorkingDay)}` : null })
  }
}
export const FEED_ACTIONS = new Set(['invitation.accepted', 'employee.created', 'employee.offboarded'])
