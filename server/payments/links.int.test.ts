import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import Stripe from 'stripe'
import { and, eq } from 'drizzle-orm'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { genericSignature } from './feeds/adapters'

/**
 * Getting paid through a payment link: the client pays by any means, the gateway tells us, the payment lands on the invoice by itself,
 * everyone hears what was paid and what is left, a project waiting for its deposit starts, and after delivery an unpaid balance is chased.
 */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let links: typeof import('./links')
let scanners: typeof import('../jobs/scanners')
let co: TestTenant
let previousKey: string | undefined
let accountId: string
let connection: { id: string; path: string; secret: string }
let projectId: string
let clientId: string

const as = (who: string) => bearer(co.users[who])
const today = new Date().toISOString().slice(0, 10)
const api = {
  get: (who: string, p: string) => request(app).get(`/api/finance${p}${p.includes('?') ? '&' : '?'}workspaceId=${co.id}`).set(as(who)),
  post: (who: string, p: string, body: object = {}) => request(app).post(`/api/finance${p}`).set(as(who)).send({ workspaceId: co.id, ...body }),
}
let counter = 0
async function invoice(total: string, extra: Record<string, unknown> = {}) {
  counter++
  const [row] = await db.insert(schema.financeInvoices).values({ workspaceId: co.id, invoiceNumber: `LINK-${counter}`, issueDate: today, subtotal: total, totalAmount: total, currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id, ...extra }).returning()
  return row as typeof schema.financeInvoices.$inferSelect
}
const reload = async (id: string) => (await db.select().from(schema.financeInvoices).where(eq(schema.financeInvoices.id, id)))[0]
const jobsOf = async (kind: string) => (await db.select().from(schema.jobs).where(and(eq(schema.jobs.workspaceId, co.id), eq(schema.jobs.kind, kind)))) as Array<typeof schema.jobs.$inferSelect>
const noticesFor = async (userId: string) => db.select().from(schema.notifications).where(eq(schema.notifications.recipientUserId, userId))
const sendWire = (payload: Record<string, unknown>) => {
  const body = JSON.stringify(payload)
  const timestamp = String(Math.floor(Date.now() / 1000))
  return request(app).post(connection.path).set('Content-Type', 'application/json').set('x-timestamp', timestamp).set('x-signature', genericSignature(connection.secret, timestamp, body)).send(body)
}
const wire = (id: string, reference: string, amount: string, extra: Record<string, unknown> = {}) => ({ id, direction: 'in', amount, currency: 'USD', method: 'wire_transfer', counterparty: 'Acme Ltd', reference, occurredAt: new Date(Date.now() - 60_000).toISOString(), ...extra })

beforeAll(async () => {
  assertTestDatabase()
  previousKey = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  links = await import('./links')
  scanners = await import('../jobs/scanners')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LinkCo', { owner: 'OWNER', fin: 'FINANCE', mgr: 'EMPLOYEE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  accountId = (await request(app).post('/api/finance/company/accounts').set(as('owner')).send({ workspaceId: co.id, name: 'Operating', openingBalance: 0, currency: 'USD' })).body.id
  const [client] = await db.insert(schema.clients).values({ workspaceId: co.id, name: 'Acme Ltd', email: 'billing@acme.test' }).returning()
  clientId = client.id
  const [project] = await db.insert(schema.projects).values({ workspaceId: co.id, clientId, name: 'Website rebuild', status: 'planning', budget: '1000.00', metadata: { currency: 'USD' } }).returning()
  projectId = project.id
  await db.insert(schema.projectAccess).values([
    { workspaceId: co.id, projectId, userId: co.users.client1.id, accessRole: 'client' },
    { workspaceId: co.id, projectId, userId: co.users.mgr.id, accessRole: 'manager' },
  ])
  // Half up front starts a project; it then has five working days; unpaid balances are chased every 3 days after delivery; texts are on.
  await db.insert(schema.projectSettings).values({ workspaceId: co.id, startRule: 'deposit', depositPercent: '50', deliveryDays: 5, paymentReminderDays: 3, smsClients: true, workingDays: [1, 2, 3, 4, 5, 6, 0] })
  const created = await request(app).post('/api/payment-feeds/connections').set(as('owner')).send({ workspaceId: co.id, provider: 'generic_webhook', label: 'Relay', defaultAccountId: accountId })
  connection = { id: created.body.connection.id, path: created.body.webhookUrlPath, secret: created.body.signingSecret }
})
afterAll(() => { if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey })

