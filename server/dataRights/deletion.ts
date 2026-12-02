import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { companyDeletions, companyExports, companySubscriptions, memberships, notifications, users, workspaces } from '../db/app-schema'
import { isDeliverableAddress } from '../jobs/email'
import { enqueue } from '../jobs/queue'
import { appendPlatformEvent } from '../platform/audit'
import type { PlatformIdentity } from '../platform/access'
import { DataRightsError, exportDir } from './export'
import { companyTables, KEEP_ON_DELETE, safeIdentifier, UNLINK_ON_DELETE } from './tables'

/**
 * Deleting a company. The owner asks (with their password, and by typing the company's name); the request waits out a cooling-off period during which the
 * company keeps working and the owner can cancel; platform staff can put it on hold; then every row and file of the company is removed.
 *
 * What stays, and why: the company's row (its name and details wiped, marked deleted) with its subscription and the invoices the platform sent it, because
 * those are the platform's own accounting records; the deletion request itself (who asked, when, how much was removed); and the platform's own audit trail.
 * People's accounts stay too: an account belongs to its person and may belong to other companies. Backups made before the deletion keep the data until
 * they age out (see BACKUP_KEEP_DAYS); a deleted company is never restored from them.
 */

export const graceDays = () => { const n = Number(process.env.DELETION_GRACE_DAYS); return Number.isInteger(n) && n >= 0 && n <= 90 ? n : 14 }
const storageRoot = () => path.resolve(process.env.FILE_STORAGE_ROOT || path.join(process.cwd(), 'private-storage'))
const DAY = 86_400_000
/** Triggers that make these tables append-only. They are switched off for the length of one deletion transaction, and only there. */
const APPEND_ONLY: Array<[string, string]> = [['app_audit_logs', 'app_audit_logs_no_change'], ['app_legal_document_audit_logs', 'app_legal_document_audit_logs_no_change'], ['app_journal_entries', 'app_journal_entries_no_change'], ['app_journal_lines', 'app_journal_lines_no_change']]

export type Deletion = typeof companyDeletions.$inferSelect

export async function currentDeletion(workspaceId: string): Promise<Deletion | null> {
  const [row] = await db.select().from(companyDeletions).where(and(eq(companyDeletions.workspaceId, workspaceId), eq(companyDeletions.status, 'pending'))).limit(1)
  return (row as Deletion) ?? null
}

async function ownersAndAdmins(workspaceId: string) {
  return db.select({ id: users.id, email: users.email }).from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin']), eq(users.status, 'active'))) as Promise<Array<{ id: string; email: string }>>
}

async function tell(workspaceId: string | null, people: Array<{ id: string; email: string }>, title: string, body: string, key: string, entityId: string | null) {
  if (workspaceId) await db.insert(notifications).values(people.map((p) => ({ workspaceId, recipientUserId: p.id, type: 'data_deletion', title, body, entityType: 'company_deletion', entityId }))).catch(() => undefined)
  for (const p of people) if (isDeliverableAddress(p.email)) await enqueue({ kind: 'plain_email', dedupeKey: `${key}:${p.id}`, payload: { to: p.email, subject: title, text: `${body}\n\n--\nRefay Management` } })
}

