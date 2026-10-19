import request from 'supertest'
import { SMTPServer } from 'smtp-server'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('./queue')
let scanners: typeof import('./scanners')
let emailMod: typeof import('./email')

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const notes = async (who: string, tenant: TestTenant = co) => ((await request(app).get(`/api/comms/notifications?workspaceId=${tenant.id}`).set(as(who, tenant))).body.notifications ?? []) as Array<{ type: string; title: string; body: string }>
const titles = async (who: string, tenant: TestTenant = co) => (await notes(who, tenant)).map((n) => n.title)
const count = async (who: string, title: string, tenant: TestTenant = co) => (await titles(who, tenant)).filter((t) => t === title).length
const HOUR = 3_600_000
const DAY = 24 * HOUR
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString().slice(0, 10)

// ---- a real SMTP server on localhost, so email delivery is exercised end to end
interface Captured { from: string; to: string[]; raw: string }
const inbox: Captured[] = []
let smtp: SMTPServer
let smtpPort = 0
const savedEnv: Record<string, string | undefined> = {}
const configureSmtp = (port = smtpPort) => {
  process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(port); process.env.SMTP_FROM = 'noreply@bidexact.test'; process.env.SMTP_ALLOW_INSECURE = 'true'
}
const unconfigureSmtp = () => { delete process.env.SMTP_HOST; delete process.env.SMTP_FROM }

let seq = 0
async function newLead(owner: string, fields: Record<string, unknown>, tenant: TestTenant = co) {
  const res = await request(app).post('/api/sales/leads').set(as(owner, tenant)).send({ workspaceId: tenant.id, companyName: `Sched Co ${++seq}`, clientName: 'Contact', confirmDuplicate: true })
  expect(res.status).toBe(201)
  if (Object.keys(fields).length) await db.update(schema.salesLeads).set(fields as never).where(eq(schema.salesLeads.id, res.body.id))
  return res.body.id as string
}
async function scanAndRun(now = new Date()) {
  await scanners.runScans(now)
  // Jobs are stamped with the database clock a moment after `now`, so the worker looks slightly ahead, as a real tick would.
  return queue.drain(new Date(Math.max(now.getTime(), Date.now()) + 1000))
}

beforeAll(async () => {
  assertTestDatabase()
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'SMTP_USER', 'SMTP_PASS']) savedEnv[key] = process.env[key]
  unconfigureSmtp()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('./queue')
  scanners = await import('./scanners')
  emailMod = await import('./email')
  const { registerJobHandlers } = await import('./handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('SchedCo', { owner: 'OWNER', mgr: 'ADMIN', sales: 'SALES', sales2: 'SALES', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('SchedOther', { boss: 'OWNER', rep: 'SALES' })
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onRcptTo(address, _session, callback) { callback() },
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => { inbox.push({ from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '', to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
    },
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))
  smtpPort = (smtp.server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
})

