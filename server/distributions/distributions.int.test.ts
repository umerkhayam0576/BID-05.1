import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let svc: typeof import('./service')
let usd: string
let pkr: string

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const id = (who: string) => co.users[who].id
const dist = {
  get: (who: string, path = '', t: TestTenant = co) => request(app).get(`/api/distributions${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t)),
  post: (who: string, path = '', body: object = {}, t: TestTenant = co) => request(app).post(`/api/distributions${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
  put: (who: string, path: string, body: object = {}) => request(app).put(`/api/distributions${path}`).set(as(who)).send({ workspaceId: co.id, ...body }),
}
const decide = (who: string, requestId: string, decision = 'approve', comment?: string) => request(app).post(`/api/approvals/requests/${requestId}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment })
const settle = async () => {
  await queue.drain(new Date())
  for (let i = 0; i < 40; i++) {
    const busy = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(and(eq(schema.jobs.workspaceId, co.id), eq(schema.jobs.status, 'running'))).limit(1)
    if (!busy.length) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
const newAccount = async (balance: number, currency: string) => (await request(app).post('/api/finance/company/accounts').set(as('owner')).send({ workspaceId: co.id, name: `${currency} ${Math.random().toString(36).slice(2, 6)}`, openingBalance: balance, currency })).body.id as string
const balance = async (acct: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, acct)))[0].currentBalance)
const row = async (distId: string) => (await db.select().from(schema.distributions).where(eq(schema.distributions.id, distId)))[0]

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  svc = await import('./service')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('DistCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('DistOther', { boss: 'OWNER' })
  usd = await newAccount(100000, 'USD')
  pkr = await newAccount(5000000, 'PKR')
  const share = (who: string, percent: string) => db.insert(schema.entityOwnerships).values({ workspaceId: co.id, userId: id(who), ownershipPercent: percent, profitSharePercent: percent, entityRole: 'owner', status: 'active' })
  await share('owner', '60'); await share('admin', '40')
  const policy = (body: object) => request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, riskClass: 'critical', requestType: 'partner_distribution', ...body })
  expect((await policy({ name: 'Distributions USD', mode: 'unanimous', eligibleUserIds: [id('owner'), id('admin')], currency: 'USD', amountMin: 0.01 })).status).toBe(201)
  expect((await policy({ name: 'Distributions PKR', mode: 'unanimous', eligibleUserIds: [id('owner'), id('admin')], currency: 'PKR', amountMin: 0.01 })).status).toBe(201)
})

describe('splitting an amount', () => {
  const split = (cents: bigint, shares: Array<[string, string]>) => svc.allocate(cents, shares.map(([userId, p]) => ({ userId, units: BigInt(Math.round(Number(p) * 10000)) })))
  it('always adds up exactly, giving leftover cents to the largest remainders', () => {
    expect(split(100001n, [['a', '60'], ['b', '40']]).map((p) => p.cents)).toEqual([60001n, 40000n])
    const thirds = split(10000n, [['a', '33.3333'], ['b', '33.3333'], ['c', '33.3334']])
    expect(thirds.reduce((t, p) => t + p.cents, 0n)).toBe(10000n)
    for (const total of [1n, 2n, 3n, 99n, 100n, 12345n, 999999999n]) {
      const parts = split(total, [['a', '33.3333'], ['b', '33.3333'], ['c', '33.3334']])
      expect(parts.reduce((t, p) => t + p.cents, 0n)).toBe(total)
    }
    expect(split(1n, [['a', '50'], ['b', '50']]).map((p) => p.cents).sort()).toEqual([0n, 1n])
  })
})

describe('partner distributions', () => {
  it('need the right role, a valid amount and currency, and profit shares that total 100%', async () => {
    const body = { amount: 1000, currency: 'USD', reason: 'Q1 profit' }
    expect((await dist.post('ann', '', body)).status).toBe(403)
    expect((await dist.post('client1', '', body)).status).toBe(403)
    expect((await request(app).post('/api/distributions').send({ workspaceId: co.id, ...body })).status).toBe(401)
    expect((await request(app).post('/api/distributions').set(as('boss', other)).send({ workspaceId: co.id, ...body })).status).toBe(403)
    expect((await dist.post('fin', '', { ...body, amount: 0 })).status).toBe(400)
    expect((await dist.post('fin', '', { ...body, currency: 'dollars' })).status).toBe(400)
    expect((await dist.post('fin', '', { ...body, reason: '' })).status).toBe(400)
    const noPolicy = await dist.post('fin', '', { ...body, currency: 'EUR' })
    expect(noPolicy.status).toBe(409)
    expect(noPolicy.body.error).toMatch(/No approval policy/)
    const t = await createTenant('DistNoShares', { owner: 'OWNER', fin: 'FINANCE' })
    expect((await dist.post('fin', '', body, t)).status).toBe(409)
    await db.update(schema.entityOwnerships).set({ profitSharePercent: '30' }).where(and(eq(schema.entityOwnerships.workspaceId, co.id), eq(schema.entityOwnerships.userId, id('admin'))))
    const bad = await dist.post('fin', '', body)
    expect(bad.status).toBe(409)
    expect(bad.body.error).toMatch(/exactly 100%/)
    await db.update(schema.entityOwnerships).set({ profitSharePercent: '40' }).where(and(eq(schema.entityOwnerships.workspaceId, co.id), eq(schema.entityOwnerships.userId, id('admin'))))
    expect(await db.select().from(schema.distributions).where(eq(schema.distributions.workspaceId, co.id))).toHaveLength(0)
  })

  it('freeze the shares, need both partners, then are recorded once with one ledger entry and one transaction per partner', async () => {
    const created = await dist.post('fin', '', { amount: '1000.01', currency: 'USD', reason: 'Q1 profit' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const did = created.body.distribution.id as string
    const approvalId = created.body.approvalRequestId as string
    expect(created.body.lines).toEqual(expect.arrayContaining([{ partnerUserId: id('owner'), amount: '600.01' }, { partnerUserId: id('admin'), amount: '400.00' }]))
    // The profit share changing later does not alter this distribution.
    await db.update(schema.entityOwnerships).set({ profitSharePercent: '50' }).where(eq(schema.entityOwnerships.workspaceId, co.id))
    expect((await decide('fin', approvalId)).status).toBe(403)
    expect((await decide('owner', approvalId)).body.request.state).toBe('pending')
    expect((await decide('admin', approvalId)).body.request.state).toBe('approved')
    await db.update(schema.entityOwnerships).set({ profitSharePercent: '60' }).where(and(eq(schema.entityOwnerships.workspaceId, co.id), eq(schema.entityOwnerships.userId, id('owner'))))
    await db.update(schema.entityOwnerships).set({ profitSharePercent: '40' }).where(and(eq(schema.entityOwnerships.workspaceId, co.id), eq(schema.entityOwnerships.userId, id('admin'))))
    await settle()
    expect(await row(did)).toMatchObject({ status: 'approved' })
    expect(await balance(usd)).toBe(100000)
    expect((await dist.put('ann', `/${did}/account`, { accountId: usd })).status).toBe(403)
    expect((await dist.put('fin', `/${did}/account`, { accountId: pkr })).status).toBe(400)
    const set = await dist.put('fin', `/${did}/account`, { accountId: usd })
    expect(set.body.paid).toBe(true)
    expect(await balance(usd)).toBeCloseTo(98999.99, 2)
    const paid = await row(did)
    expect(paid.status).toBe('paid')
    const lines = await db.select().from(schema.distributionLines).where(eq(schema.distributionLines.distributionId, did))
    expect(lines.every((l: { status: string; transactionId: string | null }) => l.status === 'paid' && l.transactionId)).toBe(true)
    const entry = (await request(app).get(`/api/ledger/entries/${paid.journalEntryId}?workspaceId=${co.id}`).set(as('fin'))).body
    expect(entry.entry.currency).toBe('USD')
    expect(entry.lines.filter((l: { debit: string }) => l.debit !== '0.00').map((l: { debit: string }) => l.debit).sort()).toEqual(['400.00', '600.01'])
    expect(entry.lines.find((l: { credit: string }) => l.credit === '1000.01').account).toMatch(/^Bank:/)
    expect((await dist.put('fin', `/${did}/account`, { accountId: usd })).status).toBe(409)
    await settle()
    expect(await balance(usd)).toBeCloseTo(98999.99, 2)
    const txns = await db.select().from(schema.financeTransactions).where(and(eq(schema.financeTransactions.workspaceId, co.id), eq(schema.financeTransactions.category, 'partner_distribution')))
    expect(txns).toHaveLength(2)
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved', 'distribution.account_chosen', 'distribution.recorded', 'approval.executed']))
  })

  it('a rupee distribution is paid in rupees only', async () => {
    const created = await dist.post('fin', '', { amount: 500000, currency: 'PKR', reason: 'Eid distribution' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    await decide('owner', created.body.approvalRequestId); await decide('admin', created.body.approvalRequestId)
    await settle()
    const wrong = await dist.put('fin', `/${created.body.distribution.id}/account`, { accountId: usd })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error).toMatch(/holds USD, but the distribution is in PKR/)
    expect((await dist.put('fin', `/${created.body.distribution.id}/account`, { accountId: pkr })).body.paid).toBe(true)
    expect(await balance(pkr)).toBe(4500000)
    expect(await balance(usd)).toBeCloseTo(98999.99, 2)
    const report = (await request(app).get(`/api/ledger/report?workspaceId=${co.id}`).set(as('fin'))).body.byCurrency as Array<{ currency: string; equity: string }>
    expect(report.map((r) => r.currency)).toEqual(expect.arrayContaining(['USD', 'PKR']))
  })

  it('does not pay more than the account holds, and a rejected or cancelled distribution pays nothing', async () => {
    const poor = await newAccount(100, 'USD')
    const a = await dist.post('fin', '', { amount: 500, currency: 'USD', reason: 'Too big' })
    await decide('owner', a.body.approvalRequestId); await decide('admin', a.body.approvalRequestId)
    await settle()
    expect((await dist.put('fin', `/${a.body.distribution.id}/account`, { accountId: poor })).body.paid).toBe(false)
    expect(await balance(poor)).toBe(100)
    expect((await row(a.body.distribution.id)).status).toBe('approved')
    const b = await dist.post('fin', '', { amount: 10, currency: 'USD', reason: 'Rejected one' })
    expect((await decide('owner', b.body.approvalRequestId, 'reject', 'No')).body.request.state).toBe('rejected')
    expect((await row(b.body.distribution.id)).status).toBe('rejected')
    const c = await dist.post('fin', '', { amount: 10, currency: 'USD', reason: 'Cancelled one' })
    expect((await dist.post('ann', `/${c.body.distribution.id}/cancel`)).status).toBe(403)
    expect((await dist.post('fin', `/${c.body.distribution.id}/cancel`)).status).toBe(200)
    expect((await row(c.body.distribution.id)).status).toBe('cancelled')
  })

  it('partners see the distributions they receive; others and other companies do not; the record shows who approved', async () => {
    const mine = (await dist.get('owner')).body.distributions
    expect(mine.length).toBeGreaterThan(0)
    expect(mine[0].lines.map((l: { partnerName: string }) => l.partnerName)).toEqual(expect.arrayContaining(['owner', 'admin']))
    const outsider = await createTenant('DistOutsider', { owner: 'OWNER' })
    expect((await dist.get('owner', '', outsider)).body.distributions).toHaveLength(0)
    const paid = mine.find((d: { status: string }) => d.status === 'paid')
    const record = (await dist.get('admin', `/${paid.id}/record`)).body
    expect(record.approval.approvedBy.map((x: { name: string }) => x.name).sort()).toEqual(['admin', 'owner'])
    expect(record.approval.requestedBy.name).toBe('fin')
    expect((await dist.get('ann', `/${paid.id}/record`)).status).toBe(404)
    expect((await dist.get('boss', `/${paid.id}/record`, other)).status).toBe(404)
  })
})