/** The owner's request. Anything that checks who they are and that they meant it (password, typed name) is the caller's job. */
export async function requestDeletion(workspaceId: string, userId: string, reason: unknown) {
  const [company] = await db.select({ name: workspaces.name, status: workspaces.status }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  if (!company || company.status === 'deleted') throw new DataRightsError(404, 'Company not found')
  const text = typeof reason === 'string' ? reason.trim().slice(0, 500) : ''
  const scheduledFor = new Date(Date.now() + graceDays() * DAY)
  let row: Deletion
  try { [row] = await db.insert(companyDeletions).values({ workspaceId, companyName: company.name, requestedByUserId: userId, scheduledFor, reason: text || null }).returning() } catch (error: any) {
    if (error?.cause?.code === '23505' || /unique/i.test(String(error?.cause?.message ?? error?.message))) throw new DataRightsError(409, 'A deletion is already scheduled for this company')
    throw error
  }
  const people = await ownersAndAdmins(workspaceId)
  const when = scheduledFor.toISOString().slice(0, 10)
  await tell(workspaceId, people, `Deletion of ${company.name} is scheduled`, `${company.name} and all its data will be permanently deleted on ${when}. Until then everything works as normal. To keep the company, cancel the deletion under Settings, Your data. If you want a copy of your data, request it there before ${when}.`, `deletion-requested:${row.id}`, row.id)
  await appendPlatformEvent({ actorUserId: null, action: 'platform.company_deletion_requested', targetType: 'company', targetId: workspaceId, reason: "Requested by the company's owner", details: { deletionId: row.id, company: company.name, scheduledFor: when } })
  return row
}

export async function cancelDeletion(workspaceId: string, userId: string) {
  const current = await currentDeletion(workspaceId)
  if (!current) throw new DataRightsError(404, 'No deletion is scheduled for this company')
  await db.update(companyDeletions).set({ status: 'cancelled', cancelledAt: new Date(), cancelledByUserId: userId }).where(eq(companyDeletions.id, current.id))
  await tell(workspaceId, await ownersAndAdmins(workspaceId), `Deletion of ${current.companyName} was cancelled`, `The scheduled deletion of ${current.companyName} was cancelled. Nothing was removed.`, `deletion-cancelled:${current.id}`, current.id)
  await appendPlatformEvent({ actorUserId: null, action: 'platform.company_deletion_cancelled', targetType: 'company', targetId: workspaceId, reason: "Cancelled by the company's owner", details: { deletionId: current.id } })
  return { status: 'cancelled' as const }
}

// ---- the platform's side: a hold stops a deletion from running (a legal matter, a dispute) until it is released

export async function setHold(actor: PlatformIdentity, id: string, hold: boolean, reason: unknown) {
  const why = typeof reason === 'string' ? reason.trim().slice(0, 300) : ''
  if (hold && why.length < 3) throw new DataRightsError(400, 'Say why the deletion is being held')
  const [row] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(companyDeletions).where(eq(companyDeletions.id, id)).limit(1) : []
  if (!row) throw new DataRightsError(404, 'Deletion request not found')
  if (row.status !== 'pending') throw new DataRightsError(409, `This deletion is ${row.status}`)
  await db.transaction(async (tx: any) => {
    await tx.update(companyDeletions).set(hold ? { onHold: true, holdReason: why, holdByUserId: actor.userId } : { onHold: false, holdReason: null, holdByUserId: null }).where(eq(companyDeletions.id, id))
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: hold ? 'platform.company_deletion_held' : 'platform.company_deletion_released', targetType: 'company', targetId: row.workspaceId, reason: hold ? why : null, details: { deletionId: id } }, tx)
  })
  return { onHold: hold }
}

export async function listDeletions() {
  const rows = await db.select().from(companyDeletions).orderBy(desc(companyDeletions.requestedAt)).limit(200) as Deletion[]
  const names = new Map<string, string>((rows.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.requestedByUserId))])) : []).map((u: { id: string; name: string }) => [u.id, u.name] as [string, string]))
  const owed = rows.length ? await db.execute(sql`select workspace_id, count(*)::int as n from app_platform_invoices where status = 'open' and workspace_id in (${sql.join(rows.map((r) => sql`${r.workspaceId}::uuid`), sql`, `)}) group by workspace_id`) as unknown as { rows?: Array<{ workspace_id: string; n: number }> } | Array<{ workspace_id: string; n: number }> : []
  const openInvoices = new Map((Array.isArray(owed) ? owed : owed.rows ?? []).map((r) => [r.workspace_id, r.n]))
  const exports = await db.select({ status: companyExports.status, n: sql<number>`count(*)::int` }).from(companyExports).groupBy(companyExports.status) as Array<{ status: string; n: number }>
  return {
    graceDays: graceDays(),
    exports: Object.fromEntries(exports.map((e) => [e.status, e.n])),
    deletions: rows.map((r) => ({ id: r.id, companyId: r.workspaceId, company: r.companyName, requestedBy: names.get(r.requestedByUserId) ?? 'Someone', requestedAt: r.requestedAt, scheduledFor: r.scheduledFor, status: r.status, reason: r.reason, onHold: r.onHold, holdReason: r.holdReason, executedAt: r.executedAt, openInvoices: openInvoices.get(r.workspaceId) ?? 0, removed: r.status === 'executed' ? r.summary : null, error: r.status === 'failed' ? r.error : null })),
  }
}

// ---- running a deletion

