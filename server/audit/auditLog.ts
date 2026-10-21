import { createHash } from 'node:crypto'
import type { Request } from 'express'
import { asc, eq, isNotNull, and, sql } from 'drizzle-orm'
import { db } from '../db'
import { auditLogs } from '../db/app-schema'

/**
 * Append-only audit trail for sensitive actions. There is deliberately no update or delete
 * function, the database itself refuses UPDATE, DELETE and TRUNCATE on the table
 * (database/audit_immutability.sql), and each company's events form a hash chain so that any
 * alteration, removal or reordering is detectable (verifyAuditChain).
 *
 * Writing the audit row is best effort (a failure is logged, never thrown) so an audit outage
 * cannot corrupt or block the business operation that has already been committed.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SENSITIVE_KEY = /password|passcode|token|secret|api_?key|bank|iban|swift|routing|account_?number|credential|ssn|otp/i

/** Removes credentials and payment details before anything is stored. */
export function redactForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (depth > 5) return '[truncated]'
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactForAudit(item, depth + 1))
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactForAudit(inner, depth + 1)
    }
    return out
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`
  return value
}

export type AuditSource = 'human' | 'automation' | 'admin'

export interface AuditEntry {
  workspaceId: string
  action: string
  entityType: string
  entityId?: string | null
  before?: unknown
  after?: unknown
  /** Why the action was taken, when the person or policy gave a reason. */
  reason?: string | null
  /** Ties together the events of one request, approval or transaction. */
  correlationId?: string | null
  /** The actor's effective role when the action was taken, if the caller knows it. */
  actorRole?: string | null
  source?: AuditSource
}

/** JSON with keys in a fixed order, so the same event always hashes the same way whatever order PostgreSQL returns keys in. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value as Record<string, unknown>).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`
}

export interface ChainFields {
  workspaceId: string
  sequence: number
  prevHash: string | null
  createdAt: Date
  actorUserId: string | null
  actorRole: string | null
  action: string
  entityType: string
  entityId: string | null
  beforeData: unknown
  afterData: unknown
  reason: string | null
  correlationId: string | null
  source: string
}

// What the database stores is the JSON form of the payload (undefined keys dropped, dates as text). Hash that form, so a verifier reading the row back computes the same value.
const stored = (value: unknown): unknown => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)))

export function computeEventHash(f: ChainFields): string {
  return createHash('sha256').update(canonicalJson([
    f.workspaceId, f.sequence, f.prevHash, f.createdAt.toISOString(), f.actorUserId, f.actorRole, f.action, f.entityType, f.entityId,
    stored(f.beforeData), stored(f.afterData), f.reason, f.correlationId, f.source,
  ])).digest('hex')
}

async function appendEvent(entry: AuditEntry, actorUserId: string | null): Promise<void> {
  const entityId = entry.entityId && UUID_PATTERN.test(entry.entityId) ? entry.entityId : null
  const after = entry.entityId && !entityId
    ? { ...(redactForAudit(entry.after) as object | undefined), entityRef: entry.entityId }
    : redactForAudit(entry.after)
  const base = {
    workspaceId: entry.workspaceId,
    actorUserId,
    actorRole: entry.actorRole ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId,
    beforeData: redactForAudit(entry.before) ?? null,
    afterData: after ?? null,
    reason: entry.reason ? String(entry.reason).slice(0, 1000) : null,
    correlationId: entry.correlationId ? String(entry.correlationId).slice(0, 100) : null,
    source: entry.source ?? 'human',
  }
  await db.transaction(async (tx: any) => {
    // One writer at a time per company, so two events can never claim the same position in the chain.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`audit-chain:${entry.workspaceId}`}))`)
    const [last] = await tx.select({ sequence: auditLogs.sequence, eventHash: auditLogs.eventHash }).from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, entry.workspaceId), isNotNull(auditLogs.sequence))).orderBy(sql`${auditLogs.sequence} desc`).limit(1)
    const sequence = (last?.sequence ?? 0) + 1
    const prevHash: string | null = last?.eventHash ?? null
    const createdAt = new Date()
    const eventHash = computeEventHash({ ...base, sequence, prevHash, createdAt })
    await tx.insert(auditLogs).values({ ...base, sequence, prevHash, eventHash, createdAt })
  })
  // Tell the people who should hear about it (see communications/activity.ts). Loaded on demand so the audit trail never depends on it.
  try {
    const { onAuditEvent } = await import('../communications/activity')
    const afterData = (after ?? {}) as Record<string, any>
    await onAuditEvent({ workspaceId: entry.workspaceId, actorUserId: actorUserId ?? (typeof afterData.byUserId === 'string' ? afterData.byUserId : null), action: entry.action, entityType: entry.entityType, entityId, after: afterData })
  } catch { /* a notice that cannot be sent never affects the record */ }
}

/** A person's action. Best effort: a failure is logged, never thrown, so an audit outage cannot undo a committed business action. */
export async function recordAudit(req: Request, entry: AuditEntry): Promise<void> {
  try {
    await appendEvent(entry, req.auth?.userId ?? null)
  } catch (error) {
    console.error('[audit] could not record', entry.action, error instanceof Error ? error.message : error)
  }
}

/** An action taken by the system on its own authority (a scheduled job, an approval deadline). It names the policy in `reason`. */
export async function recordSystemAudit(entry: AuditEntry): Promise<void> {
  try {
    await appendEvent({ ...entry, source: entry.source ?? 'automation' }, null)
  } catch (error) {
    console.error('[audit] could not record', entry.action, error instanceof Error ? error.message : error)
  }
}

export interface ChainReport {
  ok: boolean
  checked: number
  /** Events written before the chain existed. They cannot be proven unaltered and are reported, not trusted. */
  unchained: number
  firstBadSequence: number | null
  problem: string | null
}

/** Re-computes every hash of one company's chain and checks that no event was altered, removed, inserted or reordered. */
export async function verifyAuditChain(workspaceId: string): Promise<ChainReport> {
  const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, workspaceId), isNotNull(auditLogs.sequence))).orderBy(asc(auditLogs.sequence))
  const [{ n: unchained }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(and(eq(auditLogs.workspaceId, workspaceId), sql`${auditLogs.sequence} is null`))
  let prev: string | null = null
  let expected = 1
  for (const row of rows as Array<typeof auditLogs.$inferSelect>) {
    const fail = (problem: string): ChainReport => ({ ok: false, checked: expected - 1, unchained, firstBadSequence: row.sequence, problem })
    if (row.sequence !== expected) return fail(`Expected event ${expected} but found ${row.sequence}: an event is missing or was inserted`)
    if ((row.prevHash ?? null) !== prev) return fail('The link to the previous event does not match')
    const recomputed = computeEventHash({
      workspaceId: row.workspaceId, sequence: row.sequence!, prevHash: row.prevHash ?? null, createdAt: row.createdAt, actorUserId: row.actorUserId ?? null,
      actorRole: row.actorRole ?? null, action: row.action, entityType: row.entityType, entityId: row.entityId ?? null, beforeData: row.beforeData, afterData: row.afterData,
      reason: row.reason ?? null, correlationId: row.correlationId ?? null, source: row.source,
    })
    if (recomputed !== row.eventHash) return fail('The content of this event no longer matches its recorded fingerprint')
    prev = row.eventHash
    expected++
  }
  return { ok: true, checked: rows.length, unchained, firstBadSequence: null, problem: null }
}
