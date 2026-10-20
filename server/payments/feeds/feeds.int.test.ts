import { randomBytes } from 'node:crypto'
import request from 'supertest'
import Stripe from 'stripe'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../../testing/fixtures'
import { airwallexSignature, genericSignature } from './adapters'
import { parseCsv } from './statementImport'

let app: import('express').Express
let db: typeof import('../../db').db
let schema: typeof import('../../db/app-schema')
let queue: typeof import('../../jobs/queue')
let co: TestTenant
let other: TestTenant
let previousKey: string | undefined

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const feed = {
  get: (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/payment-feeds${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t)),
  post: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/payment-feeds${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
  patch: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).patch(`/api/payment-feeds${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
}
const newAccount = async (balance: number, currency = 'USD') => (await request(app).post('/api/finance/company/accounts').set(as('owner')).send({ workspaceId: co.id, name: `${currency} ${Math.random().toString(36).slice(2, 6)}`, openingBalance: balance, currency })).body.id as string
const balance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
const movementRow = async (id: string) => (await db.select().from(schema.paymentMovements).where(eq(schema.paymentMovements.id, id)))[0]
const movementsOf = async (connectionId: string) => db.select().from(schema.paymentMovements).where(eq(schema.paymentMovements.connectionId, connectionId))
const connectionRow = async (id: string) => (await db.select().from(schema.paymentConnections).where(eq(schema.paymentConnections.id, id)))[0]

async function genericConnection(label = 'Relay') {
  const created = await feed.post('owner', '/connections', { provider: 'generic_webhook', label })
  expect(created.status).toBe(201)
  return { id: created.body.connection.id as string, path: created.body.webhookUrlPath as string, secret: created.body.signingSecret as string }
}
const nowSeconds = () => String(Math.floor(Date.now() / 1000))
function sendSigned(conn: { path: string; secret: string }, payload: unknown, options: { timestamp?: string; secret?: string; tamper?: boolean } = {}) {
  const body = JSON.stringify(payload)
  const timestamp = options.timestamp ?? nowSeconds()
  const signature = genericSignature(options.secret ?? conn.secret, timestamp, body)
  return request(app).post(conn.path).set('Content-Type', 'application/json').set('x-timestamp', timestamp).set('x-signature', signature).send(options.tamper ? body.replace('100.00', '999.00') : body)
}
const wire = (id: string, extra: Record<string, unknown> = {}) => ({ id, direction: 'in', amount: '100.00', currency: 'USD', method: 'wire_transfer', counterparty: 'Acme Ltd', reference: 'INV-1', occurredAt: new Date(Date.now() - 3_600_000).toISOString(), ...extra })

beforeAll(async () => {
  assertTestDatabase()
  previousKey = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../../db'))
  schema = await import('../../db/app-schema')
  queue = await import('../../jobs/queue')
  const { registerJobHandlers } = await import('../../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../../server')
  app = createApp()
  co = await createTenant('FeedCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', partner: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('FeedOther', { boss: 'OWNER' })
  // A partner: an active owner of the company who has no finance role.
  await db.insert(schema.entityOwnerships).values({ workspaceId: co.id, userId: co.users.partner.id, ownershipPercent: '10', profitSharePercent: '10', entityRole: 'partner', status: 'active' })
})
afterAll(() => { if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY; else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey })

describe('who can see and change what', () => {
  it('finance, owners and partners can read the money history; employees, clients and strangers cannot', async () => {
    for (const who of ['owner', 'fin', 'partner']) expect((await feed.get(who, '/movements')).status).toBe(200)
    for (const who of ['ann', 'client1']) expect((await feed.get(who, '/movements')).status).toBe(403)
    expect((await request(app).get(`/api/payment-feeds/movements?workspaceId=${co.id}`)).status).toBe(401)
    expect((await request(app).get(`/api/payment-feeds/movements?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await feed.get('partner', '/summary')).status).toBe(200)
    expect((await feed.get('partner', '/audit/verify')).body.ok).toBe(true)
  })

  it('is honest about which providers have a live connection', async () => {
    const res = await feed.get('owner', '/providers')
    const byId = Object.fromEntries(res.body.providers.map((p: { id: string }) => [p.id, p]))
    expect(res.body.secretStorageAvailable).toBe(true)
    for (const id of ['stripe', 'airwallex', 'generic_webhook']) expect(byId[id].webhook).toBe(true)
    for (const id of ['wise', 'mercury', 'paypal', 'payoneer', 'bank']) { expect(byId[id].webhook).toBe(false); expect(byId[id].status).toMatch(/No live (connection|bank connection)/) }
    expect(byId.stripe.status).toMatch(/not yet run against a live Stripe account/)
  })

  it('only integration managers connect providers; finance staff handle movements but cannot add or rotate connections', async () => {
    expect((await feed.post('fin', '/connections', { provider: 'wise', label: 'Wise' })).status).toBe(403)
    expect((await feed.post('partner', '/connections', { provider: 'wise', label: 'Wise' })).status).toBe(403)
    expect((await feed.post('owner', '/connections', { provider: 'wise', label: '' })).status).toBe(400)
    expect((await feed.post('owner', '/connections', { provider: 'dogecoin', label: 'x' })).status).toBe(400)
    expect((await feed.post('owner', '/connections', { provider: 'manual', label: 'x' })).status).toBe(400)
    expect((await feed.post('owner', '/connections', { provider: 'stripe', label: 'Stripe' })).status).toBe(400) // needs the signing secret
  })
})

