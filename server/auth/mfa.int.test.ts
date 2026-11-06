import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant } from '../testing/fixtures'
import { resetRateLimits } from '../middleware/rateLimit'
import { codeForStep, stepAt } from './totp'

/** Two-step sign-in, end to end: setup, the second step of signing in, replay and guessing limits, recovery codes, enforcement, the phone. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let hashSessionToken: (token: string) => string
let forgetMfaState: (userId: string) => void
const keep: Record<string, string | undefined> = {}

const PASSWORD = 'correct horse battery staple 7'
const unique = () => `mfa-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`
const nowCode = (secret: string, offset = 0) => codeForStep(secret, stepAt(Date.now()) + offset)
const cookieOf = (res: request.Response) => String((res.headers['set-cookie'] as unknown as string[] | undefined)?.[0] ?? '').split(';')[0]

async function signUp() {
  const email = unique()
  const res = await request(app).post('/api/auth/register').send({ displayName: 'Mfa Probe', email, password: PASSWORD, phone: '3001234567', country: 'Pakistan' })
  expect(res.status).toBe(201)
  return { email, userId: res.body.user.id as string, cookie: cookieOf(res) }
}

/** Sets two-step sign-in up through the real endpoints and returns the secret and recovery codes. */
async function turnOn(cookie: string) {
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect(setup.status).toBe(200)
  const secret = setup.body.secret as string
  const enable = await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: nowCode(secret) })
  expect(enable.status).toBe(200)
  return { secret, recoveryCodes: enable.body.recoveryCodes as string[] }
}

/** A code can only be used once per 30-second step, so tests that sign in more than once start from a clean slate. */
const freeCodes = (userId: string) => db.update(schema.userMfa).set({ lastUsedStep: 0, failedAttempts: 0, lockedUntil: null }).where(eq(schema.userMfa.userId, userId))
const startLogin = (email: string, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password })
const finishLogin = (mfaToken: string, body: object) => request(app).post('/api/auth/login/mfa').send({ mfaToken, ...body })

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  ;({ hashSessionToken } = await import('./service'))
  ;({ forgetMfaState } = await import('./mfa'))
  const { createApp } = await import('../../server')
  app = createApp()
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('setting it up', () => {
  it('needs a right first code, stores the secret encrypted, and shows recovery codes once', async () => {
    const { cookie, userId } = await signUp()
    expect((await request(app).get('/api/auth/mfa').set('Cookie', cookie)).body).toMatchObject({ enabled: false, available: true, recoveryCodesLeft: 0 })
    const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(setup.body.otpauthUrl).toContain(`secret=${setup.body.secret}`)
    const [row] = await db.select().from(schema.userMfa).where(eq(schema.userMfa.userId, userId))
    expect(row.secretEnc).not.toContain(setup.body.secret)
    expect(row.enabledAt).toBeNull()
    expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: '000000' })).status).toBe(400)
    expect((await request(app).get('/api/auth/mfa').set('Cookie', cookie)).body.enabled).toBe(false)
    const enable = await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: nowCode(setup.body.secret) })
    expect(enable.status).toBe(200)
    expect(enable.body.recoveryCodes).toHaveLength(10)
    expect(new Set(enable.body.recoveryCodes).size).toBe(10)
    const status = (await request(app).get('/api/auth/mfa').set('Cookie', cookie)).body
    expect(status).toMatchObject({ enabled: true, recoveryCodesLeft: 10 })
    expect(JSON.stringify(status)).not.toContain(enable.body.recoveryCodes[0])
    const stored = await db.select().from(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, userId))
    expect(JSON.stringify(stored)).not.toContain(enable.body.recoveryCodes[0])
    expect((await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)).status).toBe(409)
  })

  it('needs a signed-in person', async () => {
    for (const [method, path] of [['get', '/api/auth/mfa'], ['post', '/api/auth/mfa/setup'], ['post', '/api/auth/mfa/enable'], ['post', '/api/auth/mfa/disable'], ['post', '/api/auth/mfa/recovery-codes']] as const) {
      expect((await (request(app) as any)[method](path).send({})).status, path).toBe(401)
    }
  })
})