describe('the job queue', () => {
  it('creates one job per dedupe key, however many times it is enqueued', async () => {
    const key = `dedupe-${Date.now()}`
    const results = await Promise.all(Array.from({ length: 8 }, () => queue.enqueue({ workspaceId: co.id, kind: 'noop', dedupeKey: key })))
    expect(results.filter(Boolean)).toHaveLength(1)
    const rows = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key))
    expect(rows).toHaveLength(1)
  })

  it('a notification job reaches only active staff of its own company, and a re-run adds nothing', async () => {
    const key = `notify-${Date.now()}`
    await queue.enqueue({ workspaceId: co.id, kind: 'notify', dedupeKey: key, payload: { recipientUserIds: [co.users.ann.id, co.users.client1.id, other.users.boss.id], type: 'follow_up', title: 'Isolation check', body: 'x' } })
    await queue.drain()
    expect(await count('ann', 'Isolation check')).toBe(1)
    expect(await count('client1', 'Isolation check')).toBe(0)
    expect(await count('boss', 'Isolation check', other)).toBe(0)
    await queue.enqueue({ workspaceId: co.id, kind: 'notify', dedupeKey: key, payload: { recipientUserIds: [co.users.ann.id], type: 'follow_up', title: 'Isolation check', body: 'x' } })
    await queue.drain()
    expect(await count('ann', 'Isolation check')).toBe(1)
    // A person who leaves stops receiving notifications.
    await db.update(schema.memberships).set({ status: 'inactive' }).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, co.users.bob.id)))
    await queue.enqueue({ workspaceId: co.id, kind: 'notify', dedupeKey: `${key}-left`, payload: { recipientUserIds: [co.users.bob.id], type: 'follow_up', title: 'For someone who left', body: 'x' } })
    await queue.drain()
    expect(await count('bob', 'For someone who left')).toBe(0)
    await db.update(schema.memberships).set({ status: 'active' }).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, co.users.bob.id)))
  })

  it('retries a failing job with a growing delay and succeeds when the fault clears', async () => {
    let calls = 0
    queue.registerHandler('flaky', async () => { calls++; if (calls < 3) throw new Error('temporary outage') })
    await queue.enqueue({ workspaceId: co.id, kind: 'flaky', dedupeKey: `flaky-${Date.now()}` })
    const t0 = new Date()
    expect((await queue.runDueJobs({ now: t0 })).retrying).toBe(1)
    // Not due again until the backoff has passed.
    expect((await queue.runDueJobs({ now: t0 })).ran).toBe(0)
    expect((await queue.runDueJobs({ now: new Date(t0.getTime() + 31_000) })).retrying).toBe(1)
    expect((await queue.runDueJobs({ now: new Date(t0.getTime() + 31_000 + 61_000) })).succeeded).toBe(1)
    expect(calls).toBe(3)
    expect(queue.backoffMs(1)).toBe(30_000)
    expect(queue.backoffMs(2)).toBe(60_000)
    expect(queue.backoffMs(20)).toBe(3_600_000)
  })

  it('gives up after the allowed attempts, hides credentials in the error, and an administrator can re-queue it', async () => {
    let fix = false
    queue.registerHandler('doomed', async () => { if (!fix) throw new Error('login failed: password=hunter2 token: abc123'); })
    const key = `doomed-${Date.now()}`
    await queue.enqueue({ workspaceId: co.id, kind: 'doomed', dedupeKey: key, maxAttempts: 2 })
    let now = new Date()
    await queue.runDueJobs({ now })
    now = new Date(now.getTime() + 10 * 60_000)
    expect((await queue.runDueJobs({ now })).dead).toBe(1)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key))
    expect(job).toMatchObject({ status: 'dead', attempts: 2 })
    expect(job.lastError).not.toMatch(/hunter2|abc123/)
    expect(job.lastError).toMatch(/\[redacted\]/)
    expect((await request(app).post(`/api/system/jobs/${job.id}/retry`).set(as('sales')).send({ workspaceId: co.id })).status).toBe(403)
    expect((await request(app).post(`/api/system/jobs/${job.id}/retry`).set(as('boss', other)).send({ workspaceId: other.id })).status).toBe(404)
    fix = true
    expect((await request(app).post(`/api/system/jobs/${job.id}/retry`).set(as('owner')).send({ workspaceId: co.id })).body.requeued).toBe(1)
    expect((await queue.drain()).succeeded).toBeGreaterThanOrEqual(1)
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key)))[0].status).toBe('succeeded')
  })

  it('several workers draining at once run every job exactly once', async () => {
    const seen = new Map<string, number>()
    queue.registerHandler('tally', async (job) => { seen.set(job.dedupeKey, (seen.get(job.dedupeKey) ?? 0) + 1); await new Promise((r) => setTimeout(r, 5)) })
    const batch = `tally-${Date.now()}`
    for (let i = 0; i < 30; i++) await queue.enqueue({ workspaceId: co.id, kind: 'tally', dedupeKey: `${batch}-${i}` })
    await Promise.all(Array.from({ length: 5 }, () => queue.drain()))
    expect(seen.size).toBe(30)
    expect([...seen.values()].every((n) => n === 1)).toBe(true)
  })

  it('a job abandoned by a crashed worker is picked up again', async () => {
    let ran = 0
    queue.registerHandler('rescued', async () => { ran++ })
    const key = `rescued-${Date.now()}`
    await db.insert(schema.jobs).values({ workspaceId: co.id, kind: 'rescued', dedupeKey: key, status: 'running', attempts: 1, lockedAt: new Date(Date.now() - 30 * 60_000) })
    await queue.drain()
    expect(ran).toBe(1)
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key)))[0].status).toBe('succeeded')
    // A job another worker is still running is left alone.
    const fresh = `fresh-${Date.now()}`
    await db.insert(schema.jobs).values({ workspaceId: co.id, kind: 'rescued', dedupeKey: fresh, status: 'running', attempts: 1, lockedAt: new Date() })
    await queue.drain()
    expect(ran).toBe(1)
    await db.delete(schema.jobs).where(eq(schema.jobs.dedupeKey, fresh))
  })

  it('a job nobody can handle is marked dead at once rather than retried forever', async () => {
    const key = `unknown-${Date.now()}`
    await queue.enqueue({ workspaceId: co.id, kind: 'no-such-kind', dedupeKey: key })
    expect((await queue.drain()).dead).toBeGreaterThanOrEqual(1)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key))
    expect(job).toMatchObject({ status: 'dead', attempts: 1 })
    expect(job.lastError).toMatch(/No handler/)
  })
})

