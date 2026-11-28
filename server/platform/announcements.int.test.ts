import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Notices from the platform to companies: who they reach, that nobody outside the group is touched, and what is recorded. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let announcements: typeof import('./announcements')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let globex: TestTenant
let waiting: TestTenant
const keep: Record<string, string | undefined> = {}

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
const noticesFor = async (userId: string) => db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientUserId, userId), eq(schema.notifications.type, 'platform_announcement')))

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  announcements = await import('./announcements')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Announce Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Notice Acme Co', { owner: 'OWNER', manager: 'ADMIN', worker: 'EMPLOYEE', client: 'CLIENT' })
  globex = await createTenant('Notice Globex Co', { owner: 'OWNER', worker: 'EMPLOYEE' })
  waiting = await createTenant('Notice Waiting Co', { owner: 'OWNER', worker: 'EMPLOYEE' })
  await db.update(schema.workspaces).set({ status: 'pending' }).where(eq(schema.workspaces.id, waiting.id))
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('who may send', () => {
  const ok = { title: 'Planned maintenance', body: 'Saturday 02:00 to 03:00 UTC.', scope: 'company', companyId: '', audience: 'owners' }
  it('only an administrator may preview or send; support may read the history; company people see nothing', async () => {
    const body = { ...ok, companyId: acme.id }
    expect((await post('/announcements/preview', body, support)).status).toBe(403)
    expect((await post('/announcements', body, support)).status).toBe(403)
    expect((await post('/announcements', body, acme.users.owner)).status).toBe(403)
    expect((await get('/announcements', support)).status).toBe(200)
    expect((await get('/announcements', acme.users.owner)).status).toBe(403)
  })

  it('refuses a notice that is incomplete or aimed nowhere', async () => {
    expect((await post('/announcements', { ...ok, companyId: acme.id, title: 'x' })).status).toBe(400)
    expect((await post('/announcements', { ...ok, companyId: acme.id, body: '   ' })).status).toBe(400)
    expect((await post('/announcements', { ...ok, companyId: acme.id, audience: 'everyone' })).status).toBe(400)
    expect((await post('/announcements', { ...ok, scope: 'company', companyId: 'nope' })).status).toBe(400)
    expect((await post('/announcements', { ...ok, scope: 'galaxy' })).status).toBe(400)
    expect((await post('/announcements', { ...ok, companyId: waiting.id })).status).toBe(409)
  })
})

describe('who it reaches', () => {
  it('counts the owners and admins of one company, never its clients or employees', async () => {
    const p = await post('/announcements/preview', { scope: 'company', companyId: acme.id, audience: 'owners' })
    expect(p.body).toMatchObject({ companies: 1, people: 2, tooMany: false })
    expect((await post('/announcements/preview', { scope: 'company', companyId: acme.id, audience: 'staff' })).body).toMatchObject({ companies: 1, people: 3 })
  })

  it('"every company" means active companies only', async () => {
    const owners = await announcements.recipientsFor({ scope: 'all', companyId: null, audience: 'owners' })
    const ids = new Set(owners.map((r) => r.workspaceId))
    expect(ids.has(acme.id)).toBe(true)
    expect(ids.has(globex.id)).toBe(true)
    expect(ids.has(waiting.id)).toBe(false)
    const people = new Set(owners.map((r) => r.userId))
    expect(people.has(acme.users.client.id)).toBe(false)
    expect(people.has(acme.users.worker.id)).toBe(false)
  })
})

describe('sending', () => {
  it('delivers an ordinary notification to exactly the chosen people, and records it', async () => {
    const sent = await post('/announcements', { title: 'Planned maintenance', body: 'Saturday 02:00 to 03:00 UTC. Nothing will be lost.', scope: 'company', companyId: acme.id, audience: 'owners', sendEmail: false })
    expect(sent.status).toBe(201)
    expect(sent.body).toMatchObject({ companies: 1, people: 2, emailed: 0 })
    for (const who of [acme.users.owner, acme.users.manager]) {
      const [n] = await noticesFor(who.id)
      expect(n).toMatchObject({ title: 'Planned maintenance', workspaceId: acme.id, readAt: null })
    }
    for (const who of [acme.users.worker, acme.users.client, globex.users.owner, waiting.users.owner]) expect(await noticesFor(who.id)).toHaveLength(0)
    // The recipient sees it in the bell, like any notice in their company.
    const bell = await request(app).get(`/api/comms/notifications?workspaceId=${acme.id}`).set(bearer(acme.users.owner))
    expect(JSON.stringify(bell.body)).toContain('Planned maintenance')

    const history = (await get('/announcements')).body.announcements as Array<{ id: string; title: string; company: string; people: number; companies: number; sentBy: string }>
    expect(history.find((h) => h.id === sent.body.id)).toMatchObject({ title: 'Planned maintenance', company: 'Notice Acme Co', people: 2, companies: 1 })
    const events = (await get('/audit-logs')).body.events as Array<{ action: string; details: { announcementId: string; people: number } }>
    expect(events.find((e) => e.action === 'platform.announcement_sent' && e.details.announcementId === sent.body.id)?.details.people).toBe(2)
  })

  it('can also email them, once each, and says how many', async () => {
    const sent = await post('/announcements', { title: 'A new feature is available', body: 'Every month you now get a saved copy of your books.', scope: 'company', companyId: globex.id, audience: 'staff', sendEmail: true })
    expect(sent.body).toMatchObject({ people: 2, emailed: 2 })
    const jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `announcement:${sent.body.id}:%`))
    expect(jobs).toHaveLength(2)
    expect(jobs.every((j: { kind: string; workspaceId: string | null }) => j.kind === 'plain_email' && j.workspaceId === null)).toBe(true)
    const to = jobs.map((j: { payload: { to: string } }) => j.payload.to).sort()
    expect(to).toEqual([await emailOf(globex.users.owner), await emailOf(globex.users.worker)].sort())
    // The queue is shared with other test files; leave no mail behind for them to send.
    await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'announcement:%'))
  })
})