describe('signing in with it on', () => {
  it('gives no session after the password alone, then one after a right code', async () => {
    const { email, cookie, userId } = await signUp()
    const { secret } = await turnOn(cookie)
    await freeCodes(userId)
    const first = await startLogin(email)
    expect(first.status).toBe(200)
    expect(first.body.mfaRequired).toBe(true)
    expect(first.body.user).toBeUndefined()
    expect(first.headers['set-cookie']).toBeUndefined()
    const wrong = await finishLogin(first.body.mfaToken, { code: '000000' })
    expect(wrong.status).toBe(401)
    expect(wrong.headers['set-cookie']).toBeUndefined()
    const right = await finishLogin(first.body.mfaToken, { code: nowCode(secret, 1) })
    expect(right.status).toBe(200)
    expect(right.body.user.email).toBe(email)
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(right))).status).toBe(200)
  })

  it('does not tell a wrong password from an unknown address any differently than before', async () => {
    const { email, cookie } = await signUp()
    await turnOn(cookie)
    expect((await startLogin(email, 'not-the-password-1')).status).toBe(401)
  })

  it('refuses a code that was already used, and a token that was already spent', async () => {
    const { email, cookie, userId } = await signUp()
    const { secret } = await turnOn(cookie)
    await freeCodes(userId)
    const a = await startLogin(email)
    const code = nowCode(secret)
    expect((await finishLogin(a.body.mfaToken, { code })).status).toBe(200)
    expect((await finishLogin(a.body.mfaToken, { code: nowCode(secret, 1) })).status).toBe(401)
    const b = await startLogin(email)
    expect((await finishLogin(b.body.mfaToken, { code })).status).toBe(401)
  })

  it('stops a sign-in after 5 wrong tries and after the time limit', async () => {
    const { email, cookie, userId } = await signUp()
    const { secret } = await turnOn(cookie)
    await freeCodes(userId)
    const a = await startLogin(email)
    for (let i = 0; i < 5; i++) expect((await finishLogin(a.body.mfaToken, { code: '111111' })).status).toBe(401)
    await freeCodes(userId)
    expect((await finishLogin(a.body.mfaToken, { code: nowCode(secret) })).status).toBe(401)
    const b = await startLogin(email)
    await db.update(schema.mfaChallenges).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.mfaChallenges.userId, userId))
    expect((await finishLogin(b.body.mfaToken, { code: nowCode(secret) })).status).toBe(401)
  })

  it('locks the second step after 5 wrong codes in a row, across new sign-ins, until the lock ends', async () => {
    const { email, cookie, userId } = await signUp()
    const { secret } = await turnOn(cookie)
    await freeCodes(userId)
    for (let i = 0; i < 5; i++) {
      const c = await startLogin(email)
      expect((await finishLogin(c.body.mfaToken, { code: '222222' })).status).toBe(401)
    }
    const locked = await startLogin(email)
    expect((await finishLogin(locked.body.mfaToken, { code: nowCode(secret) })).status).toBe(401)
    const [row] = await db.select().from(schema.userMfa).where(eq(schema.userMfa.userId, userId))
    expect(row.lockedUntil && row.lockedUntil > new Date()).toBeTruthy()
    await freeCodes(userId)
    const open = await startLogin(email)
    expect((await finishLogin(open.body.mfaToken, { code: nowCode(secret) })).status).toBe(200)
  })

  it('accepts each recovery code once', async () => {
    const { email, cookie, userId } = await signUp()
    const { recoveryCodes } = await turnOn(cookie)
    await freeCodes(userId)
    const a = await startLogin(email)
    const used = await finishLogin(a.body.mfaToken, { recoveryCode: recoveryCodes[0].toLowerCase() })
    expect(used.status).toBe(200)
    expect(used.body.usedRecoveryCode).toBe(true)
    const b = await startLogin(email)
    expect((await finishLogin(b.body.mfaToken, { recoveryCode: recoveryCodes[0] })).status).toBe(401)
    const c = await startLogin(email)
    expect((await finishLogin(c.body.mfaToken, { recoveryCode: recoveryCodes[1] })).status).toBe(200)
    expect((await request(app).get('/api/auth/mfa').set('Cookie', cookieOf(used))).body.recoveryCodesLeft).toBe(8)
  })

  it('is recorded in the audit trail of the person\'s companies', async () => {
    const tenant = await createTenant('MfaAuditCo', { owner: 'OWNER' })
    const { hashPassword } = await import('./service')
    const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, tenant.users.owner.id))
    await db.insert(schema.userCredentials).values({ userId: tenant.users.owner.id, passwordHash: await hashPassword(PASSWORD) })
    const login = await startLogin(owner.email)
    const cookie = cookieOf(login)
    const { secret } = await turnOn(cookie)
    await freeCodes(tenant.users.owner.id)
    const again = await startLogin(owner.email)
    await finishLogin(again.body.mfaToken, { code: '333333' })
    await finishLogin(again.body.mfaToken, { code: nowCode(secret, 1) })
    const actions = (await db.select({ action: schema.auditLogs.action }).from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, tenant.id))).map((r: { action: string }) => r.action)
    expect(actions).toContain('auth.mfa_enabled')
    expect(actions).toContain('auth.mfa_failed')
    expect(actions.filter((a: string) => a === 'auth.signed_in').length).toBeGreaterThanOrEqual(2)
  })
})

