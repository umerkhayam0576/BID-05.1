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

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/expenses${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/expenses${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, id: string, decision = 'approve') => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment: decision === 'approve' ? undefined : 'Not a business expense' })
const claimRow = async (id: string) => (await db.select().from(schema.financeExpenses).where(eq(schema.financeExpenses.id, id)))[0]
const balance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
async function newAccount(amount: string, currency = 'USD') {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, currency, openingBalance: amount, currentBalance: amount }).returning()
  return a.id as string
}
const body = { category: 'travel', description: 'Taxi to the client site', amount: '45.50', currency: 'USD' }
async function submitApproved(who = 'ann', extra: object = {}) {
  const created = await post(who, '/claims', { ...body, ...extra })
  expect(created.status).toBe(201)
  expect((await decide('owner', created.body.approvalRequestId)).status).toBe(200)
  await queue.drain(new Date())
  return created.body.claim.id as string
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ExpenseCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('ExpenseOther', { boss: 'OWNER' })
  const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'expense', riskClass: 'high', currency: 'USD', name: 'Expense claims', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 5000 })
  expect(policy.status).toBe(201)
})

describe('submitting a claim', () => {
  it('validates input and permissions', async () => {
    expect((await post('ann', '/claims', { ...body, amount: 0 })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, amount: '1.234' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, category: '' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, description: '' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, currency: 'dollars' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, expenseDate: '2999-01-01' })).status).toBe(400)
    expect((await post('client1', '/claims', body)).status).toBe(403)
    expect((await request(app).post('/api/expenses/claims').send({ workspaceId: co.id, ...body })).status).toBe(401)
    expect((await request(app).post('/api/expenses/claims').set(as('boss', other)).send({ workspaceId: co.id, ...body })).status).toBe(403)
  })

  it('needs an approval policy and records nothing when refused', async () => {
    const t = await createTenant('NoPolicyExpenseCo', { owner: 'OWNER', ann: 'EMPLOYEE' })
    const res = await post('ann', '/claims', body, t)
    expect(res.status).toBe(409)
    expect((await get('ann', '/claims', t)).body.claims).toEqual([])
  })

  it('creates a pending claim that does not count as a company expense yet', async () => {
    const res = await post('ann', '/claims', body)
    expect(res.status).toBe(201)
    expect(res.body.claim.status).toBe('pending_approval')
    expect(res.body.claim.employeeUserId).toBe(co.users.ann.id)
    expect(Number(res.body.claim.amount)).toBe(45.5)
  })
})

describe('visibility', () => {
  it('shows employees only their own claims, and finance all of them', async () => {
    const annClaim = (await post('ann', '/claims', { ...body, description: 'Ann visibility claim' })).body.claim.id
    const bobClaim = (await post('bob', '/claims', { ...body, description: 'Bob visibility claim' })).body.claim.id
    const annList = (await get('ann', '/claims')).body.claims.map((c: { id: string }) => c.id)
    expect(annList).toContain(annClaim)
    expect(annList).not.toContain(bobClaim)
    expect((await get('ann', '/claims?scope=all')).status).toBe(403)
    const all = (await get('fin', '/claims?scope=all')).body.claims.map((c: { id: string }) => c.id)
    expect(all).toEqual(expect.arrayContaining([annClaim, bobClaim]))
    expect((await get('boss', '/claims', other)).body.claims).toEqual([])
  })

  it('does not list expenses that finance entered directly', async () => {
    const direct = await request(app).post('/api/finance/company/expenses').set(as('fin')).send({ workspaceId: co.id, category: 'office', description: 'Printer paper', amount: '12.00' })
    expect(direct.status).toBe(201)
    const all = (await get('fin', '/claims?scope=all')).body.claims.map((c: { id: string }) => c.id)
    expect(all).not.toContain(direct.body.id)
  })
})

