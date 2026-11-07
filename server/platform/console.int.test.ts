import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Platform administration, step 3: the numbers, one company in detail, the people, plans and what each company pays. */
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
let beta: TestTenant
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
const asAdmin = () => bearer(admin)
const asSupport = () => bearer(support)
const invoice = (workspaceId: string, n: number, total: string, paid: string, currency: string, status: string, by: string) =>
  db.insert(schema.financeInvoices).values({ workspaceId, invoiceNumber: `PL-${workspaceId.slice(0, 4)}-${n}`, issueDate: '2026-11-01', totalAmount: total, paidAmount: paid, currency, status, createdByUserId: by })
const newPlan = (body: Record<string, unknown>) => request(app).post('/api/platform/plans').set(asAdmin()).send(body)
const subscribe = (companyId: string, body: Record<string, unknown>) => request(app).put(`/api/platform/companies/${companyId}/subscription`).set(asAdmin()).send(body)
const chf = (stats: any) => stats.subscriptions.revenue.find((r: any) => r.currency === 'CHF')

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

  const staff = await createTenant('Console Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin)
  await turnOnMfa(support)
  acme = await createTenant('Console Acme Co', { boss: 'OWNER', hr: 'HR', client: 'CLIENT' })
  beta = await createTenant('Console Beta Co', { boss: 'OWNER' })
})
beforeEach(() => resetRateLimits())
afterAll(() => {
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('the platform numbers', () => {
  it('are open to platform staff only, never to a company owner', async () => {
    for (const path of ['/api/platform/stats', '/api/platform/users', '/api/platform/plans', `/api/platform/companies/${acme.id}`]) {
      expect((await request(app).get(path).set(bearer(acme.users.boss))).status, path).toBe(403)
      expect((await request(app).get(path)).status, path).toBe(401)
      expect((await request(app).get(path).set(asSupport())).status, path).toBe(200)
    }
  })

  it('count companies, people and usage, and total what companies invoiced and collected per currency without mixing them', async () => {
    const before = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    await db.insert(schema.clients).values({ workspaceId: acme.id, name: 'Secret Client Name' })
    await invoice(acme.id, 1, '1000.00', '400.00', 'CHF', 'sent', acme.users.boss.id)
    await invoice(acme.id, 2, '500.00', '500.00', 'CHF', 'paid', acme.users.boss.id)
    await invoice(acme.id, 3, '9999.00', '0.00', 'CHF', 'draft', acme.users.boss.id)
    await invoice(acme.id, 4, '8888.00', '0.00', 'CHF', 'void', acme.users.boss.id)
    await invoice(beta.id, 1, '250.00', '0.00', 'CHF', 'sent', beta.users.boss.id)
    await invoice(beta.id, 2, '70.00', '10.00', 'EUR', 'sent', beta.users.boss.id)

    const stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    const row = (s: any, cur: string) => s.companyMoney.find((r: any) => r.currency === cur) ?? { invoiced: '0.00', collected: '0.00' }
    // Drafts and voided invoices are not money anybody is owed.
    expect(Number(row(stats, 'CHF').invoiced) - Number(row(before, 'CHF').invoiced)).toBe(1750)
    expect(Number(row(stats, 'CHF').collected) - Number(row(before, 'CHF').collected)).toBe(900)
    expect(Number(row(stats, 'EUR').invoiced) - Number(row(before, 'EUR').invoiced)).toBe(70)
    expect(row(stats, 'CHF').outstanding).toBe((Number(row(stats, 'CHF').invoiced) - Number(row(stats, 'CHF').collected)).toFixed(2))

    expect(stats.companies.total).toBeGreaterThanOrEqual(before.companies.total)
    expect(stats.companies.active).toBeGreaterThanOrEqual(3)
    expect(stats.usage.clientRecords - before.usage.clientRecords).toBe(1)
    expect(stats.users.platformStaff).toBeGreaterThanOrEqual(2)
    expect(stats.users.twoStepOn).toBeGreaterThanOrEqual(2)
    expect(stats.signups.users).toHaveLength(8)
    expect(stats.signups.companies.reduce((a: number, w: any) => a + w.count, 0)).toBeGreaterThanOrEqual(3)
    expect(JSON.stringify(stats)).not.toContain('Secret Client Name')
  })
})

describe('one company in detail', () => {
  it('shows its people, usage and money totals, but nothing from inside it', async () => {
    const res = await request(app).get(`/api/platform/companies/${acme.id}`).set(asSupport())
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: acme.id, name: 'Console Acme Co', status: 'active', subscription: null })
    expect(res.body.owners.map((o: any) => o.userId)).toContain(acme.users.boss.id)
    expect(res.body.people).toMatchObject({ staff: 2, clientLogins: 1 })
    expect(res.body.usage).toMatchObject({ clientRecords: 1, issuedInvoices: 2 })
    expect(res.body.money.find((m: any) => m.currency === 'CHF')).toEqual({ currency: 'CHF', invoiced: '1500.00', collected: '900.00', outstanding: '600.00' })
    expect(JSON.stringify(res.body)).not.toMatch(/Secret Client Name|PL-/)
    expect((await request(app).get('/api/platform/companies/not-a-uuid').set(asAdmin())).status).toBe(404)
    expect((await request(app).get('/api/platform/companies/00000000-0000-4000-8000-0000000000bb').set(asAdmin())).status).toBe(404)
  })
})

