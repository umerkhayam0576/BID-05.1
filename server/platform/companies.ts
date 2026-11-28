import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Request } from 'express'
import { db } from '../db'
import { auditLogs, companySubscriptions, memberships, platformPlans, platformSettings, users, workspaces } from '../db/app-schema'
import { recordAudit } from '../audit/auditLog'
import { appendPlatformEvent } from './audit'
import { COMPANY_STATUSES, forgetCompanyStatus, getRegistrationMode, type CompanyStatus, type RegistrationMode } from './companyStatus'
import type { PlatformIdentity } from './access'

/** The platform's decisions about companies: the queue of companies waiting for approval, approve, reject, and the registration mode. */

export class PlatformActionError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A company that has done nothing for this many days is "quiet": worth a look, since it registered and went away. */
export const QUIET_DAYS = 30

/**
 * When someone in each company last did something (a real person's action in its audit trail; being refused, the platform's own
 * actions and automatic jobs do not count), or when it registered if nobody has yet.
 */
export async function lastActiveOf(ids: string[]): Promise<Map<string, Date>> {
  if (ids.length === 0) return new Map()
  const rows = await db.select({ workspaceId: auditLogs.workspaceId, last: sql<Date>`max(${auditLogs.createdAt})` }).from(auditLogs).where(and(inArray(auditLogs.workspaceId, ids), eq(auditLogs.source, 'human'), sql`${auditLogs.action} not like 'security.%' and ${auditLogs.action} not like 'platform.%'`)).groupBy(auditLogs.workspaceId)
  return new Map((rows as Array<{ workspaceId: string; last: Date }>).map((r) => [r.workspaceId, new Date(r.last)]))
}

export const isQuiet = (status: string, lastActive: Date, now = new Date()) => status === 'active' && now.getTime() - lastActive.getTime() > QUIET_DAYS * 86_400_000

export interface CompanyRow {
  id: string
  name: string
  country: string | null
  currency: string
  status: CompanyStatus
  statusReason: string | null
  statusChangedAt: Date | null
  createdAt: Date
  owner: { userId: string; name: string; email: string } | null
  members: number
  lastActiveAt: Date
  quiet: boolean
  subscription: { planName: string; status: string; priceAmount: string; currency: string; billingInterval: string } | null
}

/** Companies, newest first, optionally only one status. Metadata and counts only: nothing from inside the company. */
export async function listCompanies(opts: { status?: string; limit?: number } = {}): Promise<{ companies: CompanyRow[]; counts: Record<CompanyStatus, number> }> {
  if (opts.status && !COMPANY_STATUSES.includes(opts.status as CompanyStatus)) throw new PlatformActionError(400, `Status must be one of: ${COMPANY_STATUSES.join(', ')}`)
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200)
  const rows = await db.select().from(workspaces).where(opts.status ? eq(workspaces.status, opts.status) : undefined).orderBy(desc(workspaces.createdAt)).limit(limit)
  const ids = (rows as Array<{ id: string }>).map((r) => r.id)

  const owners = ids.length
    ? await db.select({ workspaceId: memberships.workspaceId, userId: users.id, name: users.displayName, email: users.email }).from(memberships)
      .innerJoin(users, eq(sql`${users.id}::text`, memberships.userId))
      .where(and(inArray(memberships.workspaceId, ids), eq(memberships.role, 'owner'), eq(memberships.status, 'active')))
    : []
  const counts = ids.length
    ? await db.select({ workspaceId: memberships.workspaceId, n: sql<number>`count(*)::int` }).from(memberships)
      .where(and(inArray(memberships.workspaceId, ids), eq(memberships.status, 'active'))).groupBy(memberships.workspaceId)
    : []
  const ownerOf = new Map<string, { userId: string; name: string; email: string }>()
  for (const o of owners as Array<{ workspaceId: string; userId: string; name: string; email: string }>) if (!ownerOf.has(o.workspaceId)) ownerOf.set(o.workspaceId, { userId: o.userId, name: o.name, email: o.email })
  const memberCount = new Map((counts as Array<{ workspaceId: string; n: number }>).map((c) => [c.workspaceId, c.n]))

  const subs = ids.length
    ? await db.select({ workspaceId: companySubscriptions.workspaceId, planName: platformPlans.name, status: companySubscriptions.status, priceAmount: companySubscriptions.priceAmount, currency: companySubscriptions.currency, billingInterval: companySubscriptions.billingInterval })
      .from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).where(inArray(companySubscriptions.workspaceId, ids))
    : []
  const subOf = new Map((subs as Array<{ workspaceId: string; planName: string; status: string; priceAmount: string; currency: string; billingInterval: string }>).map((x) => [x.workspaceId, { planName: x.planName, status: x.status, priceAmount: x.priceAmount, currency: x.currency, billingInterval: x.billingInterval }]))

  const activeAt = await lastActiveOf(ids)
  const byStatus = await db.select({ status: workspaces.status, n: sql<number>`count(*)::int` }).from(workspaces).groupBy(workspaces.status)
  const totals: Record<CompanyStatus, number> = { pending: 0, active: 0, suspended: 0, rejected: 0 }
  for (const row of byStatus as Array<{ status: string; n: number }>) if (row.status in totals) totals[row.status as CompanyStatus] = row.n

  return {
    counts: totals,
    companies: (rows as Array<typeof workspaces.$inferSelect>).map((r) => ({
      id: r.id, name: r.name, country: r.country ?? null, currency: r.currency, status: r.status as CompanyStatus, statusReason: r.statusReason ?? null,
      statusChangedAt: r.statusChangedAt ?? null, createdAt: r.createdAt, owner: ownerOf.get(r.id) ?? null, members: memberCount.get(r.id) ?? 0, subscription: subOf.get(r.id) ?? null,
      lastActiveAt: activeAt.get(r.id) ?? r.createdAt, quiet: isQuiet(r.status, activeAt.get(r.id) ?? r.createdAt),
    })),
  }
}

