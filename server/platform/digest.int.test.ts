import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration: companies that have gone quiet, and the daily summary email. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let summary: typeof import('./summary')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
const keep: Record<string, string | undefined> = {}
const DAY = 86_400_000

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (path: string, who: TestUser = admin) => request(app).get(`/api/platform${path}`).set(bearer(who))
const act = (workspaceId: string, daysAgo: number, source = 'human', action = 'smoke.did_something') => db.insert(schema.auditLogs).values({ workspaceId, action, entityType: 'thing', source, createdAt: new Date(Date.now() - daysAgo * DAY) })
const registered = (workspaceId: string, daysAgo: number) => db.update(schema.workspaces).set({ createdAt: new Date(Date.now() - daysAgo * DAY) }).where(eq(schema.workspaces.id, workspaceId))
const clearMarker = () => db.delete(schema.platformSettings).where(eq(schema.platformSettings.key, 'daily_summary_last_day'))
const quietCount = async () => (await get('/stats')).body.companies.quiet as number
const rowOf = async (id: string) => (await get('/companies?limit=200')).body.companies.find((c: any) => c.id === id)

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  keep.hour = process.env.PLATFORM_SUMMARY_HOUR_UTC
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  summary = await import('./summary')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Digest Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.platformSettings)
  if (keep.hour === undefined) delete process.env.PLATFORM_SUMMARY_HOUR_UTC
  else process.env.PLATFORM_SUMMARY_HOUR_UTC = keep.hour
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('companies that have gone quiet', () => {
  it('a live company with nothing done for a month is quiet; one with recent activity, or just registered, is not', async () => {
    const before = await quietCount()
    const recent = await createTenant('Quiet Recent Co', { boss: 'OWNER' })
    const stale = await createTenant('Quiet Stale Co', { boss: 'OWNER' })
    const abandoned = await createTenant('Quiet Abandoned Co', { boss: 'OWNER' })
    const fresh = await createTenant('Quiet Fresh Co', { boss: 'OWNER' })
    await registered(recent.id, 90); await act(recent.id, 2)
    await registered(stale.id, 90); await act(stale.id, 45); await act(stale.id, 40)
    await registered(abandoned.id, 60) // never did anything
    // fresh: registered a moment ago, nothing done yet: new, not quiet

    expect(await rowOf(recent.id)).toMatchObject({ quiet: false })
    expect(await rowOf(stale.id)).toMatchObject({ quiet: true })
    expect(await rowOf(abandoned.id)).toMatchObject({ quiet: true })
    expect(await rowOf(fresh.id)).toMatchObject({ quiet: false })
    expect(new Date((await rowOf(stale.id)).lastActiveAt).getTime()).toBeLessThan(Date.now() - 39 * DAY)
    expect(new Date((await rowOf(recent.id)).lastActiveAt).getTime()).toBeGreaterThan(Date.now() - 3 * DAY)
    // never active: it counts from the day it registered
    expect(Math.round((Date.now() - new Date((await rowOf(abandoned.id)).lastActiveAt).getTime()) / DAY)).toBe(60)
    expect(await quietCount() - before).toBe(2)
    expect((await get('/stats')).body.companies.quietDays).toBe(30)
  })

  it('only a real person\'s actions count, not the platform\'s own or automatic ones, and only live companies can be quiet', async () => {
    const co = await createTenant('Quiet Machines Co', { boss: 'OWNER' })
    await registered(co.id, 80)
    await act(co.id, 1, 'admin'); await act(co.id, 1, 'automation')
    // Being turned away is not doing something, and neither are the platform's own records in the company's trail.
    await act(co.id, 1, 'human', 'security.access_denied'); await act(co.id, 1, 'human', 'platform.company_approved')
    expect(await rowOf(co.id)).toMatchObject({ quiet: true })
    await db.update(schema.workspaces).set({ status: 'suspended' }).where(eq(schema.workspaces.id, co.id))
    expect(await rowOf(co.id)).toMatchObject({ quiet: false })
  })

  it('shows on the company page too', async () => {
    const co = await createTenant('Quiet Detail Co', { boss: 'OWNER' })
    await registered(co.id, 50)
    const detail = (await get(`/companies/${co.id}`, support)).body
    expect(detail.quiet).toBe(true)
    expect(Math.round((Date.now() - new Date(detail.lastActiveAt).getTime()) / DAY)).toBe(50)
    await act(co.id, 0)
    expect((await get(`/companies/${co.id}`, support)).body.quiet).toBe(false)
  })
})