describe('connections and their secrets', () => {
  it('shows the webhook address and our signing secret once, and keeps only a hash and ciphertext', async () => {
    const conn = await genericConnection('Secrets check')
    expect(conn.path).toMatch(/^\/api\/payment-webhooks\/[A-Za-z0-9_-]{30,}$/)
    expect(conn.secret).toMatch(/^[0-9a-f]{64}$/)
    const row = await connectionRow(conn.id)
    const token = conn.path.split('/').pop()!
    expect(row.webhookTokenHash).not.toContain(token)
    expect(row.webhookTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(row.webhookSecretEncrypted).toMatch(/^v1:/)
    expect(row.webhookSecretEncrypted).not.toContain(conn.secret)
    for (const who of ['owner', 'fin', 'partner']) {
      const text = JSON.stringify((await feed.get(who, '/connections')).body)
      expect(text).not.toContain(conn.secret)
      expect(text).not.toContain(token)
      expect(text).not.toContain('webhookTokenHash')
    }
    const listed = (await feed.get('fin', '/connections')).body.connections.find((c: { id: string }) => c.id === conn.id)
    expect(listed).toMatchObject({ provider: 'generic_webhook', receivesWebhooks: true, hasSecret: true })
  })

  it('creates statement-only connections (Wise, Mercury, PayPal, Payoneer, bank) without any webhook or secret', async () => {
    for (const provider of ['wise', 'mercury', 'paypal', 'payoneer', 'bank']) {
      const res = await feed.post('owner', '/connections', { provider, label: `${provider} account` })
      expect(res.status).toBe(201)
      expect(res.body.webhookUrlPath).toBeNull()
      expect(res.body.signingSecret).toBeNull()
      expect(res.body.connection).toMatchObject({ receivesWebhooks: false, hasSecret: false })
    }
  })

  it('rotating makes the old address stop working at once and the new one work', async () => {
    const conn = await genericConnection('Rotate me')
    expect((await sendSigned(conn, wire('rot-1'))).status).toBe(200)
    expect((await feed.post('fin', `/connections/${conn.id}/rotate`)).status).toBe(403)
    const rotated = await feed.post('owner', `/connections/${conn.id}/rotate`)
    expect(rotated.status).toBe(200)
    expect((await sendSigned(conn, wire('rot-2'))).status).toBe(404) // old address
    const fresh = { path: rotated.body.webhookUrlPath as string, secret: rotated.body.signingSecret as string }
    expect(fresh.secret).not.toBe(conn.secret)
    expect((await sendSigned(fresh, wire('rot-2'))).status).toBe(200)
    expect((await sendSigned({ path: fresh.path, secret: conn.secret }, wire('rot-3'))).status).toBe(400) // old secret
  })

  it('a disabled connection stops receiving; other companies cannot touch it', async () => {
    const conn = await genericConnection('Disable me')
    expect((await feed.patch('owner', `/connections/${conn.id}`, { status: 'disabled' })).status).toBe(200)
    expect((await sendSigned(conn, wire('dis-1'))).status).toBe(404)
    expect((await feed.patch('owner', `/connections/${conn.id}`, { status: 'active' })).status).toBe(200)
    expect((await sendSigned(conn, wire('dis-1'))).status).toBe(200)
    expect((await request(app).patch(`/api/payment-feeds/connections/${conn.id}`).set(as('boss', other)).send({ workspaceId: other.id, label: 'Hijack' })).status).toBe(404)
  })
})

describe('signed webhooks (our format)', () => {
  it('records a valid signed delivery once; a repeat changes nothing', async () => {
    const conn = await genericConnection('Dedupe')
    const first = await sendSigned(conn, wire('ev-1'))
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ received: true, recorded: 1, duplicates: 0 })
    const again = await sendSigned(conn, wire('ev-1'))
    expect(again.body).toMatchObject({ recorded: 0, duplicates: 1 })
    expect(await movementsOf(conn.id)).toHaveLength(1)
    expect((await movementsOf(conn.id))[0]).toMatchObject({ amount: '100.00', currency: 'USD', direction: 'in', source: 'webhook', matchState: 'unmatched', method: 'wire_transfer', provider: 'generic_webhook' })
    expect((await connectionRow(conn.id)).lastEventAt).toBeTruthy()
  })

  it('refuses a wrong signature, a tampered body and a stale timestamp, stores nothing, and notes the failure', async () => {
    const conn = await genericConnection('Forgery')
    expect((await sendSigned(conn, wire('bad-1'), { secret: 'not-the-secret-not-the-secret-not-the-secret-0000' })).status).toBe(400)
    expect((await sendSigned(conn, wire('bad-2'), { tamper: true })).status).toBe(400)
    const old = String(Math.floor(Date.now() / 1000) - 3600)
    expect((await sendSigned(conn, wire('bad-3'), { timestamp: old })).status).toBe(400)
    const noHeaders = await request(app).post(conn.path).set('Content-Type', 'application/json').send(JSON.stringify(wire('bad-4')))
    expect(noHeaders.status).toBe(400)
    expect(await movementsOf(conn.id)).toHaveLength(0)
    expect((await connectionRow(conn.id)).lastError).toMatch(/signature check/)
    expect((await request(app).post('/api/payment-webhooks/this-token-does-not-exist-anywhere-0000').set('Content-Type', 'application/json').send('{}')).status).toBe(404)
  })

  it('validates what a correctly signed delivery says', async () => {
    const conn = await genericConnection('Validation')
    const bad = async (patch: Record<string, unknown>) => (await sendSigned(conn, wire('v-' + Math.random(), patch))).status
    expect(await bad({ amount: '-5' })).toBe(422)
    expect(await bad({ amount: '0' })).toBe(422)
    expect(await bad({ amount: '1.234' })).toBe(422)
    expect(await bad({ currency: 'dollars' })).toBe(422)
    expect(await bad({ currency: 'KWD' })).toBe(422) // three decimal places: not supported
    expect(await bad({ direction: 'sideways' })).toBe(422)
    expect(await bad({ occurredAt: 'yesterday' })).toBe(422)
    expect(await bad({ occurredAt: new Date(Date.now() + 5 * 86_400_000).toISOString() })).toBe(422)
    expect(await bad({ id: '' })).toBe(422)
    expect((await sendSigned(conn, { movements: [] })).status).toBe(422)
    expect((await sendSigned(conn, { movements: Array.from({ length: 101 }, (_, i) => wire(`many-${i}`)) })).status).toBe(422)
    expect(await movementsOf(conn.id)).toHaveLength(0)
  })

  it('takes a batch, and lets a pending movement become final but never changes a handled one', async () => {
    const conn = await genericConnection('Batch')
    const batch = await sendSigned(conn, { movements: [wire('b-1'), wire('b-2', { direction: 'out', amount: '40.00' }), wire('b-3', { status: 'pending' })] })
    expect(batch.body).toMatchObject({ recorded: 3 })
    const moved = await sendSigned(conn, wire('b-3', { status: 'succeeded' }))
    expect(moved.body).toMatchObject({ recorded: 0, updated: 1 })
    expect((await movementsOf(conn.id)).find((m: { externalId: string }) => m.externalId === 'b-3')!.status).toBe('succeeded')
    const account = await newAccount(0)
    const target = (await movementsOf(conn.id)).find((m: { externalId: string }) => m.externalId === 'b-1')!
    expect((await feed.post('fin', `/movements/${target.id}/post`, { action: 'other_income', accountId: account })).status).toBe(200)
    const later = await sendSigned(conn, wire('b-1', { amount: '555.00' }))
    expect(later.body).toMatchObject({ recorded: 0, duplicates: 1 })
    expect((await movementRow(target.id)).amount).toBe('100.00')
  })
})

