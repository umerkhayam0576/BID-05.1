import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq, isNotNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration, step 1: a platform role that is not a company role, two-step sign-in required, and the operators' own audit trail. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let audit: typeof import('./audit')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
const keep: Record<string, string | undefined> = {}

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
const roleOf = async (user: TestUser) => (await db.select({ r: schema.users.platformRole }).from(schema.users).where(eq(schema.users.id, user.id)))[0].r as string | null

/** Turns two-step sign-in on through the real endpoints. */
async function turnOnMfa(user: TestUser) {
  // Two-step setup is a browser-session feature, so give this person a real session first (what signing in would create).
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect(setup.status).toBe(200)
  const enable = await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })
  expect(enable.status).toBe(200)
}

/** The database's own message: Drizzle wraps it as the cause of its 'Failed query' error. */
const refusal = async (work: PromiseLike<unknown>) => { try { await work } catch (error: any) { return String(error?.cause?.message ?? error?.message ?? error) } return 'NOT REFUSED' }

const events = async () => (await audit.listPlatformEvents({ limit: 200 })).events as Array<typeof schema.platformAuditLogs.$inferSelect>

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  audit = await import('./audit')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('who may open the platform console', () => {
  it('turns away signed-out visitors, and company owners and admins however senior they are', async () => {
    const tenant = await createTenant('Platform Probe Co', { boss: 'OWNER', admin: 'ADMIN' })
    expect((await request(app).get('/api/platform/me')).status).toBe(401)
    for (const user of [tenant.users.boss, tenant.users.admin]) {
      const res = await request(app).get('/api/platform/me').set(bearer(user))
      expect(res.status).toBe(403)
      expect(JSON.stringify(res.body)).not.toMatch(/company|workspace/i)
    }
    expect((await request(app).get('/api/platform/audit-logs').set(bearer(tenant.users.boss))).status).toBe(403)
  })

  it('records a refused attempt by a signed-in person in the platform trail', async () => {
    const tenant = await createTenant('Platform Probe Co 2', { boss: 'OWNER' })
    await request(app).get('/api/platform/me').set(bearer(tenant.users.boss))
    const denied = (await events()).find((e) => e.action === 'platform.access_denied' && e.actorUserId === tenant.users.boss.id)
    expect(denied).toBeTruthy()
    expect(denied!.details).toMatchObject({ path: '/api/platform/me', reason: 'no_platform_role' })
  })

  it('a platform role is useless until two-step sign-in is set up, whatever the enforcement setting says', async () => {
    const tenant = await createTenant('Platform Mfa Co', { boss: 'OWNER' })
    const person = tenant.users.boss
    await grant.grantPlatformRole(await emailOf(person), 'platform_admin')
    const blocked = await request(app).get('/api/platform/me').set(bearer(person))
    expect(blocked.status).toBe(403)
    expect(blocked.body.code).toBe('platform_mfa_required')
    await turnOnMfa(person)
    const ok = await request(app).get('/api/platform/me').set(bearer(person))
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ role: 'platform_admin', userId: person.id })
  })

  it('a suspended account loses the platform role at once', async () => {
    const tenant = await createTenant('Platform Suspend Co', { boss: 'OWNER' })
    const person = tenant.users.boss
    await grant.grantPlatformRole(await emailOf(person), 'platform_admin')
    await turnOnMfa(person)
    expect((await request(app).get('/api/platform/me').set(bearer(person))).status).toBe(200)
    await db.update(schema.users).set({ status: 'suspended' }).where(eq(schema.users.id, person.id))
    expect((await request(app).get('/api/platform/me').set(bearer(person))).status).toBe(403)
  })
})

