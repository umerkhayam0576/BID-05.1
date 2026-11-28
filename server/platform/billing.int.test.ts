import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'
import { addInterval, nextPeriod } from './billing'

const today = () => new Date().toISOString().slice(0, 10)
const shift = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

describe('billing periods', () => {
  it('adds a month or a year, keeping the day where it exists', () => {
    expect(addInterval('2026-01-31', 'month')).toBe('2026-02-28')
    expect(addInterval('2028-01-31', 'month')).toBe('2028-02-29')
    expect(addInterval('2026-12-15', 'month')).toBe('2027-01-15')
    expect(addInterval('2028-02-29', 'year')).toBe('2029-02-28')
  })

  const sub = { id: 's', workspaceId: 'w', planId: 'p', status: 'active', priceAmount: '100.00', currency: 'USD', billingInterval: 'month' as const, startedOn: '2026-01-10', trialEndsOn: null }
  it('the first invoice covers the current period; nothing is billed for the past', () => {
    expect(nextPeriod(sub, null, '2026-03-20')).toEqual({ start: '2026-03-10', end: '2026-04-09' })
    expect(nextPeriod(sub, '2026-04-09', '2026-04-10')).toEqual({ start: '2026-04-10', end: '2026-05-09' })
  })
  it('explains why there is nothing to bill', () => {
    expect(nextPeriod({ ...sub, status: 'cancelled' }, null, '2026-03-20')).toHaveProperty('blocked')
    expect(nextPeriod({ ...sub, priceAmount: '0.00' }, null, '2026-03-20')).toHaveProperty('blocked')
    expect(nextPeriod({ ...sub, status: 'trialing', trialEndsOn: '2026-04-01' }, null, '2026-03-20')).toMatchObject({ blocked: expect.stringContaining('trial') })
    expect(nextPeriod({ ...sub, status: 'trialing', trialEndsOn: '2026-03-15' }, null, '2026-03-20')).toEqual({ start: '2026-03-15', end: '2026-04-14' })
  })
})

