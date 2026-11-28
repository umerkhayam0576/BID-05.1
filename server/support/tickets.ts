import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { notifications, supportMessages, supportTickets, users, workspaces } from '../db/app-schema'
import { isDeliverableAddress } from '../jobs/email'
import { enqueue } from '../jobs/queue'
import { appendPlatformEvent } from '../platform/audit'
import type { PlatformIdentity } from '../platform/access'

/**
 * Help requests from a company to Refay Management. A person in the company writes a request; platform staff reply; both sides see the same conversation.
 * Only what the person writes is in a request: nothing else from inside the company is attached. Statuses: open (waiting for the platform), answered
 * (the platform replied), closed. Anyone can reopen a closed request by replying.
 */

export class TicketError extends Error { constructor(public status: number, message: string) { super(message) } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const CATEGORIES = ['question', 'problem', 'billing', 'other'] as const
export type Category = typeof CATEGORIES[number]
const STATUSES = ['open', 'answered', 'closed'] as const
type Row = typeof supportTickets.$inferSelect

function cleanText(value: unknown, label: string, min: number, max: number): string {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : ''
  if (text.length < min || text.length > max) throw new TicketError(400, min <= 1 ? `${label} must be 1 to ${max} characters` : `${label} must be ${min} to ${max} characters`)
  return text
}

const namesOf = async (ids: string[]) => ids.length
  ? new Map<string, string>((await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, [...new Set(ids)]))).map((u: { id: string; name: string }) => [u.id, u.name] as [string, string]))
  : new Map<string, string>()

// ---------------------------------------------------------------------------------------------------- the company's side

export async function createTicket(workspaceId: string, userId: string, input: { subject: unknown; category: unknown; body: unknown }) {
  const subject = cleanText(input.subject, 'The subject', 3, 150)
  const body = cleanText(input.body, 'The message', 1, 2000)
  const category = (CATEGORIES as readonly string[]).includes(String(input.category)) ? (input.category as Category) : 'question'
  return db.transaction(async (tx: any) => {
    const [ticket] = await tx.insert(supportTickets).values({ workspaceId, createdByUserId: userId, subject, category, status: 'open', platformUnread: true, companyUnread: false }).returning()
    await tx.insert(supportMessages).values({ ticketId: ticket.id, workspaceId, authorUserId: userId, authorKind: 'company', body })
    return ticket as Row
  })
}

/** Owners and admins see every request of their company; everyone else sees only their own. */
export async function listForCompany(workspaceId: string, userId: string, sees: 'all' | 'own') {
  const rows = await db.select().from(supportTickets).where(and(eq(supportTickets.workspaceId, workspaceId), sees === 'own' ? eq(supportTickets.createdByUserId, userId) : sql`true`)).orderBy(desc(supportTickets.lastMessageAt)).limit(200) as Row[]
  const names = await namesOf(rows.map((r) => r.createdByUserId))
  return rows.map((r) => ({ id: r.id, subject: r.subject, category: r.category, status: r.status, by: names.get(r.createdByUserId) ?? 'Someone', mine: r.createdByUserId === userId, lastMessageAt: r.lastMessageAt, createdAt: r.createdAt, newReply: r.companyUnread && (sees === 'all' || r.createdByUserId === userId) }))
}

async function loadFor(workspaceId: string, id: string, userId: string, sees: 'all' | 'own'): Promise<Row> {
  const [ticket] = UUID.test(id) ? await db.select().from(supportTickets).where(and(eq(supportTickets.id, id), eq(supportTickets.workspaceId, workspaceId))).limit(1) : []
  if (!ticket || (sees === 'own' && ticket.createdByUserId !== userId)) throw new TicketError(404, 'Support request not found')
  return ticket as Row
}

async function thread(ticket: Row) {
  const messages = await db.select().from(supportMessages).where(eq(supportMessages.ticketId, ticket.id)).orderBy(supportMessages.createdAt) as Array<typeof supportMessages.$inferSelect>
  const names = await namesOf(messages.filter((m) => m.authorKind === 'company').map((m) => m.authorUserId))
  return messages.map((m) => ({ id: m.id, fromPlatform: m.authorKind === 'platform', author: m.authorKind === 'platform' ? 'Refay Management support' : names.get(m.authorUserId) ?? 'Someone', body: m.body, createdAt: m.createdAt }))
}

