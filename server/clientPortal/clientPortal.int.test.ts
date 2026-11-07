import { createServer } from 'node:http'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { resetRateLimits } from '../middleware/rateLimit'

/** What a client sees and does in their own portal: delivered files, sending one on by email, and their invoices. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let provider: Server
const saved: Record<string, string | undefined> = {}
const mails: Array<{ raw: string }> = []
let deliveredId = ''
let draftId = ''
let projectId = ''
let accountId = ''

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(path).set(as(who, t)).send({ workspaceId: t.id, ...body })

async function connectClientMailbox(who: string) {
  const start = await post(who, '/api/connected-apps/connect', { provider: 'google', features: ['email'], appRedirect: 'bidexact://connected' })
  expect(start.status, JSON.stringify(start.body)).toBe(200)
  const state = new URL(start.body.authorizeUrl).searchParams.get('state')!
  const callback = await request(app).get(`/api/connected-apps/oauth/callback?code=good-code&state=${state}`)
  expect(callback.headers.location).toContain('status=connected')
  const accounts = (await get(who, '/api/connected-apps')).body.accounts as Array<{ id: string }>
  return accounts[0].id
}

async function newDeliverable(title: string, fileName: string, body: string) {
  const made = await post('owner', `/api/projects/${projectId}/deliverables`, { title })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const up = await request(app).post(`/api/projects/deliverables/${made.body.id}/versions?workspaceId=${co.id}`).set(as('owner'))
    .set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(fileName)).send(Buffer.from(body))
  expect(up.status, JSON.stringify(up.body)).toBe(201)
  return made.body.id as string
}

beforeAll(async () => {
  assertTestDatabase()
  const fake = express()
  fake.use(express.urlencoded({ extended: false }))
  fake.use(express.json())
  fake.post('/google/token', (req, res) => {
    if (req.body.grant_type === 'authorization_code') return res.json({ access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/gmail.send' })
    return res.json({ access_token: 'g-access', expires_in: 3600 })
  })
  fake.get('/google/userinfo', (_req, res) => res.json({ email: 'pat@buyer.example' }))
  fake.post('/google/api/gmail/v1/users/me/messages/send', (req, res) => { mails.push({ raw: Buffer.from(String(req.body.raw), 'base64url').toString('utf8') }); res.json({ id: 'm1' }) })
  provider = createServer(fake)
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', () => resolve()))
  const port = (provider.address() as { port: number }).port
  for (const key of ['CONNECTED_APPS_FAKE_BASE', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY', 'SMTP_HOST', 'SMTP_FROM']) saved[key] = process.env[key]
  process.env.CONNECTED_APPS_FAKE_BASE = `http://127.0.0.1:${port}`
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'google-client'; process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'google-secret'
  process.env.APP_URL = 'https://app.example.test'
  process.env.INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
  delete process.env.SMTP_HOST; delete process.env.SMTP_FROM

  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ClientAreaCo', { owner: 'OWNER', ann: 'EMPLOYEE', client1: 'CLIENT', client2: 'CLIENT' })
  other = await createTenant('ClientAreaOther', { boss: 'OWNER' })

  const client = await post('owner', '/api/projects/clients', { name: 'Apex Fabrication' })
  expect(client.status).toBe(201)
  const project = await post('owner', '/api/projects', { name: 'Frame detailing', clientId: client.body.id, budget: 100 })
  expect(project.status).toBe(201)
  projectId = project.body.id
  // client1 belongs to this project; client2 does not.
  expect((await post('owner', `/api/projects/${projectId}/access`, { userId: co.users.client1.id, accessRole: 'client' })).status).toBe(201)

  deliveredId = await newDeliverable('Shop drawings', 'drawings.pdf', 'PDF-1.4 drawings')
  draftId = await newDeliverable('Work in progress', 'wip.pdf', 'PDF-1.4 not yet')
  await db.update(schema.projectDeliverables).set({ status: 'submitted', clientVisibleVersion: 1, submittedAt: new Date() }).where(eq(schema.projectDeliverables.id, deliveredId))

  const ws = co.id
  const [inv1] = await db.insert(schema.financeInvoices).values({ workspaceId: ws, clientId: client.body.id, projectId, invoiceNumber: 'INV-1', issueDate: '2026-01-01', dueDate: '2026-02-01', subtotal: '1000', taxAmount: '0', totalAmount: '1000.00', paidAmount: '400.00', currency: 'USD', status: 'sent', notes: 'INTERNAL: chase hard', createdByUserId: co.users.owner.id }).returning()
  await db.insert(schema.financeInvoices).values({ workspaceId: ws, clientId: client.body.id, projectId, invoiceNumber: 'INV-2', issueDate: '2026-03-01', dueDate: '2099-01-01', subtotal: '500', taxAmount: '0', totalAmount: '500.00', paidAmount: '500.00', currency: 'USD', status: 'paid', createdByUserId: co.users.owner.id })
  await db.insert(schema.financeInvoices).values({ workspaceId: ws, clientId: client.body.id, projectId, invoiceNumber: 'INV-3', issueDate: '2026-04-01', subtotal: '99', taxAmount: '0', totalAmount: '99.00', paidAmount: '0', currency: 'USD', status: 'draft', createdByUserId: co.users.owner.id })
  await db.insert(schema.financePayments).values({ workspaceId: ws, invoiceId: inv1.id, clientId: client.body.id, amount: '400.00', currency: 'USD', paymentDate: '2026-01-20', paymentMethod: 'wire', reference: 'WIRE-77', status: 'completed', recordedByUserId: co.users.owner.id })
})

afterAll(async () => {
  await new Promise<void>((resolve) => provider.close(() => resolve()))
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
})

beforeEach(() => resetRateLimits())

describe('client files', () => {
  it('lists only what was handed over, for the projects the client belongs to', async () => {
    const mine = (await get('client1', '/api/client-portal/files')).body
    expect(mine.files).toHaveLength(1)
    expect(mine.files[0]).toMatchObject({ title: 'Shop drawings', fileName: 'drawings.pdf', version: 1, projectName: 'Frame detailing', canEmail: true })
    expect(JSON.stringify(mine)).not.toContain('storage')
    expect((await get('client2', '/api/client-portal/files')).body.files).toEqual([])
  })
  it('turns away staff and strangers', async () => {
    expect((await get('owner', '/api/client-portal/files')).status).toBe(403)
    expect((await request(app).get(`/api/client-portal/files?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
  })
})

describe('sending a delivered file on', () => {
  it('sends it from the client\'s own Gmail with the file attached, and records who got it', async () => {
    accountId = await connectClientMailbox('client1')
    const sent = await post('client1', '/api/client-portal/files/share', { deliverableId: deliveredId, accountId, to: ['Boss@Buyer.Example'], message: 'Please check these.' })
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    expect(sent.body).toMatchObject({ from: 'pat@buyer.example', to: ['boss@buyer.example'] })
    const raw = mails.at(-1)!.raw
    expect(raw).toContain('multipart/mixed')
    expect(raw).toContain('filename="drawings.pdf"')
    expect(raw).toContain(Buffer.from('PDF-1.4 drawings').toString('base64'))
    const sentList = (await get('client1', '/api/client-portal/files/sent')).body.sent
    expect(sentList).toHaveLength(1)
    expect(sentList[0]).toMatchObject({ fileName: 'drawings.pdf', to: ['boss@buyer.example'], via: 'own account' })
    expect(JSON.stringify(sentList)).not.toContain('Please check these.')
    expect((await get('client2', '/api/client-portal/files/sent')).body.sent).toEqual([])
    const audit = await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, 'client.file_shared'))
    expect(JSON.stringify(audit)).toContain('boss@buyer.example')
    expect(JSON.stringify(audit)).not.toContain('Please check these.')
  })
  it('will not send a file that was not delivered, or to a bad address, or from someone else\'s account', async () => {
    expect((await post('client1', '/api/client-portal/files/share', { deliverableId: draftId, accountId, to: ['a@b.example'] })).status).toBe(404)
    expect((await post('client2', '/api/client-portal/files/share', { deliverableId: deliveredId, to: ['a@b.example'] })).status).toBe(404)
    expect((await post('client1', '/api/client-portal/files/share', { deliverableId: deliveredId, accountId, to: ['not-an-address'] })).status).toBe(400)
    expect((await post('client1', '/api/client-portal/files/share', { deliverableId: deliveredId, accountId, to: ['a@b.example\r\nBcc: x@y.example'] })).status).toBe(400)
    expect((await post('owner', '/api/client-portal/files/share', { deliverableId: deliveredId, to: ['a@b.example'] })).status).toBe(403)
    expect((await post('client1', '/api/client-portal/files/share', { deliverableId: deliveredId, accountId: '00000000-0000-4000-8000-000000000000', to: ['a@b.example'] })).status).toBe(404)
  })
  it('says plainly when there is no mailbox and the company mail is not set up', async () => {
    const res = await post('client1', '/api/client-portal/files/share', { deliverableId: deliveredId, to: ['a@b.example'] })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('no_mail')
  })
})

describe('client finance', () => {
  it('shows invoices, payments and what is owed, without drafts or internal notes', async () => {
    const res = (await get('client1', '/api/client-portal/finance')).body
    expect(res.invoices.map((i: { number: string }) => i.number).sort()).toEqual(['INV-1', 'INV-2'])
    const inv1 = res.invoices.find((i: { number: string }) => i.number === 'INV-1')
    expect(inv1).toMatchObject({ total: '1000.00', paid: '400.00', balance: '600.00', overdue: true, projectName: 'Frame detailing' })
    expect(res.invoices.find((i: { number: string }) => i.number === 'INV-2')).toMatchObject({ balance: '0.00', status: 'paid', overdue: false })
    expect(res.summary).toEqual([{ currency: 'USD', invoiced: '1500.00', paid: '900.00', outstanding: '600.00', overdue: '600.00' }])
    expect(res.payments).toEqual([expect.objectContaining({ invoiceNumber: 'INV-1', amount: '400.00', reference: 'WIRE-77' })])
    expect(JSON.stringify(res)).not.toContain('INTERNAL')
  })
  it('offers a pay link only while money is owed, and only for active https links', async () => {
    const [inv1] = await db.select().from(schema.financeInvoices).where(and(eq(schema.financeInvoices.workspaceId, co.id), eq(schema.financeInvoices.invoiceNumber, 'INV-1')))
    const [inv2] = await db.select().from(schema.financeInvoices).where(and(eq(schema.financeInvoices.workspaceId, co.id), eq(schema.financeInvoices.invoiceNumber, 'INV-2')))
    const base = { workspaceId: inv1.workspaceId, currency: 'USD', createdByUserId: co.users.owner.id }
    await db.insert(schema.invoicePaymentLinks).values([
      { ...base, invoiceId: inv1.id, provider: 'stripe', url: 'https://buy.stripe.com/test_balance', label: 'Pay the balance', amount: '600.00' },
      { ...base, invoiceId: inv1.id, provider: 'other', url: 'https://pay.example.test/cancelled', status: 'cancelled' },
      { ...base, invoiceId: inv1.id, provider: 'other', url: 'http://insecure.example.test/x' },
      { ...base, invoiceId: inv2.id, provider: 'stripe', url: 'https://buy.stripe.com/test_paid' },
    ])
    const res = (await get('client1', '/api/client-portal/finance')).body
    const links = (n: string) => res.invoices.find((i: { number: string }) => i.number === n).payLinks
    expect(links('INV-1')).toEqual([expect.objectContaining({ url: 'https://buy.stripe.com/test_balance', label: 'Pay the balance', amount: '600.00' })])
    expect(links('INV-2')).toEqual([])
  })
  it('shows nothing to a client without a project, and refuses staff', async () => {
    expect((await get('client2', '/api/client-portal/finance')).body).toEqual({ summary: [], invoices: [], payments: [] })
    expect((await get('owner', '/api/client-portal/finance')).status).toBe(403)
  })
})
