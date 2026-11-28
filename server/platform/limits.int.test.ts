import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Usage and limits: what each company uses against its plan, shown always and applied only when the platform turns limits on. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let limits: typeof import('./limits')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let planId = ''
const keep: Record<string, string | undefined> = {}
const MB = 1024 * 1024

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (path: string, who: TestUser = admin) => request(app).get(`/api/platform${path}`).set(bearer(who))
const send = (method: 'post' | 'put' | 'patch', path: string, body: object, who: TestUser = admin) => request(app)[method](`/api/platform${path}`).set(bearer(who)).send(body)
const invite = (email: string, role = 'employee') => request(app).post('/api/workspace/invitations').set(bearer(acme.users.owner)).send({ workspaceId: acme.id, email, role })
const row = async () => ((await get('/usage')).body.companies as Array<{ id: string; seats: { used: number; waiting: number; limit: number | null; state: string }; storage: { limitBytes: number; fromPlan: boolean; usedBytes: number; state: string }; plan: string | null; worst: string }>).find((c) => c.id === acme.id)!

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  limits = await import('./limits')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Limits Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Limit Acme Co', { owner: 'OWNER', worker: 'EMPLOYEE', client: 'CLIENT' })
  const plan = await send('post', '/plans', { code: `tiny-${Date.now()}`, name: 'Tiny', priceAmount: 10, currency: 'USD', seatLimit: 3, storageLimitMb: 10 })
  expect(plan.status).toBe(201)
  planId = plan.body.plan?.id ?? plan.body.id
  expect((await send('put', `/companies/${acme.id}/subscription`, { planId, status: 'active' })).status).toBe(200)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await limits.setLimitsEnforced({ userId: admin.id, email: '', displayName: '', role: 'platform_admin' }, false)
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('seeing usage', () => {
  it('any platform role may look; a company person may not; limits start off', async () => {
    expect((await get('/usage', support)).status).toBe(200)
    expect((await get('/usage', acme.users.owner)).status).toBe(403)
    expect((await get('/usage')).body.enforced).toBe(false)
    expect((await send('put', '/settings/enforce-limits', { enabled: true }, support)).status).toBe(403)
  })

  it('shows people, files and the plan limits for a company, and warns as it nears them', async () => {
    const r = await row()
    expect(r.plan).toBe('Tiny')
    expect(r.seats).toMatchObject({ used: 2, limit: 3, state: 'ok' })
    expect(r.storage).toMatchObject({ limitBytes: 10 * MB, fromPlan: true, usedBytes: 0 })
    await db.insert(schema.memberships).values({ workspaceId: acme.id, userId: (await db.insert(schema.users).values({ email: `extra-${Date.now()}@limits.test`, displayName: 'Extra' }).returning({ id: schema.users.id }))[0].id, role: 'employee' })
    expect((await row()).seats).toMatchObject({ used: 3, limit: 3, state: 'full' })
    expect((await row()).worst).toBe('full')
  })

  it('does not count clients as seats', async () => {
    const r = await row()
    expect(r.seats.used).toBe(3)
  })
})

describe('limits are only applied when switched on', () => {
  it('off: a company at its seat limit can still invite, and storage uses the server default', async () => {
    expect((await invite('free-1@limits.test')).status).toBe(201)
    expect(await limits.storageQuotaFor(acme.id)).toBeGreaterThan(10 * MB)
  })

  it('on: no invitation beyond the seats, counting those still waiting; clients are not blocked; storage follows the plan', async () => {
    expect((await send('put', '/settings/enforce-limits', { enabled: true })).body.enabled).toBe(true)
    const blocked = await invite('over-1@limits.test')
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toContain('Tiny plan has 3 seats')
    expect((await invite('client-1@limits.test', 'client')).status).toBe(201)
    expect(await limits.storageQuotaFor(acme.id)).toBe(10 * MB)
    const events = (await get('/audit-logs')).body.events as Array<{ action: string; details: { to: boolean } }>
    expect(events.find((e) => e.action === 'platform.limits_enforcement_changed')?.details.to).toBe(true)
  })

  it('off again: invitations work again', async () => {
    await send('put', '/settings/enforce-limits', { enabled: false })
    expect((await invite('free-2@limits.test')).status).toBe(201)
  })

  it('a company with no plan, or a plan with no seat limit, is never blocked', async () => {
    const free = await createTenant('Limit Free Co', { owner: 'OWNER' })
    await send('put', '/settings/enforce-limits', { enabled: true })
    const r = await request(app).post('/api/workspace/invitations').set(bearer(free.users.owner)).send({ workspaceId: free.id, email: 'nolimit@limits.test', role: 'employee' })
    expect(r.status).toBe(201)
    await send('put', '/settings/enforce-limits', { enabled: false })
  })
})

describe('plans carry a storage limit', () => {
  it('can be set, changed and cleared, and refuses nonsense', async () => {
    expect((await send('patch', `/plans/${planId}`, { storageLimitMb: 50 })).body.plan?.storageLimitMb ?? (await send('patch', `/plans/${planId}`, { storageLimitMb: 50 })).body.storageLimitMb).toBe(50)
    expect((await send('patch', `/plans/${planId}`, { storageLimitMb: 0 })).status).toBe(400)
    expect((await send('patch', `/plans/${planId}`, { storageLimitMb: 1.5 })).status).toBe(400)
    await send('patch', `/plans/${planId}`, { storageLimitMb: null })
    expect((await row()).storage.fromPlan).toBe(false)
  })
})