describe('recurring scans', () => {
  it('reminds a lead owner once when a follow-up falls due, again only if it is rescheduled, never for old, won or merged leads', async () => {
    const due = await newLead('sales', { nextFollowUpAt: new Date(Date.now() - HOUR) })
    const old = await newLead('sales2', { nextFollowUpAt: new Date(Date.now() - 8 * DAY) })
    const won = await newLead('sales2', { nextFollowUpAt: new Date(Date.now() - HOUR), stage: 'won' })
    const future = await newLead('sales2', { nextFollowUpAt: new Date(Date.now() + DAY) })
    void old; void won; void future
    await scanAndRun()
    expect(await count('sales', 'Follow-up due')).toBe(1)
    expect(await count('sales2', 'Follow-up due')).toBe(0)
    await scanAndRun(); await scanAndRun()
    expect(await count('sales', 'Follow-up due')).toBe(1)
    await db.update(schema.salesLeads).set({ nextFollowUpAt: new Date(Date.now() - 30 * 60_000) }).where(eq(schema.salesLeads.id, due))
    await scanAndRun()
    expect(await count('sales', 'Follow-up due')).toBe(2)
  })

  it('escalates a follow-up that is a day overdue to the people who can reassign leads, not to the owner', async () => {
    await newLead('sales2', { nextFollowUpAt: new Date(Date.now() - 30 * HOUR) })
    await scanAndRun()
    expect(await count('owner', 'Follow-up overdue')).toBeGreaterThanOrEqual(1)
    expect(await count('mgr', 'Follow-up overdue')).toBeGreaterThanOrEqual(1)
    expect(await count('sales2', 'Follow-up overdue')).toBe(0)
    expect(await count('sales', 'Follow-up overdue')).toBe(0)
    const before = await count('owner', 'Follow-up overdue')
    await scanAndRun()
    expect(await count('owner', 'Follow-up overdue')).toBe(before)
  })

  it('nudges the owner once about a quotation with no answer after three days', async () => {
    const lead = await newLead('sales2', {})
    const make = async (sentDaysAgo: number, status = 'sent') => {
      const [q] = await db.insert(schema.salesQuotes).values({ workspaceId: co.id, leadId: lead, quoteNumber: `Q-S-${++seq}-${Date.now()}`, title: 'Scope', clientEmail: 'c@example.test', currency: 'USD', status, subtotal: '10.00', createdByUserId: co.users.owner.id, sentAt: new Date(Date.now() - sentDaysAgo * DAY) }).returning()
      return q.id as string
    }
    await make(4); await make(1); await make(5, 'accepted')
    await scanAndRun()
    expect((await notes('sales2')).filter((n) => n.title === 'Quotation has had no answer')).toHaveLength(1)
    await scanAndRun()
    expect((await notes('sales2')).filter((n) => n.title === 'Quotation has had no answer')).toHaveLength(1)
  })

  it('warns a project team before the deadline and its managers when it is late, never the client, never for finished or client-held projects', async () => {
    const mk = async (name: string, dueDate: string, status = 'active') => {
      const [p] = await db.insert(schema.projects).values({ workspaceId: co.id, name, status, dueDate, budget: '0' }).returning()
      await db.insert(schema.projectAccess).values([
        { workspaceId: co.id, projectId: p.id, userId: co.users.owner.id, accessRole: 'manager' },
        { workspaceId: co.id, projectId: p.id, userId: co.users.ann.id, accessRole: 'member' },
        { workspaceId: co.id, projectId: p.id, userId: co.users.client1.id, accessRole: 'client' },
      ])
      return p.id as string
    }
    const monday = (() => { const d = new Date(); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d })()
    const soon = await mk('Deadline soon', iso(DAY))
    await mk('Deadline today', iso(0))
    await mk('Deadline late', iso(-3 * DAY))
    const held = await mk('Held by client', iso(-3 * DAY))
    await db.insert(schema.projectDeliverables).values({ workspaceId: co.id, projectId: held, title: 'Drawings', status: 'submitted', createdByUserId: co.users.owner.id })
    await mk('Finished late', iso(-3 * DAY), 'completed')
    void soon; void monday
    await scanAndRun()
    const ann = await notes('ann')
    expect(ann.filter((n) => n.title === 'Project due today' && n.body.startsWith('Deadline today'))).toHaveLength(1)
    expect(ann.some((n) => n.body.startsWith('Deadline soon'))).toBe(true)
    expect(ann.some((n) => n.title === 'Project is overdue')).toBe(false) // only managers hear about lateness
    const ownerNotes = await notes('owner')
    expect(ownerNotes.filter((n) => n.title === 'Project is overdue' && n.body.startsWith('Deadline late'))).toHaveLength(1)
    expect(ownerNotes.some((n) => n.body.startsWith('Held by client'))).toBe(false)
    expect(ownerNotes.some((n) => n.body.startsWith('Finished late'))).toBe(false)
    expect((await notes('client1')).filter((n) => n.type === 'deadline')).toHaveLength(0)
    await scanAndRun()
    expect((await notes('owner')).filter((n) => n.title === 'Project is overdue' && n.body.startsWith('Deadline late'))).toHaveLength(1)
  })

  it('tells people about a timer left running for more than twelve hours, once', async () => {
    const [project] = await db.insert(schema.projects).values({ workspaceId: co.id, name: 'Timer project', status: 'active', budget: '0' }).returning()
    await db.insert(schema.timeEntries).values({ workspaceId: co.id, userId: co.users.ann.id, projectId: project.id, status: 'running', startedAt: new Date(Date.now() - 13 * HOUR), lastResumedAt: new Date(Date.now() - 13 * HOUR) })
    await db.insert(schema.timeEntries).values({ workspaceId: co.id, userId: co.users.bob.id, projectId: project.id, status: 'running', startedAt: new Date(Date.now() - HOUR), lastResumedAt: new Date(Date.now() - HOUR) })
    await scanAndRun(); await scanAndRun()
    expect(await count('ann', 'Your timer is still running')).toBe(1)
    expect(await count('bob', 'Your timer is still running')).toBe(0)
  })

  it('another company\'s items only ever reach that company\'s people', async () => {
    await newLead('rep', { nextFollowUpAt: new Date(Date.now() - HOUR) }, other)
    await scanAndRun()
    expect(await count('rep', 'Follow-up due', other)).toBe(1)
    const rows = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientUserId, other.users.rep.id))
    expect(rows.every((r: { workspaceId: string | null }) => r.workspaceId === other.id)).toBe(true)
  })

  it('records every scan so a stopped scheduler is visible', async () => {
    await scanners.runScans(new Date())
    const runs = await db.select().from(schema.schedulerRuns)
    expect(runs.map((r: { name: string }) => r.name)).toEqual(expect.arrayContaining(['scan:follow-ups', 'scan:quotes', 'scan:deadlines', 'scan:forgotten-timers']))
    expect(runs.every((r: { lastError: string | null; name: string }) => r.name.startsWith('scan:') ? r.lastError === null : true)).toBe(true)
  })
})