describe('the two platform roles', () => {
  it('support can identify itself but cannot read the operators\' trail; administrators can', async () => {
    const tenant = await createTenant('Platform Roles Co', { boss: 'OWNER', support: 'EMPLOYEE', admin: 'EMPLOYEE' })
    const { support, admin } = tenant.users
    await grant.grantPlatformRole(await emailOf(support), 'platform_support')
    await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
    await turnOnMfa(support)
    await turnOnMfa(admin)
    expect((await request(app).get('/api/platform/me').set(bearer(support))).body.role).toBe('platform_support')
    expect((await request(app).get('/api/platform/audit-logs').set(bearer(support))).status).toBe(403)
    const list = await request(app).get('/api/platform/audit-logs?limit=5').set(bearer(admin))
    expect(list.status).toBe(200)
    expect(list.body.events.length).toBeGreaterThan(0)
    expect(list.body.events.length).toBeLessThanOrEqual(5)
    // The refusal of support is itself on record, naming its role.
    expect((await events()).some((e) => e.action === 'platform.access_denied' && e.actorUserId === support.id && e.actorRole === 'platform_support')).toBe(true)
  })

  it('support access that already existed also opens to platform staff with two-step sign-in, and to nobody else', async () => {
    const tenant = await createTenant('Platform Support Co', { staff: 'EMPLOYEE', staffNoMfa: 'EMPLOYEE', other: 'OWNER' })
    const { staff, staffNoMfa, other } = tenant.users
    await grant.grantPlatformRole(await emailOf(staff), 'platform_support')
    await grant.grantPlatformRole(await emailOf(staffNoMfa), 'platform_support')
    await turnOnMfa(staff)
    expect((await request(app).get('/api/support-access/security-events').set(bearer(staff))).status).toBe(200)
    expect((await request(app).get('/api/support-access/security-events').set(bearer(staffNoMfa))).status).toBe(403)
    expect((await request(app).get('/api/support-access/security-events').set(bearer(other))).status).toBe(403)
  })
})

describe('nobody can give themselves the role', () => {
  it('the role cannot be set by sign-up or by editing a profile, and the database refuses a made-up role', async () => {
    const email = `selfgrant-${Date.now()}@example.test`
    const reg = await request(app).post('/api/auth/register').send({ displayName: 'Sneaky', email, password: 'correct horse battery staple 7', phone: '3001234567', country: 'Pakistan', platformRole: 'platform_admin', platform_role: 'platform_admin' })
    expect(reg.status).toBe(201)
    const cookie = String((reg.headers['set-cookie'] as unknown as string[])[0]).split(';')[0]
    await request(app).patch('/api/auth/profile').set('Cookie', cookie).send({ platformRole: 'platform_admin', displayName: 'Sneaky 2' })
    const [row] = await db.select({ role: schema.users.platformRole }).from(schema.users).where(eq(schema.users.email, email))
    expect(row.role).toBeNull()
    await expect(db.update(schema.users).set({ platformRole: 'god' }).where(eq(schema.users.email, email))).rejects.toThrow()
  })

  it('no route changes a platform role: only the server command does', async () => {
    const { listRoutes } = await import('../security/routeList')
    const routes = (listRoutes(app) as Array<{ method: string; path: string }>).filter((r) => r.path.startsWith('/api/platform'))
    const names = routes.map((r) => `${r.method} ${r.path}`).sort()
    // Nothing grants, promotes or edits a person's platform role; the only actions on people are help with an account, and they refuse platform accounts.
    expect(names.filter((n) => /grant|promote|platform-role|platform_role|\/role/i.test(n))).toEqual([])
    expect(names).toEqual([
      'GET /api/platform/announcements',
      'GET /api/platform/audit-logs',
      'GET /api/platform/audit-logs/verify',
      'GET /api/platform/backups',
      'GET /api/platform/billing',
      'GET /api/platform/companies',
      'GET /api/platform/companies/:id',
      'GET /api/platform/deletions',
      'GET /api/platform/directory',
      'GET /api/platform/directory.csv',
      'GET /api/platform/feed',
      'GET /api/platform/feed/unread',
      'GET /api/platform/me',
      'GET /api/platform/plans',
      'GET /api/platform/problems',
      'GET /api/platform/settings',
      'GET /api/platform/stats',
      'GET /api/platform/support',
      'GET /api/platform/support/:id',
      'GET /api/platform/support/counts',
      'GET /api/platform/usage',
      'GET /api/platform/users',
      'PATCH /api/platform/companies/:id',
      'PATCH /api/platform/plans/:id',
      'PATCH /api/platform/users/:id',
      'POST /api/platform/announcements',
      'POST /api/platform/announcements/preview',
      'POST /api/platform/backups/run',
      'POST /api/platform/companies/:id/approve',
      'POST /api/platform/companies/:id/invoices',
      'POST /api/platform/companies/:id/reactivate',
      'POST /api/platform/companies/:id/reject',
      'POST /api/platform/companies/:id/suspend',
      'POST /api/platform/deletions/:id/hold',
      'POST /api/platform/deletions/:id/release',
      'POST /api/platform/feed/seen',
      'POST /api/platform/invoices/:id/paid',
      'POST /api/platform/invoices/:id/send',
      'POST /api/platform/invoices/:id/void',
      'POST /api/platform/plans',
      'POST /api/platform/problems/retry',
      'POST /api/platform/support/:id/close',
      'POST /api/platform/support/:id/reopen',
      'POST /api/platform/support/:id/reply',
      'POST /api/platform/users/:id/reactivate',
      'POST /api/platform/users/:id/reset-two-step',
      'POST /api/platform/users/:id/send-password-reset',
      'POST /api/platform/users/:id/sign-out',
      'POST /api/platform/users/:id/suspend',
      'PUT /api/platform/companies/:id/subscription',
      'PUT /api/platform/settings/auto-billing',
      'PUT /api/platform/settings/daily-summary',
      'PUT /api/platform/settings/enforce-limits',
      'PUT /api/platform/settings/payment-instructions',
      'PUT /api/platform/settings/registration-mode',
    ].sort())
  })
})

