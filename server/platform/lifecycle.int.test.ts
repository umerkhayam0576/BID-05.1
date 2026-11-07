import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration, step 4: suspending and reactivating companies, and helping people with their accounts. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let audit: typeof import('./audit')
let queue: typeof import('../jobs/queue')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
const keep: Record<string, string | undefined> = {}
const PASSWORD = 'correct horse battery staple 7'
let counter = 0

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
const cookieFor = async (userId: string) => {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  return `${SESSION_COOKIE_NAME}=${token}`
}
async function turnOnMfa(userId: string) {
  const cookie = await cookieFor(userId)
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect(setup.status).toBe(200)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
/** A real person who can sign in with a password. */
async function person() {
  const email = `life-${Date.now()}-${++counter}@example.test`
  const res = await request(app).post('/api/auth/register').send({ displayName: 'Life Probe', email, password: PASSWORD, phone: '3001234567', country: 'Pakistan' })
  expect(res.status).toBe(201)
  return { email, id: res.body.user.id as string, cookie: String((res.headers['set-cookie'] as unknown as string[])[0]).split(';')[0] }
}
const post = (path: string, body: object = {}, who: TestUser = admin) => request(app).post(`/api/platform${path}`).set(bearer(who)).send(body)
const summary = (company: TestTenant, who: TestUser) => request(app).get(`/api/comms/summary?workspaceId=${company.id}`).set(bearer(who))
const statusOf = async (id: string) => (await db.select({ s: schema.workspaces.status }).from(schema.workspaces).where(eq(schema.workspaces.id, id)))[0].s as string
const events = async () => (await audit.listPlatformEvents({ limit: 200 })).events as Array<typeof schema.platformAuditLogs.$inferSelect>

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  audit = await import('./audit')
  queue = await import('../jobs/queue')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Lifecycle Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('suspending a company', () => {
  let company: TestTenant

  beforeAll(async () => { company = await createTenant('Suspend Me Co', { boss: 'OWNER', worker: 'EMPLOYEE' }) })

  it('needs a reason and an administrator, and the company\'s own owner cannot do it', async () => {
    expect((await post(`/companies/${company.id}/suspend`, {})).status).toBe(400)
    expect((await post(`/companies/${company.id}/suspend`, { reason: '  ' })).status).toBe(400)
    expect((await post(`/companies/${company.id}/suspend`, { reason: 'x' }, support)).status).toBe(403)
    expect((await post(`/companies/${company.id}/suspend`, { reason: 'x' }, company.users.boss)).status).toBe(403)
    expect((await post('/companies/not-a-uuid/suspend', { reason: 'x' })).status).toBe(404)
    expect((await post('/companies/00000000-0000-4000-8000-0000000000ee/suspend', { reason: 'x' })).status).toBe(404)
    expect(await statusOf(company.id)).toBe('active')
  })

  it('shuts everyone in the company out at once, but they can still sign in and see why', async () => {
    expect((await summary(company, company.users.worker)).status).toBe(200)
    const deniedRows = async () => (await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, company.id))).filter((e: any) => e.action === 'security.access_denied').length
    const deniedBefore = await deniedRows()
    const eventsFor = async () => (await db.select().from(schema.securityEvents)).filter((e: any) => e.workspaceAttempted === company.id).length
    const eventsBefore = await eventsFor()
    expect((await post(`/companies/${company.id}/suspend`, { reason: 'Unpaid invoices for 90 days' })).body).toMatchObject({ status: 'suspended' })
    for (const who of [company.users.boss, company.users.worker]) {
      const res = await summary(company, who)
      expect(res.status).toBe(403)
      expect(res.body.error).toMatch(/suspended/i)
    }
    expect((await request(app).get(`/api/entities/${company.id}`).set(bearer(company.users.boss))).status).toBe(403)
    // Refusing them is by design, so it is not logged as somebody probing (no audit rows, no alerts) while the company is suspended.
    await new Promise((r) => setTimeout(r, 500))
    expect(await deniedRows()).toBe(deniedBefore)
    expect(await eventsFor()).toBe(eventsBefore)
    const mine = await request(app).get('/api/entities').set(bearer(company.users.boss))
    expect(mine.body.entities.find((e: any) => e.id === company.id)).toMatchObject({ status: 'suspended', statusReason: 'Unpaid invoices for 90 days' })
    // The phone and the website learn the status (and name) from the memberships list even though the company's own screens refuse to load.
    const memberships = await request(app).get('/api/workspace/memberships').set(bearer(company.users.worker))
    expect(memberships.body.memberships.find((m: any) => m.workspaceId === company.id)).toMatchObject({ companyName: 'Suspend Me Co', companyStatus: 'suspended', companyStatusReason: 'Unpaid invoices for 90 days' })
    // The platform itself is not shut out: it works through the console, not through the company's membership.
    expect((await request(app).get(`/api/platform/companies/${company.id}`).set(bearer(support))).body).toMatchObject({ status: 'suspended', statusReason: 'Unpaid invoices for 90 days' })
  })

  it('tells the owner, records it in both trails, and cannot be done twice', async () => {
    const notices = await db.select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, company.id), eq(schema.notifications.recipientUserId, company.users.boss.id)))
    expect(notices.some((n: any) => n.title === 'Your company has been suspended' && /Unpaid invoices/.test(n.body))).toBe(true)
    expect((await events()).find((e) => e.action === 'platform.company_suspended' && e.targetId === company.id)).toMatchObject({ actorUserId: admin.id, reason: 'Unpaid invoices for 90 days' })
    expect((await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, company.id))).some((e: any) => e.action === 'platform.company_suspended' && e.source === 'admin')).toBe(true)
    expect((await post(`/companies/${company.id}/suspend`, { reason: 'again' })).status).toBe(409)
  })

  it('holds its outgoing email while suspended and sends it after reactivation', async () => {
    await queue.enqueue({ workspaceId: company.id, kind: 'plain_email', dedupeKey: `suspended-held-${company.id}`, payload: { to: 'x@example.test', subject: 's', text: 't' } })
    await queue.drain()
    const [held] = await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, company.id))
    expect(held).toMatchObject({ status: 'blocked' })
    expect(held.lastError).toMatch(/suspended/)

    expect((await post(`/companies/${company.id}/reactivate`, { note: 'Paid in full' })).body).toMatchObject({ status: 'active', releasedJobs: 1 })
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, company.id)))[0].status).toBe('queued')
  })

  it('lets everybody straight back in on reactivation, and only a suspended company can be reactivated', async () => {
    expect((await summary(company, company.users.worker)).status).toBe(200)
    expect((await summary(company, company.users.boss)).status).toBe(200)
    expect((await post(`/companies/${company.id}/reactivate`)).status).toBe(409)
    expect((await post(`/companies/${company.id}/reactivate`, {}, support)).status).toBe(403)
    expect((await events()).some((e) => e.action === 'platform.company_reactivated' && e.targetId === company.id && e.reason === 'Paid in full')).toBe(true)
  })

  it('can also suspend a company that was still waiting for approval', async () => {
    const owner = (await createTenant('Pending Suspend Founder Co', { boss: 'OWNER' })).users.boss
    const created = await request(app).post('/api/entities').set(bearer(owner)).send({ name: 'Pending Suspend Co', country: 'United States', legalStructure: 'llc', industryType: 'services', ownershipPercent: 100, profitSharePercent: 100 })
    if (created.body.entity.status !== 'pending') return // open registration in this run: nothing to check
    expect((await post(`/companies/${created.body.entity.id}/suspend`, { reason: 'Looks fraudulent' })).status).toBe(200)
    expect(await statusOf(created.body.entity.id)).toBe('suspended')
  })
})