describe('email', () => {
  it('without an email provider, notification emails wait as blocked jobs while in-app notifications still arrive', async () => {
    unconfigureSmtp()
    await newLead('sales', { nextFollowUpAt: new Date(Date.now() - 20 * 60_000) })
    await scanAndRun()
    expect(await count('sales', 'Follow-up due')).toBeGreaterThanOrEqual(1)
    const status = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('owner'))).body
    expect(status.email).toMatchObject({ configured: false, lastTest: null })
    expect(status.jobs.byStatus.blocked).toBeGreaterThanOrEqual(1)
    const blocked = status.problems.find((p: { status: string; kind: string }) => p.status === 'blocked' && p.kind === 'email')
    expect(blocked.lastError).toMatch(/not configured/)
    expect(blocked.summary).toBe('Follow-up due')
    // Draining again does not touch blocked jobs.
    expect((await queue.drain()).blocked).toBe(0)
  })

  it('once email is configured, blocked jobs can be re-queued and are delivered exactly once', async () => {
    configureSmtp()
    inbox.length = 0
    const res = await request(app).post('/api/system/jobs/retry-blocked').set(as('owner')).send({ workspaceId: co.id })
    expect(res.status).toBe(200)
    expect(res.body.requeued).toBeGreaterThanOrEqual(1)
    await queue.drain()
    expect(inbox.length).toBeGreaterThanOrEqual(1)
    const [salesUser] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.sales.id))
    const mail = inbox.find((m) => m.to.includes(salesUser.email))!
    expect(mail).toBeTruthy()
    expect(mail.from).toBe('noreply@bidexact.test')
    expect(mail.raw).toMatch(/Subject: Follow-up due/)
    const sent = inbox.length
    await queue.drain(); await scanAndRun()
    expect(inbox.length).toBe(sent)
    // Only people in the company get mail, and clients never do.
    expect(inbox.every((m) => !m.to.some((a) => a.startsWith('client1')))).toBe(true)
  })

  it('refuses addresses and subjects that could inject headers', async () => {
    configureSmtp()
    inbox.length = 0
    await expect(emailMod.sendEmail({ to: 'a@example.test\r\nBcc: spy@example.test', subject: 'x', text: 'y' })).rejects.toThrow(/not valid/)
    await emailMod.sendEmail({ to: 'a@example.test', subject: 'Hello\r\nBcc: spy@example.test', text: 'body' })
    expect(inbox).toHaveLength(1)
    expect(inbox[0].to).toEqual(['a@example.test'])
    expect(inbox[0].raw).not.toMatch(/^Bcc:/im)
    expect(inbox[0].raw).toMatch(/Subject: Hello Bcc: spy@example.test/)
  })

  it('the test-email action proves delivery, reports failure honestly, and is for integration managers only', async () => {
    configureSmtp()
    inbox.length = 0
    expect((await request(app).post('/api/system/test-email').set(as('ann')).send({ workspaceId: co.id })).status).toBe(403)
    expect((await request(app).post('/api/system/test-email').set(as('sales')).send({ workspaceId: co.id })).status).toBe(403)
    const ok = await request(app).post('/api/system/test-email').set(as('owner')).send({ workspaceId: co.id })
    expect(ok.status).toBe(200)
    expect(ok.body.ok).toBe(true)
    expect(inbox.some((m) => m.raw.includes('Test email from your workspace'))).toBe(true)
    let status = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('owner'))).body
    expect(status.email.configured).toBe(true)
    expect(status.email.lastTest.ok).toBe(true)
    // Point at a closed port: the failure is reported, not hidden.
    configureSmtp(1)
    const bad = await request(app).post('/api/system/test-email').set(as('owner')).send({ workspaceId: co.id })
    expect(bad.status).toBe(502)
    expect(bad.body.ok).toBe(false)
    status = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('owner'))).body
    expect(status.email.lastTest.ok).toBe(false)
    configureSmtp()
  })

  it('a mail server outage is retried with backoff and then given up on, visibly', async () => {
    configureSmtp(1) // nothing listens here
    const user = co.users.mgr.id
    const key = `outage-${Date.now()}`
    await queue.enqueue({ workspaceId: co.id, kind: 'email', dedupeKey: key, payload: { userId: user, subject: 'Outage test', text: 'x' }, maxAttempts: 3 })
    let now = new Date()
    for (let i = 0; i < 3; i++) { await queue.runDueJobs({ now }); now = new Date(now.getTime() + 2 * HOUR) }
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, key))
    expect(job).toMatchObject({ status: 'dead', attempts: 3 })
    expect(job.lastError).toBeTruthy()
    const status = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('mgr'))).body
    expect(status.problems.some((p: { id: string; status: string }) => p.id === job.id && p.status === 'dead')).toBe(true)
    configureSmtp()
  })
})

