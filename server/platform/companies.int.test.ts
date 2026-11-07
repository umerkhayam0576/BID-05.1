import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration, step 2: companies start pending, the platform approves or rejects them, and a pending company cannot reach outside itself. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let audit: typeof import('./audit')
let queue: typeof import('../jobs/queue')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let nobody: TestUser
const keep: Record<string, string | undefined> = {}

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string

async function turnOnMfa(user: TestUser) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect(setup.status).toBe(200)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}

const setMode = (mode: string) => request(app).put('/api/platform/settings/registration-mode').set(bearer(admin)).send({ mode })
const register = async (owner: TestUser, name: string) => {
  const res = await request(app).post('/api/entities').set(bearer(owner)).send({ name, country: 'United States', legalStructure: 'llc', industryType: 'services', ownershipPercent: 100, profitSharePercent: 100 })
  expect(res.status).toBe(201)
  return res.body.entity as { id: string; name: string; status: string }
}
const statusOf = async (id: string) => (await db.select({ s: schema.workspaces.status }).from(schema.workspaces).where(eq(schema.workspaces.id, id)))[0].s as string
const noticesFor = async (workspaceId: string, userId: string) => db.select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, workspaceId), eq(schema.notifications.recipientUserId, userId)))

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  audit = await import('./audit')
  queue = await import('../jobs/queue')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()

  const staff = await createTenant('Platform Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE', nobody: 'EMPLOYEE' })
  ;({ admin, support, nobody } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin)
  await turnOnMfa(support)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.platformSettings)
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('registration mode', () => {
  it('is approval by default, and only an administrator can change it, with a record', async () => {
    await db.delete(schema.platformSettings)
    expect((await request(app).get('/api/platform/settings').set(bearer(support))).body.registrationMode).toBe('approval')
    expect((await request(app).put('/api/platform/settings/registration-mode').set(bearer(support)).send({ mode: 'open' })).status).toBe(403)
    expect((await request(app).put('/api/platform/settings/registration-mode').set(bearer(nobody)).send({ mode: 'open' })).status).toBe(403)
    expect((await setMode('anything')).status).toBe(400)
    const changed = await setMode('open')
    expect(changed.body).toEqual({ mode: 'open', previous: 'approval' })
    expect((await request(app).get('/api/platform/settings').set(bearer(admin))).body.registrationMode).toBe('open')
    const event = (await audit.listPlatformEvents({ limit: 20 })).events.find((e: any) => e.action === 'platform.registration_mode_changed')
    expect(event).toMatchObject({ actorUserId: admin.id, targetId: 'registration_mode' })
    expect(event!.details).toMatchObject({ from: 'approval', to: 'open' })
    await setMode('approval')
  })

  it('open mode lets a new company go live at once', async () => {
    await setMode('open')
    const owner = (await createTenant('Open Mode Founder Co', { boss: 'OWNER' })).users.boss
    const company = await register(owner, 'Open Mode Co')
    expect(company.status).toBe('active')
    await setMode('approval')
  })
})