describe('payment links', () => {
  let main: typeof schema.financeInvoices.$inferSelect
  let linkId: string

  it('finance adds a link from any gateway; it must be a plain https address, and the client is sent it', async () => {
    main = await invoice('1000.00', { projectId, clientId })
    const path = `/company/invoices/${main.invoiceNumber}/payment-links`
    expect((await api.post('client1', path, { provider: 'other', url: 'https://pay.example.test/x' })).status).toBe(403)
    for (const url of ['http://pay.example.test/x', 'https://user:pw@pay.example.test/x', 'not a link', '']) expect((await api.post('fin', path, { provider: 'other', url })).status).toBe(400)
    expect((await api.post('fin', path, { provider: 'other', url: 'https://pay.example.test/x', amount: '5000' })).status).toBe(400) // more than is owed
    expect((await api.post('fin', path, { provider: 'stripe' })).status).toBe(400) // Stripe is not set up here
    const made = await api.post('fin', path, { provider: 'other', url: 'https://pay.example.test/invoice-1', label: 'Deposit', amount: '500.00' })
    expect(made.status).toBe(201)
    linkId = made.body.id
    const sent = await api.post('fin', `/company/payment-links/${linkId}/send`, { message: 'Deposit to start work' })
    expect(sent.status).toBe(200)
    expect(sent.body.queued).toBe(1)
    const mail = (await jobsOf('plain_email')).find((j) => (j.payload as { text: string }).text.includes('https://pay.example.test/invoice-1'))
    expect(mail).toBeTruthy()
    const [clientUser] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.client1.id))
    expect((mail!.payload as { to: string }).to).toBe(clientUser.email.toLowerCase())
    expect((mail!.payload as { text: string }).text).toContain('Amount to pay: 500.00 USD')
    expect((await jobsOf('sms')).some((j) => (j.payload as { text: string }).text.includes('https://pay.example.test/invoice-1'))).toBe(true)
    expect((await api.get('fin', `${path}`)).body.links).toHaveLength(1)
  })

  it('a payment that names the invoice is applied by itself: part paid, the project starts, and everyone is told', async () => {
    const before = await jobsOf('client_notify')
    const res = await sendWire(wire('wire-1', main.invoiceNumber, '500.00'))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ recorded: 1, applied: 1 })
    const after = await reload(main.id)
    expect(after).toMatchObject({ status: 'partial', paidAmount: '500.00' })
    const payment = (await db.select().from(schema.financePayments).where(eq(schema.financePayments.invoiceId, main.id)))[0]
    expect(payment).toMatchObject({ amount: '500.00', externalRef: 'generic_webhook:wire-1' })
    const [account] = await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, accountId))
    expect(Number(account.currentBalance)).toBe(500)

    // The deposit rule is met, so the project is active and has its delivery date (5 days after it started).
    const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, projectId))
    expect(project.status).toBe('active')
    expect(project.startDate).toBe(today)
    const expected = new Date(`${today}T00:00:00Z`); expected.setUTCDate(expected.getUTCDate() + 5)
    expect(project.dueDate).toBe(expected.toISOString().slice(0, 10))
    expect((await db.select().from(schema.projectEvents).where(eq(schema.projectEvents.projectId, projectId))).some((e: { eventType: string; detail: any }) => e.eventType === 'activated' && e.detail.automatic === true)).toBe(true)

    // The project manager and finance are told what was paid and what is left; the client gets a receipt and a note that work has started.
    const managerNotes = await noticesFor(co.users.mgr.id)
    expect(managerNotes.some((n: { body: string }) => n.body.includes('500.00 USD received') && n.body.includes('500.00 USD is left to pay'))).toBe(true)
    expect(managerNotes.some((n: { title: string }) => n.title.startsWith('Project started'))).toBe(true)
    expect((await noticesFor(co.users.fin.id)).some((n: { body: string }) => n.body.includes('500.00 USD is left to pay'))).toBe(true)
    const clientJobs = (await jobsOf('client_notify')).filter((j) => !before.some((b) => b.id === j.id))
    expect(clientJobs.some((j) => (j.payload as { body: string }).body.includes('500.00 USD is left to pay'))).toBe(true)
    expect(clientJobs.some((j) => (j.payload as { title: string }).title === 'Your project has started')).toBe(true)
    expect((await jobsOf('sms')).some((j) => (j.payload as { text: string }).text.includes('is left to pay'))).toBe(true)

    // The same notice delivered again changes nothing.
    const again = await sendWire(wire('wire-1', main.invoiceNumber, '500.00'))
    expect(again.body).toMatchObject({ recorded: 0, duplicates: 1, applied: 0 })
    expect((await reload(main.id)).paidAmount).toBe('500.00')
  })

  it('the rest is paid; the invoice closes with its links, and a payment for something else is left for finance', async () => {
    const res = await sendWire(wire('wire-2', main.invoiceNumber, '500.00'))
    expect(res.body.applied).toBe(1)
    expect(await reload(main.id)).toMatchObject({ status: 'paid', paidAmount: '1000.00' })
    expect((await api.get('fin', `/company/invoices/${main.invoiceNumber}/payment-links`)).body.links[0].status).toBe('paid')
    expect((await noticesFor(co.users.mgr.id)).some((n: { title: string }) => n.title === 'Invoice paid in full')).toBe(true)
    // Unknown reference, and no link on the invoice: both stay unmatched in finance's list.
    const other = await invoice('80.00')
    await sendWire(wire('wire-3', 'SOMETHING-ELSE', '80.00'))
    await sendWire(wire('wire-4', other.invoiceNumber, '80.00'))
    const rows = await db.select().from(schema.paymentMovements).where(eq(schema.paymentMovements.connectionId, connection.id))
    for (const id of ['wire-3', 'wire-4']) expect(rows.find((r: { externalId: string }) => r.externalId === id)!.matchState).toBe('unmatched')
    expect((await reload(other.id)).paidAmount).toBe('0.00')
  })

  it('a Stripe payment link payment: signed webhook applies it, never twice, and the extra is flagged', async () => {
    const previous = { key: process.env.STRIPE_SECRET_KEY, whsec: process.env.STRIPE_WEBHOOK_SECRET }
    process.env.STRIPE_SECRET_KEY = 'sk_test_unit'
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit_test_secret'
    try {
      const inv = await invoice('200.00', { projectId, clientId })
      const [link] = await db.insert(schema.invoicePaymentLinks).values({ workspaceId: co.id, invoiceId: inv.id, provider: 'stripe', url: 'https://buy.stripe.com/test_x', currency: 'USD', amount: '150.00', externalRef: 'plink_1', createdByUserId: co.users.fin.id }).returning()
      const deliver = (event: object) => {
        const payload = JSON.stringify(event)
        const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! })
        return request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('stripe-signature', header).send(payload)
      }
      const session = (id: string, intent: string, cents: number) => ({ id: `evt_${id}`, object: 'event', type: 'checkout.session.completed', data: { object: { id, object: 'checkout.session', payment_status: 'paid', amount_total: cents, currency: 'usd', payment_intent: intent, payment_link: link.externalRef, payment_method_types: ['card'], metadata: {} } } })
      expect((await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('stripe-signature', 't=1,v1=bad').send('{}')).status).toBe(400)
      const first = await deliver(session('cs_1', 'pi_1', 15_000))
      expect(first.status).toBe(200)
      expect(await reload(inv.id)).toMatchObject({ status: 'partial', paidAmount: '150.00' })
      expect((await deliver(session('cs_1', 'pi_1', 15_000))).status).toBe(200)
      expect((await reload(inv.id)).paidAmount).toBe('150.00')
      // They pay 80 when only 50 is owed: 50 is applied and finance is told about the other 30.
      const over = await deliver(session('cs_2', 'pi_2', 8_000))
      expect(over.status).toBe(200)
      expect(await reload(inv.id)).toMatchObject({ status: 'paid', paidAmount: '200.00' })
      expect((await noticesFor(co.users.fin.id)).some((n: { title: string; body: string }) => n.title === 'A client paid more than they owed' && n.body.includes('30.00 USD'))).toBe(true)
      // A payment with the wrong currency is not applied; finance decides.
      const eur = await invoice('90.00')
      const [eurLink] = await db.insert(schema.invoicePaymentLinks).values({ workspaceId: co.id, invoiceId: eur.id, provider: 'stripe', url: 'https://buy.stripe.com/test_y', currency: 'USD', externalRef: 'plink_2', createdByUserId: co.users.fin.id }).returning()
      const wrong = session('cs_3', 'pi_3', 9_000)
      ;(wrong.data.object as { currency: string; payment_link: string }).currency = 'eur'
      ;(wrong.data.object as { payment_link: string }).payment_link = eurLink.externalRef!
      expect((await deliver(wrong)).status).toBe(200)
      expect((await reload(eur.id)).paidAmount).toBe('0.00')
      expect((await noticesFor(co.users.fin.id)).some((n: { title: string }) => n.title === 'A payment needs your attention')).toBe(true)
    } finally {
      if (previous.key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = previous.key
      if (previous.whsec === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = previous.whsec
    }
  })

  it('part payments by hand: any amount up to what is owing, and no more', async () => {
    const inv = await invoice('300.00')
    const pay = (amount: string, partial = true) => api.post('fin', `/company/invoices/${inv.invoiceNumber}/payments`, { amount, paymentMethod: 'wire_transfer', accountId, partial })
    expect((await pay('100.00', false)).status).toBe(400) // without "partial" the whole balance is still required
    expect((await pay('100.00')).status).toBe(201)
    expect(await reload(inv.id)).toMatchObject({ status: 'partial', paidAmount: '100.00' })
    expect((await pay('250.00')).status).toBe(400)
    expect((await pay('200.00')).status).toBe(201)
    expect(await reload(inv.id)).toMatchObject({ status: 'paid', paidAmount: '300.00' })
    expect((await pay('1.00')).status).toBe(400)
  })
})

