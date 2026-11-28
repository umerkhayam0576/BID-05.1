import { createServer } from 'node:http'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { resetRateLimits } from '../middleware/rateLimit'

let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let emailA = ''
let emailB = ''
const PASSWORD = 'correct horse battery'

const device = (n = 1, extra: object = {}) => ({ installId: `install-device-number-${n}`, name: `Test phone ${n}`, platform: 'android', osVersion: '14', appVersion: '1.0.0', integrity: { rooted: false, jailbroken: false }, ...extra })
const login = (email = emailA, body: object = {}) => request(app).post('/api/mobile/auth/login').send({ email, password: PASSWORD, device: device(), ...body })
const withToken = (token: string) => ({ Authorization: `Bearer ${token}` })
const summary = (token: string) => request(app).get(`/api/comms/summary?workspaceId=${co.id}`).set(withToken(token))

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { hashPassword } = await import('../auth/service')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('MobileCo', { ana: 'OWNER', ben: 'EMPLOYEE' })
  for (const who of ['ana', 'ben']) {
    await db.insert(schema.userCredentials).values({ userId: co.users[who].id, passwordHash: await hashPassword(PASSWORD) })
  }
  emailA = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.ana.id)))[0].email
  emailB = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.ben.id)))[0].email
})

beforeEach(() => resetRateLimits())

describe('signing in on the phone', () => {
  it('publishes the rules the app must follow, without needing a sign-in', async () => {
    const res = await request(app).get('/api/mobile/policy')
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({ minAppVersion: '1.0.0', idleLockSeconds: 120, blockCompromisedDevices: true, stepUpMinutes: 5 })
  })

  it('gives short-lived tokens that work, and says the same thing for a wrong password and an unknown person', async () => {
    const ok = await login()
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(ok.headers['cache-control']).toBe('no-store')
    expect(ok.body.accessToken).toMatch(/^bxm_/)
    expect(ok.body.refreshToken).toMatch(/^bxr_/)
    expect(new Date(ok.body.accessExpiresAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000)
    expect((await summary(ok.body.accessToken)).status).toBe(200)
    const wrong = await login(emailA, { password: 'not the password' })
    const unknown = await login('nobody@example.test')
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(wrong.body.error).toBe(unknown.body.error)
    expect((await login(emailA, { email: '' })).status).toBe(400)
    expect((await login(emailA, { device: { platform: 'windows', installId: 'xxxxxxxxxxxx' } })).status).toBe(400)
    expect((await login(emailA, { device: undefined })).status).toBe(400)
  })

  it('stores only hashes of the tokens', async () => {
    const ok = await login()
    const rows = await db.select().from(schema.mobileSessions)
    const text = JSON.stringify(rows)
    expect(text).not.toContain(ok.body.accessToken)
    expect(text).not.toContain(ok.body.refreshToken)
  })

  it('refuses an out-of-date app and a rooted or jailbroken phone, with a reason the app can act on', async () => {
    const old = await login(emailA, { device: device(2, { appVersion: '0.9.9' }) })
    expect(old.status).toBe(426)
    expect(old.body.code).toBe('upgrade_required')
    const rooted = await login(emailA, { device: device(3, { integrity: { rooted: true } }) })
    expect(rooted.status).toBe(403)
    expect(rooted.body.code).toBe('device_compromised')
    const jailbroken = await login(emailA, { device: device(4, { platform: 'ios', integrity: { jailbroken: true } }) })
    expect(jailbroken.status).toBe(403)
  })

  it('slows down guessing: too many wrong passwords in a row are refused', async () => {
    let last = 0
    for (let i = 0; i < 12; i++) last = (await login(emailB, { password: 'wrong guess' })).status
    expect(last).toBe(429)
  })
})

describe('keeping a sign-in alive, safely', () => {
  it('replaces both tokens on each refresh and the old access token stops working', async () => {
    const first = (await login()).body
    await db.update(schema.mobileSessions).set({ accessExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.mobileSessions.id, first.sessionId))
    const expired = await summary(first.accessToken)
    expect(expired.status).toBe(401)
    expect(expired.body.code).toBe('token_expired')
    const next = await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: first.refreshToken })
    expect(next.status, JSON.stringify(next.body)).toBe(200)
    expect(next.body.accessToken).not.toBe(first.accessToken)
    expect(next.body.refreshToken).not.toBe(first.refreshToken)
    expect((await summary(next.body.accessToken)).status).toBe(200)
    expect((await summary(first.accessToken)).status).toBe(401)
  })

  it('ends the whole sign-in if an old refresh token is ever used again (a stolen copy)', async () => {
    const first = (await login()).body
    const second = (await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: first.refreshToken })).body
    const replay = await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: first.refreshToken })
    expect(replay.status).toBe(401)
    expect(replay.body.code).toBe('reauth_required')
    // The thief's replay also ended the honest person's current tokens: both must sign in again.
    expect((await summary(second.accessToken)).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: second.refreshToken })).status).toBe(401)
  })

  it('never extends a sign-in past its absolute limit, and refuses made-up tokens', async () => {
    const first = (await login()).body
    await db.update(schema.mobileSessions).set({ absoluteExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.mobileSessions.id, first.sessionId))
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: first.refreshToken })).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: 'bxr_made-up' })).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({})).status).toBe(400)
    expect((await summary('bxm_made-up')).status).toBe(401)
  })

  it('signing out ends that sign-in at once', async () => {
    const t = (await login()).body
    expect((await request(app).post('/api/mobile/auth/logout').set(withToken(t.accessToken))).status).toBe(204)
    expect((await summary(t.accessToken)).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: t.refreshToken })).status).toBe(401)
  })

  it('changing the password on the web ends every phone sign-in', async () => {
    const t = (await login(emailB)).body
    const agent = request.agent(app)
    expect((await agent.post('/api/auth/login').send({ email: emailB, password: PASSWORD })).status).toBe(200)
    expect((await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(204)
    expect((await summary(t.accessToken)).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: t.refreshToken })).status).toBe(401)
  })
})

