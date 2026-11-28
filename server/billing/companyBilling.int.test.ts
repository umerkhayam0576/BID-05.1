import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { and, eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** A company's own view of its plan and invoices from the platform: only its owners and admins, only its own, never a cancelled invoice. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('../platform/grant')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let acme: TestTenant
let globex: TestTenant
let invoiceId = ''
const keep: Record<string, string | undefined> = {}
const shift = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const platform = (method: 'get' | 'post' | 'put' | 'patch', p: string, body: object = {}, who: TestUser = admin) => request(app)[method](`/api/platform${p}`).set(bearer(who)).send(body)
const mine = (who: TestUser, t: TestTenant = acme, p = '') => request(app).get(`/api/billing${p}${p.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(bearer(who))

beforeAll(async () => {
  assertTestDatabase()
  keep.key = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('../platform/grant')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Own Bill Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  acme = await createTenant('Own Bill Acme Co', { owner: 'OWNER', manager: 'ADMIN', worker: 'EMPLOYEE', client: 'CLIENT' })
  globex = await createTenant('Own Bill Globex Co', { owner: 'OWNER' })
  const plan = await platform('post', '/plans', { code: `own-${Date.now()}`, name: 'Team', priceAmount: 120, currency: 'USD', seatLimit: 10, storageLimitMb: 500 })
  const planId = plan.body.plan?.id ?? plan.body.id
  for (const t of [acme, globex]) expect((await platform('put', `/companies/${t.id}/subscription`, { planId, status: 'active' })).status).toBe(200)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'platform-invoice:%'))
  if (keep.key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = keep.key
})

describe('who may see it', () => {
  it('owners and admins of that company only', async () => {
    expect((await mine(acme.users.owner)).status).toBe(200)
    expect((await mine(acme.users.manager)).status).toBe(200)
    expect((await mine(acme.users.worker)).status).toBe(403)
    expect((await mine(acme.users.client)).status).toBe(403)
    // Someone else's company is not theirs to see, even for an owner elsewhere.
    expect((await mine(globex.users.owner, acme)).status).toBe(403)
    expect((await request(app).get(`/api/billing?workspaceId=${acme.id}`)).status).toBe(401)
  })
})

describe('what it shows', () => {
  it('the plan, how much of it is used, and nothing owed yet', async () => {
    const body = (await mine(acme.users.owner)).body
    expect(body.plan).toMatchObject({ name: 'Team', status: 'active', price: '120.00', currency: 'USD', interval: 'month' })
    expect(body.usage.seats).toMatchObject({ used: 3, limit: 10, state: 'ok' })
    expect(body.usage.storage).toMatchObject({ fromPlan: true, limitBytes: 500 * 1024 * 1024 })
    expect(body.invoices).toEqual([])
    expect(body.owed).toEqual([])
  })

  it('tells the owners in the app when an invoice is issued, and lists it with what is owed and how to pay', async () => {
    expect((await platform('put', '/settings/payment-instructions', { text: 'Bank: Example Bank\nAccount: 123-456\nUse the invoice number as the reference.' }, support)).status).toBe(403)
    expect((await platform('put', '/settings/payment-instructions', { text: 'Bank: Example Bank\nAccount: 123-456\nUse the invoice number as the reference.' })).status).toBe(200)
    const made = await platform('post', `/companies/${acme.id}/invoices`)
    expect(made.status).toBe(201)
    invoiceId = made.body.invoice.id
    const notices = await db.select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, acme.id), eq(schema.notifications.type, 'platform_invoice')))
    expect(notices.map((n: { recipientUserId: string }) => n.recipientUserId).sort()).toEqual([acme.users.owner.id, acme.users.manager.id].sort())
    expect(notices[0].title).toContain('New invoice INV-')
    const body = (await mine(acme.users.owner)).body
    expect(body.invoices[0]).toMatchObject({ id: invoiceId, status: 'open', amount: '120.00', overdue: false })
    expect(body.owed).toEqual([{ currency: 'USD', amount: '120.00' }])
    expect(body.howToPay).toContain('Account: 123-456')
    expect((await mine(globex.users.owner, globex)).body.invoices).toEqual([])
  })

  it('shows an overdue invoice as overdue, then paid after the platform records the payment, and never a cancelled one', async () => {
    await db.update(schema.platformInvoices).set({ dueOn: shift(-5), issuedOn: shift(-19) }).where(eq(schema.platformInvoices.id, invoiceId))
    expect((await mine(acme.users.owner)).body).toMatchObject({ overdueCount: 1 })
    await platform('post', `/invoices/${invoiceId}/paid`, { method: 'Bank transfer', reference: 'TX-9' })
    const after = (await mine(acme.users.owner)).body
    expect(after.invoices[0]).toMatchObject({ status: 'paid', overdue: false })
    expect(after.owed).toEqual([])
    // A cancelled invoice is never shown to the company (use another company: this one's next period is not due yet).
    const voidCo = await createTenant('Own Bill Void Co', { owner: 'OWNER' })
    const plan = (await platform('get', '/plans')).body.plans?.[0] ?? (await platform('get', '/plans')).body[0]
    expect((await platform('put', `/companies/${voidCo.id}/subscription`, { planId: plan.id, status: 'active' })).status).toBe(200)
    const cancelled = (await platform('post', `/companies/${voidCo.id}/invoices`)).body.invoice
    await platform('post', `/invoices/${cancelled.id}/void`, { reason: 'Issued by mistake' })
    expect((await mine(voidCo.users.owner, voidCo)).body.invoices).toEqual([])
    expect((await mine(voidCo.users.owner, voidCo, `/invoices/${cancelled.id}/pdf`)).status).toBe(404)
    expect((await mine(acme.users.owner)).body.invoices.map((i: { id: string }) => i.id)).toEqual([invoiceId])
  })
})

describe('the invoice as a PDF', () => {
  it('downloads for the owner, is recorded, and cannot be fetched by anyone else', async () => {
    const pdf = await request(app).get(`/api/billing/invoices/${invoiceId}/pdf?workspaceId=${acme.id}`).set(bearer(acme.users.owner)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))) })
    expect(pdf.status).toBe(200)
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')
    expect(pdf.headers['content-disposition']).toContain('INV-')
    expect((await mine(acme.users.worker, acme, `/invoices/${invoiceId}/pdf`)).status).toBe(403)
    expect((await mine(globex.users.owner, globex, `/invoices/${invoiceId}/pdf`)).status).toBe(404)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${acme.id}`).set(bearer(acme.users.owner))
    expect(JSON.stringify(audit.body)).toContain('billing.invoice_downloaded')
  })

  it('the emailed invoice carries how to pay', async () => {
    const third = (await platform('post', `/companies/${globex.id}/invoices`)).body.invoice
    await platform('post', `/invoices/${third.id}/send`)
    const jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `platform-invoice:${third.id}:%`))
    expect(jobs[0].payload.text).toContain('How to pay')
    expect(jobs[0].payload.text).toContain('Account: 123-456')
    expect((await platform('put', '/settings/payment-instructions', { text: 5 })).status).toBe(400)
  })
})