export async function getForCompany(workspaceId: string, id: string, userId: string, sees: 'all' | 'own') {
  const ticket = await loadFor(workspaceId, id, userId, sees)
  if (ticket.companyUnread) await db.update(supportTickets).set({ companyUnread: false }).where(eq(supportTickets.id, ticket.id))
  const [by] = [...(await namesOf([ticket.createdByUserId])).values()]
  return { id: ticket.id, subject: ticket.subject, category: ticket.category, status: ticket.status, by: by ?? 'Someone', createdAt: ticket.createdAt, messages: await thread(ticket) }
}

export async function companyReply(workspaceId: string, id: string, userId: string, sees: 'all' | 'own', bodyInput: unknown) {
  const body = cleanText(bodyInput, 'The message', 1, 2000)
  const ticket = await loadFor(workspaceId, id, userId, sees)
  await db.transaction(async (tx: any) => {
    await tx.insert(supportMessages).values({ ticketId: ticket.id, workspaceId, authorUserId: userId, authorKind: 'company', body })
    await tx.update(supportTickets).set({ status: 'open', closedAt: null, platformUnread: true, lastMessageAt: new Date(), updatedAt: new Date() }).where(eq(supportTickets.id, ticket.id))
  })
  return { status: 'open' as const }
}

export async function companySetClosed(workspaceId: string, id: string, userId: string, sees: 'all' | 'own', closed: boolean) {
  const ticket = await loadFor(workspaceId, id, userId, sees)
  if (closed && ticket.status === 'closed') throw new TicketError(409, 'This request is already closed')
  if (!closed && ticket.status !== 'closed') throw new TicketError(409, 'This request is not closed')
  await db.update(supportTickets).set(closed ? { status: 'closed', closedAt: new Date(), updatedAt: new Date() } : { status: 'open', closedAt: null, platformUnread: true, updatedAt: new Date(), lastMessageAt: new Date() }).where(eq(supportTickets.id, ticket.id))
  return { status: closed ? 'closed' as const : 'open' as const }
}

// ---------------------------------------------------------------------------------------------------- the platform's side

export async function platformCounts() {
  const [row] = await db.select({
    waiting: sql<number>`count(*) filter (where ${supportTickets.status} = 'open')::int`,
    unread: sql<number>`count(*) filter (where ${supportTickets.platformUnread} and ${supportTickets.status} <> 'closed')::int`,
  }).from(supportTickets)
  return { waiting: row?.waiting ?? 0, unread: row?.unread ?? 0 }
}

export async function listForPlatform(status: unknown) {
  const filter = (STATUSES as readonly string[]).includes(String(status)) ? String(status) : status === 'all' ? null : 'open'
  const rows = await db.select().from(supportTickets).where(filter ? eq(supportTickets.status, filter) : sql`true`).orderBy(desc(supportTickets.lastMessageAt)).limit(200) as Row[]
  const company = rows.length ? new Map<string, string>((await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, [...new Set(rows.map((r) => r.workspaceId))]))).map((w: { id: string; name: string }) => [w.id, w.name] as [string, string])) : new Map<string, string>()
  const names = await namesOf(rows.map((r) => r.createdByUserId))
  return { counts: await platformCounts(), tickets: rows.map((r) => ({ id: r.id, subject: r.subject, category: r.category, status: r.status, companyId: r.workspaceId, company: company.get(r.workspaceId) ?? 'A company', by: names.get(r.createdByUserId) ?? 'Someone', lastMessageAt: r.lastMessageAt, createdAt: r.createdAt, unread: r.platformUnread && r.status !== 'closed' })) }
}

async function loadAny(id: string): Promise<Row> {
  const [ticket] = UUID.test(id) ? await db.select().from(supportTickets).where(eq(supportTickets.id, id)).limit(1) : []
  if (!ticket) throw new TicketError(404, 'Support request not found')
  return ticket as Row
}