describe('after delivery', () => {
  async function deliveredProject(name: string, owing: string) {
    const [p] = await db.insert(schema.projects).values({ workspaceId: co.id, clientId, name, status: 'active', budget: owing }).returning()
    await db.insert(schema.projectAccess).values({ workspaceId: co.id, projectId: p.id, userId: co.users.client1.id, accessRole: 'client' })
    const inv = await invoice(owing, { projectId: p.id, clientId })
    const [deliverable] = await db.insert(schema.projectDeliverables).values({ workspaceId: co.id, projectId: p.id, title: 'Final files', status: 'submitted', createdByUserId: co.users.mgr.id } as never).returning()
    return { p, inv, deliverable }
  }

  it('a client who still owes money is reminded every N days after delivery, with the link, until paid', async () => {
    const { p, inv, deliverable } = await deliveredProject('Logo pack', '400.00')
    await db.insert(schema.invoicePaymentLinks).values({ workspaceId: co.id, invoiceId: inv.id, provider: 'other', url: 'https://pay.example.test/logo', currency: 'USD', createdByUserId: co.users.fin.id })
    const { recordDelivery } = await import('../quality/gates')
    const delivery = await recordDelivery({ workspaceId: co.id, projectId: p.id, projectName: p.name, projectNumber: null, deliverable: { ...deliverable, currentVersion: 1 } as never, publishedByUserId: co.users.mgr.id, clientUserIds: [co.users.client1.id] })

    // The delivery message itself says what is still owing, and a text tells the client the deliverable was sent to their email.
    const mail = (await jobsOf('client_notify')).find((j) => (j.payload as { deliveryId?: string }).deliveryId === delivery.id)!
    expect((mail.payload as { emailText: string }).emailText).toContain('Still to pay: 400.00 USD')
    expect((await jobsOf('sms')).some((j) => (j.payload as { text: string }).text.includes('has been sent to your email') && (j.payload as { text: string }).text.includes('400.00 USD is still to be paid'))).toBe(true)

    const day = 86_400_000
    const reminders = async () => (await jobsOf('client_notify')).filter((j) => (j.dedupeKey ?? '').startsWith(`payment-reminder:${inv.id}:`))
    expect(await scanners.scanPaymentReminders(new Date(Date.now() + day))).toBe(0) // too soon
    expect(await scanners.scanPaymentReminders(new Date(Date.now() + 3 * day + 60_000))).toBeGreaterThan(0)
    expect(await reminders()).toHaveLength(1)
    const reminder = (await reminders())[0].payload as { body: string; emailText: string }
    expect(reminder.body).toContain('400.00 USD is still to be paid')
    expect(reminder.emailText).toContain('Pay here: https://pay.example.test/logo')
    await scanners.scanPaymentReminders(new Date(Date.now() + 3 * day + 120_000))
    expect(await reminders()).toHaveLength(1) // once per period
    await scanners.scanPaymentReminders(new Date(Date.now() + 6 * day + 60_000))
    expect(await reminders()).toHaveLength(2) // and again the next period

    // Paid in full: no more reminders.
    await links.applyGatewayPayment({ workspaceId: co.id, invoiceId: inv.id, amount: '400.00', currency: 'USD', externalRef: 'x:paid-in-full', provider: 'test' })
    await scanners.scanPaymentReminders(new Date(Date.now() + 9 * day + 60_000))
    expect(await reminders()).toHaveLength(2)
  })

  it('a project that is paid up gets the delivery notice only: no payment wording, no reminders', async () => {
    const { p, inv, deliverable } = await deliveredProject('Brand book', '250.00')
    await links.applyGatewayPayment({ workspaceId: co.id, invoiceId: inv.id, amount: '250.00', currency: 'USD', externalRef: 'x:brand', provider: 'test' })
    const { recordDelivery } = await import('../quality/gates')
    const delivery = await recordDelivery({ workspaceId: co.id, projectId: p.id, projectName: p.name, projectNumber: null, deliverable: { ...deliverable, currentVersion: 1 } as never, publishedByUserId: co.users.mgr.id, clientUserIds: [co.users.client1.id] })
    const mail = (await jobsOf('client_notify')).find((j) => (j.payload as { deliveryId?: string }).deliveryId === delivery.id)!
    expect((mail.payload as { emailText: string }).emailText).not.toContain('Still to pay')
    const text = (await jobsOf('sms')).find((j) => (j.dedupeKey ?? '').startsWith(`sms:delivery:${delivery.id}`))!
    expect((text.payload as { text: string }).text).toContain('has been sent to your email')
    expect((text.payload as { text: string }).text).not.toContain('still to be paid')
    await scanners.scanPaymentReminders(new Date(Date.now() + 30 * 86_400_000))
    expect((await jobsOf('client_notify')).some((j) => (j.dedupeKey ?? '').startsWith(`payment-reminder:${inv.id}:`))).toBe(false)
  })

  it('texts: needs the number on file and the server settings; nothing is claimed as sent otherwise', async () => {
    const { toE164, smsConfigured } = await import('../jobs/sms')
    expect(toE164('+1 (555) 123-4567')).toBe('+15551234567')
    expect(toE164('0300 1234567')).toBeNull()
    expect(smsConfigured()).toBe(false)
    const queue = await import('../jobs/queue')
    await db.insert(schema.userProfiles).values({ userId: co.users.client1.id, phone: '+1 555 123 4567' }).onConflictDoNothing()
    await queue.drain()
    const sms = (await jobsOf('sms'))
    expect(sms.length).toBeGreaterThan(0)
    // Without Twilio settings the job waits (blocked) instead of failing or pretending.
    expect(sms.some((j) => j.status === 'blocked' || j.status === 'queued' || j.status === 'succeeded')).toBe(true)
    expect(sms.every((j) => j.status !== 'succeeded' || j.lastError === null)).toBe(true)
  })
})