/**
 * Tells the company's owners what was decided: in the app (always), and by email.
 *
 * The email is queued as a platform email with no company attached. A company's own email is held while it is waiting, rejected or
 * suspended, so a message about exactly that would never leave if it were sent as the company's. If email is not set up on the server
 * the job simply waits; the in-app notice has already been delivered either way.
 */
async function tellOwners(workspaceId: string, notice: { type: string; title: string; body: string }, outcome: string) {
  try {
    const owners = await db.select({ userId: memberships.userId, email: users.email }).from(memberships)
      .innerJoin(users, eq(sql`${users.id}::text`, memberships.userId))
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner'), eq(memberships.status, 'active')))
    const { notifyUsers } = await import('../communications/routes')
    await notifyUsers(workspaceId, (owners as Array<{ userId: string }>).map((o) => o.userId), { ...notice, entityType: 'workspace', entityId: workspaceId })

    const { enqueue } = await import('../jobs/queue')
    const link = process.env.APP_URL?.trim()
    const stamp = Date.now()
    for (const owner of owners as Array<{ userId: string; email: string }>) {
      await enqueue({
        kind: 'plain_email', dedupeKey: `company-decision:${workspaceId}:${outcome}:${stamp}:${owner.userId}`,
        payload: { to: owner.email, subject: notice.title, text: `${notice.body}\n\n${link ? `Sign in to see more: ${link}\n\n` : ''}Refay Management` },
      })
    }
  } catch (error) { console.error('[platform] could not notify the owners', error instanceof Error ? error.message : error) }
}

async function decide(req: Request, actor: PlatformIdentity, workspaceId: string, outcome: { from: CompanyStatus[]; to: CompanyStatus; action: string; reason: string | null }) {
  if (!UUID.test(workspaceId)) throw new PlatformActionError(404, 'Company not found')
  const company = await db.transaction(async (tx: any) => {
    // Lock the row so two operators deciding at once cannot both win.
    const [row] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update').limit(1)
    if (!row) throw new PlatformActionError(404, 'Company not found')
    if (!outcome.from.includes(row.status as CompanyStatus)) throw new PlatformActionError(409, `This company is ${row.status}; it cannot be changed that way`)
    const now = new Date()
    await tx.update(workspaces).set({ status: outcome.to, statusReason: outcome.reason, statusChangedAt: now, statusChangedByUserId: actor.userId, updatedAt: now }).where(eq(workspaces.id, workspaceId))
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: outcome.action, targetType: 'workspace', targetId: workspaceId, details: { company: row.name, from: row.status, to: outcome.to }, reason: outcome.reason }, tx)
    return row as typeof workspaces.$inferSelect
  })
  forgetCompanyStatus(workspaceId)
  // The company's own trail records it too, so its owners can see who decided and why. Best effort, after the decision is final.
  await recordAudit(req, { workspaceId, action: outcome.action, entityType: 'workspace', entityId: workspaceId, before: { status: company.status }, after: { status: outcome.to }, reason: outcome.reason, actorRole: 'PLATFORM', source: 'admin' })
  return company
}