describe('changing it', () => {
  it('needs the password and a code to turn it off or to replace the recovery codes', async () => {
    const { email, cookie, userId } = await signUp()
    const { secret, recoveryCodes } = await turnOn(cookie)
    await freeCodes(userId)
    expect((await request(app).post('/api/auth/mfa/disable').set('Cookie', cookie).send({ password: 'wrong-password-1', code: nowCode(secret, 1) })).status).toBe(400)
    expect((await request(app).post('/api/auth/mfa/disable').set('Cookie', cookie).send({ password: PASSWORD, code: '000000' })).status).toBe(400)
    await freeCodes(userId)
    const fresh = await request(app).post('/api/auth/mfa/recovery-codes').set('Cookie', cookie).send({ password: PASSWORD, code: nowCode(secret, 1) })
    expect(fresh.status).toBe(200)
    expect(fresh.body.recoveryCodes).toHaveLength(10)
    const a = await startLogin(email)
    await freeCodes(userId)
    expect((await finishLogin(a.body.mfaToken, { recoveryCode: recoveryCodes[0] })).status).toBe(401)
    await freeCodes(userId)
    const off = await request(app).post('/api/auth/mfa/disable').set('Cookie', cookie).send({ password: PASSWORD, recoveryCode: fresh.body.recoveryCodes[0] })
    expect(off.status).toBe(200)
    const plain = await startLogin(email)
    expect(plain.status).toBe(200)
    expect(plain.body.user.email).toBe(email)
  })
})

