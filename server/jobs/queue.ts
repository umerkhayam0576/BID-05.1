import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { jobs } from '../db/app-schema'

/**
 * Durable background jobs.
 *
 *  - Idempotent: every job has a dedupe key; enqueueing the same key twice creates one job, so a scan that runs
 *    twice, or two servers scanning at once, cannot create duplicate notifications or emails.
 *  - Exactly-one worker: jobs are claimed with FOR UPDATE SKIP LOCKED, so parallel workers never run the same job.
 *  - Retries: a failed attempt is retried later with exponential backoff, up to maxAttempts, then marked dead.
 *  - Blocked: a handler that throws BlockedError needs a person to fix configuration; the job waits (no retry storm)
 *    and shows up in system status until someone re-queues it.
 *  - Recovery: a job left "running" by a crashed process is put back after STUCK_AFTER_MS.
 */

export type JobRow = typeof jobs.$inferSelect

export class BlockedError extends Error {
  readonly blocked = true
}

/** Jobs that reach people outside the company. A company that is not live (waiting for approval, suspended) sends none of them. */
const OUTGOING_KINDS = new Set(['invitation_email', 'partner_invitation_email', 'client_notify', 'plain_email', 'email', 'sms'])

export type JobHandler = (job: JobRow) => Promise<void>
const handlers = new Map<string, JobHandler>()
export const registerHandler = (kind: string, handler: JobHandler) => { handlers.set(kind, handler) }

export const STUCK_AFTER_MS = 10 * 60_000
const BACKOFF_BASE_MS = 30_000
const BACKOFF_MAX_MS = 60 * 60_000

export const backoffMs = (attempt: number) => Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1), BACKOFF_MAX_MS)

/** Keeps error text short and free of anything that looks like a credential. */
export function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/authorization\s*[=:]\s*(?:bearer|basic)?\s*\S+/gi, 'authorization=[redacted]')
    .replace(/bearer\s+\S+/gi, 'bearer [redacted]')
    .replace(/(pass(word)?|secret|token|api[_-]?key)\s*[=:]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 500)
}

export interface EnqueueInput {
  workspaceId?: string | null
  kind: string
  dedupeKey: string
  payload?: Record<string, unknown>
  runAt?: Date
  maxAttempts?: number
}

/** Returns true when a new job was created, false when the same dedupe key already exists. `executor` may be a transaction. */
export async function enqueue(input: EnqueueInput, executor: any = db): Promise<boolean> {
  const inserted = await executor.insert(jobs).values({
    workspaceId: input.workspaceId ?? null,
    kind: input.kind,
    dedupeKey: input.dedupeKey.slice(0, 300),
    payload: input.payload ?? {},
    runAt: input.runAt ?? new Date(),
    maxAttempts: input.maxAttempts ?? 5,
  }).onConflictDoNothing().returning({ id: jobs.id })
  return inserted.length > 0
}

/** Atomically takes up to `limit` due jobs for this worker. */
export async function claimDue(limit: number, now: Date): Promise<JobRow[]> {
  return db.transaction(async (tx: any) => {
    const due = await tx.select({ id: jobs.id }).from(jobs)
      .where(and(inArray(jobs.status, ['queued', 'failed']), lte(jobs.runAt, now)))
      .orderBy(jobs.runAt).limit(limit).for('update', { skipLocked: true })
    if (!due.length) return []
    return tx.update(jobs).set({ status: 'running', lockedAt: now, attempts: sql`${jobs.attempts} + 1`, updatedAt: now })
      .where(inArray(jobs.id, due.map((row: { id: string }) => row.id))).returning()
  })
}

/** Puts jobs abandoned by a crashed worker back in line (or kills them if they have used every attempt). */
export async function recoverStuck(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS)
  const stuck = await db.update(jobs).set({
    status: sql`case when ${jobs.attempts} >= ${jobs.maxAttempts} then 'dead' else 'failed' end`,
    lastError: 'The worker stopped before this job finished',
    runAt: now, lockedAt: null, updatedAt: now,
    finishedAt: sql`case when ${jobs.attempts} >= ${jobs.maxAttempts} then ${now.toISOString()}::timestamptz else null end`,
  }).where(and(eq(jobs.status, 'running'), lte(jobs.lockedAt, cutoff))).returning({ id: jobs.id })
  return stuck.length
}

export interface RunSummary { ran: number; succeeded: number; retrying: number; dead: number; blocked: number }

export async function runDueJobs(options: { limit?: number; now?: Date } = {}): Promise<RunSummary> {
  const now = options.now ?? new Date()
  await recoverStuck(now)
  const claimed = await claimDue(options.limit ?? 25, now)
  const summary: RunSummary = { ran: claimed.length, succeeded: 0, retrying: 0, dead: 0, blocked: 0 }
  for (const job of claimed) {
    const handler = handlers.get(job.kind)
    try {
      if (job.workspaceId && OUTGOING_KINDS.has(job.kind)) {
        const { companyStatusOf } = await import('../platform/companyStatus')
        const status = await companyStatusOf(job.workspaceId)
        if (status && status !== 'active') throw new BlockedError(`Held: the company is ${status === 'pending' ? 'waiting for approval' : status}. It is sent once the company is approved.`)
      }
      if (!handler) throw Object.assign(new Error(`No handler is registered for job kind "${job.kind}"`), { fatal: true })
      await handler(job)
      await db.update(jobs).set({ status: 'succeeded', finishedAt: new Date(), lastError: null, lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, job.id))
      summary.succeeded++
    } catch (error) {
      const message = safeError(error)
      if ((error as BlockedError).blocked) {
        await db.update(jobs).set({ status: 'blocked', lastError: message, lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, job.id))
        summary.blocked++
      } else if (job.attempts >= job.maxAttempts || (error as { fatal?: boolean }).fatal) {
        await db.update(jobs).set({ status: 'dead', lastError: message, finishedAt: new Date(), lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, job.id))
        summary.dead++
      } else {
        await db.update(jobs).set({ status: 'failed', lastError: message, runAt: new Date(now.getTime() + backoffMs(job.attempts)), lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, job.id))
        summary.retrying++
      }
    }
  }
  return summary
}

/** Runs until no due job is left (bounded), used by the worker loop and tests. */
export async function drain(now?: Date, maxRounds = 20): Promise<RunSummary> {
  const total: RunSummary = { ran: 0, succeeded: 0, retrying: 0, dead: 0, blocked: 0 }
  for (let round = 0; round < maxRounds; round++) {
    const result = await runDueJobs({ now })
    for (const key of Object.keys(total) as Array<keyof RunSummary>) total[key] += result[key]
    if (result.ran === 0) break
  }
  return total
}

/** Puts finished-with-trouble jobs back in line. Attempts restart so a fixed problem gets a full set of retries. */
export async function requeue(workspaceId: string, ids?: string[], statuses: string[] = ['dead', 'blocked', 'failed']): Promise<number> {
  const conditions = [eq(jobs.workspaceId, workspaceId), inArray(jobs.status, statuses)]
  if (ids) conditions.push(inArray(jobs.id, ids))
  const rows = await db.update(jobs).set({ status: 'queued', attempts: 0, runAt: new Date(), lockedAt: null, finishedAt: null, updatedAt: new Date() }).where(and(...conditions)).returning({ id: jobs.id })
  return rows.length
}
