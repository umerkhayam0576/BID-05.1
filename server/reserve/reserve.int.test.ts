import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let reserveId = ''
let operatingId = ''
let pkrId = ''

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path = '', t: TestTenant = co) => request(app).get(`/api/reserve${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const put = (who: string, body: object, t: TestTenant = co) => request(app).put('/api/reserve').set(as(who, t)).send({ workspaceId: t.id, ...body })
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/reserve${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, id: string, decision = 'approve') => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment: decision === 'approve' ? undefined : 'No' })
const newAccount = async (name: string, balance: number, currency = 'USD') => (await request(app).post('/api/finance/company/accounts').set(as('owner')).send({ workspaceId: co.id, name, openingBalance: balance, currency })).body.id as string
const balanceOf = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
const titles = async (who: string) => (((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications ?? []) as Array<{ title: string }>).map((n) => n.title)
const settle = async () => { await queue.drain(new Date(Date.now() + 2000)) }
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ReserveCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('ReserveOther', { boss: 'OWNER' })
  reserveId = await newAccount('Reserve', 5000)
  operatingId = await newAccount('Operating', 20000)
  pkrId = await newAccount('Rupee account', 100000, 'PKR')
  // Three months of money paid out: 3000 in all, so 1000 a month.
  for (const [days, amount] of [[10, 1000], [40, 1000], [70, 1000]] as const) {
    await db.insert(schema.financeTransactions).values({ workspaceId: co.id, accountId: operatingId, transactionType: 'expense', category: 'rent', description: 'Rent', amount: String(-amount), transactionDate: daysAgo(days), createdByUserId: co.users.owner.id, status: 'posted' })
  }
})

describe('who may see and set up the reserve fund', () => {
  it('is staff with finance rights only', async () => {
    expect((await get('ann')).status).toBe(403)
    expect((await get('client1')).status).toBe(403)
    expect((await get('fin')).body).toMatchObject({ configured: false, canManage: true })
    expect((await put('ann', { accountId: reserveId })).status).toBe(403)
  })

  it('validates what it is given', async () => {
    expect((await put('fin', { accountId: 'nope' })).status).toBe(400)
    expect((await put('fin', { accountId: reserveId, targetMonths: 2, minimumMonths: 4 })).status).toBe(400)
    expect((await put('fin', { accountId: reserveId, targetMonths: -1 })).status).toBe(400)
    expect((await put('fin', { accountId: reserveId, monthlyCostOverride: -5 })).status).toBe(400)
    const foreign = (await request(app).post('/api/finance/company/accounts').set(as('boss', other)).send({ workspaceId: other.id, name: 'Theirs', openingBalance: 1 })).body.id
    expect((await put('fin', { accountId: foreign })).status).toBe(400)
  })
})

describe('the live status', () => {
  it('is the real account, measured in months of what the company actually pays out', async () => {
    expect((await put('fin', { accountId: reserveId, targetMonths: 6, minimumMonths: 3 })).status).toBe(200)
    const s = (await get('fin')).body
    expect(s).toMatchObject({ configured: true, band: 'low', monthlyCost: '1000.00', targetAmount: '6000.00', minimumAmount: '3000.00', shortfall: '1000.00', coverageMonths: 5 })
    expect(s.account).toMatchObject({ name: 'Reserve', balance: '5000.00', currency: 'USD' })
  })

  it('a figure set by the company overrides the worked-out cost', async () => {
    expect((await put('fin', { accountId: reserveId, targetMonths: 6, minimumMonths: 3, monthlyCostOverride: 500 })).status).toBe(200)
    expect((await get('fin')).body).toMatchObject({ band: 'healthy', monthlyCost: '500.00', coverageMonths: 10 })
    expect((await put('fin', { accountId: reserveId, targetMonths: 6, minimumMonths: 3, monthlyCostOverride: null })).status).toBe(200)
    expect((await get('fin')).body.monthlyCost).toBe('1000.00')
  })
})

describe('putting money in', () => {
  it('moves it from another account at once, in the ledger too, and it is not counted as spending', async () => {
    expect((await post('ann', '/deposit', { fromAccountId: operatingId, amount: 100 })).status).toBe(403)
    expect((await post('fin', '/deposit', { fromAccountId: reserveId, amount: 100 })).status).toBe(400)
    expect((await post('fin', '/deposit', { fromAccountId: pkrId, amount: 100 })).status).toBe(400)
    expect((await post('fin', '/deposit', { fromAccountId: operatingId, amount: 0 })).status).toBe(400)
    expect((await post('fin', '/deposit', { fromAccountId: operatingId, amount: 999999 })).status).toBe(409)
    expect((await post('fin', '/deposit', { fromAccountId: operatingId, amount: 1500, memo: 'Q4 surplus' })).status).toBe(201)
    expect(await balanceOf(reserveId)).toBe(6500)
    expect(await balanceOf(operatingId)).toBe(18500)
    const s = (await get('fin')).body
    expect(s).toMatchObject({ band: 'healthy', monthlyCost: '1000.00', coverageMonths: 6.5, shortfall: '0.00' })
    expect(s.movements[0]).toMatchObject({ amount: '1500.00', category: 'reserve_fund' })
    const { reconcile } = await import('../ledger/service')
    expect(JSON.stringify(await reconcile(co.id))).not.toMatch(/"balanced":false/)
  })
})

describe('taking money out', () => {
  let requestId = ''
  let drawdownId = ''

  it('needs an approval policy first, and refuses nonsense', async () => {
    expect((await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 100, reason: 'x' })).status).toBeGreaterThanOrEqual(400)
    const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'reserve_drawdown', name: 'Reserve', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [co.users.owner.id, co.users.admin.id] })
    expect(policy.status, JSON.stringify(policy.body)).toBe(201)
    expect((await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 100, reason: '  ' })).status).toBe(400)
    expect((await post('ann', '/drawdowns', { toAccountId: reserveId, amount: 100, reason: 'x' })).status).toBe(400)
    expect((await post('ann', '/drawdowns', { toAccountId: pkrId, amount: 100, reason: 'x' })).status).toBe(400)
    expect((await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 999999, reason: 'x' })).status).toBe(409)
    expect((await post('client1', '/drawdowns', { toAccountId: operatingId, amount: 100, reason: 'x' })).status).toBe(403)
  })

  it('moves nothing until it is approved, and the pending amount cannot be asked for twice', async () => {
    const made = await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 4000, reason: 'Cover payroll while the big invoice is late' })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    requestId = made.body.approvalRequestId
    drawdownId = made.body.drawdownId
    expect(await balanceOf(reserveId)).toBe(6500)
    expect((await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 3000, reason: 'More' })).status).toBe(409)
    expect((await decide('ann', requestId)).status).toBeGreaterThanOrEqual(400)
    expect((await decide('owner', requestId)).status).toBe(200)
    await settle()
    expect(await balanceOf(reserveId)).toBe(6500)
  })

  it('moves the money once the second approval is in, records it, and tells the requester', async () => {
    expect((await decide('admin', requestId)).status).toBe(200)
    await settle()
    expect(await balanceOf(reserveId)).toBe(2500)
    expect(await balanceOf(operatingId)).toBe(22500)
    const row = (await db.select().from(schema.reserveDrawdowns).where(eq(schema.reserveDrawdowns.id, drawdownId)))[0]
    expect(row).toMatchObject({ status: 'completed' })
    expect(row.journalEntryId).toBeTruthy()
    expect(await titles('ann')).toContain('Your reserve fund drawdown was approved and moved')
    const logs = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(logs).toEqual(expect.arrayContaining(['reserve.configured', 'reserve.deposit', 'reserve.drawdown']))
    const { reconcile } = await import('../ledger/service')
    expect(JSON.stringify(await reconcile(co.id))).not.toMatch(/"balanced":false/)
  })

  it('a rejected request leaves the reserve untouched', async () => {
    const made = await post('ann', '/drawdowns', { toAccountId: operatingId, amount: 500, reason: 'Nice to have' })
    expect(made.status).toBe(201)
    expect((await decide('owner', made.body.approvalRequestId, 'reject')).status).toBe(200)
    await settle()
    expect(await balanceOf(reserveId)).toBe(2500)
    expect((await db.select().from(schema.reserveDrawdowns).where(eq(schema.reserveDrawdowns.id, made.body.drawdownId)))[0].status).toBe('rejected')
  })
})

describe('warning when it runs low', () => {
  it('tells finance once a month when the fund is below its minimum, and nobody else', async () => {
    expect((await get('fin')).body).toMatchObject({ band: 'critical', coverageMonths: 2.5 })
    const { runScans } = await import('../jobs/scanners')
    const now = new Date()
    await runScans(now); await queue.drain(new Date(now.getTime() + 2000))
    await runScans(now); await queue.drain(new Date(now.getTime() + 2000))
    expect((await titles('owner')).filter((t) => t === 'The emergency fund is below its minimum')).toHaveLength(1)
    expect((await titles('fin')).filter((t) => t === 'The emergency fund is below its minimum')).toHaveLength(1)
    expect(await titles('ann')).not.toContain('The emergency fund is below its minimum')
  })
})

describe('company separation', () => {
  it('another company sees nothing and cannot use this fund', async () => {
    expect((await get('boss', '', other)).body.configured).toBe(false)
    expect((await post('boss', '/deposit', { fromAccountId: operatingId, amount: 10 }, other)).status).toBeGreaterThanOrEqual(400)
    expect((await post('boss', '/drawdowns', { toAccountId: operatingId, amount: 10, reason: 'x' }, other)).status).toBeGreaterThanOrEqual(400)
  })
})

describe('the finance overview', () => {
  const overview = (who: string, t: TestTenant = co) => request(app).get(`/api/finance-overview?workspaceId=${t.id}`).set(as(who, t))

  it('is for people with finance rights only', async () => {
    expect((await overview('ann')).status).toBe(403)
    expect((await overview('client1')).status).toBe(403)
    expect((await overview('fin')).status).toBe(200)
  })

  it('keeps each currency apart and shows cash, what clients owe, what is agreed to be paid, and the emergency fund', async () => {
    expect((await request(app).post('/api/finance/company/invoices').set(as('fin')).send({ workspaceId: co.id, invoiceNumber: 'OV-1', issueDate: '2026-01-01', dueDate: '2026-01-31', amount: 1200, currency: 'USD', client: 'Apex', project: 'Fit-out' })).status).toBe(201)
    const body = (await overview('fin')).body
    const usd = body.currencies.find((c: { currency: string }) => c.currency === 'USD')
    const pkr = body.currencies.find((c: { currency: string }) => c.currency === 'PKR')
    expect(usd.cash).toBe('25000.00')
    expect(pkr.cash).toBe('100000.00')
    expect(usd.clientsOwe).toBe('1200.00')
    expect(usd.clientsOweOverdue).toBe('1200.00')
    expect(pkr.clientsOwe).toBe('0.00')
    expect(usd.months).toHaveLength(3)
    expect(body.reserve).toMatchObject({ band: 'critical', balance: '2500.00', currency: 'USD', name: 'Reserve' })
  })

  it('shows another company nothing of this one', async () => {
    const body = (await overview('boss', other)).body
    expect(body.currencies.find((c: { cash: string }) => c.cash === '25000.00')).toBeUndefined()
    expect(body.reserve).toBeNull()
  })
})