describe('helping people with their accounts', () => {
  it('signing someone out everywhere ends their web sessions, and only administrators may', async () => {
    const p = await person()
    expect((await request(app).get('/api/auth/me').set('Cookie', p.cookie)).status).toBe(200)
    expect((await post(`/users/${p.id}/sign-out`, {}, support)).status).toBe(403)
    const res = await post(`/users/${p.id}/sign-out`, { reason: 'Lost laptop' })
    expect(res.status).toBe(200)
    expect(res.body.sessionsEnded).toBeGreaterThanOrEqual(1)
    expect((await request(app).get('/api/auth/me').set('Cookie', p.cookie)).status).toBe(401)
    expect((await events()).find((e) => e.action === 'platform.user_signed_out' && e.targetId === p.id)).toMatchObject({ actorUserId: admin.id, reason: 'Lost laptop' })
  })

  it('resetting two-step sign-in needs a reason, removes the codes and signs them out, and they can set it up again', async () => {
    const p = await person()
    await turnOnMfa(p.id)
    expect((await db.select().from(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, p.id))).length).toBeGreaterThan(0)
    expect((await post(`/users/${p.id}/reset-two-step`, {})).status).toBe(400)
    const res = await post(`/users/${p.id}/reset-two-step`, { reason: 'Verified by video call' })
    expect(res.body).toMatchObject({ hadTwoStep: true })
    expect((await db.select().from(schema.userMfa).where(eq(schema.userMfa.userId, p.id))).length).toBe(0)
    expect((await db.select().from(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, p.id))).length).toBe(0)
    expect((await request(app).get('/api/auth/me').set('Cookie', p.cookie)).status).toBe(401)

    // They sign in with the password alone, and can turn two-step sign-in on again.
    const login = await request(app).post('/api/auth/login').send({ email: p.email, password: PASSWORD })
    expect(login.status).toBe(200)
    expect(login.body.mfaRequired).toBeFalsy()
    await turnOnMfa(p.id)
    expect((await events()).find((e) => e.action === 'platform.user_two_step_reset' && e.targetId === p.id)).toMatchObject({ reason: 'Verified by video call' })
  })

  it('suspending an account ends their sessions and blocks sign-in until it is reactivated', async () => {
    const p = await person()
    expect((await post(`/users/${p.id}/suspend`, {})).status).toBe(400)
    expect((await post(`/users/${p.id}/reactivate`)).status).toBe(409)
    expect((await post(`/users/${p.id}/suspend`, { reason: 'Abuse reports' })).body).toMatchObject({ status: 'suspended' })
    expect((await request(app).get('/api/auth/me').set('Cookie', p.cookie)).status).toBe(401)
    expect((await request(app).post('/api/auth/login').send({ email: p.email, password: PASSWORD })).status).toBe(401)
    expect((await post(`/users/${p.id}/suspend`, { reason: 'again' })).status).toBe(409)
    expect((await post(`/users/${p.id}/reactivate`, { reason: 'Mistake' })).body).toMatchObject({ status: 'active' })
    expect((await request(app).post('/api/auth/login').send({ email: p.email, password: PASSWORD })).status).toBe(200)
  })

  it('never touches platform accounts or your own, and rejects unknown people', async () => {
    for (const action of ['sign-out', 'reset-two-step', 'suspend']) {
      const body = { reason: 'trying' }
      const onSelf = await post(`/users/${admin.id}/${action}`, body)
      expect(onSelf.status, `${action} self`).toBe(409)
      const onStaff = await post(`/users/${support.id}/${action}`, body)
      expect(onStaff.status, `${action} staff`).toBe(409)
      expect(onStaff.body.error).toMatch(/platform role/)
      expect((await post(`/users/not-a-uuid/${action}`, body)).status).toBe(404)
      expect((await post(`/users/00000000-0000-4000-8000-0000000000ff/${action}`, body)).status).toBe(404)
    }
    const [row] = await db.select({ s: schema.users.status }).from(schema.users).where(eq(schema.users.id, support.id))
    expect(row.s).toBe('active')
  })

  it('every action stays in the verifiable platform trail', async () => {
    expect((await audit.verifyPlatformChain()).ok).toBe(true)
  })
})