describe('Stripe and Airwallex deliveries', () => {
  it('Stripe: a correctly signed successful payment is recorded in the right units; bad or stale signatures are refused', async () => {
    const secret = 'whsec_test_secret_for_feeds_1234567890'
    const created = await feed.post('owner', '/connections', { provider: 'stripe', label: 'Stripe main', secret })
    expect(created.status).toBe(201)
    const path = created.body.webhookUrlPath as string
    const event = (id: string, amount: number, currency: string, type = 'payment_intent.succeeded') => JSON.stringify({ id: `evt_${id}`, type, created: Math.floor(Date.now() / 1000) - 60, data: { object: { id: `pi_${id}`, amount_received: amount, currency, description: 'Invoice INV-77', receipt_email: 'buyer@example.test', metadata: { referenceId: 'INV-77' }, payment_method_types: ['card'], created: Math.floor(Date.now() / 1000) - 60 } } })
    const deliver = (payload: string, options: { secret?: string; timestamp?: number } = {}) =>
      request(app).post(path).set('Content-Type', 'application/json').set('stripe-signature', Stripe.webhooks.generateTestHeaderString({ payload, secret: options.secret ?? secret, timestamp: options.timestamp })).send(payload)
    const ok = await deliver(event('a1', 1234, 'usd'))
    expect(ok.status).toBe(200)
    expect(ok.body.recorded).toBe(1)
    const [stored] = await movementsOf(created.body.connection.id)
    expect(stored).toMatchObject({ externalId: 'pi_a1', amount: '12.34', currency: 'USD', method: 'card', reference: 'INV-77', direction: 'in', provider: 'stripe' })
    expect((stored.details as { feeReported: boolean }).feeReported).toBe(false)
    expect((await deliver(event('a1', 1234, 'usd'))).body.duplicates).toBe(1)
    expect((await deliver(event('a2', 5000, 'jpy'))).status).toBe(200)
    expect((await movementsOf(created.body.connection.id)).find((m: { externalId: string }) => m.externalId === 'pi_a2')).toMatchObject({ amount: '5000.00', currency: 'JPY' })
    const ignored = await deliver(event('a3', 100, 'usd', 'customer.created'))
    expect(ignored.status).toBe(200)
    expect(ignored.body).toMatchObject({ recorded: 0 })
    expect((await deliver(event('a4', 100, 'usd'), { secret: 'whsec_somebody_else_entirely_0000000000' })).status).toBe(400)
    expect((await deliver(event('a5', 100, 'usd'), { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(400)
    expect((await deliver(event('a6', 100, 'kwd'))).status).toBe(422)
    expect(await movementsOf(created.body.connection.id)).toHaveLength(2)
  })

  it('Airwallex: the documented signature (timestamp then body, HMAC-SHA256 hex) is checked, and the payment is recorded', async () => {
    const secret = 'airwallex-webhook-secret-for-tests'
    const created = await feed.post('owner', '/connections', { provider: 'airwallex', label: 'Airwallex', secret })
    const path = created.body.webhookUrlPath as string
    const payload = JSON.stringify({ id: 'evt-1', name: 'payment_intent.succeeded', createdAt: new Date(Date.now() - 60_000).toISOString(), data: { object: { id: 'int_abc', amount: 250.5, currency: 'EUR', merchant_order_id: 'INV-9' } } })
    const deliver = (options: { secret?: string; timestamp?: string; body?: string } = {}) => {
      const timestamp = options.timestamp ?? String(Date.now())
      const body = options.body ?? payload
      return request(app).post(path).set('Content-Type', 'application/json').set('x-timestamp', timestamp).set('x-signature', airwallexSignature(options.secret ?? secret, timestamp, payload)).send(body)
    }
    const ok = await deliver()
    expect(ok.status).toBe(200)
    expect((await movementsOf(created.body.connection.id))[0]).toMatchObject({ externalId: 'int_abc', amount: '250.50', currency: 'EUR', reference: 'INV-9', provider: 'airwallex' })
    expect((await deliver()).body.duplicates).toBe(1)
    expect((await deliver({ secret: 'wrong-secret-wrong-secret' })).status).toBe(400)
    expect((await deliver({ timestamp: String(Date.now() - 3_600_000) })).status).toBe(400)
    expect((await deliver({ body: payload.replace('250.5', '999.5') })).status).toBe(400)
  })
})

describe('statement import (Wise, Mercury, PayPal, Payoneer and banks)', () => {
  const csv = [
    'Date,Description,Amount,Currency,Counterparty,Reference',
    '2026-03-01,"Payment from Acme, Inc",1500.00,USD,Acme Inc,INV-100',
    '2026-03-02,Office rent,-800.00,USD,Landlord,',
    '2026-03-03,"Consulting ""Q1""","1,250.50",USD,Beta LLC,INV-101',
  ].join('\n')

  it('imports a statement, signs the direction from the amount, and importing it again adds nothing', async () => {
    const conn = (await feed.post('owner', '/connections', { provider: 'mercury', label: 'Mercury checking' })).body.connection.id as string
    const first = await feed.post('fin', `/connections/${conn}/import`, { csv })
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ rows: 3, created: 3, duplicates: 0 })
    const stored = await movementsOf(conn)
    expect(stored.map((m: { direction: string; amount: string }) => `${m.direction} ${m.amount}`).sort()).toEqual(['in 1250.50', 'in 1500.00', 'out 800.00'])
    expect(stored.find((m: { description: string | null }) => m.description === 'Consulting "Q1"')).toBeTruthy()
    expect(stored.every((m: { source: string; importBatchId: string | null }) => m.source === 'import' && m.importBatchId)).toBe(true)
    const again = await feed.post('fin', `/connections/${conn}/import`, { csv })
    expect(again.body).toMatchObject({ created: 0, duplicates: 3 })
    expect(await movementsOf(conn)).toHaveLength(3)
  })

  it('refuses the WHOLE file if any line is wrong, naming the lines, and stores nothing', async () => {
    const conn = (await feed.post('owner', '/connections', { provider: 'wise', label: 'Wise GBP' })).body.connection.id as string
    const bad = ['Date,Description,Amount,Currency', '2026-03-01,Fine,10.00,GBP', '03/04/2026,Ambiguous date,10.00,GBP', '2026-03-05,Bad amount,ten,GBP', '2026-03-06,Zero,0.00,GBP', '2026-03-07,Bad currency,5.00,POUNDS'].join('\n')
    const res = await feed.post('fin', `/connections/${conn}/import`, { csv: bad })
    expect(res.status).toBe(422)
    expect(res.body.errors.map((e: { line: number }) => e.line)).toEqual([3, 4, 5, 6])
    expect(res.body.errors[0].message).toMatch(/not an ISO date/)
    expect(await movementsOf(conn)).toHaveLength(0)
  })

  it('understands debit/credit columns, a default currency, a BOM, alias headers and ids; identical rows are kept apart but not doubled on re-import', async () => {
    const conn = (await feed.post('owner', '/connections', { provider: 'bank', label: 'Bank GBP' })).body.connection.id as string
    const bank = '﻿Booking Date,Details,Money out,Money in\r\n2026-04-01T09:30:00Z,Card payment,12.00,\r\n2026-04-01T09:30:00Z,Card payment,12.00,\r\n2026-04-02,Salary,,2500.00\r\n'
    const res = await feed.post('fin', `/connections/${conn}/import`, { csv: bank, defaultCurrency: 'gbp' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ rows: 3, created: 3 })
    expect((await movementsOf(conn)).filter((m: { direction: string }) => m.direction === 'out')).toHaveLength(2)
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: bank, defaultCurrency: 'GBP' })).body).toMatchObject({ created: 0, duplicates: 3 })
    const noCurrency = await feed.post('fin', `/connections/${conn}/import`, { csv: bank })
    expect(noCurrency.status).toBe(422)
    expect(noCurrency.body.error).toMatch(/currency/i)
    const withIds = await feed.post('fin', `/connections/${conn}/import`, { csv: 'Transaction ID,Date,Amount,Currency\nTX-1,2026-05-01,5.00,GBP\nTX-1,2026-05-02,6.00,GBP' })
    expect(withIds.status).toBe(422)
    expect(withIds.body.errors[0].message).toMatch(/already appears on line 2/)
  })

  it('refuses unreadable, oversize or empty input, and anyone without finance rights', async () => {
    const conn = (await feed.post('owner', '/connections', { provider: 'paypal', label: 'PayPal' })).body.connection.id as string
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: '' })).status).toBe(400)
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: 'Date\n2026-01-01' })).status).toBe(422)
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: `Date,Amount,Currency\n"2026-01-01,5,USD` })).status).toBe(422)
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: `Date,Amount,Currency\n${'2026-01-01,1.00,USD\n'.repeat(5001)}` })).status).toBe(422)
    expect((await feed.post('fin', `/connections/${conn}/import`, { csv: 'x'.repeat(2 * 1024 * 1024 + 10) })).status).toBe(413)
    expect((await feed.post('ann', `/connections/${conn}/import`, { csv })).status).toBe(403)
    expect((await feed.post('partner', `/connections/${conn}/import`, { csv })).status).toBe(403)
    expect((await request(app).post(`/api/payment-feeds/connections/${conn}/import`).set(as('boss', other)).send({ workspaceId: other.id, csv })).status).toBe(404)
    expect(await movementsOf(conn)).toHaveLength(0)
  })

  it('manual entries go to a built-in Manual connection', async () => {
    const res = await feed.post('fin', '/movements', { direction: 'in', amount: '75.00', currency: 'USD', method: 'cash', counterparty: 'Walk-in client', occurredAt: '2026-03-10', reference: 'CASH-1' })
    expect(res.status).toBe(201)
    expect(await movementRow(res.body.id)).toMatchObject({ source: 'manual', provider: 'manual', method: 'cash', matchState: 'unmatched' })
    expect((await feed.post('fin', '/movements', { direction: 'in', amount: 'lots', currency: 'USD', occurredAt: '2026-03-10' })).status).toBe(422)
    expect((await feed.post('ann', '/movements', { direction: 'in', amount: '1.00', currency: 'USD', occurredAt: '2026-03-10' })).status).toBe(403)
  })
})

