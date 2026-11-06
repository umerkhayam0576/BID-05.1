import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase } from '../testing/fixtures'
import { resetRateLimits } from '../middleware/rateLimit'

/**
 * Repeatable security checks that follow the layers of the security documentation (frontend, backend, infrastructure, user access, file storage,
 * audit). They probe the running app the way an outsider would, and are meant to be run again after any change, and again once real accounts
 * (Stripe, Plaid, email) are connected.
 */
let app: import('express').Express

const unique = () => `sec-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`
const PASSWORD = 'correct horse battery staple 7'
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

async function signUp(email = unique(), password = PASSWORD) {
  const res = await request(app).post('/api/auth/register').send({ displayName: 'Security Probe', email, password, phone: '3001234567', country: 'Pakistan' })
  return { res, email, cookie: (res.headers['set-cookie'] as unknown as string[] | undefined)?.[0] ?? '' }
}

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
})
beforeEach(() => resetRateLimits())

describe('infrastructure and headers (I-4, I-5, I-7, I-10)', () => {
  it('sends the security headers on API answers and does not name its framework', async () => {
    const res = await request(app).get('/api/health')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['referrer-policy']).toBeTruthy()
    expect(res.headers['permissions-policy']).toContain('camera=()')
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin')
    expect(res.headers['x-powered-by']).toBeUndefined()
  })

  it('tells browsers to keep using HTTPS in production, for a year or more', async () => {
    const before = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const res = await request(app).get('/api/health')
      const maxAge = Number(/max-age=(\d+)/.exec(String(res.headers['strict-transport-security']))?.[1] ?? 0)
      expect(maxAge).toBeGreaterThanOrEqual(31_536_000)
    } finally { process.env.NODE_ENV = before }
  })

  it('serves only the built front end: dotfiles, source and traversal attempts never return file contents', async () => {
    const dist = mkdtempSync(path.join(tmpdir(), 'dist-'))
    writeFileSync(path.join(dist, 'server.cjs'), 'const url = process.env.DATABASE_URL')
    writeFileSync(path.join(dist, 'server.cjs.map'), '{"sources":["server/auth/service.ts"],"sourcesContent":["scrypt"]}')
    writeFileSync(path.join(dist, 'app.js.map'), '{"sources":["src/App.tsx"]}')
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body><div id="root"></div><script>window.__x=1</script></body></html>')
    const { serveFrontend } = await import('../middleware/securityHeaders')
    const site = express()
    serveFrontend(site, dist)
    for (const hidden of ['/server.cjs', '/server.cjs.map', '/app.js.map']) expect((await request(site).get(hidden)).status, hidden).toBe(404)
    for (const probe of ['/.env', '/.git/config', '/package.json', '/server.ts', '/database/schema.sql', '/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/.env', '/private-storage/']) {
      const res = await request(site).get(probe)
      const body = res.text ?? ''
      expect(body, probe).not.toMatch(/DATABASE_URL|STRIPE_SECRET|"dependencies"|CREATE TABLE|drizzle/)
    }
    const page = await request(site).get('/anything')
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(page.headers['content-security-policy']).toContain("object-src 'none'")
    expect(page.headers['content-security-policy']).not.toContain("'unsafe-eval'")
  })

  it('does not serve files outside the uploads folder through /uploads', async () => {
    for (const probe of ['/uploads/../package.json', '/uploads/..%2fpackage.json', '/uploads/%2e%2e/package.json', '/uploads/profile/../../package.json']) {
      const res = await request(app).get(probe)
      expect(res.text ?? '', probe).not.toContain('"dependencies"')
    }
  })
})

describe('cross-origin and cross-site requests (F-3, F-7)', () => {
  it('lets only the allowed origin read API answers', async () => {
    const evil = await request(app).get('/api/health').set('Origin', 'https://evil.example')
    expect(evil.headers['access-control-allow-origin']).toBeUndefined()
    const good = await request(app).get('/api/health').set('Origin', 'http://localhost:3000')
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:3000')
    expect(good.headers.vary).toContain('Origin')
  })

  it('refuses a state-changing request carrying the session cookie from a foreign site', async () => {
    const { cookie } = await signUp()
    expect(cookie).toContain('bid_exact_session=')
    const res = await request(app).post('/api/auth/logout').set('Origin', 'https://evil.example').set('Cookie', cookie)
    expect(res.status).toBe(403)
  })
})