describe('the scheduler loop body', () => {
  it('a scan pass finds work and a worker pass delivers it, exactly as the timers do', async () => {
    const { scanOnce, workOnce } = await import('./scheduler')
    const lead = await newLead('sales', { nextFollowUpAt: new Date(Date.now() - 15 * 60_000) })
    const before = await count('sales', 'Follow-up due')
    await scanOnce()
    await new Promise((r) => setTimeout(r, 1100)) // jobs are stamped with the database clock
    await workOnce()
    expect(await count('sales', 'Follow-up due')).toBe(before + 1)
    void lead
  })
  it('two servers scanning at the same moment cannot double-notify', async () => {
    const { scanOnce, workOnce } = await import('./scheduler')
    await newLead('sales2', { nextFollowUpAt: new Date(Date.now() - 10 * 60_000) })
    const before = await count('sales2', 'Follow-up due')
    await Promise.all([scanOnce(), scanOnce(), scanOnce()])
    await new Promise((r) => setTimeout(r, 1100))
    await Promise.all([workOnce(), workOnce()])
    expect(await count('sales2', 'Follow-up due')).toBe(before + 1)
  })
})

describe('system status', () => {
  it('is for administrators and auditors only, and scoped to the company', async () => {
    for (const who of ['sales', 'ann', 'client1']) expect((await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as(who))).status).toBe(403)
    expect((await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    const mine = (await request(app).get(`/api/system/status?workspaceId=${other.id}`).set(as('boss', other))).body
    expect(JSON.stringify(mine.problems)).not.toMatch(/Outage test/)
    const ours = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('owner'))).body
    expect(ours.canManage).toBe(true)
    expect(ours.scheduler.running).toBe(true) // scans just ran above
    expect(Object.keys(ours.jobs.byStatus).length).toBeGreaterThan(0)
  })

  it('says plainly when nothing has been scanning', async () => {
    await db.update(schema.schedulerRuns).set({ lastRunAt: new Date(Date.now() - 10 * 60_000) }).where(sql`${schema.schedulerRuns.name} like 'scan:%'`)
    const status = (await request(app).get(`/api/system/status?workspaceId=${co.id}`).set(as('owner'))).body
    expect(status.scheduler.running).toBe(false)
    expect(status.scheduler.note).toMatch(/not being processed/)
  })
})