describe('putting a movement into the books', () => {
  let conn: { id: string; path: string; secret: string }
  const receive = async (id: string, extra: Record<string, unknown> = {}) => {
    expect((await sendSigned(conn, wire(id, extra))).status).toBe(200)
    return (await movementsOf(conn.id)).find((m: { externalId: string }) => m.externalId === id)!.id as string
  }
  beforeAll(async () => { conn = await genericConnection('Books') })

  it('income: debits the bank by the net amount, credits income, records the fee, and the books stay in step', async () => {
    const account = await newAccount(1000)
    const id = await receive('inc-1', { amount: '200.00', fee: '5.00' })
    expect((await feed.post('ann', `/movements/${id}/post`, { action: 'other_income', accountId: account })).status).toBe(403)
    expect((await feed.post('partner', `/movements/${id}/post`, { action: 'other_income', accountId: account })).status).toBe(403)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'other_income' })).status).toBe(400) // which account?
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'other_income', accountId: await newAccount(10, 'EUR') })).status).toBe(400) // wrong currency
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'nonsense', accountId: account })).status).toBe(400)
    const done = await feed.post('fin', `/movements/${id}/post`, { action: 'other_income', accountId: account })
    expect(done.status).toBe(200)
    expect(await balance(account)).toBe(1195)
    const [entry] = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, done.body.journalEntryId))
    const lines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, entry.id))
    expect(lines.reduce((t: number, l: { debit: string }) => t + Number(l.debit), 0)).toBeCloseTo(200, 2)
    expect(lines.reduce((t: number, l: { credit: string }) => t + Number(l.credit), 0)).toBeCloseTo(200, 2)
    expect(await movementRow(id)).toMatchObject({ matchState: 'matched', accountId: account, handledByUserId: co.users.fin.id })
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'other_income', accountId: account })).status).toBe(409)
    expect(await balance(account)).toBe(1195)
    const { reconcile } = await import('../../ledger/service')
    expect((await reconcile(co.id)).every((r: { inStep: boolean | null }) => r.inStep !== false)).toBe(true)
  })

  it('an invoice: marks it paid through the same path as a manual payment, using the provider\'s real fee', async () => {
    const account = await newAccount(0)
    const [invoice] = await db.insert(schema.financeInvoices).values({ workspaceId: co.id, invoiceNumber: 'FEED-INV-1', issueDate: '2026-03-01', subtotal: '300.00', totalAmount: '300.00', currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id }).returning()
    const id = await receive('inv-1', { amount: '300.00', fee: '8.70', method: 'card', reference: 'FEED-INV-1' })
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'invoice', accountId: account })).status).toBe(400) // which invoice?
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'invoice', accountId: account, invoiceNumber: 'NOPE' })).status).toBe(404)
    const wrongAmount = await receive('inv-short', { amount: '299.00' })
    expect((await feed.post('fin', `/movements/${wrongAmount}/post`, { action: 'invoice', accountId: account, invoiceNumber: 'FEED-INV-1' })).status).toBe(409)
    expect((await movementRow(wrongAmount)).matchState).toBe('unmatched')
    const done = await feed.post('fin', `/movements/${id}/post`, { action: 'invoice', accountId: account, invoiceNumber: 'FEED-INV-1' })
    expect(done.status).toBe(200)
    expect((await db.select().from(schema.financeInvoices).where(eq(schema.financeInvoices.id, invoice.id)))[0]).toMatchObject({ status: 'paid', paidAmount: '300.00' })
    expect(await balance(account)).toBeCloseTo(291.3, 2)
    const payment = (await db.select().from(schema.financePayments).where(eq(schema.financePayments.invoiceId, invoice.id)))[0]
    expect(payment).toMatchObject({ paymentMethod: 'credit_card', amount: '300.00' })
    expect(JSON.parse(payment.notes as string)).toMatchObject({ stripeFee: '8.70', feeSource: 'provider' })
    expect(await movementRow(id)).toMatchObject({ matchState: 'matched', invoiceId: invoice.id })
    const another = await receive('inv-again', { amount: '300.00' })
    expect((await feed.post('fin', `/movements/${another}/post`, { action: 'invoice', accountId: account, invoiceNumber: 'FEED-INV-1' })).status).toBe(409) // already paid
    const outgoing = await receive('inv-out', { direction: 'out', amount: '300.00' })
    expect((await feed.post('fin', `/movements/${outgoing}/post`, { action: 'invoice', accountId: account, invoiceNumber: 'FEED-INV-1' })).status).toBe(400)
  })

  it('money out with no approval: needs a reason, enough money in the account, and is flagged as having no approval on record', async () => {
    const account = await newAccount(100)
    const id = await receive('out-1', { direction: 'out', amount: '60.00', fee: '1.00', counterparty: 'Courier Co', description: 'Courier' })
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'expense', accountId: account })).status).toBe(400) // reason required
    const poor = await newAccount(10)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'expense', accountId: poor, note: 'Urgent courier' })).status).toBe(409)
    expect(await balance(poor)).toBe(10)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'expense', accountId: account, note: 'Urgent courier, no request was raised' })).status).toBe(200)
    expect(await balance(account)).toBe(39)
    const record = (await feed.get('partner', `/movements/${id}/record`)).body
    expect(record.howApproved.kind).toBe('no_approval_on_record')
    expect(record.handledBy).toMatchObject({ note: 'Urgent courier, no request was raised' })
    const incoming = await receive('out-wrong-way', { amount: '5.00' })
    expect((await feed.post('fin', `/movements/${incoming}/post`, { action: 'expense', accountId: account, note: 'x y z' })).status).toBe(400)
  })

  it('money out WITH approval: links to the approved payment request and shows who approved it', async () => {
    const account = await newAccount(500)
    const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'payment', riskClass: 'high', currency: 'USD', name: 'Feed payments', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 1000 })
    expect(policy.status).toBe(201)
    const made = await request(app).post('/api/payments/requests').set(as('ann')).send({ workspaceId: co.id, payeeName: 'Print Shop', purpose: 'Flyers', amount: 120, currency: 'USD', category: 'office' })
    expect(made.status).toBe(201)
    const requestId = made.body.paymentRequest?.id ?? made.body.request?.id ?? made.body.id
    const approvalId = made.body.approvalRequestId ?? (await db.select().from(schema.paymentRequests).where(eq(schema.paymentRequests.id, requestId)))[0].approvalRequestId
    const id = await receive('out-approved', { direction: 'out', amount: '120.00', counterparty: 'Print Shop' })
    // Not approved yet: it cannot explain a payment.
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'payment_request', paymentRequestId: requestId })).status).toBe(409)
    expect((await request(app).post(`/api/approvals/requests/${approvalId}/decide`).set(as('owner')).send({ workspaceId: co.id, decision: 'approve' })).status).toBe(200)
    await queue.drain(new Date())
    const wrongSize = await receive('out-different', { direction: 'out', amount: '121.00' })
    expect((await feed.post('fin', `/movements/${wrongSize}/post`, { action: 'payment_request', paymentRequestId: requestId })).status).toBe(409)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'payment_request', paymentRequestId: requestId })).status).toBe(200)
    const second = await receive('out-approved-2', { direction: 'out', amount: '120.00' })
    expect((await feed.post('fin', `/movements/${second}/post`, { action: 'payment_request', paymentRequestId: requestId })).status).toBe(409) // one payment per request

    const record = (await feed.get('partner', `/movements/${id}/record`)).body
    expect(record.howApproved.kind).toBe('payment_request')
    expect(record.howApproved).toMatchObject({ payee: 'Print Shop', purpose: 'Flyers' })
    expect(JSON.stringify(record.howApproved.approval)).toContain('owner')
    expect(record.howApproved.approval.requestedBy.userId).toBe(co.users.ann.id)
    expect(record.howApproved.approval.stages[0].approvers.some((a: { userId: string; decision?: string }) => a.userId === co.users.owner.id)).toBe(true)
    expect(account).toBeTruthy()
  })

  it('ignoring needs a reason, is final, and shows in the record', async () => {
    const id = await receive('ign-1', { amount: '1.00' })
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'ignore' })).status).toBe(400)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'ignore', note: 'Test payment from the provider dashboard' })).status).toBe(200)
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'ignore', note: 'again please' })).status).toBe(409)
    const record = (await feed.get('partner', `/movements/${id}/record`)).body
    expect(record.howApproved).toMatchObject({ kind: 'ignored', note: 'Test payment from the provider dashboard' })
  })

  it('a pending movement cannot be posted', async () => {
    const id = await receive('pend-1', { status: 'pending' })
    expect((await feed.post('fin', `/movements/${id}/post`, { action: 'other_income', accountId: await newAccount(0) })).status).toBe(409)
  })
})