describe('sessions and cookies (F-2, U-5)', () => {
  it('sets an HttpOnly, SameSite session cookie, Secure in production, and never returns the token in the body', async () => {
    const { res, cookie } = await signUp()
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect(JSON.stringify(res.body)).not.toMatch(/token/i)
    const before = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const email = unique()
      await signUp(email)
      const login = await request(app).post('/api/auth/login').send({ email, password: PASSWORD })
      expect(String((login.headers['set-cookie'] as unknown as string[])[0])).toMatch(/Secure/i)
    } finally { process.env.NODE_ENV = before }
  })

  it('ends the session on logout so the old cookie no longer works', async () => {
    const { cookie } = await signUp()
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200)
    await request(app).post('/api/auth/logout').set('Cookie', cookie)
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401)
  })
})

describe('signing out everywhere (U-5)', () => {
  it('ends every session of the person, including ones on other devices', async () => {
    const email = unique()
    const first = await signUp(email)
    const second = await request(app).post('/api/auth/login').send({ email, password: PASSWORD })
    const otherDevice = (second.headers['set-cookie'] as unknown as string[])[0]
    expect((await request(app).get('/api/auth/me').set('Cookie', otherDevice)).status).toBe(200)
    expect((await request(app).post('/api/auth/logout-all').set('Cookie', first.cookie)).status).toBe(200)
    expect((await request(app).get('/api/auth/me').set('Cookie', otherDevice)).status).toBe(401)
    expect((await request(app).get('/api/auth/me').set('Cookie', first.cookie)).status).toBe(401)
    expect((await request(app).post('/api/auth/logout-all')).status).toBe(401)
  })
})

describe('audit of sign-ins (AL-2)', () => {
  it('records a successful sign-in, and a failed one on a known account, in the company audit trail', async () => {
    const { createTenant } = await import('../testing/fixtures')
    const { db } = await import('../db')
    const { users, userCredentials, auditLogs } = await import('../db/app-schema')
    const { hashPassword } = await import('../auth/service')
    const { eq } = await import('drizzle-orm')
    const tenant = await createTenant('SignInAuditCo', { owner: 'OWNER' })
    const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, tenant.users.owner.id))
    await db.insert(userCredentials).values({ userId: tenant.users.owner.id, passwordHash: await hashPassword(PASSWORD) })
    await request(app).post('/api/auth/login').send({ email: owner.email, password: 'wrong-password-1234' })
    await request(app).post('/api/auth/login').send({ email: owner.email, password: 'wrong-password-5678' })
    expect((await request(app).post('/api/auth/login').send({ email: owner.email, password: PASSWORD })).status).toBe(200)
    const actions = (await db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.workspaceId, tenant.id))).map((r: { action: string }) => r.action)
    expect(actions).toContain('auth.signed_in')
    // two wrong tries close together are one entry, so guessing cannot flood the log
    expect(actions.filter((x: string) => x === 'auth.sign_in_failed')).toHaveLength(1)
  })
})

describe('sign-in abuse (B-2, U-1, U-8)', () => {
  it('answers a wrong password and an unknown address in exactly the same words', async () => {
    const { email } = await signUp()
    const wrong = await request(app).post('/api/auth/login').send({ email, password: 'not-the-password-1' })
    const unknown = await request(app).post('/api/auth/login').send({ email: unique(), password: 'not-the-password-1' })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(wrong.body).toEqual(unknown.body)
  })

  it('slows one account down after repeated wrong passwords', async () => {
    const { email } = await signUp()
    const codes: number[] = []
    for (let i = 0; i < 12; i++) codes.push((await request(app).post('/api/auth/login').send({ email, password: `wrong-password-${i}` })).status)
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true)
    expect(codes.slice(10)).toContain(429)
  })

  it('slows one address down when it tries many different accounts (credential stuffing)', async () => {
    const codes: number[] = []
    for (let i = 0; i < 70; i++) codes.push((await request(app).post('/api/auth/login').send({ email: unique(), password: 'Password123456' })).status)
    expect(codes).toContain(429)
  })

  it('rejects the most common passwords and ones that contain the address', async () => {
    for (const password of ['password', '12345678', 'qwertyuiop', 'password123']) {
      const res = await request(app).post('/api/auth/register').send({ displayName: 'Weak Probe', email: unique(), password, phone: '3001234567', country: 'Pakistan' })
      expect(res.status, password).toBe(400)
    }
    const email = 'maryanne.longname@example.test'
    const res = await request(app).post('/api/auth/register').send({ displayName: 'Weak Probe', email, password: 'maryanne.longname1', phone: '3001234567', country: 'Pakistan' })
    expect(res.status).toBe(400)
  })
})

