import { sql } from 'drizzle-orm'
import { db } from '../db'
import { registerJobHandlers } from './handlers'
import { drain } from './queue'
import { recordRun, runScans } from './scanners'

/**
 * The in-process scheduler. One timer finds new work (scans, every minute), another runs queued jobs (every 10 s).
 * It is safe to run on several servers at once: scans take a database lock so only one scans at a time (and are idempotent
 * anyway), and jobs are claimed with row locks.
 *
 * Off in tests and when SCHEDULER_ENABLED=false.
 */

const SCAN_LOCK_KEY = 7_340_001
let started = false
const timers: NodeJS.Timeout[] = []

/** One scan pass; exported so tests can run exactly what the timer runs. */
export async function scanOnce() {
  await db.transaction(async (tx: any) => {
    const [{ locked }] = (await tx.execute(sql`select pg_try_advisory_xact_lock(${SCAN_LOCK_KEY}) as locked`)).rows
    if (!locked) return
    await runScans(new Date())
  })
}

/** One worker pass; exported for tests. */
export async function workOnce() {
  const started = Date.now()
  const result = await drain()
  if (result.ran > 0) await recordRun('worker', started, { ...result }, null)
}

export function startScheduler() {
  if (started || process.env.SCHEDULER_ENABLED === 'false' || process.env.NODE_ENV === 'test') return false
  started = true
  registerJobHandlers()
  const guarded = (name: string, task: () => Promise<void>) => () => { task().catch((error) => console.error(`[scheduler] ${name} failed:`, error instanceof Error ? error.message : error)) }
  timers.push(setInterval(guarded('scan', scanOnce), 60_000), setInterval(guarded('worker', workOnce), 10_000))
  for (const timer of timers) timer.unref()
  // First pass shortly after boot rather than waiting a full interval.
  setTimeout(guarded('scan', scanOnce), 5_000).unref()
  console.log('[scheduler] started (scan every 60s, jobs every 10s)')
  return true
}

export function stopScheduler() {
  for (const timer of timers.splice(0)) clearInterval(timer)
  started = false
}