describe('a company that is waiting for approval', () => {
  let owner: TestUser
  let company: { id: string; name: string; status: string }

  beforeAll(async () => {
    await setMode('approval')
    owner = (await createTenant('Pending Founder Co', { boss: 'OWNER' })).users.boss
    company = await register(owner, 'Pending Co')
  })

  it('starts pending, and the owner can see that in the list of their companies', async () => {
    expect(company.status).toBe('pending')
    const mine = await request(app).get('/api/entities').set(bearer(owner))
    expect(mine.body.entities.find((e: any) => e.id === company.id)?.status ?? mine.body.entities.find((e: any) => e.entity?.id === company.id)?.entity.status).toBe('pending')
  })

  it('can set itself up but cannot invite clients, send email or connect a bank', async () => {
    const client = await request(app).post('/api/projects/clients').set(bearer(owner)).send({ workspaceId: company.id, name: 'Waiting Client', email: 'waiting@client.example' })
    expect(client.status).toBe(201)

    const invite = await request(app).post(`/api/clients/${client.body.client?.id ?? client.body.id}/invite`).set(bearer(owner)).send({ workspaceId: company.id, email: 'waiting@client.example' })
    expect(invite.status).toBe(403)
    expect(invite.body.code).toBe('company_pending_approval')
    expect(invite.body.error).toMatch(/waiting for approval/)

    const bank = await request(app).post('/api/bank-links/link-token').set(bearer(owner)).send({ workspaceId: company.id })
    expect(bank.status).toBe(403)
    expect(bank.body.code).toBe('company_pending_approval')

    const mail = await request(app).post(`/api/connected-apps/${'00000000-0000-4000-8000-000000000001'}/send-email`).set(bearer(owner)).send({ workspaceId: company.id, to: ['a@b.example'], subject: 's', text: 't' })
    expect(mail.status).toBe(403)
    expect(mail.body.code).toBe('company_pending_approval')
  })

  it('has its outgoing emails and texts held, not lost, and released when it is approved', async () => {
    await queue.enqueue({ workspaceId: company.id, kind: 'plain_email', dedupeKey: `pending-held-${company.id}`, payload: { to: 'someone@example.test', subject: 'Hello', text: 'Hi' } })
    await queue.enqueue({ workspaceId: company.id, kind: 'sms', dedupeKey: `pending-held-sms-${company.id}`, payload: { to: '+10000000000', text: 'Hi' } })
    await queue.drain()
    const held = await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, company.id))
    expect(held).toHaveLength(2)
    expect(held.every((j: any) => j.status === 'blocked' && /waiting for approval/.test(j.lastError))).toBe(true)

    const approve = await request(app).post(`/api/platform/companies/${company.id}/approve`).set(bearer(admin)).send({ note: 'Looks genuine' })
    expect(approve.status).toBe(200)
    expect(approve.body).toMatchObject({ status: 'active', releasedJobs: 2 })
    const after = await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, company.id))
    expect(after.every((j: any) => j.status === 'queued')).toBe(true)
  })

  it('can do all of it once approved', async () => {
    const client = await request(app).post('/api/projects/clients').set(bearer(owner)).send({ workspaceId: company.id, name: 'Welcome Client', email: 'welcome@client.example' })
    const invite = await request(app).post(`/api/clients/${client.body.client?.id ?? client.body.id}/invite`).set(bearer(owner)).send({ workspaceId: company.id, email: 'welcome@client.example' })
    expect({ status: invite.status, body: invite.body, client: client.body }).toMatchObject({ status: 201 })
  })

  it('the owner is told the decision in the app, and both trails record it', async () => {
    const notices = await noticesFor(company.id, owner.id)
    expect(notices.some((n: any) => n.title === 'Your company is approved')).toBe(true)
    // ...and by email, queued as a platform email (no company attached) so it is never held back by the company's own status.
    const [ownerRow] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, owner.id))
    const mails = (await db.select().from(schema.jobs).where(eq(schema.jobs.kind, 'plain_email'))).filter((j: any) => j.dedupeKey.startsWith(`company-decision:${company.id}:approved:`))
    expect(mails).toHaveLength(1)
    expect(mails[0].workspaceId).toBeNull()
    expect(mails[0].payload).toMatchObject({ to: ownerRow.email, subject: 'Your company is approved' })
    const [row] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, company.id))
    expect(row).toMatchObject({ status: 'active', statusReason: 'Looks genuine', statusChangedByUserId: admin.id })
    const platformEvent = (await audit.listPlatformEvents({ limit: 50 })).events.find((e: any) => e.action === 'platform.company_approved' && e.targetId === company.id)
    expect(platformEvent).toMatchObject({ actorUserId: admin.id, actorRole: 'platform_admin', reason: 'Looks genuine' })
    const companyEvent = (await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, company.id))).find((e: any) => e.action === 'platform.company_approved')
    expect(companyEvent).toMatchObject({ source: 'admin', actorRole: 'PLATFORM' })
  })
})