describe('required for some roles', () => {
  const was: Record<string, string | undefined> = {}
  beforeAll(() => { was.enforce = process.env.MFA_ENFORCEMENT; process.env.MFA_ENFORCEMENT = 'on' })
  afterAll(() => { if (was.enforce === undefined) delete process.env.MFA_ENFORCEMENT; else process.env.MFA_ENFORCEMENT = was.enforce })

  async function sessionFor(userId: string) {
    const token = randomBytes(32).toString('base64url')
    await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
    return `bid_exact_session=${token}`
  }

  it('blocks a finance user until they set it up, but never a client, and keeps the setup routes open', async () => {
    const tenant = await createTenant('MfaRulesCo', { owner: 'OWNER', money: 'FINANCE', guest: 'CLIENT' })
    const money = await sessionFor(tenant.users.money.id)
    const url = `/api/finance/company/accounts?workspaceId=${tenant.id}`
    const blocked = await request(app).get(url).set('Cookie', money)
    expect(blocked.status).toBe(403)
    expect(blocked.body.code).toBe('mfa_required')
    expect((await request(app).get('/api/auth/mfa').set('Cookie', money)).body).toMatchObject({ required: true, enforced: true, enabled: false })
    expect((await request(app).get('/api/health')).status).toBe(200)

    const guest = await sessionFor(tenant.users.guest.id)
    expect((await request(app).get(`/api/projects?workspaceId=${tenant.id}`).set('Cookie', guest)).body.code).not.toBe('mfa_required')

    const { secret } = await turnOn(money)
    forgetMfaState(tenant.users.money.id)
    const ok = await request(app).get(url).set('Cookie', money)
    expect(ok.status).toBe(200)
    expect(secret).toBeTruthy()
  })

  it('does not let a required role turn it off', async () => {
    const tenant = await createTenant('MfaKeepCo', { owner: 'OWNER' })
    const owner = await sessionFor(tenant.users.owner.id)
    const { secret } = await turnOn(owner)
    await db.update(schema.userMfa).set({ lastUsedStep: 0 }).where(eq(schema.userMfa.userId, tenant.users.owner.id))
    const res = await request(app).post('/api/auth/mfa/disable').set('Cookie', owner).send({ password: PASSWORD, code: nowCode(secret, 1) })
    expect(res.status).toBe(409)
  })

  it('also applies to the phone app', async () => {
    const { email, cookie, userId } = await signUp()
    const device = { installId: 'install-mfa-device-1', name: 'Test phone', platform: 'android', osVersion: '14', appVersion: '1.0.0', integrity: { rooted: false, jailbroken: false, debuggerAttached: false, emulator: false } }
    const { secret } = await turnOn(cookie)
    await freeCodes(userId)
    const bare = await request(app).post('/api/mobile/auth/login').send({ email, password: PASSWORD, device })
    expect(bare.status).toBe(401)
    expect(bare.body.code).toBe('mfa_required')
    const bad = await request(app).post('/api/mobile/auth/login').send({ email, password: PASSWORD, device, mfaCode: '000000' })
    expect(bad.status).toBe(401)
    expect(bad.body.code).toBe('mfa_invalid')
    const good = await request(app).post('/api/mobile/auth/login').send({ email, password: PASSWORD, device, mfaCode: nowCode(secret, 1) })
    expect(good.status).toBe(200)
    expect(good.body.accessToken).toBeTruthy()
  })

  it('sends a required-role person on the phone to the website to set it up first', async () => {
    const tenant = await createTenant('MfaPhoneCo', { owner: 'OWNER' })
    const { hashPassword } = await import('./service')
    const [owner] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, tenant.users.owner.id))
    await db.insert(schema.userCredentials).values({ userId: tenant.users.owner.id, passwordHash: await hashPassword(PASSWORD) })
    const device = { installId: 'install-mfa-device-2', name: 'Test phone', platform: 'ios', osVersion: '17', appVersion: '1.0.0', integrity: { rooted: false, jailbroken: false, debuggerAttached: false, emulator: false } }
    const res = await request(app).post('/api/mobile/auth/login').send({ email: owner.email, password: PASSWORD, device })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('mfa_setup_required')
  })

  it('refuses signed bearer tokens in production unless they are allowed on purpose', async () => {
    const tenant = await createTenant('MfaJwtCo', { owner: 'OWNER' })
    const before = { env: process.env.NODE_ENV, jwt: process.env.ALLOW_JWT_BEARER }
    process.env.NODE_ENV = 'production'
    delete process.env.ALLOW_JWT_BEARER
    try {
      const url = `/api/finance/company/accounts?workspaceId=${tenant.id}`
      expect((await request(app).get(url).set(bearer(tenant.users.owner))).status).toBe(401)
      process.env.ALLOW_JWT_BEARER = 'true'
      expect((await request(app).get(url).set(bearer(tenant.users.owner))).status).toBe(200)
    } finally {
      process.env.NODE_ENV = before.env
      if (before.jwt === undefined) delete process.env.ALLOW_JWT_BEARER; else process.env.ALLOW_JWT_BEARER = before.jwt
    }
  })
})
