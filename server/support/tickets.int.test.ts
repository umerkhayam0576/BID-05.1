import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Help requests from companies to Refay Management: who may ask and see what, the conversation, notices, and that a company never sees platform staff. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('../platform/grant')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let globex: TestTenant
const keep: Record<string, string | undefined> = {}

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const plat = (method: 'get' | 'post', p: string, body: object = {}, who: TestUser = support) => request(app)[method](`/api/platform${p}`).set(bearer(who)).send(body)
const co = (method: 'get' | 'post', p: string, who: TestUser, body: object = {}, t: TestTenant = acme) => {
  const url = `/api/support-requests${p}`
  return method === 'get' ? request(app).get(`${url}${url.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(bearer(who)) : request(app).post(url).set(bearer(who)).send({ workspaceId: t.id, ...body })
}
const ask = async (who: TestUser, subject = 'How do I export a report?', body = 'I cannot find the export button.', t: TestTenant = acme) => (await co('post', '', who, { subject, category: 'question', body }, t)).body.id as string

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('../platform/grant')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Help Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Help Acme Co', { owner: 'OWNER', manager: 'ADMIN', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client: 'CLIENT' })
  globex = await createTenant('Help Globex Co', { owner: 'OWNER' })
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'support-reply:%'))
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('asking for help', () => {
  it('any employee may ask; clients and signed-out people may not', async () => {
    expect((await co('post', '', acme.users.ann, { subject: 'Hello there', body: 'Question' })).status).toBe(201)
    expect((await co('post', '', acme.users.client, { subject: 'Hello there', body: 'Question' })).status).toBe(403)
    expect((await co('get', '', acme.users.client)).status).toBe(403)
    expect((await request(app).get(`/api/support-requests?workspaceId=${acme.id}`)).status).toBe(401)
    expect((await co('get', '', globex.users.owner, {}, acme)).status).toBe(403)
  })

  it('checks what was written, and falls back to a plain question for an unknown kind', async () => {
    expect((await co('post', '', acme.users.ann, { subject: 'x', body: 'ok' })).status).toBe(400)
    expect((await co('post', '', acme.users.ann, { subject: 'A fine subject', body: '   ' })).status).toBe(400)
    expect((await co('post', '', acme.users.ann, { subject: 'A fine subject', body: 'y'.repeat(2001) })).status).toBe(400)
    const id = (await co('post', '', acme.users.ann, { subject: 'Odd kind', category: 'banana', body: 'text' })).body.id
    expect((await co('get', `/${id}`, acme.users.ann)).body.category).toBe('question')
  })

  it('limits how many a person can send in an hour', async () => {
    let last = 201
    for (let i = 0; i < 11; i++) last = (await co('post', '', acme.users.bob, { subject: `Spam request ${i}`, body: 'text' })).status
    expect(last).toBe(429)
  })
})

describe('who sees which requests', () => {
  it('an employee sees only their own; owners and admins see the whole company; other companies see nothing of it', async () => {
    const annsId = await ask(acme.users.ann, 'Ann private question')
    const list = (u: TestUser, t: TestTenant = acme) => co('get', '', u, {}, t).then((r) => (r.body.requests as Array<{ subject: string }>).map((x) => x.subject))
    expect(await list(acme.users.ann)).toContain('Ann private question')
    expect(await list(acme.users.bob)).not.toContain('Ann private question')
    expect(await list(acme.users.owner)).toContain('Ann private question')
    expect(await list(acme.users.manager)).toContain('Ann private question')
    expect(await list(globex.users.owner, globex)).not.toContain('Ann private question')
    expect((await co('get', `/${annsId}`, acme.users.bob)).status).toBe(404)
    expect((await co('get', `/${annsId}`, acme.users.owner)).status).toBe(200)
    expect((await co('get', `/${annsId}`, globex.users.owner, {}, globex)).status).toBe(404)
    expect((await co('post', `/${annsId}/reply`, acme.users.bob, { body: 'hi' })).status).toBe(404)
  })
})

describe('the conversation', () => {
  let id = ''
  it('arrives for the platform, who see the company and the person', async () => {
    id = await ask(acme.users.ann, 'Invoice PDF will not open', 'The PDF is blank on my phone.')
    const list = (await plat('get', '/support')).body
    const row = list.tickets.find((t: { id: string }) => t.id === id)
    expect(row).toMatchObject({ company: 'Help Acme Co', status: 'open', category: 'question', unread: true })
    expect(list.counts.waiting).toBeGreaterThanOrEqual(1)
    const one = (await plat('get', `/support/${id}`)).body
    expect(one).toMatchObject({ subject: 'Invoice PDF will not open', company: 'Help Acme Co', byEmail: await emailOf(acme.users.ann) })
    expect(one.messages).toHaveLength(1)
    expect((await plat('get', `/support/${id}`, {}, acme.users.owner)).status).toBe(403)
  })

  it('a reply from support is told to the person, emailed, and shown as "Refay Management support", never by staff name', async () => {
    const sent = await plat('post', `/support/${id}/reply`, { body: 'Please update the app; this was fixed in version 1.2.' })
    expect(sent.status).toBe(201)
    const [n] = await db.select().from(schema.notifications).where(and(eq(schema.notifications.entityId, id), eq(schema.notifications.type, 'support_reply')))
    expect(n).toMatchObject({ recipientUserId: acme.users.ann.id, workspaceId: acme.id })
    expect(await db.select().from(schema.notifications).where(and(eq(schema.notifications.entityId, id), eq(schema.notifications.recipientUserId, acme.users.owner.id)))).toHaveLength(0)
    const mail = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, 'support-reply:%'))
    expect(mail.some((j: { payload: { to: string; subject: string; text: string } }) => j.payload.subject === 'Re: Invoice PDF will not open' && j.payload.text.includes('version 1.2'))).toBe(true)

    const list = (await co('get', '', acme.users.ann)).body.requests as Array<{ id: string; status: string; newReply: boolean }>
    expect(list.find((t) => t.id === id)).toMatchObject({ status: 'answered', newReply: true })
    const thread = (await co('get', `/${id}`, acme.users.ann)).body
    const annName = (await db.select({ name: schema.users.displayName }).from(schema.users).where(eq(schema.users.id, acme.users.ann.id)))[0].name
    expect(thread.messages.map((m: { author: string }) => m.author)).toEqual([annName, 'Refay Management support'])
    const text = JSON.stringify(thread)
    expect(text).not.toContain(await emailOf(support))
    expect(text).not.toContain('Support')
    expect(((await co('get', '', acme.users.ann)).body.requests as Array<{ id: string; newReply: boolean }>).find((t) => t.id === id)?.newReply).toBe(false)
    const events = (await plat('get', '/audit-logs', {}, admin)).body.events as Array<{ action: string; details: { ticketId: string } }>
    const event = events.find((e) => e.action === 'platform.support_replied' && e.details.ticketId === id)
    expect(event).toBeTruthy()
    expect(JSON.stringify(event)).not.toContain('version 1.2')
  })

  it('the company answers, which puts it back in the platform queue', async () => {
    expect((await co('post', `/${id}/reply`, acme.users.ann, { body: 'Thanks, that worked.' })).status).toBe(201)
    expect((await plat('get', '/support?status=open')).body.tickets.some((t: { id: string }) => t.id === id)).toBe(true)
    expect((await plat('get', '/support?status=answered')).body.tickets.some((t: { id: string }) => t.id === id)).toBe(false)
    expect((await co('post', `/${id}/reply`, acme.users.ann, { body: '  ' })).status).toBe(400)
  })

  it('either side can close it; a later reply reopens it', async () => {
    expect((await co('post', `/${id}/close`, acme.users.ann)).body.status).toBe('closed')
    expect((await co('post', `/${id}/close`, acme.users.ann)).status).toBe(409)
    expect((await plat('get', '/support?status=closed')).body.tickets.some((t: { id: string }) => t.id === id)).toBe(true)
    expect((await co('post', `/${id}/reply`, acme.users.ann, { body: 'One more thing.' })).status).toBe(201)
    expect((await plat('get', `/support/${id}`)).body.status).toBe('open')
    expect((await plat('post', `/support/${id}/close`)).body.status).toBe('closed')
    expect((await plat('post', `/support/${id}/reopen`)).body.status).toBe('open')
    expect((await plat('post', `/support/${id}/reopen`)).status).toBe(409)
    expect((await co('post', `/${id}/close`, acme.users.bob)).status).toBe(404)
  })
})