describe('the history partners can check', () => {
  it('lists movements with how they were paid and approved, filters, pages, and summarises per currency', async () => {
    const all = await feed.get('partner', '/movements?limit=200')
    expect(all.status).toBe(200)
    expect(all.body.movements.length).toBeGreaterThan(10)
    const sample = all.body.movements[0]
    for (const key of ['provider', 'connectionLabel', 'method', 'source', 'matchState', 'amount', 'currency', 'occurredAt']) expect(sample).toHaveProperty(key)
    expect(JSON.stringify(all.body)).not.toMatch(/webhookSecret|webhookToken/)
    const outs = (await feed.get('partner', '/movements?direction=out&limit=200')).body.movements
    expect(outs.length).toBeGreaterThan(0)
    expect(outs.every((m: { direction: string }) => m.direction === 'out')).toBe(true)
    expect(outs.map((m: { approval: string | null }) => m.approval)).toEqual(expect.arrayContaining(['approved_request', 'none_on_record']))
    const unmatched = (await feed.get('partner', '/movements?state=unmatched&limit=200')).body.movements
    expect(unmatched.every((m: { matchState: string }) => m.matchState === 'unmatched')).toBe(true)
    const page = await feed.get('partner', '/movements?limit=3&offset=0')
    const next = await feed.get('partner', '/movements?limit=3&offset=3')
    expect(page.body.movements).toHaveLength(3)
    expect(page.body.movements.map((m: { id: string }) => m.id)).not.toEqual(next.body.movements.map((m: { id: string }) => m.id))
    expect((await feed.get('partner', '/movements?provider=airwallex')).body.movements.every((m: { provider: string }) => m.provider === 'airwallex')).toBe(true)
    const summary = (await feed.get('partner', '/summary')).body.byCurrency
    expect(summary.map((s: { currency: string }) => s.currency)).toEqual([...summary.map((s: { currency: string }) => s.currency)].sort())
    expect(summary.find((s: { currency: string }) => s.currency === 'USD')).toMatchObject({ unmatched: expect.any(Number) })
  })

  it('a record shows the provider, method, source, reference, who handled it, the ledger lines and every audit event, in order', async () => {
    const matched = (await feed.get('partner', '/movements?state=matched&direction=in&limit=200')).body.movements.find((m: { invoiceNumber: string | null }) => m.invoiceNumber === 'FEED-INV-1')
    expect(matched).toBeTruthy()
    const record = (await feed.get('partner', `/movements/${matched.id}/record`)).body
    expect(record.howPaid).toMatchObject({ provider: 'Signed webhook (any source)', method: 'card', source: 'webhook', providerReference: 'inv-1', feeReported: true })
    expect(record.howPaid.evidenceHash).toMatch(/^[0-9a-f]{64}$/)
    expect(record.howApproved).toMatchObject({ kind: 'invoice', invoiceNumber: 'FEED-INV-1', invoiceStatus: 'paid' })
    expect(record.handledBy.name).toBeTruthy()
    expect(record.ledger.lines.length).toBeGreaterThanOrEqual(2)
    const actions = record.auditTrail.map((e: { action: string }) => e.action)
    expect(actions).toEqual(['payment_movement.received', 'payment_movement.matched'])
    expect(record.auditTrail[0].by).toBe('the system')
    expect(record.auditTrail[1].by).toBe(record.handledBy.name)
    expect(record.auditTrail[0].sequence).toBeLessThan(record.auditTrail[1].sequence)
    expect((await feed.get('ann', `/movements/${matched.id}/record`)).status).toBe(403)
    expect((await request(app).get(`/api/payment-feeds/movements/${matched.id}/record?workspaceId=${other.id}`).set(as('boss', other))).status).toBe(404)
  })

  it('an unhandled movement says it is waiting for finance', async () => {
    const waiting = (await feed.get('partner', '/movements?state=unmatched&direction=in&limit=200')).body.movements[0]
    const record = (await feed.get('partner', `/movements/${waiting.id}/record`)).body
    expect(record.howApproved.kind).toBe('awaiting_review')
  })

  it('the audit chain still verifies after all of this, and a partner can run the check', async () => {
    const result = await feed.get('partner', '/audit/verify')
    expect(result.body.ok).toBe(true)
    expect(result.body.checked).toBeGreaterThan(20)
  })
})


