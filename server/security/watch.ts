import { and, eq, gte, sql } from 'drizzle-orm'
import { db } from '../db'
import { auditLogs, ledgerAccounts, securityEvents } from '../db/app-schema'
import { enqueue } from '../jobs/queue'
import { reconcile, reportByCurrency } from '../ledger/service'
import type { NotifyPayload } from '../jobs/handlers'
import { effective, PLATFORM } from './automations'

/**
 * Watchers that turn recorded facts into a notification. Each uses a dedupe key per day or hour, so running again never repeats a message.
 * Their switches and numbers come from app_automation_settings (see automations.ts), read on every run.
 *  - Repeated refusals of one person inside a company go to the people who can audit security in that company.
 *  - One person refused in several companies they do not belong to is recorded as a platform-level "probing" event (never shown in a company).
 *  - Ledger drift: a bank account that no longer matches its ledger, or a currency that is out of balance, goes to finance.
 */

const MINUTE = 60_000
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
  // Find companies with any recent refusal, then apply each company's own settings.
  const recent = await db.selectDistinct({ workspaceId: auditLogs.workspaceId }).from(auditLogs)
    .where(and(eq(auditLogs.action, 'security.access_denied'), gte(auditLogs.createdAt, new Date(now.getTime() - 24 * HOUR)))).limit(500) as Array<{ workspaceId: string }>
  let queued = 0
  for (const { workspaceId } of recent) {
    const cfg = await effective(workspaceId, 'repeated_denials')
    if (!cfg.enabled) continue
    const since = new Date(now.getTime() - cfg.params.windowMinutes * MINUTE)
    const rows = await db.select({ actor: auditLogs.actorUserId, n: sql<number>`count(*)::int` }).from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, 'security.access_denied'), gte(auditLogs.createdAt, since))).groupBy(auditLogs.actorUserId)
      .having(sql`count(*) >= ${cfg.params.threshold}`).limit(200) as Array<{ actor: string | null; n: number }>
    const bucket = Math.floor(now.getTime() / (cfg.params.windowMinutes * MINUTE))
    for (const r of rows) {
      if (!r.actor) continue
      queued += await notify(workspaceId, `denials:${workspaceId}:${r.actor}:${bucket}`, {
        recipientUserIds: (await holders(workspaceId, 'security.audit')).filter((id) => id !== r.actor), type: 'security', title: 'Repeated refused actions',
        body: `A team member was refused ${r.n} times in the last ${cfg.params.windowMinutes} minutes. See the audit trail for "security.access_denied".`,
      })
    }
  }
  return queued
}

export async function scanProbing(now: Date): Promise<number> {
  const cfg = await effective(PLATFORM, 'probing')
  if (!cfg.enabled) return 0
  const since = new Date(now.getTime() - cfg.params.windowMinutes * MINUTE)
  const rows = await db.select({ userId: securityEvents.userId, companies: sql<number>`count(distinct ${securityEvents.workspaceAttempted})::int` }).from(securityEvents)
    .where(and(eq(securityEvents.eventType, 'access_denied'), gte(securityEvents.createdAt, since))).groupBy(securityEvents.userId)
    .having(sql`count(distinct ${securityEvents.workspaceAttempted}) >= ${cfg.params.companies}`).limit(200) as Array<{ userId: string; companies: number }>
  let recorded = 0
  for (const r of rows) {
    const [existing] = await db.select({ id: securityEvents.id }).from(securityEvents).where(and(eq(securityEvents.userId, r.userId), eq(securityEvents.eventType, 'probing_pattern'), gte(securityEvents.createdAt, since))).limit(1)
    if (existing) continue
    await db.insert(securityEvents).values({ userId: r.userId, workspaceAttempted: null, eventType: 'probing_pattern', method: 'SCAN', route: `refused in ${r.companies} companies within ${cfg.params.windowMinutes} minutes`, status: 403 })
    console.warn(`[security] user ${r.userId} was refused in ${r.companies} companies they do not belong to within ${cfg.params.windowMinutes} minutes`)
    recorded++
  }
  return recorded
}

export async function scanLedgerDrift(now: Date): Promise<number> {
  const day = now.toISOString().slice(0, 10)
  const workspaces = await db.selectDistinct({ id: ledgerAccounts.workspaceId }).from(ledgerAccounts).limit(500) as Array<{ id: string }>
  let queued = 0
  for (const { id: workspaceId } of workspaces) {
    const cfg = await effective(workspaceId, 'ledger_drift')
    if (!cfg.enabled) continue
    const problems: Array<{ key: string; text: string }> = []
    for (const a of await reconcile(workspaceId)) {
      if (a.inLedger && a.difference !== null && Math.abs(Number(a.difference)) > cfg.params.tolerance) problems.push({ key: `${a.financeAccountId}:${a.difference}`, text: `${a.name} (${a.currency}) differs from the ledger by ${a.difference}` })
    }
    for (const c of await reportByCurrency(workspaceId)) if (!c.balanced) problems.push({ key: `unbalanced:${c.currency}`, text: `The ${c.currency} ledger is out of balance` })
    if (!problems.length) continue
    const to = await holders(workspaceId, 'finance.manage')
    for (const p of problems) queued += await notify(workspaceId, `ledger-drift:${workspaceId}:${p.key}:${day}`, { recipientUserIds: to, type: 'finance', title: 'The books need attention', body: p.text })
  }
  return queued
}