describe('asking for the password again before sensitive actions', () => {
  it('blocks deciding an approval until the password is confirmed, and only for a few minutes', async () => {
    const t = (await login()).body
    const decide = () => request(app).post(`/api/approvals/requests/${'00000000-0000-4000-8000-000000000009'}/decide`).set(withToken(t.accessToken)).send({ workspaceId: co.id, decision: 'approve' })
    const blocked = await decide()
    expect(blocked.status).toBe(401)
    expect(blocked.body.code).toBe('step_up_required')
    expect((await request(app).post('/api/mobile/auth/step-up').set(withToken(t.accessToken)).send({ password: 'wrong' })).status).toBe(401)
    expect((await decide()).body.code).toBe('step_up_required')
    const good = await request(app).post('/api/mobile/auth/step-up').set(withToken(t.accessToken)).send({ password: PASSWORD })
    expect(good.status).toBe(200)
    expect((await decide()).body.code).not.toBe('step_up_required') // now it reaches the real check (this request does not exist)
    await db.update(schema.mobileSessions).set({ stepUpAt: new Date(Date.now() - 6 * 60_000) }).where(eq(schema.mobileSessions.id, t.sessionId))
    expect((await decide()).body.code).toBe('step_up_required')
  })

  it('does not get in the way of the web, which signs in with its own cookie', async () => {
    const res = await request(app).post(`/api/approvals/requests/${'00000000-0000-4000-8000-000000000009'}/decide`).set(bearer(co.users.ana)).send({ workspaceId: co.id, decision: 'approve' })
    expect(res.body.code).not.toBe('step_up_required')
  })
})