describe('match suggestions', () => {
  it('suggest an invoice by reference or by a unique amount, a payment request by amount and payee, and never guess', async () => {
    const conn = await genericConnection('Suggestions')
    const make = async (id: string, extra: Record<string, unknown>) => {
      expect((await sendSigned(conn, wire(id, extra))).status).toBe(200)
      return (await movementsOf(conn.id)).find((m: { externalId: string }) => m.externalId === id)!.id as string
    }
    const invoice = (invoiceNumber: string, total: string) => db.insert(schema.financeInvoices).values({ workspaceId: co.id, invoiceNumber, issueDate: '2026-03-01', subtotal: total, totalAmount: total, currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id })
    await invoice('SUG-1', '410.00'); await invoice('SUG-2', '77.00'); await invoice('SUG-3', '77.00'); await invoice('SUG-4', '910.00')
    await db.insert(schema.paymentRequests).values([
      { workspaceId: co.id, requesterUserId: co.users.ann.id, payeeName: 'Print Shop Ltd', amount: '333.00', currency: 'USD', purpose: 'Flyers', status: 'approved' },
      { workspaceId: co.id, requesterUserId: co.users.ann.id, payeeName: 'Courier Co', amount: '55.00', currency: 'USD', purpose: 'Parcels', status: 'paid' },
      { workspaceId: co.id, requesterUserId: co.users.ann.id, payeeName: 'Other Vendor', amount: '55.00', currency: 'USD', purpose: 'Other', status: 'approved' },
      { workspaceId: co.id, requesterUserId: co.users.ann.id, payeeName: 'Rejected Vendor', amount: '12.00', currency: 'USD', purpose: 'No', status: 'rejected' },
    ])
    const byRef = await make('s-ref', { amount: '410.00', reference: 'sug-1' })
    const byAmount = await make('s-amount', { amount: '910.00', reference: 'something else' })
    const ambiguous = await make('s-ambiguous', { amount: '77.00', reference: 'unrelated' })
    const wrongCurrency = await make('s-eur', { amount: '410.00', currency: 'EUR', reference: 'SUG-1' })
    const refButWrongAmount = await make('s-ref-short', { amount: '400.00', reference: 'SUG-1' })
    const outPayee = await make('s-out-payee', { direction: 'out', amount: '55.00', counterparty: 'Courier Co' })
    const outOnly = await make('s-out-only', { direction: 'out', amount: '333.00', counterparty: 'Someone unrelated' })
    const outRejected = await make('s-out-rejected', { direction: 'out', amount: '12.00', counterparty: 'Rejected Vendor' })
    const outAmbiguous = await make('s-out-ambiguous', { direction: 'out', amount: '55.00', counterparty: 'Nobody' })

    const list = (await feed.get('fin', `/movements?connectionId=${conn.id}&limit=200`)).body.movements as Array<{ id: string; suggestion: { kind: string; invoiceNumber?: string; payee?: string; why: string } | null }>
    const suggestion = (id: string) => list.find((m) => m.id === id)!.suggestion
    expect(suggestion(byRef)).toMatchObject({ kind: 'invoice', invoiceNumber: 'SUG-1' })
    expect(suggestion(byRef)!.why).toMatch(/reference is this invoice number and the amount matches/)
    expect(suggestion(byAmount)).toMatchObject({ kind: 'invoice', invoiceNumber: 'SUG-4' })
    expect(suggestion(ambiguous)).toBeNull() // two unpaid invoices for 77.00: that would be a guess
    expect(suggestion(wrongCurrency)).toBeNull()
    expect(suggestion(refButWrongAmount)).toMatchObject({ kind: 'invoice', invoiceNumber: 'SUG-1' })
    expect(suggestion(refButWrongAmount)!.why).toMatch(/but the invoice is for 410.00/)
    expect(suggestion(outPayee)).toMatchObject({ kind: 'payment_request', payee: 'Courier Co' })
    expect(suggestion(outOnly)).toMatchObject({ kind: 'payment_request', payee: 'Print Shop Ltd' })
    expect(suggestion(outRejected)).toBeNull() // a rejected request explains nothing
    expect(suggestion(outAmbiguous)).toBeNull() // two requests for 55.00 and no payee to tell them apart

    // Once finance has handled a movement it has no suggestion, and a request already used is not offered again.
    const account = await newAccount(0)
    expect((await feed.post('fin', `/movements/${byAmount}/post`, { action: 'other_income', accountId: account })).status).toBe(200)
    const printRequest = (await db.select().from(schema.paymentRequests).where(eq(schema.paymentRequests.payeeName, 'Print Shop Ltd')))[0]
    expect((await feed.post('fin', `/movements/${outOnly}/post`, { action: 'payment_request', paymentRequestId: printRequest.id })).status).toBe(200)
    const again = await make('s-out-second', { direction: 'out', amount: '333.00', counterparty: 'Print Shop Ltd' })
    const after = (await feed.get('fin', `/movements?connectionId=${conn.id}&limit=200`)).body.movements as Array<{ id: string; suggestion: unknown }>
    expect(after.find((m) => m.id === byAmount)!.suggestion).toBeNull()
    expect(after.find((m) => m.id === again)!.suggestion).toBeNull()
  })
})