describe('input handling and errors (B-5, B-6, B-8, B-9)', () => {
  it('treats injection text as plain text', async () => {
    for (const email of [`' OR '1'='1`, `admin@example.test'; DROP TABLE users; --`, `" OR ""="`, `{"$ne": null}`]) {
      const res = await request(app).post('/api/auth/login').send({ email, password: `' OR '1'='1` })
      expect([400, 401], email).toContain(res.status)
    }
    const { cookie } = await signUp()
    for (const q of [`' OR 1=1 --`, `%27%20OR%201%3D1`, `1; select pg_sleep(5)`]) {
      const res = await request(app).get(`/api/workspace/memberships?x=${encodeURIComponent(q)}`).set('Cookie', cookie)
      expect(res.status).toBeLessThan(500)
    }
  })

  it('does not let a request choose its own role or id when signing up (mass assignment)', async () => {
    const email = unique()
    const res = await request(app).post('/api/auth/register').send({ displayName: 'Mass Probe', email, password: PASSWORD, phone: '3001234567', country: 'Pakistan', id: '00000000-0000-4000-8000-0000000000aa', role: 'OWNER', status: 'active', isAdmin: true, permissions: ['*'] })
    expect(res.status).toBe(201)
    expect(res.body.user.id).not.toBe('00000000-0000-4000-8000-0000000000aa')
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]
    const memberships = await request(app).get('/api/workspace/memberships').set('Cookie', cookie)
    expect(memberships.body.memberships).toEqual([])
  })

  it('answers broken or oversized bodies with a short message and no internals', async () => {
    const broken = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": ')
    expect(broken.status).toBe(400)
    const huge = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.test', password: 'x'.repeat(9 * 1024 * 1024) }))
    expect(huge.status).toBe(413)
    for (const res of [broken, huge]) {
      const text = JSON.stringify(res.body) + (res.text ?? '')
      expect(text).not.toMatch(/node_modules|at\s+\S+\s+\(|\.ts:\d+|SyntaxError|PayloadTooLarge/)
    }
  })
})

describe('webhooks (B-1, S)', () => {
  it('refuses a Stripe message without a valid signature', async () => {
    const res = await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').send(JSON.stringify({ type: 'checkout.session.completed', data: { object: { payment_status: 'paid', amount_total: 100000, metadata: { linkId: '00000000-0000-4000-8000-000000000001' } } } }))
    expect([400, 503]).toContain(res.status)
    const forged = await request(app).post('/api/stripe/webhook').set('stripe-signature', 't=1,v1=deadbeef').set('Content-Type', 'application/json').send('{}')
    expect([400, 503]).toContain(forged.status)
  })

  it('does not reveal whether a payment-feed address exists, and does not accept unsigned messages', async () => {
    const res = await request(app).post('/api/payment-webhooks/not-a-real-token-0123456789').set('Content-Type', 'application/json').send('{"amount":1}')
    expect([400, 404]).toContain(res.status)
    expect(JSON.stringify(res.body)).not.toMatch(/secret|signature key/i)
  })

  it('does not let a signed-in stranger create payment pages on the Stripe account of the company', async () => {
    const before = process.env.STRIPE_SECRET_KEY
    process.env.STRIPE_SECRET_KEY = 'sk_test_audit_probe_not_a_real_key'
    try {
      const { cookie } = await signUp()
      const other = '00000000-0000-4000-8000-0000000000bb'
      const noCompany = await request(app).post('/api/stripe/checkout').set('Cookie', cookie).send({ amount: 5_000_000, description: 'Pay now', referenceId: 'probe' })
      expect(noCompany.status).toBe(400)
      const foreign = await request(app).post('/api/stripe/checkout').set('Cookie', cookie).send({ workspaceId: other, amount: 5_000_000, description: 'Pay now', referenceId: 'probe' })
      expect([401, 403]).toContain(foreign.status)
    } finally {
      if (before === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = before
    }
  })

  it('reports only whether Stripe is configured, never the key', async () => {
    const { cookie } = await signUp()
    const res = await request(app).get('/api/stripe/status').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(Object.keys(res.body).sort()).toEqual(['configured', 'environment', 'hasWebhookSecret'])
    expect(typeof res.body.configured).toBe('boolean')
    expect(JSON.stringify(res.body)).not.toMatch(/sk_|whsec_|pk_/)
  })
})

describe('uploads (F-S, FS-2)', () => {
  it('accepts a real image as a profile photo and rejects a file that only claims to be one', async () => {
    const { cookie } = await signUp()
    const ok = await request(app).post('/api/auth/profile/photo').set('Cookie', cookie).send({ photo: PNG })
    expect(ok.status).toBe(200)
    const html = `data:image/png;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`
    const fake = await request(app).post('/api/auth/profile/photo').set('Cookie', cookie).send({ photo: html })
    expect(fake.status).toBe(400)
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`
    expect((await request(app).post('/api/auth/profile/photo').set('Cookie', cookie).send({ photo: svg })).status).toBe(400)
  })
})
