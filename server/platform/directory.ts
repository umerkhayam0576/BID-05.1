import { and, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import type { Request } from 'express'
import { db } from '../db'
import { memberships, userMfa, userProfiles, userSessions, users, workspaces } from '../db/app-schema'
import { recordAudit } from '../audit/auditLog'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * The platform's directory of people (a phone directory with companies and roles), and the two things an administrator may correct:
 * a person's name and phone, and a company's name and country. Emails are deliberately NOT editable from here: changing an email and
 * then using "forgot password" is how an account gets taken over, so the person changes their own.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export type DirectoryKind = 'staff' | 'client' | 'platform' | 'none'
export const DIRECTORY_KINDS: readonly DirectoryKind[] = ['staff', 'client', 'platform', 'none']
const MAX_EXPORT = 10_000

export interface DirectoryRow {
  id: string
  name: string
  email: string
  phone: string | null
  status: string
  platformRole: string | null
  kind: DirectoryKind
  createdAt: Date
  twoStepOn: boolean
  lastSignIn: Date | null
  companies: Array<{ id: string; name: string; role: string }>
}

const escapeLike = (value: string) => value.replace(/[%_\\]/g, (ch) => `\\${ch}`)

/** What kind of person: someone who runs the platform, someone with a company role, a client with only a portal login, or nobody yet. */
function kindOf(platformRole: string | null, companies: Array<{ role: string }>): DirectoryKind {
  if (platformRole) return 'platform'
  if (companies.length === 0) return 'none'
  return companies.some((c) => c.role !== 'client') ? 'staff' : 'client'
}

async function rows(opts: { search?: string; kind?: string; limit: number; offset: number }) {
  if (opts.kind && !DIRECTORY_KINDS.includes(opts.kind as DirectoryKind)) throw new PlatformActionError(400, `Kind must be one of: ${DIRECTORY_KINDS.join(', ')}`)
  const term = (opts.search ?? '').trim().slice(0, 100)
  const like = `%${escapeLike(term)}%`
  const digits = term.replace(/\D/g, '')
  const matchesTerm = term ? or(
    ilike(users.email, like), ilike(users.displayName, like), ilike(userProfiles.phone, like),
    // a phone typed with different spaces or dashes still finds the number
    digits.length >= 4 ? sql`regexp_replace(coalesce(${userProfiles.phone}, ''), '\\D', '', 'g') like ${`%${digits}%`}` : undefined,
    sql`exists (select 1 from ${memberships} m inner join ${workspaces} w on w.id = m.workspace_id where m.user_id = ${users.id}::text and m.status = 'active' and w.name ilike ${like})`,
  ) : undefined
  const kind = opts.kind as DirectoryKind | undefined
  const kindFilter = !kind ? undefined
    : kind === 'platform' ? sql`${users.platformRole} is not null`
    : kind === 'none' ? sql`${users.platformRole} is null and not exists (select 1 from ${memberships} m where m.user_id = ${users.id}::text and m.status = 'active')`
    : kind === 'staff' ? sql`${users.platformRole} is null and exists (select 1 from ${memberships} m where m.user_id = ${users.id}::text and m.status = 'active' and m.role <> 'client')`
    : sql`${users.platformRole} is null and exists (select 1 from ${memberships} m where m.user_id = ${users.id}::text and m.status = 'active') and not exists (select 1 from ${memberships} m where m.user_id = ${users.id}::text and m.status = 'active' and m.role <> 'client')`
  const where = and(matchesTerm, kindFilter)

  const [{ n: total }] = await db.select({ n: sql<number>`count(*)::int` }).from(users).leftJoin(userProfiles, eq(userProfiles.userId, users.id)).where(where)
  const people = await db.select({ id: users.id, name: users.displayName, email: users.email, status: users.status, platformRole: users.platformRole, createdAt: users.createdAt, phone: userProfiles.phone })
    .from(users).leftJoin(userProfiles, eq(userProfiles.userId, users.id)).where(where).orderBy(users.displayName, users.id).limit(opts.limit).offset(opts.offset)
  const ids = (people as Array<{ id: string }>).map((p) => p.id)
  const links = ids.length ? await db.select({ userId: memberships.userId, companyId: workspaces.id, company: workspaces.name, role: memberships.role }).from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId)).where(and(inArray(memberships.userId, ids), eq(memberships.status, 'active'))) : []
  const mfa = ids.length ? await db.select({ userId: userMfa.userId }).from(userMfa).where(and(inArray(userMfa.userId, ids), sql`${userMfa.enabledAt} is not null`)) : []
  const signedIn = ids.length ? await db.select({ userId: userSessions.userId, last: sql<Date>`max(${userSessions.createdAt})` }).from(userSessions).where(inArray(userSessions.userId, ids)).groupBy(userSessions.userId) : []
  const twoStep = new Set((mfa as Array<{ userId: string }>).map((m) => m.userId))
  const lastIn = new Map((signedIn as Array<{ userId: string; last: Date }>).map((x) => [x.userId, x.last]))
  const byUser = new Map<string, Array<{ id: string; name: string; role: string }>>()
  for (const l of links as Array<{ userId: string; companyId: string; company: string; role: string }>) {
    const list = byUser.get(l.userId) ?? []
    list.push({ id: l.companyId, name: l.company, role: l.role })
    byUser.set(l.userId, list)
  }
  const out: DirectoryRow[] = (people as Array<{ id: string; name: string; email: string; status: string; platformRole: string | null; createdAt: Date; phone: string | null }>).map((p) => {
    const companies = byUser.get(p.id) ?? []
    return { ...p, phone: p.phone?.trim() || null, kind: kindOf(p.platformRole, companies), twoStepOn: twoStep.has(p.id), lastSignIn: lastIn.get(p.id) ?? null, companies }
  })
  return { total, rows: out }
}