describe('the daily summary email', () => {
  beforeAll(async () => {
    process.env.PLATFORM_SUMMARY_HOUR_UTC = '0'
    // Something worth reporting: a company waiting for approval.
    const founder = await createTenant('Summary Founder Co', { boss: 'OWNER' })
    const created = await request(app).post('/api/entities').set(bearer(founder.users.boss)).send({ name: 'Summary Waiting Co', country: 'United States', legalStructure: 'llc', industryType: 'services', ownershipPercent: 100, profitSharePercent: 100 })
    expect(created.status).toBe(201)
  })
  beforeEach(async () => { process.env.PLATFORM_SUMMARY_HOUR_UTC = '0'; await clearMarker(); await db.delete(schema.platformSettings).where(eq(schema.platformSettings.key, 'daily_summary')) })

  it('says nothing on a day with nothing to report, and something when there is news', () => {
    const quietDay = { newCompanyCount: 0, newCompanies: [], waitingCount: 0, waiting: [], newPeople: 0, hired: 0, joined: 0, left: 0, payingCompanies: 3, pastDue: 0, quiet: 2, monthly: [] }
    expect(summary.hasNews(quietDay)).toBe(false)
    for (const change of [{ newCompanyCount: 1, newCompanies: ['A'] }, { waitingCount: 1, waiting: ['B'] }, { newPeople: 1 }, { hired: 1 }, { joined: 1 }, { left: 1 }, { pastDue: 1 }]) expect(summary.hasNews({ ...quietDay, ...change })).toBe(true)
  })

  it('writes a plain, readable email with what happened and where things stand', () => {
    const { subject, text } = summary.renderSummary({ newCompanyCount: 2, newCompanies: ['Acme Detailing', 'Beta Steel'], waitingCount: 1, waiting: ['Acme Detailing'], newPeople: 3, hired: 1, joined: 2, left: 0, payingCompanies: 4, pastDue: 1, quiet: 2, monthly: [{ currency: 'USD', amount: '490.00' }] }, 'https://app.example.test')
    expect(subject).toBe('Platform summary: 2 new companies')
    expect(text).toContain('New companies (2):\n  - Acme Detailing\n  - Beta Steel')
    expect(text).toContain('Waiting for your approval (1):')
    expect(text).toContain('People: 3 new accounts, 1 hired, 2 joined a company, 0 left.')
    expect(text).toContain('4 paying companies (490.00 USD a month)')
    expect(text).toContain('1 subscription is overdue')
    expect(text).toContain('2 live companies have gone quiet')
    expect(text).toContain('https://app.example.test')
    expect(text).toContain('turn this email off under Settings')
    const small = summary.renderSummary({ newCompanyCount: 0, newCompanies: [], waitingCount: 1, waiting: ['Solo'], newPeople: 0, hired: 0, joined: 0, left: 0, payingCompanies: 1, pastDue: 0, quiet: 0, monthly: [] })
    expect(small.subject).toBe('Platform summary: 1 waiting for approval')
    expect(small.text).not.toContain('New companies')
    expect(small.text).toContain('1 paying company')
  })

  it('gives the true totals when there are more companies than names to list', () => {
    const names = Array.from({ length: 10 }, (_, i) => `Company ${i + 1}`)
    const { text } = summary.renderSummary({ newCompanyCount: 14, newCompanies: names, waitingCount: 12, waiting: names, newPeople: 0, hired: 0, joined: 0, left: 0, payingCompanies: 0, pastDue: 0, quiet: 0, monthly: [] })
    expect(text).toContain('New companies (14):')
    expect(text).toContain('Waiting for your approval (12):')
    expect(text).toContain('  ...and 4 more')
    expect(text).toContain('  ...and 2 more')
  })

  it('queues one email per administrator, with no company attached, and only once however often it is checked', async () => {
    const now = new Date()
    const day = now.toISOString().slice(0, 10)
    // Other tests in the same run share this database and run the scheduler's scans too, so look only at what THIS scan adds.
    const already = new Set((await summary.summaryJobsFor(day)).map((j: any) => j.id))
    const first = await summary.scanPlatformSummary(now)
    const added = (await summary.summaryJobsFor(day)).filter((j: any) => !already.has(j.id))
    expect(first).toBe(added.length)
    expect(added.length).toBeGreaterThan(0)
    expect(added.every((j: any) => j.kind === 'plain_email' && j.workspaceId === null)).toBe(true)
    // one per administrator per day: no address appears twice among all of the day's emails
    const everyone = (await summary.summaryJobsFor(day)).map((j: any) => j.payload.to)
    expect(new Set(everyone).size).toBe(everyone.length)
    const myEmail = await emailOf(admin)
    const mine = (await summary.summaryJobsFor(day)).find((j: any) => j.payload.to === myEmail)!
    expect(mine.payload.subject).toMatch(/^Platform summary:/)
    // The real number of companies waiting, however many are named: this run's database has other tests' companies in it too.
    const waitingNow = (await db.select().from(schema.workspaces).where(eq(schema.workspaces.status, 'pending'))).length
    expect(mine.payload.text).toContain(`Waiting for your approval (${waitingNow}):`)

    const total = (await summary.summaryJobsFor(day)).length
    expect(await summary.scanPlatformSummary(new Date(now.getTime() + 60_000))).toBe(0)
    expect(await summary.scanPlatformSummary(new Date(now.getTime() + 600_000))).toBe(0)
    expect((await summary.summaryJobsFor(day)).length).toBe(total)
  })

  it('waits for the chosen hour and sends again the next day', async () => {
    process.env.PLATFORM_SUMMARY_HOUR_UTC = '23'
    // Days of its own, so nothing queued by an earlier test can be mistaken for what this one does.
    const early = new Date('2030-05-05T05:00:00Z')
    expect(await summary.scanPlatformSummary(early)).toBe(0)
    expect(await summary.summaryJobsFor(early.toISOString().slice(0, 10))).toHaveLength(0)
    const late = new Date('2030-05-05T23:30:00Z')
    expect(await summary.scanPlatformSummary(late)).toBeGreaterThan(0)
    process.env.PLATFORM_SUMMARY_HOUR_UTC = '0'
    const tomorrow = new Date(late.getTime() + DAY)
    expect(await summary.scanPlatformSummary(tomorrow)).toBeGreaterThan(0)
    expect(await summary.summaryJobsFor(tomorrow.toISOString().slice(0, 10))).not.toHaveLength(0)
  })

  it('can be switched off by an administrator, with a record, and back on', async () => {
    expect((await get('/settings')).body.dailySummary).toEqual({ enabled: true, hourUtc: 0 })
    expect((await request(app).put('/api/platform/settings/daily-summary').set(bearer(support)).send({ enabled: false })).status).toBe(403)
    expect((await request(app).put('/api/platform/settings/daily-summary').set(bearer(admin)).send({ enabled: 'no' })).status).toBe(400)
    expect((await request(app).put('/api/platform/settings/daily-summary').set(bearer(admin)).send({ enabled: false })).body).toMatchObject({ enabled: false })
    expect((await get('/settings')).body.dailySummary.enabled).toBe(false)
    expect(await summary.scanPlatformSummary(new Date('2031-06-06T10:00:00Z'))).toBe(0)
    const event = (await (await import('./audit')).listPlatformEvents({ limit: 50 })).events.find((e: any) => e.action === 'platform.daily_summary_changed')
    expect(event).toMatchObject({ actorUserId: admin.id })
    expect(event!.details).toMatchObject({ from: true, to: false })
    await request(app).put('/api/platform/settings/daily-summary').set(bearer(admin)).send({ enabled: true })
    // (a day of its own: today's email was already queued by an earlier test)
    expect(await summary.scanPlatformSummary(new Date('2031-06-06T10:00:00Z'))).toBeGreaterThan(0)
  })

  it('is part of what the scheduler runs every minute', async () => {
    const { runScans } = await import('../jobs/scanners')
    const out = await runScans(new Date())
    expect(typeof out['platform-summary']).toBe('number')
  })
})
