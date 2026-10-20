import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let resetRateLimits: () => void

const unique = () => `reset-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`
const OLD = 'old-password-123'
const NEW = 'new-password-456'

async function register(email: string) {
  const res = await request(app).post('/api/auth/register').send({ displayName: 'Reset Tester', email, password: OLD, phone: '3001234567', country: 'Pakistan' })
  expect(res.status).toBe(201)
}
const forgot = (email: string) => request(app).post('/api/auth/forgot-password').send({ email })
const tokenFrom = (url: string) => new URL(url).searchParams.get('token') as string

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  ;({ resetRateLimits } = await import('../middleware/rateLimit'))
  const { createApp } = await import('../../server')
  app = createApp()
})
beforeEach(() => resetRateLimits())

describe('password reset', () => {
  it('answers the same for known and unknown addresses', async () => {
    const email = unique()
    await register(email)
    const known = await forgot(email)
    const unknown = await forgot(unique())
    expect(known.status).toBe(200)
    expect(unknown.status).toBe(200)
    expect(known.body.message).toBe(unknown.body.message)
    expect(unknown.body.developmentResetUrl).toBeUndefined()
  })

  it('stores only a hash of the token, and a token resets the password once', async () => {
    const email = unique()
    await register(email)
    const url = (await forgot(email)).body.developmentResetUrl as string
    const token = tokenFrom(url)
    const rows = await db.select().from(schema.passwordResetTokens)
    expect(rows.some((row: { tokenHash: string }) => row.tokenHash === token)).toBe(false)

    expect((await request(app).post('/api/auth/reset-password').send({ token, newPassword: NEW })).status).toBe(200)
    expect((await request(app).post('/api/auth/login').send({ email, password: OLD })).status).toBe(401)
    expect((await request(app).post('/api/auth/login').send({ email, password: NEW })).status).toBe(200)
    expect((await request(app).post('/api/auth/reset-password').send({ token, newPassword: 'another-pass-789' })).status).toBe(400)
  })

  it('a newer request invalidates the older link', async () => {
    const email = unique()
    await register(email)
    const first = tokenFrom((await forgot(email)).body.developmentResetUrl)
    const second = tokenFrom((await forgot(email)).body.developmentResetUrl)
    expect((await request(app).post('/api/auth/reset-password').send({ token: first, newPassword: NEW })).status).toBe(400)
    expect((await request(app).post('/api/auth/reset-password').send({ token: second, newPassword: NEW })).status).toBe(200)
  })

  it('rejects an expired token and a too-short password', async () => {
    const email = unique()
    await register(email)
    const token = tokenFrom((await forgot(email)).body.developmentResetUrl)
    expect((await request(app).post('/api/auth/reset-password').send({ token, newPassword: 'short' })).status).toBe(400)
    await db.update(schema.passwordResetTokens).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.passwordResetTokens.tokenHash, (await import('./service')).hashSessionToken(token)))
    expect((await request(app).post('/api/auth/reset-password').send({ token, newPassword: NEW })).status).toBe(400)
  })

  it('revokes existing sessions when the password is reset', async () => {
    const email = unique()
    await register(email)
    const agent = request.agent(app)
    expect((await agent.post('/api/auth/login').send({ email, password: OLD })).status).toBe(200)
    const token = tokenFrom((await forgot(email)).body.developmentResetUrl)
    await request(app).post('/api/auth/reset-password').send({ token, newPassword: NEW })
    const me = await agent.get('/api/auth/me')
    expect(me.status).toBe(401)
  })
})

describe('rate limiting', () => {
  it('limits password reset requests per address', async () => {
    const email = unique()
    for (let i = 0; i < 5; i += 1) expect((await forgot(email)).status).toBe(200)
    const blocked = await forgot(email)
    expect(blocked.status).toBe(429)
    expect(blocked.headers['retry-after']).toBeDefined()
    expect((await forgot(unique())).status).toBe(200)
  })

  it('limits repeated failed logins per address', async () => {
    const email = unique()
    await register(email)
    for (let i = 0; i < 10; i += 1) expect((await request(app).post('/api/auth/login').send({ email, password: 'wrong-wrong' })).status).toBe(401)
    expect((await request(app).post('/api/auth/login').send({ email, password: OLD })).status).toBe(429)
  })
})