/** Billing companies for their plan: invoices, payment, cancelling, emailing, and the optional automatic run. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('./grant')
let billing: typeof import('./billing')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
const keep: Record<string, string | undefined> = {}
let seq = 0

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (path: string, who: TestUser = admin) => request(app).get(`/api/platform${path}`).set(bearer(who))
const send = (method: 'post' | 'put' | 'patch', path: string, body: object = {}, who: TestUser = admin) => request(app)[method](`/api/platform${path}`).set(bearer(who)).send(body)

async function plan(price: number, interval: 'month' | 'year' = 'month') {
  const r = await send('post', '/plans', { code: `bill-${Date.now()}-${++seq}`, name: `Billing plan ${seq}`, priceAmount: price, currency: 'USD', billingInterval: interval })
  expect(r.status).toBe(201)
  return (r.body.plan?.id ?? r.body.id) as string
}
async function company(name: string, price: number, status: 'active' | 'trialing' = 'active') {
  const t = await createTenant(name, { owner: 'OWNER' })
  const planId = await plan(price)
  expect((await send('put', `/companies/${t.id}/subscription`, { planId, status, ...(status === 'trialing' ? { trialEndsOn: shift(10) } : {}) })).status).toBe(200)
  return t
}
const invoicesOf = async (workspaceId: string) => db.select().from(schema.platformInvoices).where(eq(schema.platformInvoices.workspaceId, workspaceId))

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('./grant')
  billing = await import('./billing')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Billing Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'platform-invoice:%'))
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('who may do what', () => {
  it('support may look; only an administrator may bill; company people see nothing', async () => {
    const t = await company('Billing Perm Co', 50)
    expect((await get('/billing', support)).status).toBe(200)
    expect((await get('/billing', t.users.owner)).status).toBe(403)
    expect((await send('post', `/companies/${t.id}/invoices`, {}, support)).status).toBe(403)
    expect((await send('put', '/settings/auto-billing', { enabled: true }, support)).status).toBe(403)
  })
})

describe('creating invoices', () => {
  it('creates one for the current period, numbers it, and does not bill the same period twice', async () => {
    const t = await company('Billing Create Co', 100)
    const made = await send('post', `/companies/${t.id}/invoices`)
    expect(made.status).toBe(201)
    expect(made.body.invoice).toMatchObject({ amount: '100.00', currency: 'USD', status: 'open', periodStart: today(), issuedOn: today(), dueOn: shift(14) })
    expect(made.body.invoice.invoiceNumber).toMatch(/^INV-\d{4}-\d{5}$/)
    const again = await send('post', `/companies/${t.id}/invoices`)
    expect(again.status).toBe(409)
    expect(again.body.error).toContain('not due until')
    expect(await invoicesOf(t.id)).toHaveLength(1)
  })

  it('refuses when there is nothing to bill: no subscription, no price, still in trial', async () => {
    const none = await createTenant('Billing None Co', { owner: 'OWNER' })
    expect((await send('post', `/companies/${none.id}/invoices`)).status).toBe(409)
    const free = await company('Billing Free Co', 0)
    expect((await send('post', `/companies/${free.id}/invoices`)).body.error).toContain('price is zero')
    const trial = await company('Billing Trial Co', 30, 'trialing')
    await db.update(schema.companySubscriptions).set({ trialEndsOn: shift(5) }).where(eq(schema.companySubscriptions.workspaceId, trial.id))
    expect((await send('post', `/companies/${trial.id}/invoices`)).body.error).toContain('trial')
    await db.update(schema.companySubscriptions).set({ trialEndsOn: shift(-1) }).where(eq(schema.companySubscriptions.workspaceId, trial.id))
    expect((await send('post', `/companies/${trial.id}/invoices`)).status).toBe(201)
  })

  it('only bills an active company', async () => {
    const t = await company('Billing Suspended Co', 40)
    await db.update(schema.workspaces).set({ status: 'suspended' }).where(eq(schema.workspaces.id, t.id))
    expect((await send('post', `/companies/${t.id}/invoices`)).status).toBe(409)
  })
})

describe('payment, cancelling and emailing', () => {
  it('marks paid with a date, method and reference, checks the date, and puts a past-due company back in good standing', async () => {
    const t = await company('Billing Pay Co', 80)
    const id = (await send('post', `/companies/${t.id}/invoices`)).body.invoice.id as string
    await db.update(schema.companySubscriptions).set({ status: 'past_due' }).where(eq(schema.companySubscriptions.workspaceId, t.id))
    expect((await send('post', `/invoices/${id}/paid`, { paidOn: shift(3) })).status).toBe(400)
    expect((await send('post', `/invoices/${id}/paid`, { paidOn: shift(-30) })).status).toBe(400)
    expect((await send('post', `/invoices/${id}/paid`, { paidOn: 'tomorrow' })).status).toBe(400)
    const paid = await send('post', `/invoices/${id}/paid`, { method: 'Bank transfer', reference: 'TXN-123' })
    expect(paid.body.invoice).toMatchObject({ status: 'paid', paidOn: today(), paymentMethod: 'Bank transfer', paymentReference: 'TXN-123' })
    expect((await db.select().from(schema.companySubscriptions).where(eq(schema.companySubscriptions.workspaceId, t.id)))[0].status).toBe('active')
    expect((await send('post', `/invoices/${id}/paid`, {})).status).toBe(409)
    expect((await send('post', `/invoices/${id}/void`, { reason: 'mistake' })).status).toBe(409)
    expect((await get('/audit-logs')).body.events.some((e: { action: string }) => e.action === 'platform.invoice_paid')).toBe(true)
  })

  it('cancels with a reason, keeps the invoice, and lets the period be invoiced again', async () => {
    const t = await company('Billing Void Co', 60)
    const first = (await send('post', `/companies/${t.id}/invoices`)).body.invoice
    expect((await send('post', `/invoices/${first.id}/void`, { reason: 'x' })).status).toBe(400)
    expect((await send('post', `/invoices/${first.id}/void`, { reason: 'Wrong plan price' })).body.invoice).toMatchObject({ status: 'void', voidReason: 'Wrong plan price' })
    expect((await send('post', `/invoices/${first.id}/void`, { reason: 'again' })).status).toBe(409)
    const second = await send('post', `/companies/${t.id}/invoices`)
    expect(second.status).toBe(201)
    expect(second.body.invoice.periodStart).toBe(first.periodStart)
    expect(await invoicesOf(t.id)).toHaveLength(2)
  })

  it('emails the owners, and says so when it is overdue', async () => {
    const t = await company('Billing Mail Co', 90)
    const id = (await send('post', `/companies/${t.id}/invoices`)).body.invoice.id as string
    expect((await send('post', `/invoices/${id}/send`)).body.sent).toBe(1)
    let jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `platform-invoice:${id}:%`))
    expect(jobs).toHaveLength(1)
    expect(jobs[0].payload.to).toBe(await emailOf(t.users.owner))
    expect(jobs[0].payload.subject).toContain('Invoice')
    expect(jobs[0].payload.subject).not.toContain('overdue')
    await send('post', `/invoices/${id}/send`)
    expect(await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `platform-invoice:${id}:%`))).toHaveLength(1)
    await db.update(schema.platformInvoices).set({ dueOn: shift(-3), issuedOn: shift(-17) }).where(eq(schema.platformInvoices.id, id))
    await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, `platform-invoice:${id}:%`))
    await send('post', `/invoices/${id}/send`)
    jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `platform-invoice:${id}:%`))
    expect(jobs[0].payload.subject).toContain('overdue')
    const paid = await send('post', `/invoices/${id}/paid`, {})
    expect(paid.status).toBe(200)
    expect((await send('post', `/invoices/${id}/send`)).status).toBe(409)
  })
})

describe('the billing screen figures', () => {
  it('shows what is owed, what is overdue, what was paid, and what is coming up', async () => {
    const t = await company('Billing Figures Co', 120)
    const id = (await send('post', `/companies/${t.id}/invoices`)).body.invoice.id as string
    await db.update(schema.platformInvoices).set({ dueOn: shift(-10), issuedOn: shift(-24) }).where(eq(schema.platformInvoices.id, id))
    const body = (await get('/billing')).body
    const mine = body.invoices.find((i: { id: string }) => i.id === id)
    expect(mine).toMatchObject({ company: 'Billing Figures Co', overdue: true, daysLate: 10, status: 'open' })
    expect(body.summary.overdueCount).toBeGreaterThanOrEqual(1)
    expect(body.summary.outstanding.find((m: { currency: string }) => m.currency === 'USD')).toBeTruthy()
    expect(body.autoBilling).toBe(false)
    await send('post', `/invoices/${id}/paid`, {})
    expect((await get('/billing')).body.summary.paidLast30Days.find((m: { currency: string }) => m.currency === 'USD')).toBeTruthy()
  })
})

describe('automatic billing', () => {
  it('does nothing while it is off; when on it invoices what is due, ends invoiced trials, and marks long-unpaid subscriptions past due', async () => {
    const due = await company('Billing Auto Due Co', 70)
    const trial = await company('Billing Auto Trial Co', 25, 'trialing')
    await db.update(schema.companySubscriptions).set({ trialEndsOn: shift(-2) }).where(eq(schema.companySubscriptions.workspaceId, trial.id))
    const late = await company('Billing Auto Late Co', 55)
    const lateInvoice = (await send('post', `/companies/${late.id}/invoices`)).body.invoice.id as string
    await db.update(schema.platformInvoices).set({ dueOn: shift(-9), issuedOn: shift(-23) }).where(eq(schema.platformInvoices.id, lateInvoice))
    const only = [due.id, trial.id, late.id]

    expect(await billing.runAutoBilling(new Date(), { only })).toEqual({ invoiced: 0, pastDue: 0 })
    expect(await invoicesOf(due.id)).toHaveLength(0)

    expect((await send('put', '/settings/auto-billing', { enabled: true })).body.enabled).toBe(true)
    const result = await billing.runAutoBilling(new Date(), { only })
    expect(result.invoiced).toBe(2)
    expect(await invoicesOf(due.id)).toHaveLength(1)
    expect((await invoicesOf(trial.id))[0].periodStart).toBe(shift(-2))
    expect((await db.select().from(schema.companySubscriptions).where(eq(schema.companySubscriptions.workspaceId, trial.id)))[0].status).toBe('active')
    expect(result.pastDue).toBe(1)
    expect((await db.select().from(schema.companySubscriptions).where(eq(schema.companySubscriptions.workspaceId, late.id)))[0].status).toBe('past_due')
    // Running again changes nothing.
    expect(await billing.runAutoBilling(new Date(), { only })).toEqual({ invoiced: 0, pastDue: 0 })
    expect(await invoicesOf(due.id)).toHaveLength(1)
    await send('put', '/settings/auto-billing', { enabled: false })
  })
})