describe('the people', () => {
  it('lists everyone with their companies, two-step status and last sign-in, and can be searched', async () => {
    const email = await emailOf(admin)
    const found = await request(app).get(`/api/platform/users?search=${encodeURIComponent(email.slice(0, 12))}`).set(asSupport())
    expect(found.status).toBe(200)
    const me = found.body.users.find((u: any) => u.id === admin.id)
    expect(me).toMatchObject({ email, platformRole: 'platform_admin', twoStepOn: true, companyCount: 1 })
    expect(me.lastSignIn).toBeTruthy()
    expect(found.body.total).toBeGreaterThanOrEqual(1)
    const boss = (await request(app).get(`/api/platform/users?search=${encodeURIComponent(await emailOf(acme.users.boss))}`).set(asAdmin())).body.users[0]
    expect(boss).toMatchObject({ platformRole: null, twoStepOn: false, companies: [{ id: acme.id, name: 'Console Acme Co', role: 'owner' }] })
    expect(boss).not.toHaveProperty('passwordHash')
    // A search term is text, never a pattern or a query.
    expect((await request(app).get('/api/platform/users?search=%25').set(asAdmin())).body.users).toHaveLength(0)
    expect((await request(app).get(`/api/platform/users?search=${encodeURIComponent("' or 1=1 --")}`).set(asAdmin())).body.users).toHaveLength(0)
    expect((await request(app).get('/api/platform/users?limit=2').set(asAdmin())).body.users.length).toBeLessThanOrEqual(2)
  })

  it('the sign-in information carries the platform role so the screens can choose the portal', async () => {
    const token = createSessionToken()
    await db.insert(schema.userSessions).values({ userId: admin.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
    const me = await request(app).get('/api/auth/me').set('Cookie', `${SESSION_COOKIE_NAME}=${token}`)
    expect(me.body.user.platformRole).toBe('platform_admin')
  })
})

describe('plans', () => {
  it('administrators create them; support may look; mistakes are refused with a reason', async () => {
    const made = await newPlan({ code: 'chf-starter', name: 'Starter', priceAmount: 100, currency: 'chf', billingInterval: 'month', seatLimit: 5 })
    expect(made.status).toBe(201)
    expect(made.body.plan).toMatchObject({ code: 'chf-starter', priceAmount: '100.00', currency: 'CHF', seatLimit: 5, status: 'active' })
    expect((await newPlan({ code: 'chf-starter', name: 'Again' })).status).toBe(409)
    expect((await request(app).post('/api/platform/plans').set(asSupport()).send({ code: 'nope', name: 'Nope' })).status).toBe(403)
    for (const bad of [{ code: 'x', name: 'Bad code' }, { code: 'ok-code', name: '' }, { code: 'ok-code', name: 'N', priceAmount: -5 }, { code: 'ok-code', name: 'N', priceAmount: 'lots' },
      { code: 'ok-code', name: 'N', currency: 'DOLLARS' }, { code: 'ok-code', name: 'N', billingInterval: 'weekly' }, { code: 'ok-code', name: 'N', seatLimit: 0 }]) {
      expect((await newPlan(bad)).status, JSON.stringify(bad)).toBe(400)
    }
    const listed = await request(app).get('/api/platform/plans').set(asSupport())
    expect(listed.body.plans.find((p: any) => p.code === 'chf-starter')).toMatchObject({ name: 'Starter', companies: 0 })
  })

  it('changing a plan\'s price never changes what an existing company pays; retired plans cannot be given out', async () => {
    const plan = (await newPlan({ code: 'chf-pro', name: 'Pro', priceAmount: 200, currency: 'CHF' })).body.plan
    const sub = await subscribe(beta.id, { planId: plan.id })
    expect(sub.status).toBe(200)
    expect(sub.body.subscription).toMatchObject({ priceAmount: '200.00', currency: 'CHF', billingInterval: 'month', status: 'active', planCode: 'chf-pro' })

    const changed = await request(app).patch(`/api/platform/plans/${plan.id}`).set(asAdmin()).send({ priceAmount: 999 })
    expect(changed.body.plan.priceAmount).toBe('999.00')
    expect((await request(app).get(`/api/platform/companies/${beta.id}`).set(asAdmin())).body.subscription.priceAmount).toBe('200.00')

    expect((await request(app).patch(`/api/platform/plans/${plan.id}`).set(asAdmin()).send({})).status).toBe(400)
    expect((await request(app).patch(`/api/platform/plans/${plan.id}`).set(asSupport()).send({ name: 'X' })).status).toBe(403)
    expect((await request(app).patch('/api/platform/plans/not-a-uuid').set(asAdmin()).send({ name: 'X' })).status).toBe(404)

    await request(app).patch(`/api/platform/plans/${plan.id}`).set(asAdmin()).send({ status: 'retired' })
    expect((await subscribe(acme.id, { planId: plan.id })).status).toBe(409)
    // A company already on the retired plan keeps it.
    expect((await subscribe(beta.id, { note: 'still here' })).body.subscription).toMatchObject({ planCode: 'chf-pro', note: 'still here' })
  })
})

describe('what companies pay', () => {
  it('works out monthly and yearly revenue per currency, keeps trials, late payers and cancellations apart, and records every change', async () => {
    const monthly = (await newPlan({ code: 'chf-monthly', name: 'Monthly', priceAmount: 100, currency: 'CHF' })).body.plan
    const yearly = (await newPlan({ code: 'chf-yearly', name: 'Yearly', priceAmount: 1200, currency: 'CHF', billingInterval: 'year' })).body.plan
    const base = chf((await request(app).get('/api/platform/stats').set(asAdmin())).body) ?? { monthlyRecurring: '0.00', pastDueMonthly: '0.00' }

    const third = await createTenant('Console Gamma Co', { boss: 'OWNER' })
    const fourth = await createTenant('Console Delta Co', { boss: 'OWNER' })
    expect((await subscribe(acme.id, { planId: monthly.id })).status).toBe(200)
    expect((await subscribe(third.id, { planId: yearly.id, renewsOn: '2027-11-01' })).body.subscription).toMatchObject({ billingInterval: 'year', renewsOn: '2027-11-01' })
    expect((await subscribe(fourth.id, { planId: monthly.id, status: 'trialing' })).status).toBe(400)

    let stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    // 100 a month + 1200 a year (= 100 a month) = 200 more per month.
    expect(Number(chf(stats).monthlyRecurring) - Number(base.monthlyRecurring)).toBe(200)

    expect((await subscribe(fourth.id, { planId: monthly.id, status: 'trialing', trialEndsOn: '2026-12-01' })).status).toBe(200)
    stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    expect(Number(chf(stats).monthlyRecurring) - Number(base.monthlyRecurring)).toBe(200)

    await subscribe(acme.id, { status: 'past_due' })
    stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    expect(Number(chf(stats).monthlyRecurring) - Number(base.monthlyRecurring)).toBe(100)
    expect(Number(chf(stats).pastDueMonthly) - Number(base.pastDueMonthly)).toBe(100)

    const cancelled = await subscribe(third.id, { status: 'cancelled' })
    expect(cancelled.body.subscription.status).toBe('cancelled')
    expect(cancelled.body.subscription.cancelledOn).toBeTruthy()
    stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    expect(Number(chf(stats).monthlyRecurring) - Number(base.monthlyRecurring)).toBe(0)
    expect(stats.subscriptions.counts).toMatchObject({ trialing: expect.any(Number), cancelled: expect.any(Number) })
    expect(stats.subscriptions.companiesWithoutPlan).toBeGreaterThanOrEqual(1)

    expect((await subscribe(acme.id, { status: 'bogus' })).status).toBe(400)
    expect((await subscribe(acme.id, { renewsOn: 'tomorrow' })).status).toBe(400)
    expect((await subscribe(acme.id, { priceAmount: -1 })).status).toBe(400)
    expect((await request(app).put(`/api/platform/companies/${acme.id}/subscription`).set(asSupport()).send({ planId: monthly.id })).status).toBe(403)
    expect((await subscribe('00000000-0000-4000-8000-0000000000cc', { planId: monthly.id })).status).toBe(404)
    expect((await subscribe(acme.id, { planId: '00000000-0000-4000-8000-0000000000dd' })).status).toBe(404)

    const history = (await request(app).get(`/api/platform/companies/${acme.id}`).set(asAdmin())).body.history
    expect(history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['platform.subscription_created', 'platform.subscription_changed']))
    expect(history.find((h: any) => h.action === 'platform.subscription_changed').actorUserId).toBe(admin.id)
    expect((await audit.verifyPlatformChain()).ok).toBe(true)
  })

  it('a negotiated price for one company is kept and counted instead of the list price', async () => {
    const plan = (await newPlan({ code: 'chf-deal', name: 'Deal', priceAmount: 300, currency: 'CHF' })).body.plan
    const company = await createTenant('Console Deal Co', { boss: 'OWNER' })
    const base = chf((await request(app).get('/api/platform/stats').set(asAdmin())).body)
    const sub = await subscribe(company.id, { planId: plan.id, priceAmount: 250 })
    expect(sub.body.subscription.priceAmount).toBe('250.00')
    const stats = (await request(app).get('/api/platform/stats').set(asAdmin())).body
    expect(Number(chf(stats).monthlyRecurring) - Number(base.monthlyRecurring)).toBe(250)
  })
})
