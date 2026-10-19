import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { jobs, schedulerRuns, users } from '../db/app-schema'
import { emailConfigured, sendEmail } from './email'
import { recordRun } from './scanners'
import { requeue, safeError, STUCK_AFTER_MS } from './queue'

/** System health for administrators: is the scheduler alive, is email working, which background jobs are in trouble. Mounted at /api/system. */
export const systemRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SCHEDULER_STALE_MS = 3 * 60_000

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

function fail(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

async function context(req: Request, anyOf: string[]) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (!anyOf.some((permission) => ctx.permissions.includes(permission))) throw new HttpError(403, `Permission denied: ${anyOf[0]}`)
  return { workspaceId, ctx }
}

systemRoutes.get('/status', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, ['integrations.manage', 'security.audit'])
    const now = new Date()
    const runs = await db.select().from(schedulerRuns)
    const scanRuns = runs.filter((r: { name: string }) => r.name.startsWith('scan:'))
    const newestScan = scanRuns.reduce((latest: Date | null, r: { lastRunAt: Date }) => (!latest || r.lastRunAt > latest ? r.lastRunAt : latest), null as Date | null)
    const schedulerRunning = newestScan !== null && now.getTime() - newestScan.getTime() < SCHEDULER_STALE_MS

    const counts = await db.select({ status: jobs.status, n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.workspaceId, workspaceId)).groupBy(jobs.status)
    const byStatus: Record<string, number> = Object.fromEntries(counts.map((c: { status: string; n: number }) => [c.status, c.n]))
    const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS)
    const problems = await db.select().from(jobs).where(and(
      eq(jobs.workspaceId, workspaceId),
      sql`(${jobs.status} in ('failed', 'dead', 'blocked') or (${jobs.status} = 'running' and ${jobs.lockedAt} < ${stuckBefore.toISOString()}))`,
    )).orderBy(desc(jobs.updatedAt)).limit(50)
    const [oldest] = await db.select({ runAt: sql<Date | null>`min(${jobs.runAt})` }).from(jobs).where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.status, 'queued')))
    const lastTest = runs.find((r: { name: string }) => r.name === 'email-test')

    return res.json({
      now: now.toISOString(),
      canManage: ctx.permissions.includes('integrations.manage'),
      scheduler: {
        enabled: process.env.SCHEDULER_ENABLED !== 'false',
        running: schedulerRunning,
        lastScanAt: newestScan,
        note: schedulerRunning ? null : 'No scan has run in the last 3 minutes. Reminders, deadline warnings and retries are not being processed.',
        runs: runs.filter((r: { name: string }) => r.name !== 'email-test').map((r: { name: string; lastRunAt: Date; lastDurationMs: number | null; lastResult: unknown; lastError: string | null }) => ({ name: r.name, lastRunAt: r.lastRunAt, lastDurationMs: r.lastDurationMs, lastResult: r.lastResult, lastError: r.lastError })),
      },
      email: {
        configured: emailConfigured(),
        lastTest: lastTest ? { at: lastTest.lastRunAt, ok: !lastTest.lastError, error: lastTest.lastError } : null,
        note: !emailConfigured() ? 'Email is not configured on the server, so notification emails wait as blocked jobs. In-app notifications still work.' : lastTest && !lastTest.lastError ? null : 'Configured but not yet verified: send a test email.',
      },
      jobs: { byStatus, queuedOldestAt: oldest?.runAt ?? null },
      problems: problems.map((job: typeof jobs.$inferSelect) => ({
        id: job.id, kind: job.kind, status: job.status, attempts: job.attempts, maxAttempts: job.maxAttempts, lastError: job.lastError,
        runAt: job.runAt, updatedAt: job.updatedAt, summary: (job.payload as { title?: string; subject?: string })?.title ?? (job.payload as { subject?: string })?.subject ?? null,
      })),
    })
  } catch (error) { return fail(res, error, 'Could not load system status') }
})

systemRoutes.post('/jobs/retry-blocked', async (req, res) => {
  try {
    const { workspaceId } = await context(req, ['integrations.manage'])
    const count = await requeue(workspaceId, undefined, ['blocked'])
    await recordAudit(req, { workspaceId, action: 'system.jobs_requeued', entityType: 'job', after: { scope: 'blocked', count } })
    return res.json({ requeued: count })
  } catch (error) { return fail(res, error, 'Could not re-queue jobs') }
})

systemRoutes.post('/jobs/:id/retry', async (req, res) => {
  try {
    const { workspaceId } = await context(req, ['integrations.manage'])
    const id = UUID.test(String(req.params.id)) ? String(req.params.id) : ''
    const count = id ? await requeue(workspaceId, [id]) : 0
    if (!count) throw new HttpError(404, 'No failed job with that id in this company')
    await recordAudit(req, { workspaceId, action: 'system.job_requeued', entityType: 'job', entityId: id })
    return res.json({ requeued: count })
  } catch (error) { return fail(res, error, 'Could not re-queue the job') }
})

// Sends a real message to the signed-in administrator. Email is only called "working" after this succeeds.
systemRoutes.post('/test-email', async (req, res) => {
  const started = Date.now()
  try {
    const { workspaceId, ctx } = await context(req, ['integrations.manage'])
    if (!emailConfigured()) throw new HttpError(409, 'Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId)).limit(1)
    if (!me?.email) throw new HttpError(409, 'Your account has no email address')
    try {
      await sendEmail({ to: me.email, subject: 'Test email from your workspace', text: 'This message confirms the server can send email. No action is needed.' })
    } catch (sendError) {
      const message = safeError(sendError)
      await recordRun('email-test', started, {}, message)
      await recordAudit(req, { workspaceId, action: 'system.email_test_failed', entityType: 'email', after: { error: message } })
      return res.status(502).json({ ok: false, error: message })
    }
    await recordRun('email-test', started, { to: 'administrator' }, null)
    await recordAudit(req, { workspaceId, action: 'system.email_test_sent', entityType: 'email' })
    return res.json({ ok: true, sentTo: me.email })
  } catch (error) { return fail(res, error, 'Could not send the test email') }
})


