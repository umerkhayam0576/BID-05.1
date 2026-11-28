import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** The console's "Problems" screen: what is failing in the background across companies, and putting it back in line, without exposing anything inside a company. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let other: TestTenant
const keep: Record<string, string | undefined> = {}
let n = 0

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (path: string, who: TestUser = admin) => request(app).get(`/api/platform${path}`).set(bearer(who))
const post = (path: string, body: object, who: TestUser = admin) => request(app).post(`/api/platform${path}`).set(bearer(who)).send(body)
const addJob = async (workspaceId: string | null, kind: string, status: string, lastError: string | null, payload: object = {}) => {
  const [row] = await db.insert(schema.jobs).values({ workspaceId, kind, dedupeKey: `problems-test-${++n}-${Date.now()}`, status, lastError, attempts: 5, payload }).returning({ id: schema.jobs.id })
  return row.id as string
}
const statusOf = async (id: string) => (await db.select().from(schema.jobs).where(eq(schema.jobs.id, id)))[0]

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Problems Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Trouble Acme Co', { boss: 'OWNER', worker: 'EMPLOYEE' })
  other = await createTenant('Trouble Other Co', { boss: 'OWNER' })
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'problems-test-%'))
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('who may look and who may retry', () => {
  it('any platform role may look, only an administrator may retry, and a company person sees nothing', async () => {
    expect((await get('/problems', support)).status).toBe(200)
    expect((await post('/problems/retry', {}, support)).status).toBe(403)
    expect((await get('/problems', acme.users.boss)).status).toBe(403)
    expect((await post('/problems/retry', {}, acme.users.boss)).status).toBe(403)
  })
})

describe('what it shows', () => {
  const secretPayload = { to: 'private.person@client-example.test', subject: 'Invoice 4411 for Hotel Skyline', text: 'Amount due 98,000' }
  let ids: Record<string, string> = {}

  beforeAll(async () => {
    ids = {
      notSetUp: await addJob(acme.id, 'email', 'blocked', 'Email is not configured on the server (SMTP_HOST and SMTP_FROM)', secretPayload),
      statement: await addJob(acme.id, 'monthly_statement', 'blocked', 'Email is not configured on the server (SMTP_HOST and SMTP_FROM)', { statementId: 'x', to: 'owner@client-example.test' }),
      badAddress: await addJob(acme.id, 'email', 'blocked', 'This person has no valid email address on file', secretPayload),
      server: await addJob(acme.id, 'invitation_email', 'dead', 'connect ECONNREFUSED 10.0.0.5:587', secretPayload),
      other: await addJob(acme.id, 'approval_execute', 'dead', 'Insufficient funds: Operating account has 100.00 USD and 98000.00 is needed.', secretPayload),
      held: await addJob(acme.id, 'plain_email', 'blocked', 'Held: the company is waiting for approval. It is sent once the company is approved.', secretPayload),
      elsewhere: await addJob(other.id, 'email', 'blocked', 'Email is not configured on the server (SMTP_HOST and SMTP_FROM)'),
      platform: await addJob(null, 'plain_email', 'failed', 'Greeting never received'),
    }
  })

  it('counts them by plain kind of problem, by company, and says what each means', async () => {
    const body = (await get('/problems')).body
    expect(body.scheduler).toHaveProperty('running')
    expect(body.email).toHaveProperty('configured')
    const keys = body.categories.map((c: { key: string }) => c.key)
    for (const key of ['email_not_set_up', 'bad_address', 'email_server', 'other', 'held_company']) expect(keys).toContain(key)
    expect(body.categories.find((c: { key: string }) => c.key === 'bad_address')).toMatchObject({ retryable: false })
    const company = body.companies.find((c: { id: string }) => c.id === acme.id)
    expect(company).toMatchObject({ name: 'Trouble Acme Co', count: 6 })
    expect(body.companies.some((c: { id: string | null; name: string }) => c.id === null && c.name === 'Platform itself')).toBe(true)
    const row = body.recent.find((r: { what: string; company: string }) => r.what === 'Monthly statement email' && r.company === 'Trouble Acme Co')
    expect(row).toMatchObject({ status: 'blocked', category: 'email_not_set_up' })
  })

  it('never shows what a job said, who it was for, or the raw reason', async () => {
    const text = JSON.stringify((await get('/problems')).body)
    for (const secret of ['private.person@client-example.test', 'Hotel Skyline', '98,000', 'Insufficient funds', 'Operating account', '10.0.0.5', 'owner@client-example.test']) expect(text).not.toContain(secret)
  })

  it('retries one kind of problem for one company, and only that', async () => {
    const r = await post('/problems/retry', { category: 'email_not_set_up', companyId: acme.id })
    expect(r.body.retried).toBe(2)
    for (const id of [ids.notSetUp, ids.statement]) expect(await statusOf(id)).toMatchObject({ status: 'queued', attempts: 0 })
    expect((await statusOf(ids.badAddress)).status).toBe('blocked')
    expect((await statusOf(ids.elsewhere)).status).toBe('blocked')
    const events = (await get('/audit-logs')).body.events as Array<{ action: string; details: { retried: number } }>
    expect(events.find((e) => e.action === 'platform.problems_retried')?.details.retried).toBe(2)
  })

  it('refuses to retry what retrying cannot fix, and a general retry skips those too', async () => {
    expect((await post('/problems/retry', { category: 'bad_address' })).status).toBe(409)
    expect((await post('/problems/retry', { category: 'held_company' })).status).toBe(409)
    expect((await post('/problems/retry', { category: 'nonsense' })).status).toBe(400)
    expect((await post('/problems/retry', { companyId: 'not-an-id' })).status).toBe(400)
    const r = await post('/problems/retry', { companyId: acme.id })
    expect(r.body.retried).toBe(2)
    expect((await statusOf(ids.server)).status).toBe('queued')
    expect((await statusOf(ids.other)).status).toBe('queued')
    expect((await statusOf(ids.badAddress)).status).toBe('blocked')
    expect((await statusOf(ids.held)).status).toBe('blocked')
  })
})
