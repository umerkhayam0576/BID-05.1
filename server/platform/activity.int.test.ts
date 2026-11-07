import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { SMTPServer } from 'smtp-server'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration: being told what happens across companies, the numbers by plan, who is in a company, and password help. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let feed: typeof import('./feed')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let smtp: SMTPServer
const inbox: Array<{ to: string[]; raw: string }> = []
const keep: Record<string, string | undefined> = {}
const PASSWORD = 'correct horse battery staple 7'

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
const cookieFor = async (userId: string) => {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  return `${SESSION_COOKIE_NAME}=${token}`
}
async function turnOnMfa(userId: string) {
  const cookie = await cookieFor(userId)
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (path: string, who: TestUser = admin) => request(app).get(`/api/platform${path}`).set(bearer(who))
const post = (path: string, body: object = {}, who: TestUser = admin) => request(app).post(`/api/platform${path}`).set(bearer(who)).send(body)
/** Recording is fire-and-forget (it must never hold up what it describes), so give it a moment. */
const eventually = async <T>(read: () => Promise<T | undefined>, ms = 4000): Promise<T | undefined> => {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = await read(); if (v) return v; await new Promise((r) => setTimeout(r, 60)) }
  return undefined
}
const feedRows = () => db.select().from(schema.platformFeed)
/** The text of a captured email with its transfer encoding undone (long lines are split with '=' and '=' itself is written '=3D'). */
const decoded = (raw: string) => raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=')

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  for (const name of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'APP_URL']) keep[name] = process.env[name]
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  feed = await import('./feed')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
    },
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))

  const staff = await createTenant('Activity Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Activity Acme Co', { boss: 'OWNER', hr: 'HR', worker: 'EMPLOYEE', client: 'CLIENT' })
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(() => r()))
  for (const [name, value] of Object.entries(keep)) { if (name === 'key') continue; if (value === undefined) delete process.env[name]; else process.env[name] = value }
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('being told what happens across companies', () => {
  it('a new company registering reaches the feed with its owner, and every platform admin is emailed', async () => {
    const founder = (await createTenant('Feed Founder Co', { boss: 'OWNER' })).users.boss
    const [founderRow] = await db.select().from(schema.users).where(eq(schema.users.id, founder.id))
    const created = await request(app).post('/api/entities').set(bearer(founder)).send({ name: 'Fresh Feed Co', country: 'United States', legalStructure: 'llc', industryType: 'services', ownershipPercent: 100, profitSharePercent: 100 })
    expect(created.status).toBe(201)
    const row = await eventually(async () => (await feedRows()).find((r: any) => r.workspaceId === created.body.entity.id))
    expect(row).toMatchObject({ kind: 'company_registered', companyName: 'Fresh Feed Co' })
    expect(row!.title).toMatch(/Fresh Feed Co registered/)
    expect(row!.body).toContain(founderRow.email)
    const mails = (await db.select().from(schema.jobs).where(eq(schema.jobs.kind, 'plain_email'))).filter((j: any) => j.dedupeKey.startsWith(`platform-new-company:${created.body.entity.id}:`))
    expect(mails.length).toBeGreaterThanOrEqual(1)
    expect(mails.every((j: any) => j.workspaceId === null)).toBe(true)
    expect(mails.map((j: any) => j.payload.to)).toContain(await emailOf(admin))
    expect(mails[0].payload.subject).toBe('New company registered: Fresh Feed Co')
  })

  it('hiring someone, someone joining and someone leaving are all recorded, with the role and company', async () => {
    const hired = await request(app).post('/api/workspace/employees').set(bearer(acme.users.hr)).send({ workspaceId: acme.id, name: 'Nadia Hired', title: 'Detailer' })
    expect(hired.status).toBe(201)
    const added = await eventually(async () => (await feedRows()).find((r: any) => r.kind === 'employee_added' && r.workspaceId === acme.id))
    expect(added).toMatchObject({ companyName: 'Activity Acme Co' })
    expect(added!.title).toBe('Nadia Hired was added to the team at Activity Acme Co')
    expect(added!.body).toBe('Job title: Detailer')

    await feed.feedFromAudit({ workspaceId: acme.id, action: 'invitation.accepted', after: { role: 'finance', name: 'Omar Joined' } })
    await feed.feedFromAudit({ workspaceId: acme.id, action: 'invitation.accepted', after: { role: 'client', name: 'Cara Client' } })
    await feed.feedFromAudit({ workspaceId: acme.id, action: 'employee.offboarded', after: { lastWorkingDay: '2026-12-01' } })
    await feed.feedFromAudit({ workspaceId: acme.id, action: 'project.created', after: { name: 'ignored' } })
    const all = (await feedRows()).filter((r: any) => r.workspaceId === acme.id)
    expect(all.find((r: any) => r.kind === 'person_joined')?.title).toBe('Omar Joined joined Activity Acme Co as finance')
    expect(all.find((r: any) => r.kind === 'client_joined')?.title).toBe('Cara Client joined Activity Acme Co as client')
    expect(all.find((r: any) => r.kind === 'employee_left')).toMatchObject({ body: 'Last working day 2026-12-01' })
    expect(all.some((r: any) => /ignored/.test(r.title))).toBe(false)
  })

  it('never exposes pay or other HR details', async () => {
    await request(app).post('/api/workspace/employees').set(bearer(acme.users.hr)).send({ workspaceId: acme.id, name: 'Pay Probe', title: 'Estimator' })
    await eventually(async () => (await feedRows()).find((r: any) => /Pay Probe/.test(r.title)))
    const all = JSON.stringify((await get('/feed?limit=200')).body)
    expect(all).not.toMatch(/salary|withPay|compensation|amount/i)
  })

  it('is for platform staff only, and each person has their own unread count', async () => {
    expect((await request(app).get('/api/platform/feed').set(bearer(acme.users.boss))).status).toBe(403)
    expect((await request(app).get('/api/platform/feed')).status).toBe(401)
    expect((await request(app).post('/api/platform/feed/seen').set(bearer(acme.users.boss))).status).toBe(403)

    // Opening the feed for the first time does not show the whole history as new.
    const first = await get('/feed')
    expect(first.status).toBe(200)
    expect(first.body.events.length).toBeGreaterThan(0)
    expect(first.body.unread).toBe(0)
    expect(first.body.events.every((e: any) => e.unread === false)).toBe(true)
    await get('/feed', support) // support opens it too, from now on counted separately

    await feed.feedFromAudit({ workspaceId: acme.id, action: 'invitation.accepted', after: { role: 'hr', name: 'Newest Person' } })
    expect((await get('/feed/unread')).body.unread).toBe(1)
    expect((await get('/feed/unread', support)).body.unread).toBe(1)
    const list = await get('/feed')
    expect(list.body.events[0]).toMatchObject({ unread: true })
    expect(list.body.events[0].title).toMatch(/Newest Person/)

    await post('/feed/seen')
    expect((await get('/feed/unread')).body.unread).toBe(0)
    expect((await get('/feed/unread', support)).body.unread).toBe(1)
    expect((await get('/feed')).body.events[0].unread).toBe(false)
  })

  it('pages back through older activity', async () => {
    const page = await get('/feed?limit=2')
    expect(page.body.events).toHaveLength(2)
    expect(page.body.more).toBe(true)
    const older = await get(`/feed?limit=2&before=${encodeURIComponent(page.body.events[1].createdAt)}`)
    expect(older.body.events.every((e: any) => new Date(e.createdAt) < new Date(page.body.events[1].createdAt))).toBe(true)
  })

  it('a problem recording can never break what it describes', async () => {
    await expect(feed.recordFeed({ kind: 'person_joined', workspaceId: 'not-a-uuid', title: () => 'x' })).resolves.toBeUndefined()
  })
})