describe('devices', () => {
  it('lists a person\'s own devices, marks this one, and shows nobody else\'s', async () => {
    const a1 = (await login(emailA, { device: device(10) })).body
    await login(emailB, { device: device(11) })
    const list = (await request(app).get('/api/mobile/devices').set(withToken(a1.accessToken))).body.devices as Array<{ name: string; thisDevice: boolean }>
    expect(list.every((d) => d.name !== 'Test phone 11')).toBe(true)
    expect(list.find((d) => d.name === 'Test phone 10')?.thisDevice).toBe(true)
  })

  it('removing a device needs the password, ends its sign-ins, and stops it signing back in', async () => {
    const phone = (await login(emailA, { device: device(20) })).body
    const tablet = (await login(emailA, { device: device(21) })).body
    const devices = (await request(app).get('/api/mobile/devices').set(withToken(phone.accessToken))).body.devices as Array<{ id: string; name: string }>
    const tabletId = devices.find((d) => d.name === 'Test phone 21')!.id
    expect((await request(app).post(`/api/mobile/devices/${tabletId}/revoke`).set(withToken(phone.accessToken))).body.code).toBe('step_up_required')
    await request(app).post('/api/mobile/auth/step-up').set(withToken(phone.accessToken)).send({ password: PASSWORD })
    expect((await request(app).post(`/api/mobile/devices/${tabletId}/revoke`).set(withToken(phone.accessToken))).status).toBe(200)
    expect((await summary(tablet.accessToken)).status).toBe(401)
    expect((await request(app).post('/api/mobile/auth/refresh').send({ refreshToken: tablet.refreshToken })).status).toBe(401)
    const again = await login(emailA, { device: device(21) })
    expect(again.status).toBe(403)
    expect(again.body.code).toBe('device_revoked')
    expect((await summary(phone.accessToken)).status).toBe(200)
  })

  it('nobody can remove another person\'s device', async () => {
    const a = (await login(emailA, { device: device(30) })).body
    const b = (await login(emailB, { device: device(31) })).body
    await request(app).post('/api/mobile/auth/step-up').set(withToken(b.accessToken)).send({ password: PASSWORD })
    const aDevice = ((await request(app).get('/api/mobile/devices').set(withToken(a.accessToken))).body.devices as Array<{ id: string; name: string }>).find((d) => d.name === 'Test phone 30')!.id
    expect((await request(app).post(`/api/mobile/devices/${aDevice}/revoke`).set(withToken(b.accessToken))).status).toBe(404)
    expect((await summary(a.accessToken)).status).toBe(200)
  })

  it('"sign out everywhere else" keeps only the phone being used', async () => {
    const keep = (await login(emailA, { device: device(40) })).body
    const other = (await login(emailA, { device: device(41) })).body
    await request(app).post('/api/mobile/auth/step-up').set(withToken(keep.accessToken)).send({ password: PASSWORD })
    expect((await request(app).post('/api/mobile/devices/revoke-others').set(withToken(keep.accessToken))).status).toBe(200)
    expect((await summary(keep.accessToken)).status).toBe(200)
    expect((await summary(other.accessToken)).status).toBe(401)
  })

  it('remembers where to send push notifications for this device only, and can forget it', async () => {
    const t = (await login(emailA, { device: device(50) })).body
    expect((await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: 'ExponentPushToken[abc]', provider: 'expo' })).status).toBe(200)
    const listed = () => request(app).get('/api/mobile/devices').set(withToken(t.accessToken)).then((r) => r.body.devices as Array<{ name: string; hasPush: boolean }>)
    expect((await listed()).find((d) => d.name === 'Test phone 50')?.hasPush).toBe(true)
    expect((await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: 'x', provider: 'bogus' })).status).toBe(400)
    expect((await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: '' })).status).toBe(200)
    expect((await listed()).find((d) => d.name === 'Test phone 50')?.hasPush).toBe(false)
    // The web cannot register a push token: it has no device.
    expect((await request(app).put('/api/mobile/devices/current/push-token').set(bearer(co.users.ana)).send({ token: 'x', provider: 'expo' })).status).toBe(400)
  })

  it('writes device events to the company\'s audit trail', async () => {
    const logs = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=300`).set(bearer(co.users.ana))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(logs).toEqual(expect.arrayContaining(['mobile.signed_in', 'mobile.device_removed', 'mobile.signed_out_everywhere']))
  })
})

describe('push notifications', () => {
  let expo: Server
  const received: Array<Array<{ to: string; title: string; body: string; data: Record<string, unknown> }>> = []
  let failToken = ''
  const savedUrl = process.env.EXPO_PUSH_URL

  beforeAll(async () => {
    const fake = express()
    fake.use(express.json())
    fake.post('/push', (req, res) => {
      received.push(req.body)
      res.json({ data: (req.body as Array<{ to: string }>).map((m) => (m.to === failToken ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'x' })) })
    })
    expo = createServer(fake)
    await new Promise<void>((resolve) => expo.listen(0, '127.0.0.1', () => resolve()))
    process.env.EXPO_PUSH_URL = `http://127.0.0.1:${(expo.address() as { port: number }).port}/push`
  })
  afterAll(async () => {
    await new Promise<void>((resolve) => expo.close(() => resolve()))
    if (savedUrl === undefined) delete process.env.EXPO_PUSH_URL; else process.env.EXPO_PUSH_URL = savedUrl
  })

  const notify = async (userId: string, title: string) => (await import('../communications/routes')).notifyUsers(co.id, [userId], { type: 'job', title, body: 'secret detail' })

  it('tells the phone there is something new, without putting business detail on a locked screen', async () => {
    const t = (await login(emailB, { device: device(60) })).body
    await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: 'ExponentPushToken[ben-1]', provider: 'expo' })
    received.length = 0
    await notify(co.users.ben.id, 'A client accepted a quotation')
    const sent = received.flat()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: 'ExponentPushToken[ben-1]', title: 'Refay Management', body: 'You have a new notification' })
    expect(JSON.stringify(sent[0])).not.toMatch(/quotation|secret detail/i)
  })

  it('can be set to show the headline on the lock screen', async () => {
    process.env.MOBILE_PUSH_SHOW_DETAILS = 'true'
    received.length = 0
    await notify(co.users.ben.id, 'Your time was approved')
    delete process.env.MOBILE_PUSH_SHOW_DETAILS
    expect(received.flat()[0].body).toBe('Your time was approved')
  })

  it('goes only to the people the notice is for, and not to a removed device', async () => {
    received.length = 0
    await notify(co.users.ana.id, 'Only for ana')
    expect(received.flat().filter((m) => m.to === 'ExponentPushToken[ben-1]')).toHaveLength(0)
    const ben = (await login(emailB, { device: device(60) })).body
    const devices = (await request(app).get('/api/mobile/devices').set(withToken(ben.accessToken))).body.devices as Array<{ id: string; name: string }>
    await request(app).post('/api/mobile/auth/step-up').set(withToken(ben.accessToken)).send({ password: PASSWORD })
    const other = (await login(emailB, { device: device(61) })).body
    await request(app).post('/api/mobile/auth/step-up').set(withToken(other.accessToken)).send({ password: PASSWORD })
    await request(app).put('/api/mobile/devices/current/push-token').set(withToken(other.accessToken)).send({ token: 'ExponentPushToken[ben-2]', provider: 'expo' })
    const otherId = ((await request(app).get('/api/mobile/devices').set(withToken(ben.accessToken))).body.devices as Array<{ id: string; name: string }>).find((d) => d.name === 'Test phone 61')!.id
    expect((await request(app).post(`/api/mobile/devices/${otherId}/revoke`).set(withToken(ben.accessToken))).status).toBe(200)
    received.length = 0
    await notify(co.users.ben.id, 'After removal')
    expect(received.flat().map((m) => m.to)).not.toContain('ExponentPushToken[ben-2]')
    expect(devices.length).toBeGreaterThan(0)
  })

  it('forgets a phone that no longer has the app', async () => {
    const t = (await login(emailA, { device: device(70) })).body
    await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: 'ExponentPushToken[gone]', provider: 'expo' })
    failToken = 'ExponentPushToken[gone]'
    await notify(co.users.ana.id, 'Anything')
    failToken = ''
    const listed = (await request(app).get('/api/mobile/devices').set(withToken(t.accessToken))).body.devices as Array<{ name: string; hasPush: boolean }>
    expect(listed.find((d) => d.name === 'Test phone 70')?.hasPush).toBe(false)
  })

  it('never stops the in-app notification if the push service is down', async () => {
    const t = (await login(emailA, { device: device(71) })).body
    await request(app).put('/api/mobile/devices/current/push-token').set(withToken(t.accessToken)).send({ token: 'ExponentPushToken[ok]', provider: 'expo' })
    const previous = process.env.EXPO_PUSH_URL
    process.env.EXPO_PUSH_URL = 'http://127.0.0.1:1/unreachable'
    await notify(co.users.ana.id, 'Saved even when push fails')
    process.env.EXPO_PUSH_URL = previous
    const notes = (await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(withToken(t.accessToken))).body.notifications as Array<{ title: string }>
    expect(notes.map((n) => n.title)).toContain('Saved even when push fails')
  })
})