/** Everything gone, or nothing: rows are removed in one transaction. Returns how many of each kind, and files. */
export async function eraseCompany(workspaceId: string): Promise<{ rows: Record<string, number>; files: boolean }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) throw new Error('Not a company id')
  const tables = await companyTables()
  const rows: Record<string, number> = {}
  await db.transaction(async (tx: any) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('company-erase'))`)
    // The append-only protection of the audit and ledger tables is lifted for this transaction only (it comes back on its own if anything fails).
    for (const [table, trigger] of APPEND_ONLY) await tx.execute(sql.raw(`ALTER TABLE ${safeIdentifier(table)} DISABLE TRIGGER ${safeIdentifier(trigger)}`))
    // Roles carry their permission links in a table that has no company column of its own.
    const links = await tx.execute(sql`delete from app_role_permissions where role_id in (select id from app_roles where workspace_id = ${workspaceId}) returning 1`)
    rows.role_permissions = (Array.isArray(links) ? links : links.rows ?? []).length
    for (const table of tables) {
      if (KEEP_ON_DELETE.has(table.name)) continue
      const id = safeIdentifier(table.name)
      if (UNLINK_ON_DELETE.has(table.name)) { await tx.execute(sql.raw(`UPDATE ${id} SET workspace_id = NULL WHERE workspace_id = '${workspaceId}'`)); continue }
      const res = await tx.execute(sql`delete from ${sql.raw(id)} where workspace_id = ${workspaceId} returning 1`)
      const n = (Array.isArray(res) ? res : res.rows ?? []).length
      if (n) rows[table.name.replace(/^app_/, '')] = n
    }
    for (const [table, trigger] of APPEND_ONLY) await tx.execute(sql.raw(`ALTER TABLE ${safeIdentifier(table)} ENABLE TRIGGER ${safeIdentifier(trigger)}`))
  })
  // Stored files: the company's own folder in private storage.
  const folder = path.join(storageRoot(), workspaceId)
  const hadFiles = existsSync(folder)
  if (hadFiles) rmSync(folder, { recursive: true, force: true })
  return { rows, files: hadFiles }
}

/** Lifting the append-only protection briefly locks a few busy tables, so another request can occasionally make the database stop one side (a deadlock or a lock wait): try again a few times. */
async function eraseWithRetry(workspaceId: string) {
  for (let attempt = 1; ; attempt++) {
    try { return await eraseCompany(workspaceId) } catch (error: any) {
      const code = error?.cause?.code ?? error?.code
      if ((code === '40P01' || code === '55P03' || code === '40001') && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * attempt)); continue }
      throw error
    }
  }
}

/** Anything still carrying the company's id after a deletion (rows written by a request that was already in flight), found by the same sweep. */
async function leftovers(workspaceId: string): Promise<number> {
  let left = 0
  for (const table of await companyTables()) {
    if (KEEP_ON_DELETE.has(table.name) || UNLINK_ON_DELETE.has(table.name)) continue
    const res = await db.execute(sql`select count(*)::int as n from ${sql.raw(safeIdentifier(table.name))} where workspace_id = ${workspaceId}`) as unknown as { rows?: Array<{ n: number }> } | Array<{ n: number }>
    left += (Array.isArray(res) ? res : res.rows ?? [])[0]?.n ?? 0
  }
  return left
}

export async function executeDeletion(deletionId: string, now = new Date()): Promise<{ status: 'executed' | 'failed'; error?: string }> {
  const [row] = await db.select().from(companyDeletions).where(eq(companyDeletions.id, deletionId)).limit(1) as Deletion[]
  if (!row || row.status !== 'pending') throw new DataRightsError(409, 'This deletion is not waiting to run')
  if (row.onHold) throw new DataRightsError(409, 'This deletion is on hold')
  const workspaceId = row.workspaceId
  const people = await ownersAndAdmins(workspaceId)
  const [before] = await db.select({ status: workspaces.status, reason: workspaces.statusReason, changedAt: workspaces.statusChangedAt }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  try {
    // 1. Stop the company working, so nothing new is written while it is erased.
    await db.update(workspaces).set({ status: 'suspended', statusReason: 'Being deleted at the owner\'s request', statusChangedAt: now }).where(eq(workspaces.id, workspaceId))
    await new Promise((r) => setTimeout(r, 750))
    // 2. Remove the exports it made, then everything else.
    const mine = await db.select({ fileName: companyExports.fileName }).from(companyExports).where(eq(companyExports.workspaceId, workspaceId)) as Array<{ fileName: string | null }>
    for (const e of mine) if (e.fileName) { try { rmSync(path.join(exportDir(), path.basename(e.fileName)), { force: true }) } catch { /* the keep time removes it anyway */ } }
    const first = await eraseWithRetry(workspaceId)
    // 3. A second sweep for anything an in-flight request wrote while the first ran.
    let second: Awaited<ReturnType<typeof eraseCompany>> | null = null
    if ((await leftovers(workspaceId)) > 0) second = await eraseWithRetry(workspaceId)
    if ((await leftovers(workspaceId)) > 0) throw new Error('Some of the company\'s data could not be removed')
    const rows = { ...first.rows }
    if (second) for (const [k, v] of Object.entries(second.rows)) rows[k] = (rows[k] ?? 0) + v
    // 4. What is kept: the company's row with its details wiped, its subscription ended, and the platform's invoices as they are.
    await db.transaction(async (tx: any) => {
      await tx.update(workspaces).set({ name: `Deleted company ${workspaceId.slice(0, 8)}`, slug: `deleted-${workspaceId}`, country: null, taxId: null, industryLabel: null, metadata: {}, createdByUserId: null, status: 'deleted', statusReason: 'Deleted at the owner\'s request', statusChangedAt: now }).where(eq(workspaces.id, workspaceId))
      await tx.update(companySubscriptions).set({ status: 'cancelled', cancelledOn: now.toISOString().slice(0, 10), renewsOn: null, note: null, updatedAt: now }).where(and(eq(companySubscriptions.workspaceId, workspaceId), sql`${companySubscriptions.status} <> 'cancelled'`))
      await tx.update(companyDeletions).set({ status: 'executed', executedAt: now, summary: { removed: rows, filesRemoved: first.files, total: Object.values(rows).reduce((t, n) => t + n, 0) }, error: null }).where(eq(companyDeletions.id, deletionId))
      await appendPlatformEvent({ actorUserId: null, action: 'platform.company_deleted', targetType: 'company', targetId: workspaceId, reason: "Deleted at the owner's request after the waiting period", details: { deletionId, company: row.companyName, removed: rows, filesRemoved: first.files } }, tx)
    })
    await tell(null, people, `${row.companyName} has been deleted`, `As requested, ${row.companyName} and all its data have been permanently deleted. Backups made earlier are removed as they age out.`, `deletion-done:${deletionId}`, null)
    return { status: 'executed' }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : 'The deletion stopped'
    // Nothing was removed (the erase is all-or-nothing), so the company is put back the way it was.
    if (before) await db.update(workspaces).set({ status: before.status, statusReason: before.reason, statusChangedAt: before.changedAt }).where(and(eq(workspaces.id, workspaceId), eq(workspaces.status, 'suspended')))
    await db.update(companyDeletions).set({ status: 'failed', error: message }).where(eq(companyDeletions.id, deletionId))
    await appendPlatformEvent({ actorUserId: null, action: 'platform.company_deletion_failed', targetType: 'company', targetId: workspaceId, reason: message, details: { deletionId } })
    return { status: 'failed', error: message }
  }
}

/** The scheduler's daily work: remind the owners a day ahead, run what is due (one at a time), and remove old exports. `only` limits it to some companies (for tests). */
export async function processDataRights(now = new Date(), opts: { only?: string[] } = {}): Promise<number> {
  let work = 0
  const scope = opts.only ? inArray(companyDeletions.workspaceId, opts.only) : sql`true`
  const soon = await db.select().from(companyDeletions).where(and(eq(companyDeletions.status, 'pending'), sql`${companyDeletions.reminderSentAt} is null`, lte(companyDeletions.scheduledFor, new Date(now.getTime() + DAY)), scope)) as Deletion[]
  for (const d of soon) {
    await db.update(companyDeletions).set({ reminderSentAt: now }).where(eq(companyDeletions.id, d.id))
    await tell(d.workspaceId, await ownersAndAdmins(d.workspaceId), `${d.companyName} will be deleted within a day`, `${d.companyName} and all its data will be permanently deleted on ${d.scheduledFor.toISOString().slice(0, 10)}. This is your last reminder. To keep the company, cancel under Settings, Your data.`, `deletion-reminder:${d.id}`, d.id)
    work++
  }
  const [due] = await db.select().from(companyDeletions).where(and(eq(companyDeletions.status, 'pending'), eq(companyDeletions.onHold, false), lte(companyDeletions.scheduledFor, now), scope)).orderBy(asc(companyDeletions.scheduledFor)).limit(1) as Deletion[]
  if (due) { await executeDeletion(due.id, now); work++ }
  return work
}