describe('the numbers by plan', () => {
  it('counts paying companies apart from free ones and shows each plan with its companies and monthly total', async () => {
    const before = (await get('/stats')).body.subscriptions
    const paid = (await post('/plans', { code: 'act-paid', name: 'Paid', priceAmount: 120, currency: 'NOK' })).body.plan
    const free = (await post('/plans', { code: 'act-free', name: 'Free', priceAmount: 0, currency: 'NOK' })).body.plan
    const a = await createTenant('Paying A Co', { boss: 'OWNER' })
    const b = await createTenant('Paying B Co', { boss: 'OWNER' })
    const c = await createTenant('Free C Co', { boss: 'OWNER' })
    const d = await createTenant('Trial D Co', { boss: 'OWNER' })
    for (const co of [a, b]) expect((await request(app).put(`/api/platform/companies/${co.id}/subscription`).set(bearer(admin)).send({ planId: paid.id })).status).toBe(200)
    await request(app).put(`/api/platform/companies/${c.id}/subscription`).set(bearer(admin)).send({ planId: free.id })
    await request(app).put(`/api/platform/companies/${d.id}/subscription`).set(bearer(admin)).send({ planId: paid.id, status: 'trialing', trialEndsOn: '2027-01-01' })

    const after = (await get('/stats')).body.subscriptions
    expect(after.payingCompanies - before.payingCompanies).toBe(2)
    const paidRow = after.byPlan.find((p: any) => p.code === 'act-paid')
    expect(paidRow).toMatchObject({ name: 'Paid', active: 2, trialing: 1, pastDue: 0, cancelled: 0, currency: 'NOK' })
    expect(paidRow.monthly).toEqual([{ currency: 'NOK', amount: '240.00' }])
    expect(after.byPlan.find((p: any) => p.code === 'act-free')).toMatchObject({ active: 1, monthly: [{ currency: 'NOK', amount: '0.00' }] })
  })
})