describe('exporting the money history', () => {
  const asText = (r: import('superagent').Response, cb: (err: Error | null, body: unknown) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8'))) }

  it('gives the accountant a spreadsheet with the full story of each movement, safe against spreadsheet formulas, and audits the export', async () => {
    const conn = await genericConnection('Export')
    const evil = '=HYPERLINK("http://evil.example","click")'
    expect((await sendSigned(conn, { movements: [wire('x-1', { amount: '10.00', counterparty: evil, description: 'Line one, with a comma and "quotes"' }), wire('x-2', { direction: 'out', amount: '3.50', fee: '0.25', counterparty: '+cmd|calc', reference: '@SUM(A1)' })] })).status).toBe(200)
    const res = await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${co.id}&provider=generic_webhook`).set(as('partner')).buffer(true).parse(asText)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/csv/)
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="payment-history-\d{4}-\d{2}-\d{2}\.csv"/)
    expect(res.headers['cache-control']).toMatch(/no-store/)
    const text = res.body as string
    expect(text.charCodeAt(0)).toBe(0xfeff)
    const rows = parseCsv(text)
    expect(rows[0]).toEqual(expect.arrayContaining(['Date (UTC)', 'Direction', 'Amount', 'Currency', 'Provider fee', 'Provider', 'Method', 'Counterparty', 'Approval', 'Handled by', 'Evidence fingerprint']))
    const col = (name: string) => rows[0].indexOf(name)
    const mine = rows.slice(1).filter((r) => r[col('Connection')] === 'Export')
    expect(mine).toHaveLength(2)
    const first = mine.find((r) => r[col('Provider reference')] === 'x-1')!
    expect(first[col('Counterparty')]).toBe(`'${evil}`) // made plain text, not a formula
    expect(first[col('Description')]).toBe('Line one, with a comma and "quotes"')
    expect(first[col('Direction')]).toBe('in')
    expect(first[col('In the books')]).toBe('waiting')
    const second = mine.find((r) => r[col('Provider reference')] === 'x-2')!
    expect(second[col('Counterparty')]).toBe("'+cmd|calc")
    expect(second[col('Reference')]).toBe("'@SUM(A1)")
    expect(second[col('Provider fee')]).toBe('0.25')
    expect(second[col('Approval')]).toBe('waiting for finance')

    const outOnly = await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${co.id}&direction=out&provider=generic_webhook`).set(as('fin')).buffer(true).parse(asText)
    expect(parseCsv(outOnly.body as string).slice(1).every((r) => r[1] === 'out')).toBe(true)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))
    expect((audit.body.logs as Array<{ action: string }>).filter((l) => l.action === 'payment_feed.exported').length).toBeGreaterThanOrEqual(2)
  })

  it('is open only to people who can see the money history', async () => {
    for (const who of ['ann', 'client1']) expect((await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${co.id}`).set(as(who))).status).toBe(403)
    expect((await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${co.id}`)).status).toBe(401)
    expect((await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get(`/api/payment-feeds/export.csv?workspaceId=${other.id}`).set(as('boss', other))).status).toBe(200)
  })
})