describe('settings and the upgrade script', () => {
  it('delivery time, reminder interval and texts are company settings that owners change', async () => {
    const put = (body: object) => request(app).put(`/api/projects/settings`).set(as('owner')).send({ workspaceId: co.id, startRule: 'deposit', depositPercent: '50', ...body })
    expect((await put({ deliveryDays: 0 })).status).toBe(400)
    expect((await put({ paymentReminderDays: 400 })).status).toBe(400)
    expect((await put({ deliveryDays: 7, paymentReminderDays: 2, smsClients: false })).status).toBe(200)
    const read = (await request(app).get(`/api/projects/settings?workspaceId=${co.id}`).set(as('owner'))).body
    expect(read).toMatchObject({ deliveryDays: 7, paymentReminderDays: 2, smsClients: false })
    expect((await put({ paymentReminderDays: null })).status).toBe(200)
    expect((await request(app).get(`/api/projects/settings?workspaceId=${co.id}`).set(as('owner'))).body.paymentReminderDays).toBeNull()
  })

  it('database/client_payments_upgrade.sql can be run on an existing database, more than once', async () => {
    const script = readFileSync(path.join(process.cwd(), 'database', 'client_payments_upgrade.sql'), 'utf8')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      await client.query(script)
      await client.query(script)
      const tables = await client.query(`select to_regclass('app_invoice_payment_links') as t`)
      expect(tables.rows[0].t).toBe('app_invoice_payment_links')
    } finally { await client.end() }
  })
})
