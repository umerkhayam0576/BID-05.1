import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { jobs, schedulerRuns, workspaces } from '../db/app-schema'
import { emailConfigured } from '../jobs/email'
import { STUCK_AFTER_MS } from '../jobs/queue'
import { backupStatus } from '../backups/backup'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * What is going wrong in the background across every company: emails that could not be sent (invitations, notices, monthly statements), jobs that
 * stopped, and whether the scheduler is alive. Counts, kinds and a plain reason only. A job's contents (who it was for, what it said) and the raw error
 * text, which can name a company's accounts or amounts, are never returned here; that stays inside the company.
 */

const SCHEDULER_STALE_MS = 3 * 60_000
const PROBLEM_STATUSES = ['failed', 'dead', 'blocked']

export const KIND_LABELS: Record<string, string> = {
  notify: 'Notification', invitation_email: 'Invitation email', partner_invitation_email: 'Partner invitation email', client_notify: 'Client notification',
  plain_email: 'Email', email: 'Email', sms: 'Text message', approval_execute: 'Approved payment', monthly_statement: 'Monthly statement email',
  personal_statement: 'Personal statement email',
}
const kindLabel = (kind: string) => KIND_LABELS[kind] ?? kind.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

export type ProblemCategory = 'email_not_set_up' | 'bad_address' | 'email_server' | 'texts_not_set_up' | 'held_company' | 'other'
export const CATEGORIES: Record<ProblemCategory, { label: string; explain: string; retryable: boolean }> = {
  email_not_set_up: { label: 'Email is not set up on the server', explain: 'Set SMTP_HOST and SMTP_FROM, then retry: nothing was lost.', retryable: true },
  bad_address: { label: 'An address is missing or invalid', explain: 'The person has no valid email address on file. Retrying will not help until it is fixed.', retryable: false },
  email_server: { label: 'The email server refused or timed out', explain: 'Check the mail provider and the server settings, then retry.', retryable: true },
  texts_not_set_up: { label: 'Text messages are not set up on the server', explain: 'Set the Twilio settings, then retry.', retryable: true },
  held_company: { label: 'Held while the company is not active', explain: 'Sent automatically once the company is approved or reactivated.', retryable: false },
  other: { label: 'Something else went wrong', explain: 'The details are inside the company (its System Health screen) and need its consent or support access to read.', retryable: true },
}

/** A plain category from the job's kind and its stored reason. The reason itself is never passed on. */
export function categorise(job: { kind: string; lastError: string | null; status: string }): ProblemCategory {
  const error = (job.lastError ?? '').toLowerCase()
  if (error.startsWith('held: the company is')) return 'held_company'
  if (error.includes('email is not configured')) return 'email_not_set_up'
  if (error.includes('text messages are not configured')) return 'texts_not_set_up'
  if (error.includes('no valid email address') || error.includes('address is not valid') || error.includes('recipient address is not valid')) return 'bad_address'
  if (/econn|etimedout|timed out|eauth|smtp|socket|greeting|certificate|enotfound|invalid login|relay/.test(error)) return 'email_server'
  return 'other'
}