/** Everyone, as a directory. Also counts how many of each kind and how many have a phone number, for the header. */
export async function listDirectory(opts: { search?: string; kind?: string; limit?: number; offset?: number } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200)
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0)
  const page = await rows({ search: opts.search, kind: opts.kind, limit, offset })
  const [totals] = await db.select({
    people: sql<number>`count(*)::int`,
    withPhone: sql<number>`count(*) filter (where nullif(trim(${userProfiles.phone}), '') is not null)::int`,
  }).from(users).leftJoin(userProfiles, eq(userProfiles.userId, users.id))
  const kindCounts: Record<DirectoryKind, number> = { staff: 0, client: 0, platform: 0, none: 0 }
  const everyone = await db.select({
    platform: sql<boolean>`${users.platformRole} is not null`,
    roles: sql<string[]>`coalesce((select array_agg(m.role) from ${memberships} m where m.user_id = ${users.id}::text and m.status = 'active'), '{}')`,
  }).from(users)
  for (const p of everyone as Array<{ platform: boolean; roles: string[] }>) kindCounts[kindOf(p.platform ? 'x' : null, p.roles.map((role) => ({ role })))]++
  return { ...page, counts: { ...totals, ...kindCounts } }
}

/** One cell of a spreadsheet, safe to open in Excel: a leading = + - @ would otherwise be run as a formula. */
const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The directory as a CSV file. It holds personal data, so exporting it is recorded in the platform audit trail. */
export async function exportDirectoryCsv(actor: PlatformIdentity, opts: { search?: string; kind?: string }) {
  const page = await rows({ search: opts.search, kind: opts.kind, limit: MAX_EXPORT, offset: 0 })
  await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.directory_exported', targetType: 'directory', details: { rows: page.rows.length, kind: opts.kind ?? 'all', filtered: Boolean(opts.search?.trim()) } })
  const header = ['Name', 'Phone', 'Email', 'Kind', 'Account', 'Companies and roles', 'Joined']
  const lines = page.rows.map((r) => [r.name, r.phone, r.email, r.kind, r.status, r.companies.map((c) => `${c.name} (${c.role})`).join('; '), r.createdAt.toISOString().slice(0, 10)].map(cell).join(','))
  return { csv: [header.map(cell).join(','), ...lines].join('\r\n') + '\r\n', rows: page.rows.length, truncated: page.total > page.rows.length }
}

const maskPhone = (phone: string | null) => (phone ? `…${phone.replace(/\D/g, '').slice(-4)}` : null)

