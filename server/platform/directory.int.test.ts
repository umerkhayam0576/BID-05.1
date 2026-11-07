import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration: the people directory (a phone directory), its export, and correcting a person's or company's details. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let audit: typeof import('./audit')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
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
const patch = (path: string, body: object, who: TestUser = admin) => request(app).patch(`/api/platform${path}`).set(bearer(who)).send(body)
const setPhone = (userId: string, phone: string | null) => db.insert(schema.userProfiles).values({ userId, phone }).onConflictDoUpdate({ target: schema.userProfiles.userId, set: { phone } })
const find = async (search: string, extra = '') => (await get(`/directory?limit=200&search=${encodeURIComponent(search)}${extra}`)).body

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
  const staff = await createTenant('Directory Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Zebra Directory Co', { boss: 'OWNER', worker: 'EMPLOYEE', client: 'CLIENT' })
  await setPhone(acme.users.boss.id, '+1 (555) 010-7788')
  await setPhone(acme.users.worker.id, '+92 300 1234567')
  await setPhone(acme.users.client.id, '+44 20 7946 0958')
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('the directory', () => {
  it('is for platform staff only', async () => {
    expect((await request(app).get('/api/platform/directory')).status).toBe(401)
    expect((await request(app).get('/api/platform/directory').set(bearer(acme.users.boss))).status).toBe(403)
    expect((await get('/directory', support)).status).toBe(200)
  })

  it('lists everyone with phone, email, companies and roles, and says what kind of person each is', async () => {
    const res = await find('Zebra Directory Co')
    const byId = new Map(res.rows.map((r: any) => [r.id, r]))
    expect(byId.get(acme.users.boss.id)).toMatchObject({ phone: '+1 (555) 010-7788', kind: 'staff', status: 'active', companies: [{ name: 'Zebra Directory Co', role: 'owner' }] })
    expect(byId.get(acme.users.worker.id)).toMatchObject({ kind: 'staff' })
    expect(byId.get(acme.users.client.id)).toMatchObject({ kind: 'client', phone: '+44 20 7946 0958', companies: [{ role: 'client' }] })
    expect(Object.keys(res.rows[0]).sort()).toEqual(['companies', 'createdAt', 'email', 'id', 'kind', 'lastSignIn', 'name', 'phone', 'platformRole', 'status', 'twoStepOn'])
    expect(JSON.stringify(res.rows)).not.toMatch(/password|hash|secret/i)
    const staffRow = (await find(await emailOf(admin))).rows[0]
    expect(staffRow).toMatchObject({ kind: 'platform', platformRole: 'platform_admin' })
  })

  it('finds people by name, email, company, or a phone number however it is typed', async () => {
    const email = await emailOf(acme.users.worker)
    expect((await find(email)).rows.map((r: any) => r.id)).toEqual([acme.users.worker.id])
    expect((await find('zebra directory')).rows.length).toBe(3)
    for (const typed of ['300 1234567', '3001234567', '+92-300-1234567', '(300) 123-4567']) expect((await find(typed)).rows.map((r: any) => r.id), typed).toContain(acme.users.worker.id)
    expect((await find('0000000000000')).rows).toHaveLength(0)
    // text is text: no pattern characters, no SQL
    expect((await find('%')).rows).toHaveLength(0)
    expect((await find("' or 1=1 --")).rows).toHaveLength(0)
  })

  it('filters by kind and counts each kind, and how many have a phone number', async () => {
    const before = (await get('/directory?limit=1')).body.counts
    const loner = await request(app).post('/api/auth/register').send({ displayName: 'Nobody Yet', email: `loner-${Date.now()}@example.test`, password: 'correct horse battery staple 7', phone: '3001234567', country: 'Pakistan' })
    expect(loner.status).toBe(201)
    const after = (await get('/directory?limit=1')).body.counts
    expect(after.people - before.people).toBe(1)
    expect(after.none - before.none).toBe(1)
    expect(after.withPhone - before.withPhone).toBe(1)
    expect(after.staff + after.client + after.platform + after.none).toBe(after.people)

    expect((await find('Zebra Directory Co', '&kind=client')).rows.map((r: any) => r.id)).toEqual([acme.users.client.id])
    expect((await find('Zebra Directory Co', '&kind=staff')).rows).toHaveLength(2)
    expect((await get('/directory?limit=200&kind=none')).body.rows.every((r: any) => r.companies.length === 0 && r.platformRole === null)).toBe(true)
    expect((await get('/directory?limit=200&kind=platform')).body.rows.every((r: any) => r.platformRole)).toBe(true)
    expect((await get('/directory?kind=wizard')).status).toBe(400)
  })

  it('pages through the list in a steady order', async () => {
    const first = (await get('/directory?limit=3&offset=0')).body
    const second = (await get('/directory?limit=3&offset=3')).body
    expect(first.rows).toHaveLength(3)
    expect(first.total).toBeGreaterThan(3)
    const names = [...first.rows, ...second.rows].map((r: any) => r.id)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('exporting the directory', () => {
  it('is for administrators, is a safe spreadsheet, and is recorded', async () => {
    expect((await request(app).get('/api/platform/directory.csv').set(bearer(support))).status).toBe(403)
    expect((await request(app).get('/api/platform/directory.csv')).status).toBe(401)
    // a name that Excel would run as a formula, and one with a comma and a quote
    const sneaky = (await createTenant('Csv Probe Co', { boss: 'OWNER' })).users.boss
    await db.update(schema.users).set({ displayName: '=HYPERLINK("http://evil.example","click")' }).where(eq(schema.users.id, sneaky.id))
    const quoted = (await createTenant('Csv Quote Co', { boss: 'OWNER' })).users.boss
    await db.update(schema.users).set({ displayName: 'Smith, "Bob" Jr' }).where(eq(schema.users.id, quoted.id))

    const res = await request(app).get('/api/platform/directory.csv').set(bearer(admin))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/csv/)
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="people-directory\.csv"/)
    expect(res.headers['cache-control']).toBe('no-store')
    const text = res.text
    expect(text.charCodeAt(0)).toBe(0xFEFF)
    expect(text.split('\r\n')[0].replace('﻿', '')).toBe('Name,Phone,Email,Kind,Account,Companies and roles,Joined')
    expect(text).toContain("'=HYPERLINK(")
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m)
    expect(text).toContain('"Smith, ""Bob"" Jr"')
    expect(text).toContain('Zebra Directory Co (owner)')
    expect(text).toContain('+92 300 1234567')

    const event = (await audit.listPlatformEvents({ limit: 20 })).events.find((e: any) => e.action === 'platform.directory_exported')
    expect(event).toMatchObject({ actorUserId: admin.id })
    expect((event!.details as any).rows).toBeGreaterThan(3)
    expect(JSON.stringify(event!.details)).not.toMatch(/@example|\+92/)
  })

  it('exports only what is filtered', async () => {
    const res = await request(app).get('/api/platform/directory.csv?kind=client&search=Zebra').set(bearer(admin))
    const lines = res.text.replace('﻿', '').trim().split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('client')
  })
})

describe('correcting a person', () => {
  it('changes name and phone, shows in the directory, and records it without the whole number', async () => {
    const target = acme.users.worker
    const res = await patch(`/users/${target.id}`, { name: 'Wasim Corrected', phone: '+92 300 7654321' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Wasim Corrected', phone: '+92 300 7654321' })
    const row = (await find(await emailOf(target))).rows[0]
    expect(row).toMatchObject({ name: 'Wasim Corrected', phone: '+92 300 7654321' })
    const event = (await audit.listPlatformEvents({ limit: 30 })).events.find((e: any) => e.action === 'platform.user_updated' && e.targetId === target.id)!
    expect(event.actorUserId).toBe(admin.id)
    expect(event.details).toMatchObject({ name: { to: 'Wasim Corrected' }, phone: { from: '…4567', to: '…4321' } })
    expect(JSON.stringify(event.details)).not.toContain('7654321')

    const cleared = await patch(`/users/${target.id}`, { phone: '' })
    expect(cleared.body.phone).toBeNull()
    expect((await find(await emailOf(target))).rows[0].phone).toBeNull()
  })

  it('can add a phone for someone who has no profile yet', async () => {
    const t = await createTenant('Phoneless Co', { boss: 'OWNER' })
    expect((await patch(`/users/${t.users.boss.id}`, { phone: '+1 555 000 1111' })).status).toBe(200)
    expect((await find(await emailOf(t.users.boss))).rows[0].phone).toBe('+1 555 000 1111')
  })

  it('never changes an email, and refuses bad values, yourself, platform accounts, strangers and support', async () => {
    const target = acme.users.boss
    const emailRes = await patch(`/users/${target.id}`, { email: 'new@example.test' })
    expect(emailRes.status).toBe(400)
    expect(emailRes.body.error).toMatch(/email address cannot be changed/)
    expect(await emailOf(target)).not.toBe('new@example.test')
    for (const bad of [{ name: '' }, { name: 'x'.repeat(121) }, { phone: 'call me' }, { phone: '12' }, { phone: '1'.repeat(30) }, {}]) expect((await patch(`/users/${target.id}`, bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await patch(`/users/${admin.id}`, { name: 'Me' })).status).toBe(409)
    expect((await patch(`/users/${support.id}`, { name: 'Colleague' })).status).toBe(409)
    expect((await patch('/users/not-a-uuid', { name: 'X' })).status).toBe(404)
    expect((await patch('/users/00000000-0000-4000-8000-0000000000fa', { name: 'X' })).status).toBe(404)
    expect((await patch(`/users/${target.id}`, { name: 'Support Tried' }, support)).status).toBe(403)
    expect((await patch(`/users/${target.id}`, { name: 'Owner Tried' }, acme.users.boss)).status).toBe(403)
  })
})

describe('correcting a company', () => {
  it('changes its name and country only, in both trails, and leaves its currency and address alone', async () => {
    const t = await createTenant('Misspelt Co', { boss: 'OWNER' })
    const [before] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, t.id))
    const res = await patch(`/companies/${t.id}`, { name: 'Spelled Right Co', country: 'Canada' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Spelled Right Co', country: 'Canada' })
    const [after] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, t.id))
    expect(after).toMatchObject({ name: 'Spelled Right Co', country: 'Canada', currency: before.currency, slug: before.slug, status: before.status })
    expect((await get(`/companies/${t.id}`)).body.name).toBe('Spelled Right Co')

    const platformEvent = (await audit.listPlatformEvents({ limit: 30 })).events.find((e: any) => e.action === 'platform.company_updated' && e.targetId === t.id)!
    expect(platformEvent.details).toMatchObject({ name: { from: 'Misspelt Co', to: 'Spelled Right Co' } })
    const companyEvent = (await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, t.id))).find((e: any) => e.action === 'platform.company_updated')
    expect(companyEvent).toMatchObject({ source: 'admin' })
  })

  it('refuses bad values, strangers and support, and cannot touch anything else', async () => {
    const t = await createTenant('Guarded Co', { boss: 'OWNER' })
    for (const bad of [{ name: '' }, { name: 'x'.repeat(161) }, { country: 'y'.repeat(81) }, {}]) expect((await patch(`/companies/${t.id}`, bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await patch(`/companies/${t.id}`, { name: 'Support Tried' }, support)).status).toBe(403)
    expect((await patch(`/companies/${t.id}`, { name: 'Owner Tried' }, t.users.boss)).status).toBe(403)
    expect((await patch('/companies/not-a-uuid', { name: 'X' })).status).toBe(404)
    expect((await patch('/companies/00000000-0000-4000-8000-0000000000fb', { name: 'X' })).status).toBe(404)
    const before = (await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, t.id)))[0]
    await patch(`/companies/${t.id}`, { name: 'Renamed Only', status: 'suspended', currency: 'EUR', slug: 'hacked' })
    const after = (await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, t.id)))[0]
    expect(after).toMatchObject({ name: 'Renamed Only', status: before.status, currency: before.currency, slug: before.slug })
  })

  it('every correction stays in the verifiable platform trail', async () => {
    expect((await audit.verifyPlatformChain()).ok).toBe(true)
  })
})