describe('granting and revoking with the server command', () => {
  it('records who got what, from where, and the access ends at once on revoke', async () => {
    const tenant = await createTenant('Platform Grant Co', { boss: 'OWNER', a: 'EMPLOYEE', b: 'EMPLOYEE' })
    const { a, b } = tenant.users
    const result = await grant.grantPlatformRole(` ${(await emailOf(a)).toUpperCase()} `, 'platform_admin', 'Founding operator')
    expect(result).toMatchObject({ changed: true, mfaEnabled: false })
    expect((await grant.grantPlatformRole(await emailOf(a), 'platform_admin')).changed).toBe(false)
    await grant.grantPlatformRole(await emailOf(b), 'platform_admin')
    await turnOnMfa(b)
    expect((await request(app).get('/api/platform/me').set(bearer(b))).status).toBe(200)

    await grant.revokePlatformRole(await emailOf(b), 'Left the company')
    expect(await roleOf(b)).toBeNull()
    expect((await request(app).get('/api/platform/me').set(bearer(b))).status).toBe(403)

    const trail = await events()
    const granted = trail.find((e) => e.action === 'platform.role_granted' && e.targetId === a.id)!
    expect(granted).toMatchObject({ source: 'cli', actorUserId: null, reason: 'Founding operator' })
    expect(granted.details).toMatchObject({ role: 'platform_admin' })
    expect(trail.find((e) => e.action === 'platform.role_revoked' && e.targetId === b.id)).toMatchObject({ source: 'cli', reason: 'Left the company' })
  })

  it('refuses unknown people, made-up roles, inactive accounts and removing the last administrator', async () => {
    await expect(grant.grantPlatformRole('nobody-here@example.test', 'platform_admin')).rejects.toThrow(/No account/)
    const tenant = await createTenant('Platform Guard Co', { boss: 'OWNER', a: 'EMPLOYEE', gone: 'EMPLOYEE' })
    await expect(grant.grantPlatformRole(await emailOf(tenant.users.a), 'owner')).rejects.toThrow(/Role must be/)
    await db.update(schema.users).set({ status: 'suspended' }).where(eq(schema.users.id, tenant.users.gone.id))
    await expect(grant.grantPlatformRole(await emailOf(tenant.users.gone), 'platform_admin')).rejects.toThrow(/not active/)
    await expect(grant.revokePlatformRole(await emailOf(tenant.users.a))).rejects.toThrow(/no platform role/)

    // Leave exactly one administrator, then try to remove them.
    await db.update(schema.users).set({ platformRole: null }).where(eq(schema.users.platformRole, 'platform_admin'))
    await grant.grantPlatformRole(await emailOf(tenant.users.a), 'platform_admin')
    await expect(grant.revokePlatformRole(await emailOf(tenant.users.a))).rejects.toThrow(/last platform administrator/)
    expect(await roleOf(tenant.users.a)).toBe('platform_admin')
    const staff = await grant.listPlatformStaff()
    expect(staff.find((p: { id: string }) => p.id === tenant.users.a.id)).toMatchObject({ platformRole: 'platform_admin', mfaEnabled: false })
  })
})