/** Corrects a person's name and/or phone. Not for platform accounts or your own, and never the email. */
export async function updatePerson(actor: PlatformIdentity, userId: string, body: Record<string, unknown>) {
  if (!UUID.test(userId)) throw new PlatformActionError(404, 'Person not found')
  if (body.email !== undefined) throw new PlatformActionError(400, 'An email address cannot be changed from here. The person changes it themselves.')
  const changes: { name?: string; phone?: string | null } = {}
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) throw new PlatformActionError(400, 'The name must be 1 to 120 characters')
    changes.name = name
  }
  if (body.phone !== undefined) {
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    if (phone && (!/^[0-9+()\-.\s]{5,24}$/.test(phone) || phone.replace(/\D/g, '').length < 5)) throw new PlatformActionError(400, 'The phone number may contain digits, spaces, + ( ) - and . only, and must be at least 5 digits')
    changes.phone = phone || null
  }
  if (Object.keys(changes).length === 0) throw new PlatformActionError(400, 'Nothing to change')
  return db.transaction(async (tx: any) => {
    const [row] = await tx.select({ id: users.id, name: users.displayName, platformRole: users.platformRole, phone: userProfiles.phone }).from(users).leftJoin(userProfiles, eq(userProfiles.userId, users.id)).where(eq(users.id, userId)).for('update', { of: users }).limit(1)
    if (!row) throw new PlatformActionError(404, 'Person not found')
    if (row.id === actor.userId) throw new PlatformActionError(409, 'You cannot do this to your own account. Use your own profile.')
    if (row.platformRole) throw new PlatformActionError(409, 'This account holds a platform role. Platform accounts are managed only with the server command.')
    if (changes.name !== undefined) await tx.update(users).set({ displayName: changes.name, updatedAt: new Date() }).where(eq(users.id, userId))
    if (changes.phone !== undefined) {
      await tx.insert(userProfiles).values({ userId, phone: changes.phone }).onConflictDoUpdate({ target: userProfiles.userId, set: { phone: changes.phone, updatedAt: new Date() } })
    }
    await appendPlatformEvent({
      actorUserId: actor.userId, actorRole: actor.role, action: 'platform.user_updated', targetType: 'user', targetId: userId,
      // The audit trail records that a number changed and its last four digits, not the whole number.
      details: { name: changes.name !== undefined ? { from: row.name, to: changes.name } : undefined, phone: changes.phone !== undefined ? { from: maskPhone(row.phone), to: maskPhone(changes.phone) } : undefined },
    }, tx)
    return { id: userId, name: changes.name ?? row.name, phone: changes.phone !== undefined ? changes.phone : row.phone }
  })
}

/** Corrects a company's name and/or country (its label; the currency and everything else stay as they are). */
export async function updateCompany(req: Request, actor: PlatformIdentity, workspaceId: string, body: Record<string, unknown>) {
  if (!UUID.test(workspaceId)) throw new PlatformActionError(404, 'Company not found')
  const changes: { name?: string; country?: string | null } = {}
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 160) throw new PlatformActionError(400, 'The company name must be 1 to 160 characters')
    changes.name = name
  }
  if (body.country !== undefined) {
    const country = typeof body.country === 'string' ? body.country.trim() : ''
    if (country.length > 80) throw new PlatformActionError(400, 'The country must be 80 characters or fewer')
    changes.country = country || null
  }
  if (Object.keys(changes).length === 0) throw new PlatformActionError(400, 'Nothing to change')
  const before = await db.transaction(async (tx: any) => {
    const [row] = await tx.select({ name: workspaces.name, country: workspaces.country }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update').limit(1)
    if (!row) throw new PlatformActionError(404, 'Company not found')
    await tx.update(workspaces).set({ ...(changes.name !== undefined ? { name: changes.name } : {}), ...(changes.country !== undefined ? { country: changes.country } : {}), updatedAt: new Date() }).where(eq(workspaces.id, workspaceId))
    await appendPlatformEvent({
      actorUserId: actor.userId, actorRole: actor.role, action: 'platform.company_updated', targetType: 'workspace', targetId: workspaceId,
      details: { name: changes.name !== undefined ? { from: row.name, to: changes.name } : undefined, country: changes.country !== undefined ? { from: row.country, to: changes.country } : undefined },
    }, tx)
    return row as { name: string; country: string | null }
  })
  // The company's own trail shows what the platform corrected, so its owners can see it.
  await recordAudit(req, { workspaceId, action: 'platform.company_updated', entityType: 'workspace', entityId: workspaceId, before, after: { name: changes.name ?? before.name, country: changes.country !== undefined ? changes.country : before.country }, actorRole: 'PLATFORM', source: 'admin' })
  return { id: workspaceId, name: changes.name ?? before.name, country: changes.country !== undefined ? changes.country : before.country }
}

