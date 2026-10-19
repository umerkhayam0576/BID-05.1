import type { Request } from 'express'
import { db } from '../db'
import { auditLogs } from '../db/app-schema'

/**
 * Append-only audit trail for sensitive actions. There is deliberately no update or delete
 * function: audit history cannot be edited through the application.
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

export interface AuditEntry {
  workspaceId: string
  action: string
  entityType: string
  entityId?: string | null
  before?: unknown
  after?: unknown
}

export async function recordAudit(req: Request, entry: AuditEntry): Promise<void> {
  try {
    const entityId = entry.entityId && UUID_PATTERN.test(entry.entityId) ? entry.entityId : null
    const after = entry.entityId && !entityId
      ? { ...(redactForAudit(entry.after) as object | undefined), entityRef: entry.entityId }
      : redactForAudit(entry.after)
    await db.insert(auditLogs).values({
      workspaceId: entry.workspaceId,
      actorUserId: req.auth?.userId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId,
      beforeData: redactForAudit(entry.before) ?? null,
      afterData: after ?? null,
    })
  } catch (error) {
    console.error('[audit] could not record', entry.action, error instanceof Error ? error.message : error)
  }
}