export async function getProblems(now = new Date()) {
  const runs = await db.select().from(schedulerRuns) as Array<{ name: string; lastRunAt: Date }>
  const newestScan = runs.filter((r) => r.name.startsWith('scan:')).reduce((latest: Date | null, r) => (!latest || r.lastRunAt > latest ? r.lastRunAt : latest), null)
  const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS)

  const rows = await db.select({
    id: jobs.id, workspaceId: jobs.workspaceId, kind: jobs.kind, status: jobs.status, attempts: jobs.attempts, lastError: jobs.lastError, updatedAt: jobs.updatedAt, lockedAt: jobs.lockedAt,
  }).from(jobs).where(sql`(${jobs.status} in ('failed', 'dead', 'blocked') or (${jobs.status} = 'running' and ${jobs.lockedAt} < ${stuckBefore.toISOString()}))`)
    .orderBy(desc(jobs.updatedAt)).limit(5000) as Array<{ id: string; workspaceId: string | null; kind: string; status: string; attempts: number; lastError: string | null; updatedAt: Date; lockedAt: Date | null }>

  const names: Map<string, string> = rows.length
    ? new Map<string, string>((await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, [...new Set(rows.map((r) => r.workspaceId).filter((v): v is string => Boolean(v)))]))).map((w: { id: string; name: string }) => [w.id, w.name] as [string, string]))
    : new Map<string, string>()

  const categories = new Map<ProblemCategory, number>()
  const perCompany = new Map<string, { id: string | null; name: string; count: number }>()
  const totals = { blocked: 0, failed: 0, dead: 0, stuck: 0 }
  const recent: Array<Record<string, unknown>> = []
  for (const row of rows) {
    const stuck = row.status === 'running'
    if (stuck) totals.stuck++; else totals[row.status as 'blocked' | 'failed' | 'dead']++
    const category = stuck ? 'other' : categorise(row)
    categories.set(category, (categories.get(category) ?? 0) + 1)
    const key = row.workspaceId ?? 'platform'
    const entry = perCompany.get(key) ?? { id: row.workspaceId, name: row.workspaceId ? names.get(row.workspaceId) ?? 'Unknown company' : 'Platform itself', count: 0 }
    entry.count++; perCompany.set(key, entry)
    if (recent.length < 50) recent.push({ id: row.id, what: stuck ? `${kindLabel(row.kind)} (stuck)` : kindLabel(row.kind), companyId: row.workspaceId, company: entry.name, status: stuck ? 'stuck' : row.status, category, attempts: row.attempts, since: row.updatedAt })
  }

  const [waiting] = await db.select({ n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${jobs.runAt})` }).from(jobs).where(and(eq(jobs.status, 'queued'), sql`${jobs.runAt} < ${now.toISOString()}`))
  return {
    generatedAt: now.toISOString(),
    scheduler: { running: newestScan !== null && now.getTime() - newestScan.getTime() < SCHEDULER_STALE_MS, lastScanAt: newestScan },
    email: { configured: emailConfigured() },
    backup: await (async () => { const b = await backupStatus(now); return { configured: b.configured, stale: b.stale, ageHours: b.ageHours, copyFailed: b.lastCopyFailed } })(),
    waiting: { count: waiting?.n ?? 0, oldestMinutes: waiting?.oldest ? Math.max(0, Math.round((now.getTime() - new Date(waiting.oldest).getTime()) / 60_000)) : 0 },
    totals: { ...totals, all: rows.length },
    categories: (Object.keys(CATEGORIES) as ProblemCategory[]).filter((c) => categories.has(c)).map((key) => ({ key, ...CATEGORIES[key], count: categories.get(key)! })),
    companies: [...perCompany.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    recent,
  }
}

/** Puts troubled jobs back in line, optionally only one category and/or one company. Administrators only; the count is written to the platform trail. */
export async function retryProblems(actor: PlatformIdentity, scope: { category?: unknown; companyId?: unknown }) {
  const category = typeof scope.category === 'string' && scope.category in CATEGORIES ? (scope.category as ProblemCategory) : undefined
  if (scope.category !== undefined && !category) throw new PlatformActionError(400, 'That kind of problem does not exist')
  if (category && !CATEGORIES[category].retryable) throw new PlatformActionError(409, `${CATEGORIES[category].label}: ${CATEGORIES[category].explain}`)
  const companyId = typeof scope.companyId === 'string' && scope.companyId ? scope.companyId : undefined
  if (companyId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)) throw new PlatformActionError(400, 'Choose a company from the list')

  const candidates = await db.select({ id: jobs.id, kind: jobs.kind, status: jobs.status, lastError: jobs.lastError })
    .from(jobs).where(and(inArray(jobs.status, PROBLEM_STATUSES), companyId ? eq(jobs.workspaceId, companyId) : sql`true`)).limit(5000) as Array<{ id: string; kind: string; status: string; lastError: string | null }>
  // Jobs held for a company that is not active, and bad addresses, would only fail or be held again, so they are never swept up by a general retry.
  const ids = candidates.filter((job) => { const c = categorise(job); return category ? c === category : CATEGORIES[c].retryable }).map((j) => j.id)
  let retried = 0
  await db.transaction(async (tx: any) => {
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await tx.update(jobs).set({ status: 'queued', attempts: 0, runAt: new Date(), lockedAt: null, finishedAt: null, updatedAt: new Date() })
        .where(and(inArray(jobs.id, ids.slice(i, i + 500)), inArray(jobs.status, PROBLEM_STATUSES))).returning({ id: jobs.id })
      retried += rows.length
    }
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.problems_retried', targetType: companyId ? 'company' : 'platform', targetId: companyId ?? null, details: { category: category ?? 'all retryable', retried } }, tx)
  })
  return { retried }
}
