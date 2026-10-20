import { and, eq, gte, sql } from 'drizzle-orm'
import { db } from '../db'
import { auditLogs, ledgerAccounts, securityEvents } from '../db/app-schema'
import { enqueue } from '../jobs/queue'
import { reconcile, reportByCurrency } from '../ledger/service'
import type { NotifyPayload } from '../jobs/handlers'

/**
 * Watchers that turn recorded facts into a notification. Each uses a dedupe key per day or hour, so running again never repeats a message.
 *  - Repeated refusals of one person inside a company go to the people who can audit security in that company.
 *  - One person refused in several companies they do not belong to is recorded as a platform-level "probing" event (never shown in a company).
 *  - Ledger drift: a bank account that no longer matches its ledger, or a currency that is out of balance, goes to finance.
 */

export const DENIAL_THRESHOLD = 5
export const PROBING_COMPANIES = 3
const HOUR = 3_600_000

async function notify(workspaceId: string, dedupeKey: string, payload: NotifyPayload): Promise<number> {
  if (!payload.recipientUserIds.length) return 0
  return (await enqueue({ workspaceId, kind: 'notify', dedupeKey, payload: payload as unknown as Record<string, unknown> })) ? 1 : 0
}

async function holders(workspaceId: string, code: string): Promise<string[]> {
  const { usersWithPermission } = await import('../jobs/scanners')
  return usersWithPermission(workspaceId, code)
}

export async function scanRepeatedDenials(now: Date): Promise<number> {
  const since = new Date(now.getTime() - HOUR)
  const rows = await db.select({ workspaceId: auditLogs.workspaceId, actor: auditLogs.actorUserId, n: sql<number>`count(*)::int` }).from(auditLogs)
    .where(and(eq(auditLogs.action, 'security.access_denied'), gte(auditLogs.createdAt, since))).groupBy(auditLogs.workspaceId, auditLogs.actorUserId)
    .having(sql`count(*) >= ${DENIAL_THRESHOLD}`).limit(200) as Array<{ workspaceId: string; actor: string | null; n: number }>
  const bucket = Math.floor(now.getTime() / HOUR)
  let queued = 0
  for (const r of rows) {
    if (!r.actor) continue
    queued += await notify(r.workspaceId, `denials:${r.workspaceId}:${r.actor}:${bucket}`, {
      recipientUserIds: (await holders(r.workspaceId, 'security.audit')).filter((id) => id !== r.actor), type: 'security', title: 'Repeated refused actions',
      body: `A team member was refused ${r.n} times in the last hour. See the audit trail for "security.access_denied".`,
    })
  }
  return queued
}

export async function scanProbing(now: Date): Promise<number> {
  const since = new Date(now.getTime() - HOUR)
  const rows = await db.select({ userId: securityEvents.userId, companies: sql<number>`count(distinct ${securityEvents.workspaceAttempted})::int` }).from(securityEvents)
    .where(and(eq(securityEvents.eventType, 'access_denied'), gte(securityEvents.createdAt, since))).groupBy(securityEvents.userId)
    .having(sql`count(distinct ${securityEvents.workspaceAttempted}) >= ${PROBING_COMPANIES}`).limit(200) as Array<{ userId: string; companies: number }>
  let recorded = 0
  for (const r of rows) {
    const [existing] = await db.select({ id: securityEvents.id }).from(securityEvents).where(and(eq(securityEvents.userId, r.userId), eq(securityEvents.eventType, 'probing_pattern'), gte(securityEvents.createdAt, since))).limit(1)
    if (existing) continue
    await db.insert(securityEvents).values({ userId: r.userId, workspaceAttempted: null, eventType: 'probing_pattern', method: 'SCAN', route: `refused in ${r.companies} companies within an hour`, status: 403 })
    console.warn(`[security] user ${r.userId} was refused in ${r.companies} companies they do not belong to within an hour`)
    recorded++
  }
  return recorded
}

export async function scanLedgerDrift(now: Date): Promise<number> {
  const day = now.toISOString().slice(0, 10)
  const workspaces = await db.selectDistinct({ id: ledgerAccounts.workspaceId }).from(ledgerAccounts).limit(500) as Array<{ id: string }>
  let queued = 0
  for (const { id: workspaceId } of workspaces) {
    const problems: Array<{ key: string; text: string }> = []
    for (const a of await reconcile(workspaceId)) {
      if (a.inLedger && a.difference !== '0.00') problems.push({ key: `${a.financeAccountId}:${a.difference}`, text: `${a.name} (${a.currency}) differs from the ledger by ${a.difference}` })
    }
    for (const c of await reportByCurrency(workspaceId)) if (!c.balanced) problems.push({ key: `unbalanced:${c.currency}`, text: `The ${c.currency} ledger is out of balance` })
    if (!problems.length) continue
    const to = await holders(workspaceId, 'finance.manage')
    for (const p of problems) queued += await notify(workspaceId, `ledger-drift:${workspaceId}:${p.key}:${day}`, { recipientUserIds: to, type: 'finance', title: 'The books need attention', body: p.text })
  }
  return queued
}