describe('the operators\' own audit trail', () => {
  it('is a hash chain that verifies, and the database refuses to edit, delete or empty it', async () => {
    const report = await audit.verifyPlatformChain()
    expect(report).toMatchObject({ ok: true, firstBadSequence: null, problem: null })
    expect(report.checked).toBeGreaterThan(5)

    const [{ id }] = await db.select({ id: schema.platformAuditLogs.id }).from(schema.platformAuditLogs).limit(1)
    expect(await refusal(db.update(schema.platformAuditLogs).set({ action: 'tampered' }).where(eq(schema.platformAuditLogs.id, id)))).toMatch(/append-only/)
    expect(await refusal(db.delete(schema.platformAuditLogs).where(eq(schema.platformAuditLogs.id, id)))).toMatch(/append-only/)
    expect(await refusal(db.execute(sql`truncate app_platform_audit_logs`))).toMatch(/append-only/)
    expect((await audit.verifyPlatformChain()).ok).toBe(true)
  })

  it('detects a change made behind the application\'s back', async () => {
    const { Client } = await import('pg')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    const rows = (await client.query('select id, sequence, action from app_platform_audit_logs order by sequence limit 2')).rows
    try {
      await client.query('alter table app_platform_audit_logs disable trigger app_platform_audit_logs_no_change')
      await client.query(`update app_platform_audit_logs set action = 'forged' where id = $1`, [rows[1].id])
      const broken = await audit.verifyPlatformChain()
      expect(broken.ok).toBe(false)
      expect(broken.firstBadSequence).toBe(rows[1].sequence)
    } finally {
      // Always put the row back exactly as it was, so the shared chain is intact for every test that follows.
      await client.query('update app_platform_audit_logs set action = $2 where id = $1', [rows[1].id, rows[1].action]).catch(() => {})
      await client.query('alter table app_platform_audit_logs enable trigger app_platform_audit_logs_no_change').catch(() => {})
      await client.end()
    }
  })

  it('is served through the API to administrators with a verify result and paging', async () => {
    const tenant = await createTenant('Platform Trail Co', { boss: 'OWNER', admin: 'EMPLOYEE' })
    const admin = tenant.users.admin
    await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
    await turnOnMfa(admin)
    const verify = await request(app).get('/api/platform/audit-logs/verify').set(bearer(admin))
    expect(verify.body).toMatchObject({ ok: true })
    const first = await request(app).get('/api/platform/audit-logs?limit=3').set(bearer(admin))
    expect(first.body.more).toBe(true)
    const oldest = Math.min(...first.body.events.map((e: { sequence: number }) => e.sequence))
    const next = await request(app).get(`/api/platform/audit-logs?limit=3&before=${oldest}`).set(bearer(admin))
    expect(next.body.events.every((e: { sequence: number }) => e.sequence < oldest)).toBe(true)
  })
})

it('no user row in this run holds a role the console does not know', async () => {
  const rows = await db.select({ r: schema.users.platformRole }).from(schema.users).where(isNotNull(schema.users.platformRole))
  expect(rows.every((r: { r: string | null }) => r.r === 'platform_admin' || r.r === 'platform_support')).toBe(true)
})
