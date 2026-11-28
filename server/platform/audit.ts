import { createHash } from 'node:crypto'
import { asc, desc, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { platformAuditLogs } from '../db/app-schema'
import { canonicalJson, redactForAudit } from '../audit/auditLog'

/**
 * The platform operators' audit trail: who at Refay Management did what across companies. Append-only (the database refuses edits and deletes,
 * see database/audit_immutability.sql) and hash-chained, so any alteration, removal or reordering is detectable (verifyPlatformChain).
 *
 * Unlike the company trail this is NOT best effort for the actions it describes: callers pass their own transaction so the action and
 * its record commit together, or neither does.
 */

export type PlatformAuditSource = 'human' | 'cli'

export interface PlatformAuditEntry {
  actorUserId: string | null
  actorRole?: string | null
  action: string
  targetType?: string | null
  targetId?: string | null
  details?: unknown
  reason?: string | null
  source?: PlatformAuditSource
}

const stored = (value: unknown): unknown => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)))

interface ChainFields {
  sequence: number
  prevHash: string | null
  createdAt: Date
  actorUserId: string | null
  actorRole: string | null
  action: string
  targetType: string | null
  targetId: string | null
  details: unknown
  reason: string | null
  source: string
}

export function computePlatformEventHash(f: ChainFields): string {
  return createHash('sha256').update(canonicalJson([
    'platform', f.sequence, f.prevHash, f.createdAt.toISOString(), f.actorUserId, f.actorRole, f.action, f.targetType, f.targetId, stored(f.details), f.reason, f.source,
  ])).digest('hex')
}

/** Adds one event to the chain. Pass `tx` to make it part of the caller's transaction. */
export async function appendPlatformEvent(entry: PlatformAuditEntry, tx?: any): Promise<void> {
  const write = async (t: any) => {
    // One writer at a time, so two events can never claim the same position in the chain.
    await t.execute(sql`select pg_advisory_xact_lock(hashtext('audit-chain:platform'))`)
    const [last] = await t.select({ sequence: platformAuditLogs.sequence, eventHash: platformAuditLogs.eventHash }).from(platformAuditLogs).orderBy(desc(platformAuditLogs.sequence)).limit(1)
    const base = {
      sequence: (last?.sequence ?? 0) + 1,
      prevHash: (last?.eventHash ?? null) as string | null,
      createdAt: new Date(),
      actorUserId: entry.actorUserId,
      actorRole: entry.actorRole ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      details: redactForAudit(entry.details) ?? null,
      reason: entry.reason ? String(entry.reason).slice(0, 1000) : null,
      source: entry.source ?? 'human',
    }
    await t.insert(platformAuditLogs).values({ ...base, eventHash: computePlatformEventHash(base) })
  }
  if (tx) await write(tx)
  else await db.transaction(write)
}

/** For events that must never block what they describe, such as a refused attempt. A failure is logged, not thrown. */
export async function appendPlatformEventQuietly(entry: PlatformAuditEntry): Promise<void> {
  try { await appendPlatformEvent(entry) } catch (error) { console.error('[platform-audit] could not record', entry.action, error instanceof Error ? error.message : error) }
}

export async function listPlatformEvents(opts: { limit?: number; beforeSequence?: number } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200)
  const query = db.select().from(platformAuditLogs)
  const rows = await (opts.beforeSequence ? query.where(lt(platformAuditLogs.sequence, opts.beforeSequence)) : query).orderBy(desc(platformAuditLogs.sequence)).limit(limit + 1)
  return { events: rows.slice(0, limit), more: rows.length > limit }
}

export interface PlatformChainReport { ok: boolean; checked: number; firstBadSequence: number | null; problem: string | null }

/** Re-computes every hash and checks that no event was altered, removed, inserted or reordered. */
export async function verifyPlatformChain(): Promise<PlatformChainReport> {
  const rows = await db.select().from(platformAuditLogs).orderBy(asc(platformAuditLogs.sequence))
  let prev: string | null = null
  let expected = 1
  for (const row of rows as Array<typeof platformAuditLogs.$inferSelect>) {
    const fail = (problem: string): PlatformChainReport => ({ ok: false, checked: expected - 1, firstBadSequence: row.sequence, problem })
    if (row.sequence !== expected) return fail(`Expected event ${expected} but found ${row.sequence}: an event is missing or was inserted`)
    if ((row.prevHash ?? null) !== prev) return fail('The link to the previous event does not match')
    const recomputed = computePlatformEventHash({
      sequence: row.sequence, prevHash: row.prevHash ?? null, createdAt: row.createdAt, actorUserId: row.actorUserId ?? null, actorRole: row.actorRole ?? null,
      action: row.action, targetType: row.targetType ?? null, targetId: row.targetId ?? null, details: row.details, reason: row.reason ?? null, source: row.source,
    })
    if (recomputed !== row.eventHash) return fail('The content of this event no longer matches its recorded fingerprint')
    prev = row.eventHash
    expected++
  }
  return { ok: true, checked: rows.length, firstBadSequence: null, problem: null }
}