describe('the approval queue', () => {
  it('lists waiting companies with their owner, and support may look but not decide', async () => {
    const founder = (await createTenant('Queue Founder Co', { boss: 'OWNER' })).users.boss
    const company = await register(founder, 'Queue Co')
    const queueList = await request(app).get('/api/platform/companies?status=pending').set(bearer(support))
    expect(queueList.status).toBe(200)
    const row = queueList.body.companies.find((c: any) => c.id === company.id)
    expect(row).toMatchObject({ name: 'Queue Co', status: 'pending', members: 1, owner: { userId: founder.id } })
    expect(queueList.body.counts.pending).toBeGreaterThanOrEqual(1)
    expect(queueList.body.companies.every((c: any) => c.status === 'pending')).toBe(true)
    // Nothing from inside the company is exposed.
    expect(Object.keys(row).sort()).toEqual(['country', 'createdAt', 'currency', 'id', 'lastActiveAt', 'members', 'name', 'owner', 'quiet', 'status', 'statusChangedAt', 'statusReason', 'subscription'])

    expect((await request(app).post(`/api/platform/companies/${company.id}/approve`).set(bearer(support))).status).toBe(403)
    expect((await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(support)).send({ reason: 'x' })).status).toBe(403)
    expect((await request(app).get('/api/platform/companies').set(bearer(founder))).status).toBe(403)
    expect((await request(app).get('/api/platform/companies?status=bogus').set(bearer(admin))).status).toBe(400)
    expect(await statusOf(company.id)).toBe('pending')
  })

  it('a rejection needs a reason, tells the owner, keeps the company held, and cannot be rejected twice', async () => {
    const founder = (await createTenant('Reject Founder Co', { boss: 'OWNER' })).users.boss
    const company = await register(founder, 'Reject Co')
    expect((await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(admin)).send({})).status).toBe(400)
    expect(await statusOf(company.id)).toBe('pending')

    const rejected = await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(admin)).send({ reason: 'We could not verify the business' })
    expect(rejected.status).toBe(200)
    expect(await statusOf(company.id)).toBe('rejected')
    expect((await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(admin)).send({ reason: 'again' })).status).toBe(409)
    expect((await noticesFor(company.id, founder.id)).some((n: any) => /not approved/.test(n.title) && /could not verify/.test(n.body))).toBe(true)
    // The email about a rejection must be able to leave even though the company itself is held: it is not held by the company's status.
    const [mail] = (await db.select().from(schema.jobs).where(eq(schema.jobs.kind, 'plain_email'))).filter((j: any) => j.dedupeKey.startsWith(`company-decision:${company.id}:rejected:`))
    expect(mail.payload).toMatchObject({ subject: 'Your company registration was not approved' })
    expect(String((mail.payload as { text: string }).text)).toContain('We could not verify the business')
    await queue.drain()
    const [after] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, mail.id))
    expect(after.lastError ?? '').not.toMatch(/waiting for approval|suspended|rejected/)

    const client = await request(app).post('/api/projects/clients').set(bearer(founder)).send({ workspaceId: company.id, name: 'Nope', email: 'nope@client.example' })
    const invite = await request(app).post(`/api/clients/${client.body.client?.id ?? client.body.id}/invite`).set(bearer(founder)).send({ workspaceId: company.id, email: 'nope@client.example' })
    expect(invite.status).toBe(403)
    expect(invite.body.code).toBe('company_rejected')

    const event = (await audit.listPlatformEvents({ limit: 50 })).events.find((e: any) => e.action === 'platform.company_rejected' && e.targetId === company.id)
    expect(event).toMatchObject({ reason: 'We could not verify the business' })
  })

  it('an approved company cannot be approved again, an unknown one is not found, and two simultaneous approvals have one winner', async () => {
    const founder = (await createTenant('Race Founder Co', { boss: 'OWNER' })).users.boss
    const company = await register(founder, 'Race Co')
    const results = await Promise.all([
      request(app).post(`/api/platform/companies/${company.id}/approve`).set(bearer(admin)),
      request(app).post(`/api/platform/companies/${company.id}/approve`).set(bearer(admin)),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await request(app).post('/api/platform/companies/not-a-uuid/approve').set(bearer(admin))).status).toBe(404)
    expect((await request(app).post('/api/platform/companies/00000000-0000-4000-8000-0000000000aa/approve').set(bearer(admin))).status).toBe(404)
  })

  it('a rejected company can be reconsidered and approved later, but an approved one cannot then be rejected', async () => {
    const founder = (await createTenant('Second Chance Founder Co', { boss: 'OWNER' })).users.boss
    const company = await register(founder, 'Second Chance Co')
    await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(admin)).send({ reason: 'Missing details' })
    expect((await request(app).post(`/api/platform/companies/${company.id}/approve`).set(bearer(admin)).send({ note: 'Sent the details' })).status).toBe(200)
    expect(await statusOf(company.id)).toBe('active')
    expect((await request(app).post(`/api/platform/companies/${company.id}/reject`).set(bearer(admin)).send({ reason: 'changed my mind' })).status).toBe(409)
  })

  it('every decision stays verifiable in the platform trail', async () => {
    expect((await audit.verifyPlatformChain()).ok).toBe(true)
  })
})

describe('companies that existed before approval was introduced', () => {
  it('stay live: the default is active and nothing changes for them', async () => {
    const tenant = await createTenant('Old Co', { boss: 'OWNER' })
    expect(await statusOf(tenant.id)).toBe('active')
    const client = await request(app).post('/api/projects/clients').set(bearer(tenant.users.boss)).send({ workspaceId: tenant.id, name: 'Old Client', email: 'old@client.example' })
    const invite = await request(app).post(`/api/clients/${client.body.client?.id ?? client.body.id}/invite`).set(bearer(tenant.users.boss)).send({ workspaceId: tenant.id, email: 'old@client.example' })
    expect(invite.status).toBe(201)
  })

  it('the database refuses a made-up status', async () => {
    const tenant = await createTenant('Odd Status Co', { boss: 'OWNER' })
    let message = 'NOT REFUSED'
    try { await db.update(schema.workspaces).set({ status: 'banished' }).where(eq(schema.workspaces.id, tenant.id)) } catch (error: any) { message = String(error?.cause?.message ?? error?.message) }
    expect(message).toMatch(/status_check/)
  })
})