describe('who is in a company', () => {
  it('lists the people with their roles and when they joined, without pay or HR details', async () => {
    const res = await get(`/companies/${acme.id}`, support)
    expect(res.status).toBe(200)
    const names = res.body.members.map((m: any) => m.role).sort()
    expect(names).toEqual(['client', 'employee', 'hr', 'owner'])
    const owner = res.body.members.find((m: any) => m.role === 'owner')
    expect(owner).toMatchObject({ userId: acme.users.boss.id, accountStatus: 'active' })
    expect(Object.keys(owner).sort()).toEqual(['accountStatus', 'email', 'name', 'role', 'since', 'userId'])
    expect(JSON.stringify(res.body)).not.toMatch(/salary|compensation|payroll/i)
  })
})

describe('password help', () => {
  let person: { id: string; email: string }

  beforeAll(async () => {
    const email = `pw-${Date.now()}@example.test`
    const reg = await request(app).post('/api/auth/register').send({ displayName: 'Forgetful', email, password: PASSWORD, phone: '3001234567', country: 'Pakistan' })
    expect(reg.status).toBe(201)
    person = { id: reg.body.user.id, email }
  })

  it('says plainly when mail is not set up, and changes nothing', async () => {
    delete process.env.SMTP_HOST; delete process.env.SMTP_FROM
    const res = await post(`/users/${person.id}/send-password-reset`)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/Email is not set up/)
    expect((await db.select().from(schema.passwordResetTokens).where(eq(schema.passwordResetTokens.userId, person.id))).length).toBe(0)
  })

  it('emails the link to the person only: the console never sees it, and it works once', async () => {
    process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String((smtp.server.address() as { port: number }).port)
    process.env.SMTP_FROM = 'noreply@platform.test'; process.env.SMTP_ALLOW_INSECURE = 'true'; process.env.APP_URL = 'https://app.example.test'
    inbox.length = 0
    expect((await post(`/users/${person.id}/send-password-reset`, {}, support)).status).toBe(403)
    const res = await post(`/users/${person.id}/send-password-reset`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ id: person.id, sentTo: person.email })
    expect(JSON.stringify(res.body)).not.toMatch(/token|reset-password/i)

    expect(inbox).toHaveLength(1)
    expect(inbox[0].to).toEqual([person.email])
    const link = /https:\/\/app\.example\.test\/reset-password\?token=([A-Za-z0-9%_\-.~]+)/.exec(decoded(inbox[0].raw))
    expect(link).toBeTruthy()
    const token = decodeURIComponent(link![1])

    const changed = await request(app).post('/api/auth/reset-password').send({ token, newPassword: 'a brand new strong passphrase 9' })
    expect(changed.status).toBe(200)
    expect((await request(app).post('/api/auth/login').send({ email: person.email, password: 'a brand new strong passphrase 9' })).status).toBe(200)
    expect((await request(app).post('/api/auth/reset-password').send({ token, newPassword: 'another strong passphrase 10 x' })).status).not.toBe(200)

    const event = (await (await import('./audit')).listPlatformEvents({ limit: 100 })).events.find((e: any) => e.action === 'platform.user_password_reset_requested' && e.targetId === person.id)
    expect(event).toMatchObject({ actorUserId: admin.id })
    expect(JSON.stringify(event!.details)).not.toContain(token)
  })

  it('a newer link cancels the older one, and platform accounts, yourself and suspended people are refused', async () => {
    inbox.length = 0
    await post(`/users/${person.id}/send-password-reset`)
    await post(`/users/${person.id}/send-password-reset`)
    const tokens = inbox.map((m) => decodeURIComponent(/token=([A-Za-z0-9%_\-.~]+)/.exec(decoded(m.raw))![1]))
    expect(tokens).toHaveLength(2)
    expect((await request(app).post('/api/auth/reset-password').send({ token: tokens[0], newPassword: 'yet another strong passphrase 11' })).status).not.toBe(200)
    expect((await request(app).post('/api/auth/reset-password').send({ token: tokens[1], newPassword: 'yet another strong passphrase 11' })).status).toBe(200)

    expect((await post(`/users/${admin.id}/send-password-reset`)).status).toBe(409)
    expect((await post(`/users/${support.id}/send-password-reset`)).status).toBe(409)
    expect((await post('/users/not-a-uuid/send-password-reset')).status).toBe(404)
    await db.update(schema.users).set({ status: 'suspended' }).where(eq(schema.users.id, person.id))
    const suspended = await post(`/users/${person.id}/send-password-reset`)
    expect(suspended.status).toBe(409)
    expect(suspended.body.error).toMatch(/suspended/)
    await db.update(schema.users).set({ status: 'active' }).where(eq(schema.users.id, person.id))
  })

  it('nothing in the console can show a password: there is no such route', async () => {
    const { listRoutes } = await import('../security/routeList')
    const names = (listRoutes(app) as Array<{ method: string; path: string }>).filter((r) => r.path.startsWith('/api/platform')).map((r) => `${r.method} ${r.path}`)
    expect(names.filter((n) => /password/i.test(n))).toEqual(['POST /api/platform/users/:id/send-password-reset'])
    const people = (await get('/users?limit=5')).body.users
    expect(JSON.stringify(people)).not.toMatch(/passwordHash|password_hash|\$argon|\$2[aby]\$/)
  })
})