export async function getForPlatform(id: string) {
  const ticket = await loadAny(id)
  if (ticket.platformUnread) await db.update(supportTickets).set({ platformUnread: false }).where(eq(supportTickets.id, ticket.id))
  const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, ticket.workspaceId)).limit(1)
  const [person] = await db.select({ name: users.displayName, email: users.email }).from(users).where(sql`${users.id}::text = ${ticket.createdByUserId}`).limit(1)
  const messages = await db.select().from(supportMessages).where(eq(supportMessages.ticketId, ticket.id)).orderBy(supportMessages.createdAt) as Array<typeof supportMessages.$inferSelect>
  const names = await namesOf(messages.map((m) => m.authorUserId))
  return {
    id: ticket.id, subject: ticket.subject, category: ticket.category, status: ticket.status, companyId: ticket.workspaceId, company: company?.name ?? 'A company', by: person?.name ?? 'Someone', byEmail: person?.email ?? null, createdAt: ticket.createdAt,
    messages: messages.map((m) => ({ id: m.id, fromPlatform: m.authorKind === 'platform', author: names.get(m.authorUserId) ?? 'Someone', body: m.body, createdAt: m.createdAt })),
  }
}

/** A reply from platform staff: shown to the company as "Refay Management support", announced in the app to the person who asked, and emailed to them. */
export async function platformReply(actor: PlatformIdentity, id: string, bodyInput: unknown) {
  const body = cleanText(bodyInput, 'The reply', 1, 2000)
  const ticket = await loadAny(id)
  const [asker] = await db.select({ id: users.id, email: users.email, status: users.status }).from(users).where(sql`${users.id}::text = ${ticket.createdByUserId}`).limit(1)
  await db.transaction(async (tx: any) => {
    const [message] = await tx.insert(supportMessages).values({ ticketId: ticket.id, workspaceId: ticket.workspaceId, authorUserId: actor.userId, authorKind: 'platform', body }).returning()
    await tx.update(supportTickets).set({ status: 'answered', closedAt: null, companyUnread: true, platformUnread: false, lastMessageAt: new Date(), updatedAt: new Date() }).where(eq(supportTickets.id, ticket.id))
    await tx.insert(notifications).values({ workspaceId: ticket.workspaceId, recipientUserId: ticket.createdByUserId, type: 'support_reply', title: 'Refay Management support replied', body: `Your request "${ticket.subject}" has a reply.`.slice(0, 500), entityType: 'support_request', entityId: ticket.id })
    if (asker && asker.status === 'active' && isDeliverableAddress(asker.email)) {
      await enqueue({ kind: 'plain_email', dedupeKey: `support-reply:${message.id}`, payload: { to: asker.email, subject: `Re: ${ticket.subject}`, text: `${body}\n\n--\nRefay Management support\nYou can answer from the app: Settings, Help and support.` } }, tx)
    }
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.support_replied', targetType: 'company', targetId: ticket.workspaceId, details: { ticketId: ticket.id, subject: ticket.subject } }, tx)
  })
  return { status: 'answered' as const }
}

export async function platformSetClosed(actor: PlatformIdentity, id: string, closed: boolean) {
  const ticket = await loadAny(id)
  if (closed && ticket.status === 'closed') throw new TicketError(409, 'This request is already closed')
  if (!closed && ticket.status !== 'closed') throw new TicketError(409, 'This request is not closed')
  await db.transaction(async (tx: any) => {
    await tx.update(supportTickets).set(closed ? { status: 'closed', closedAt: new Date(), updatedAt: new Date(), platformUnread: false } : { status: 'open', closedAt: null, updatedAt: new Date() }).where(eq(supportTickets.id, ticket.id))
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: closed ? 'platform.support_closed' : 'platform.support_reopened', targetType: 'company', targetId: ticket.workspaceId, details: { ticketId: ticket.id } }, tx)
  })
  return { status: closed ? 'closed' as const : 'open' as const }
}