describe('approval and reimbursement', () => {
  it('the requester cannot approve their own claim', async () => {
    const created = await post('ann', '/claims', body)
    expect((await decide('ann', created.body.approvalRequestId)).status).toBeGreaterThanOrEqual(400)
    expect((await claimRow(created.body.claim.id)).status).toBe('pending_approval')
  })

  it('approval marks the claim approved but pays nothing', async () => {
    const accountId = await newAccount('500.00')
    const id = await submitApproved()
    expect((await claimRow(id)).status).toBe('approved')
    expect(await balance(accountId)).toBe(500)
  })

  it('finance reimburses once, from a chosen account, and the ledger balances', async () => {
    const accountId = await newAccount('500.00')
    const id = await submitApproved()
    expect((await post('ann', `/claims/${id}/reimburse`, { accountId })).status).toBe(403)
    const first = await post('fin', `/claims/${id}/reimburse`, { accountId })
    expect(first.status).toBe(200)
    const again = await post('fin', `/claims/${id}/reimburse`, { accountId })
    expect(again.status).toBe(200)
    expect(await balance(accountId)).toBe(454.5)
    expect((await claimRow(id)).status).toBe('reimbursed')
    const entries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceId, id))
    expect(entries).toHaveLength(1)
    const reconcile = await (await import('../ledger/service')).reconcile(co.id)
    expect(JSON.stringify(reconcile)).not.toMatch(/"balanced":false/)
  })

  it('refuses a wrong-currency, missing or underfunded account, and leaves the claim approved', async () => {
    const id = await submitApproved()
    const pkr = await newAccount('500.00', 'PKR')
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId: pkr })).status).toBe(400)
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId: 'not-an-id' })).status).toBe(400)
    const poor = await newAccount('10.00')
    const res = await post('fin', `/claims/${id}/reimburse`, { accountId: poor })
    expect(res.status).toBe(409)
    expect(await balance(poor)).toBe(10)
    expect((await claimRow(id)).status).toBe('approved')
  })

  it('a pending claim cannot be reimbursed', async () => {
    const accountId = await newAccount('500.00')
    const created = await post('ann', '/claims', body)
    expect((await post('fin', `/claims/${created.body.claim.id}/reimburse`, { accountId })).status).toBe(409)
    expect(await balance(accountId)).toBe(500)
  })

  it('rejection and cancellation end the claim', async () => {
    const rejected = await post('ann', '/claims', body)
    expect((await decide('owner', rejected.body.approvalRequestId, 'reject')).status).toBe(200)
    await queue.drain(new Date())
    expect((await claimRow(rejected.body.claim.id)).status).toBe('rejected')

    const cancelled = await post('ann', '/claims', body)
    expect((await post('bob', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBeGreaterThanOrEqual(400)
    expect((await post('ann', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBe(200)
    expect((await claimRow(cancelled.body.claim.id)).status).toBe('cancelled')
    expect((await post('ann', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBe(409)
  })
})

describe('generic expense approvals', () => {
  it('an approved expense request that is not a claim has nothing to run', async () => {
    const created = await request(app).post('/api/approvals/requests').set(as('ann')).send({ workspaceId: co.id, requestType: 'expense', title: 'Booth deposit', amount: 450, currency: 'USD', category: 'events', justification: 'Quarterly event' })
    expect(created.status).toBe(201)
    const id = created.body.request?.id ?? created.body.id
    expect((await decide('owner', id)).status).toBe(200)
    const [row] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id))
    expect(row.state).toBe('approved')
    expect(row.executionState).toBe('not_applicable')
  })

  it('a claim still runs its executor', async () => {
    const created = await post('ann', '/claims', body)
    await decide('owner', created.body.approvalRequestId)
    const [row] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect(row.executionState).toBe('not_started')
    await queue.drain(new Date())
    const [done] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect(done.executionState).toBe('completed')
  })
})

describe('company totals', () => {
  it('count a claim only once it is approved', async () => {
    const t = await createTenant('ExpenseTotalsCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE' })
    expect((await request(app).post('/api/approvals/policies').set(bearer(t.users.owner)).send({ workspaceId: t.id, requestType: 'expense', riskClass: 'high', currency: 'USD', name: 'Expense claims', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 5000 })).status).toBe(201)
    const total = async () => Number((await request(app).get(`/api/finance/company/dashboard?workspaceId=${t.id}`).set(bearer(t.users.fin))).body.metrics.totalExpenses)
    const created = await request(app).post('/api/expenses/claims').set(bearer(t.users.ann)).send({ workspaceId: t.id, ...body })
    expect(created.status).toBe(201)
    expect(await total()).toBe(0)
    await request(app).post(`/api/approvals/requests/${created.body.approvalRequestId}/decide`).set(bearer(t.users.owner)).send({ workspaceId: t.id, decision: 'approve' })
    await queue.drain(new Date())
    expect(await total()).toBe(45.5)
  })
})
