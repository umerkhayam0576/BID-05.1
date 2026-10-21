import { createServer } from 'node:http'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/** Live bank links, against a stand-in that answers in Plaid's documented shapes. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let plaid: Server
const saved: Record<string, string | undefined> = {}

const seen = { calls: [] as Array<{ path: string; body: Record<string, any> }> }
const state = { finished: false, loginRequired: false, pages: [] as Array<{ added: object[]; modified?: object[]; next_cursor: string; has_more: boolean }>, cursorsSeen: [] as Array<string | undefined> }

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const post = (who: string, url: string, body: object = {}, t: TestTenant = co) => request(app).post(url).set(as(who, t)).send({ workspaceId: t.id, ...body })
const get = (who: string, url: string, t: TestTenant = co) => request(app).get(`${url}${url.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const movements = async () => (await get('owner', '/api/payment-feeds/movements?limit=100')).body.movements as Array<{ externalId: string; direction: string; amount: string; currency: string; counterpartyName: string | null; provider: string }>
const tx = (id: string, amount: number, extra: object = {}) => ({ transaction_id: id, account_id: 'acc1', amount, iso_currency_code: 'USD', date: '2026-10-10', name: `Payment ${id}`, merchant_name: null, pending: false, payment_channel: 'online', ...extra })

beforeAll(async () => {
  assertTestDatabase()
  const fake = express()
  fake.use(express.json())
  fake.post('/link/token/create', (req, res) => { seen.calls.push({ path: req.path, body: req.body }); res.json({ link_token: 'link-sandbox-123', hosted_link_url: 'https://hosted.plaid.example/abc', expiration: '2026-10-22T00:00:00Z' }) })
  fake.post('/link/token/get', (req, res) => {
    seen.calls.push({ path: req.path, body: req.body })
    res.json({ link_token: req.body.link_token, link_sessions: state.finished ? [{ link_session_id: 's1', results: { item_add_results: [{ public_token: 'public-sandbox-1', institution: { name: 'First Test Bank', institution_id: 'ins_1' } }] } }] : [{ link_session_id: 's1' }] })
  })
  fake.post('/item/public_token/exchange', (req, res) => { seen.calls.push({ path: req.path, body: req.body }); res.json({ access_token: 'access-sandbox-SECRET', item_id: 'item-1' }) })
  fake.post('/transactions/sync', (req, res) => {
    seen.calls.push({ path: req.path, body: req.body })
    state.cursorsSeen.push(req.body.cursor)
    if (state.loginRequired) return res.status(400).json({ error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'the login details of this item have changed' })
    const page: (typeof state.pages)[number] = state.pages.shift() ?? { added: [], next_cursor: req.body.cursor ?? 'c0', has_more: false }
    res.json({ added: page.added, modified: page.modified ?? [], removed: [], next_cursor: page.next_cursor, has_more: page.has_more })
  })
  fake.post('/item/remove', (req, res) => { seen.calls.push({ path: req.path, body: req.body }); res.json({ request_id: 'r' }) })
  plaid = createServer(fake)
  await new Promise<void>((resolve) => plaid.listen(0, '127.0.0.1', () => resolve()))
  const port = (plaid.address() as { port: number }).port

  for (const key of ['PLAID_BASE_URL', 'PLAID_CLIENT_ID', 'PLAID_SECRET', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY']) saved[key] = process.env[key]
  process.env.PLAID_BASE_URL = `http://127.0.0.1:${port}`
  process.env.PLAID_CLIENT_ID = 'client-id'; process.env.PLAID_SECRET = 'plaid-secret'
  process.env.APP_URL = 'https://app.example.test'
  process.env.INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64')

  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('BankCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('BankOther', { boss: 'OWNER' })
})

afterAll(async () => {
  await new Promise<void>((resolve) => plaid.close(() => resolve()))
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
})

describe('starting a bank connection', () => {
  let linkId = ''

  it('needs integration rights to connect, and finance rights to look', async () => {
    expect((await post('ann', '/api/bank-links/link-token')).status).toBe(403)
    expect((await post('client1', '/api/bank-links/link-token')).status).toBe(403)
    expect((await post('fin', '/api/bank-links/link-token')).status).toBe(403)
    expect((await get('ann', '/api/bank-links')).status).toBe(403)
    expect((await get('fin', '/api/bank-links')).body).toMatchObject({ configured: true, canManage: false, links: [] })
  })

  it('asks for a hosted sign-in page for transactions only, and returns where to send the person', async () => {
    const res = await post('owner', '/api/bank-links/link-token', { redirect: 'bidexact://bank-linked' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.hostedLinkUrl).toBe('https://hosted.plaid.example/abc')
    linkId = res.body.linkId
    const call = seen.calls.find((c) => c.path === '/link/token/create')!
    expect(call.body).toMatchObject({ client_id: 'client-id', secret: 'plaid-secret', products: ['transactions'], hosted_link: { is_mobile_app: true, completion_redirect_uri: 'bidexact://bank-linked' }, user: { client_user_id: co.users.owner.id } })
    // The link token is kept encrypted, never shown again.
    const row = (await db.select().from(schema.bankLinks).where(eq(schema.bankLinks.id, linkId)))[0]
    expect(row.status).toBe('pending')
    expect(JSON.stringify(row)).not.toContain('link-sandbox-123')
  })

  it('will not send the person to an address that is not the app or this site', async () => {
    seen.calls.length = 0
    await post('owner', '/api/bank-links/link-token', { redirect: 'https://evil.example/x' })
    expect(seen.calls.find((c) => c.path === '/link/token/create')!.body.hosted_link.completion_redirect_uri).toBeUndefined()
  })

  it('says not yet if the person has not finished at the bank', async () => {
    const res = await post('owner', `/api/bank-links/${linkId}/complete`)
    expect(res.status).toBe(200)
    expect(res.body.connected).toBe(false)
    expect((await get('owner', '/api/bank-links')).body.links).toEqual([])
  })

  it('refuses when the server has no bank-connection credentials', async () => {
    const id = process.env.PLAID_CLIENT_ID
    delete process.env.PLAID_CLIENT_ID
    const res = await post('owner', '/api/bank-links/link-token')
    process.env.PLAID_CLIENT_ID = id
    expect(res.status).toBe(503)
    expect(res.body.code).toBe('provider_not_configured')
  })

  describe('after the bank is connected', () => {
    it('trades the one-time token for lasting access, keeps it encrypted, and fetches the first payments', async () => {
      state.finished = true
      state.pages = [{ added: [tx('t1', 12.34, { merchant_name: 'Office Mart' }), tx('t2', -500, { name: 'Client wire' }), tx('t3', 9.99, { pending: true })], next_cursor: 'c1', has_more: true }, { added: [tx('t4', 40)], modified: [tx('t2', -500, { name: 'Client wire (settled)' })], next_cursor: 'c2', has_more: false }]
      const res = await post('owner', `/api/bank-links/${linkId}/complete`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body).toMatchObject({ connected: true, link: { institutionName: 'First Test Bank', status: 'active' }, synced: { added: 3 } })
      const row = (await db.select().from(schema.bankLinks).where(eq(schema.bankLinks.id, linkId)))[0]
      expect(row.cursor).toBe('c2')
      expect(JSON.stringify(row)).not.toContain('access-sandbox-SECRET')
      expect(JSON.stringify(res.body)).not.toContain('access-sandbox')
      expect(JSON.stringify((await get('fin', '/api/bank-links')).body)).not.toMatch(/access|token/i)
    })

    it('records each real transaction once, in the right direction, and not the pending one', async () => {
      const list = await movements()
      const byId = Object.fromEntries(list.map((m) => [m.externalId, m]))
      expect(Object.keys(byId).sort()).toEqual(['t1', 't2', 't4'])
      expect(byId.t1).toMatchObject({ direction: 'out', amount: '12.34', currency: 'USD', counterpartyName: 'Office Mart', provider: 'bank' })
      expect(byId.t2).toMatchObject({ direction: 'in', amount: '500.00' })
      expect(byId.t4).toMatchObject({ direction: 'out', amount: '40.00' })
    })

    it('carries on from where it stopped, and a repeat changes nothing', async () => {
      state.cursorsSeen.length = 0
      state.pages = [{ added: [tx('t4', 40), tx('t5', 7)], next_cursor: 'c3', has_more: false }]
      const res = await post('fin', `/api/bank-links/${linkId}/sync`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.added).toBe(1)
      expect(state.cursorsSeen[0]).toBe('c2')
      expect((await movements()).filter((m) => m.externalId === 't4')).toHaveLength(1)
      expect((await movements()).map((m) => m.externalId)).toContain('t5')
    })

    it('skips what it cannot understand without losing the rest', async () => {
      state.pages = [{ added: [tx('bad1', 3, { iso_currency_code: null }), tx('t6', 11)], next_cursor: 'c4', has_more: false }]
      const res = await post('fin', `/api/bank-links/${linkId}/sync`)
      expect(res.body).toMatchObject({ added: 1, skipped: 1 })
    })

    it('is not visible to another company, and cannot be used by one', async () => {
      expect((await get('boss', '/api/bank-links', other)).body.links).toEqual([])
      expect((await post('boss', `/api/bank-links/${linkId}/sync`, {}, other)).status).toBe(404)
      expect((await post('boss', `/api/bank-links/${linkId}/disconnect`, {}, other)).status).toBe(404)
    })

    it('marks the connection when the bank needs a fresh sign-in, and tells finance once a day', async () => {
      state.loginRequired = true
      const res = await post('fin', `/api/bank-links/${linkId}/sync`)
      state.loginRequired = false
      expect(res.status).toBe(409)
      expect((await get('fin', '/api/bank-links')).body.links[0]).toMatchObject({ status: 'needs_reconnect' })
      // The scheduled check only visits active links, so a broken one stays quiet until it is renewed; the notice comes from the failed attempt below.
      await db.update(schema.bankLinks).set({ status: 'active', lastSyncAt: null }).where(eq(schema.bankLinks.id, linkId))
      state.loginRequired = true
      const { runScans } = await import('../jobs/scanners')
      const queue = await import('../jobs/queue')
      const { registerJobHandlers } = await import('../jobs/handlers')
      registerJobHandlers()
      const now = new Date()
      await runScans(now); await queue.drain(new Date(now.getTime() + 2000))
      await db.update(schema.bankLinks).set({ status: 'active', lastSyncAt: null }).where(eq(schema.bankLinks.id, linkId))
      await runScans(now); await queue.drain(new Date(now.getTime() + 2000))
      state.loginRequired = false
      const titles = (((await get('fin', '/api/comms/notifications')).body.notifications ?? []) as Array<{ title: string }>).map((n) => n.title)
      expect(titles.filter((t) => t === 'A bank connection needs you to sign in again')).toHaveLength(1)
      expect((((await get('ann', '/api/comms/notifications')).body.notifications ?? []) as Array<{ title: string }>).map((n) => n.title)).not.toContain('A bank connection needs you to sign in again')
    })

    it('fetches new payments on the schedule', async () => {
      await db.update(schema.bankLinks).set({ status: 'active', lastSyncAt: null }).where(eq(schema.bankLinks.id, linkId))
      state.pages = [{ added: [tx('t7', 5)], next_cursor: 'c5', has_more: false }]
      const { runScans } = await import('../jobs/scanners')
      await runScans(new Date())
      expect((await movements()).map((m) => m.externalId)).toContain('t7')
    })

    it('disconnecting removes access here and at the bank service, and stops the payment history', async () => {
      seen.calls.length = 0
      const res = await post('owner', `/api/bank-links/${linkId}/disconnect`)
      expect(res.status).toBe(200)
      expect(seen.calls.find((c) => c.path === '/item/remove')?.body.access_token).toBe('access-sandbox-SECRET')
      const row = (await db.select().from(schema.bankLinks).where(eq(schema.bankLinks.id, linkId)))[0]
      expect(row).toMatchObject({ status: 'disconnected', accessTokenEnc: null })
      expect((await post('fin', `/api/bank-links/${linkId}/sync`)).status).toBe(409)
      expect((await get('owner', '/api/bank-links')).body.links).toEqual([])
      const logs = ((await get('owner', '/api/workspace/audit-logs?limit=300')).body.logs as Array<{ action: string }>).map((l) => l.action)
      expect(logs).toEqual(expect.arrayContaining(['bank_link.started', 'bank_link.connected', 'bank_link.disconnected', 'bank_link.removed']))
    })
  })
})