export async function approveCompany(req: Request, actor: PlatformIdentity, workspaceId: string, note?: unknown) {
  const reason = typeof note === 'string' && note.trim() ? note.trim().slice(0, 1000) : null
  const company = await decide(req, actor, workspaceId, { from: ['pending', 'rejected'], to: 'active', action: 'platform.company_approved', reason })
  // Emails and texts that were held while the company waited are put back in line.
  const { requeue } = await import('../jobs/queue')
  const released = await requeue(workspaceId, undefined, ['blocked'])
  await tellOwners(workspaceId, { type: 'company_approved', title: 'Your company is approved', body: `${company.name} is now live. You can invite clients, send email and connect banks.` }, 'approved')
  return { id: workspaceId, status: 'active' as const, releasedJobs: released }
}

export async function rejectCompany(req: Request, actor: PlatformIdentity, workspaceId: string, reason: unknown) {
  const text = typeof reason === 'string' ? reason.trim().slice(0, 1000) : ''
  if (!text) throw new PlatformActionError(400, 'Give the reason. The company\'s owner will see it.')
  const company = await decide(req, actor, workspaceId, { from: ['pending'], to: 'rejected', action: 'platform.company_rejected', reason: text })
  await tellOwners(workspaceId, { type: 'company_rejected', title: 'Your company registration was not approved', body: `${company.name}: ${text}` }, 'rejected')
  return { id: workspaceId, status: 'rejected' as const }
}

/** Shuts a company out of everything (its people can still sign in, but every company route refuses them) until it is reactivated. */
export async function suspendCompany(req: Request, actor: PlatformIdentity, workspaceId: string, reason: unknown) {
  const text = typeof reason === 'string' ? reason.trim().slice(0, 1000) : ''
  if (!text) throw new PlatformActionError(400, "Give the reason. The company's owner will see it.")
  const company = await decide(req, actor, workspaceId, { from: ['active', 'pending'], to: 'suspended', action: 'platform.company_suspended', reason: text })
  await tellOwners(workspaceId, { type: 'company_suspended', title: 'Your company has been suspended', body: `${company.name}: ${text}` }, 'suspended')
  return { id: workspaceId, status: 'suspended' as const }
}

export async function reactivateCompany(req: Request, actor: PlatformIdentity, workspaceId: string, note?: unknown) {
  const reason = typeof note === 'string' && note.trim() ? note.trim().slice(0, 1000) : null
  const company = await decide(req, actor, workspaceId, { from: ['suspended'], to: 'active', action: 'platform.company_reactivated', reason })
  const { requeue } = await import('../jobs/queue')
  const released = await requeue(workspaceId, undefined, ['blocked'])
  await tellOwners(workspaceId, { type: 'company_approved', title: 'Your company is active again', body: `${company.name} can be used again.${reason ? ` ${reason}` : ''}` }, 'reactivated')
  return { id: workspaceId, status: 'active' as const, releasedJobs: released }
}

export async function setRegistrationMode(actor: PlatformIdentity, mode: unknown): Promise<{ mode: RegistrationMode; previous: RegistrationMode }> {
  if (mode !== 'open' && mode !== 'approval') throw new PlatformActionError(400, 'Mode must be "approval" or "open"')
  const previous = await getRegistrationMode()
  await db.transaction(async (tx: any) => {
    const now = new Date()
    await tx.insert(platformSettings).values({ key: 'registration_mode', value: { mode }, updatedByUserId: actor.userId, updatedAt: now })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: { mode }, updatedByUserId: actor.userId, updatedAt: now } })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.registration_mode_changed', targetType: 'setting', targetId: 'registration_mode', details: { from: previous, to: mode } }, tx)
  })
  return { mode, previous }
}
