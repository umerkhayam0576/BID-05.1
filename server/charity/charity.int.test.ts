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
let accountId: string

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/charity${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const send = (method: 'post' | 'put', who: string, path: string, body: object = {}, t: TestTenant = co) => request(app)[method](`/api/charity${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, id: string, decision = 'approve', comment?: string) => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment })
const drain = () => queue.drain(new Date())
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const today = () => day(0)
const base = { recipientName: 'Local Food Bank', purpose: 'Winter food drive', currency: 'USD', category: 'charity' }

async function newAccount(balance: string, currency = 'USD') {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, currency, openingBalance: balance, currentBalance: balance }).returning()
  return a.id as string
}
const balance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
const request1 = async (id: string) => (await db.select().from(schema.charityRequests).where(eq(schema.charityRequests.id, id)))[0]
const mandate = async (id: string) => (await db.select().from(schema.charityMandates).where(eq(schema.charityMandates.id, id)))[0]
const payments = async (where: { requestId?: string; mandateId?: string }) => db.select().from(schema.charityPayments).where(where.requestId ? eq(schema.charityPayments.requestId, where.requestId) : eq(schema.charityPayments.mandateId, where.mandateId!))
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications ?? []) as Array<{ title: string; body: string }>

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
  co = await createTenant('CharityCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', cat: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('CharityOther', { boss: 'OWNER' })
  accountId = await newAccount('1000.00')
  const pol = (body: object) => request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'charity', riskClass: 'high', currency: 'USD', ...body })
  expect((await pol({ name: 'Small donation', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 1000 })).status).toBe(201)
  expect((await pol({ name: 'Small donation PKR', mode: 'single', eligibleRoles: ['OWNER'], currency: 'PKR', amountMax: 1000000 })).status).toBe(201)
  expect((await pol({ name: 'Large commitment', mode: 'unanimous', eligibleUserIds: [co.users.owner.id, co.users.admin.id], amountMin: 1000 })).status).toBe(201)
})

describe('schedule arithmetic', () => {
  it('counts from the start date so month ends do not drift', () => {
    const d = (start: string, f: 'weekly' | 'monthly' | 'quarterly' | 'yearly', n: number) => svc.occurrenceDate(start, f, n)
    expect([0, 1, 2, 3].map((n) => d('2027-01-31', 'monthly', n))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']) // 2027 is not a leap year
    expect(d('2028-01-31', 'monthly', 1)).toBe('2028-02-29')
    expect(d('2027-01-01', 'weekly', 3)).toBe('2027-01-22')
    expect(d('2027-11-15', 'quarterly', 1)).toBe('2028-02-15')
    expect(d('2028-02-29', 'yearly', 1)).toBe('2029-02-28')
    expect(d('2028-02-29', 'yearly', 4)).toBe('2032-02-29')
  })
})

describe('one-off donation requests', () => {
  it('validates input, requires a policy and the right permission, and records nothing when refused', async () => {
    expect((await send('post', 'ann', '/requests', { ...base, amount: 0 })).status).toBe(400)
    expect((await send('post', 'ann', '/requests', { ...base, amount: '10.123' })).status).toBe(400)
    expect((await send('post', 'ann', '/requests', { ...base, amount: 10, recipientName: '' })).status).toBe(400)
    expect((await send('post', 'ann', '/requests', { ...base, amount: 10, currency: 'dollars' })).status).toBe(400)
    expect((await send('post', 'client1', '/requests', { ...base, amount: 10 })).status).toBe(403)
    expect((await request(app).post('/api/charity/requests').send({ workspaceId: co.id, ...base, amount: 10 })).status).toBe(401)
    expect((await request(app).post('/api/charity/requests').set(as('boss', other)).send({ workspaceId: co.id, ...base, amount: 10 })).status).toBe(403)
    const t = await createTenant('NoPolicyCo', { owner: 'OWNER', ann: 'EMPLOYEE' })
    const res = await send('post', 'ann', '/requests', { ...base, amount: 10 }, t)
    expect(res.status).toBe(409)
    expect(await db.select().from(schema.charityRequests).where(eq(schema.charityRequests.workspaceId, t.id))).toHaveLength(0)
  })

  it('approval is not payment: it waits for a paying account, finance chooses one, and the donation is recorded exactly once', async () => {
    const created = await send('post', 'ann', '/requests', { ...base, amount: 200 })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = created.body.charityRequest.id as string
    const approvalId = created.body.approvalRequestId as string
    expect(created.body.charityRequest).toMatchObject({ status: 'pending', amount: '200.00', accountId: null })
    expect((await decide('fin', approvalId)).status).toBe(403)
    expect((await decide('ann', approvalId)).status).toBe(403)
    expect((await decide('owner', approvalId)).body.request.state).toBe('approved')
    await drain() // another test file's worker may pick the job up first, so wait for the outcome rather than count it
    for (let i = 0; i < 40; i++) {
      const [state] = await db.select({ s: schema.approvalRequests.executionState }).from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId))
      if (state.s === 'failed') break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(await request1(id)).toMatchObject({ status: 'approved' })
    expect((await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId)))[0]).toMatchObject({ state: 'approved', executionState: 'failed' })
    expect(await balance(accountId)).toBe(1000)
    expect(await payments({ requestId: id })).toHaveLength(1)
    expect((await payments({ requestId: id }))[0]).toMatchObject({ status: 'blocked' })

    expect((await send('put', 'ann', `/requests/${id}/account`, { accountId })).status).toBe(403)
    const eur = await newAccount('500.00', 'EUR')
    expect((await send('put', 'fin', `/requests/${id}/account`, { accountId: eur })).status).toBe(400)
    expect((await send('put', 'fin', `/requests/${id}/account`, { accountId: 'not-a-uuid' })).status).toBe(400)
    const chosen = await send('put', 'fin', `/requests/${id}/account`, { accountId })
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200)
    expect(chosen.body.paid).toBe(true)
    expect(await request1(id)).toMatchObject({ status: 'paid' })
    expect(await balance(accountId)).toBe(800)
    const [pay] = await payments({ requestId: id })
    expect(pay).toMatchObject({ status: 'posted', amount: '200.00', accountId })
    const [txn] = await db.select().from(schema.financeTransactions).where(eq(schema.financeTransactions.id, pay.transactionId!))
    expect(txn).toMatchObject({ amount: '-200.00', category: 'charity_donation', status: 'posted' })
    expect(txn.metadata).toMatchObject({ approvalRequestId: approvalId, charityRequestId: id })
    expect((await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId)))[0]).toMatchObject({ executionState: 'completed' })

    // Repeating anything, in any order, never pays twice.
    await drain()
    await Promise.all([svc.payCharityRequest(id), svc.payCharityRequest(id)])
    expect((await send('put', 'fin', `/requests/${id}/account`, { accountId })).status).toBe(409)
    expect(await balance(accountId)).toBe(800)
    expect(await payments({ requestId: id })).toHaveLength(1)

    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved', 'charity.account_chosen', 'charity.payment_recorded', 'approval.executed']))
    expect((await notes('ann')).map((n) => n.title)).toContain('Your donation was recorded as paid')
  })

  it('never overdraws an account: it stays approved and unpaid until there is enough money', async () => {
    const poor = await newAccount('50.00')
    const created = await send('post', 'ann', '/requests', { ...base, amount: 120 })
    await decide('owner', created.body.approvalRequestId)
    await drain()
    await send('put', 'fin', `/requests/${created.body.charityRequest.id}/account`, { accountId: poor })
    const id = created.body.charityRequest.id as string
    expect(await request1(id)).toMatchObject({ status: 'approved' })
    expect(await balance(poor)).toBe(50)
    expect((await payments({ requestId: id }))[0].note).toMatch(/Insufficient funds/)
    await db.update(schema.financeAccounts).set({ currentBalance: '500.00' }).where(eq(schema.financeAccounts.id, poor))
    const retry = await send('put', 'fin', `/requests/${id}/account`, { accountId: poor })
    expect(retry.body.paid).toBe(true)
    expect(await balance(poor)).toBe(380)
    expect(await request1(id)).toMatchObject({ status: 'paid' })
  })

  it('rejection and cancellation pay nothing and say so', async () => {
    const a = await send('post', 'ann', '/requests', { ...base, amount: 30 })
    expect((await decide('owner', a.body.approvalRequestId, 'reject', 'Not this year')).status).toBe(200)
    expect(await request1(a.body.charityRequest.id)).toMatchObject({ status: 'rejected' })
    const b = await send('post', 'ann', '/requests', { ...base, amount: 30 })
    expect((await send('post', 'cat', `/requests/${b.body.charityRequest.id}/cancel`)).status).toBe(403)
    expect((await send('post', 'ann', `/requests/${b.body.charityRequest.id}/cancel`, { reason: 'Oops' })).status).toBe(200)
    expect(await request1(b.body.charityRequest.id)).toMatchObject({ status: 'cancelled' })
    expect((await send('put', 'fin', `/requests/${b.body.charityRequest.id}/account`, { accountId })).status).toBe(409)
    expect(await payments({ requestId: b.body.charityRequest.id })).toHaveLength(0)
  })

  it('people see their own requests; finance sees all; other companies see none', async () => {
    expect((await get('cat', '/requests')).body.requests).toHaveLength(0)
    expect((await get('ann', '/requests')).body.requests.length).toBeGreaterThan(0)
    expect((await get('ann', '/requests?scope=all')).status).toBe(403)
    expect((await get('fin', '/requests?scope=all')).body.requests.every((r: { workspaceId: string }) => r.workspaceId === co.id)).toBe(true)
    expect((await get('boss', '/requests?scope=all', other)).body.requests).toHaveLength(0)
    expect((await request(app).get(`/api/charity/requests?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await get('client1', '/requests')).status).toBe(403)
    expect((await get('ann', '/payments')).status).toBe(403)
    expect((await get('fin', '/payments')).body.payments.length).toBeGreaterThan(0)
  })
})

describe('recurring mandates', () => {
  const m = (extra: object = {}) => ({ ...base, amount: 400, frequency: 'monthly', startDate: today(), occurrences: 3, ...extra })

  it('must be bounded, start today or later, and are approved against the total commitment', async () => {
    expect((await send('post', 'ann', '/mandates', m({ occurrences: undefined }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ occurrences: 241 }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ occurrences: 0 }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ startDate: '2020-01-01' }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ frequency: 'daily' }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ occurrences: undefined, endDate: day(-1) }))).status).toBe(400)
    expect((await send('post', 'ann', '/mandates', m({ accountId }))).status).toBe(403)
    const byEnd = await send('post', 'ann', '/mandates', m({ occurrences: undefined, endDate: day(70), amount: 10 }))
    expect(byEnd.status, JSON.stringify(byEnd.body)).toBe(201)
    expect(byEnd.body.mandate.totalOccurrences).toBe(3)
    const created = await send('post', 'ann', '/mandates', m())
    expect(created.status).toBe(201)
    expect(created.body.commitment).toBe('1200.00')
    const [approval] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect(approval.amount).toBe('1200.00')
    expect((approval.policySnapshot as { policyName: string }).policyName).toBe('Large commitment')
  })

  it('needs both partners, then pays each due date once, never overdraws, and completes', async () => {
    const created = await send('post', 'ann', '/mandates', m())
    const id = created.body.mandate.id as string
    const approvalId = created.body.approvalRequestId as string
    expect((await decide('owner', approvalId)).body.request.state).toBe('pending')
    expect((await mandate(id)).status).toBe('pending_approval')
    expect((await decide('admin', approvalId)).body.request.state).toBe('approved')
    await drain()
    expect((await mandate(id)).status).toBe('active')
    // No paying account yet: nothing is paid, and the creator is told once.
    expect(await svc.runDueMandates()).toBe(0)
    expect(await svc.runDueMandates()).toBe(0)
    expect((await payments({ mandateId: id }))[0]).toMatchObject({ status: 'blocked' })
    expect((await notes('ann')).filter((n) => n.title === 'A recurring donation could not be paid')).toHaveLength(1)

    const acct = await newAccount('5000.00')
    expect((await send('put', 'ann', `/mandates/${id}/account`, { accountId: acct })).status).toBe(403)
    expect((await send('put', 'fin', `/mandates/${id}/account`, { accountId: acct })).status).toBe(200)
    const before = await balance(acct)
    expect(await svc.runDueMandates()).toBe(1)
    expect(await svc.runDueMandates()).toBe(0)
    expect(await balance(acct)).toBe(before - 400)
    expect(await svc.runDueMandates(new Date(Date.now() + 31 * 86_400_000))).toBe(1)
    expect(await svc.runDueMandates(new Date(Date.now() + 31 * 86_400_000))).toBe(0)
    // Two servers scanning at the same instant still pay a due date once.
    const results = await Promise.all([svc.runDueMandates(new Date(Date.now() + 70 * 86_400_000)), svc.runDueMandates(new Date(Date.now() + 70 * 86_400_000))])
    expect(results[0] + results[1]).toBe(1)
    expect(await balance(acct)).toBe(before - 1200)
    expect(await mandate(id)).toMatchObject({ status: 'completed', occurrencesDone: 3 })
    expect(await payments({ mandateId: id })).toHaveLength(3)
    expect(await svc.runDueMandates(new Date(Date.now() + 400 * 86_400_000))).toBe(0)
    expect(await balance(acct)).toBe(before - 1200)
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string; source: string }>)
    expect(trail.filter((l) => l.action === 'charity.mandate_payment_recorded')).toHaveLength(3)
    expect(trail.find((l) => l.action === 'charity.mandate_payment_recorded')!.source).toBe('automation')
  })

  it('a payment that cannot be made waits, and is paid when the account has the money', async () => {
    const created = await send('post', 'fin', '/mandates', m({ amount: 100, occurrences: 2, accountId: await newAccount('60.00') }))
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = created.body.mandate.id as string
    await decide('owner', created.body.approvalRequestId)
    await drain()
    expect(await svc.runDueMandates()).toBe(0)
    expect((await payments({ mandateId: id }))[0].note).toMatch(/Insufficient funds/)
    expect((await mandate(id)).status).toBe('active')
    await db.update(schema.financeAccounts).set({ currentBalance: '1000.00' }).where(eq(schema.financeAccounts.id, (await mandate(id)).accountId!))
    expect(await svc.runDueMandates()).toBe(1)
    expect((await mandate(id)).occurrencesDone).toBe(1)
  })

  it('pausing stops payments; resuming skips what fell due meanwhile instead of paying a lump sum; only the owner of it can change it', async () => {
    const acct = await newAccount('9000.00')
    const created = await send('post', 'fin', '/mandates', m({ amount: 100, occurrences: 5, accountId: acct }))
    const id = created.body.mandate.id as string
    await decide('owner', created.body.approvalRequestId)
    await drain()
    expect((await send('post', 'cat', `/mandates/${id}/pause`)).status).toBe(403)
    expect((await send('post', 'fin', `/mandates/${id}/resume`)).status).toBe(409)
    expect((await send('post', 'fin', `/mandates/${id}/pause`)).status).toBe(200)
    await svc.runDueMandates(new Date(Date.now() + 40 * 86_400_000))
    // The first payment fell due on the day it was approved; pausing stops everything after that.
    expect(await payments({ mandateId: id })).toHaveLength(1)
    await db.update(schema.charityMandates).set({ startDate: day(-40) }).where(eq(schema.charityMandates.id, id))
    const resumed = await send('post', 'fin', `/mandates/${id}/resume`)
    expect(resumed.body).toMatchObject({ status: 'active', skipped: 1 })
    expect(await mandate(id)).toMatchObject({ occurrencesSkipped: 1, occurrencesDone: 1 })
    await svc.runDueMandates()
    expect(await payments({ mandateId: id })).toHaveLength(1)
    expect((await send('post', 'owner', `/mandates/${id}/cancel`, { reason: 'Ending it' })).status).toBe(200)
    expect((await mandate(id)).status).toBe('cancelled')
    await svc.runDueMandates(new Date(Date.now() + 400 * 86_400_000))
    expect(await payments({ mandateId: id })).toHaveLength(1)
    expect((await send('post', 'owner', `/mandates/${id}/cancel`)).status).toBe(409)
  })

  it('a rejected or cancelled-before-approval mandate never becomes active or pays', async () => {
    const a = await send('post', 'ann', '/mandates', m())
    await decide('owner', a.body.approvalRequestId, 'reject', 'Too large')
    expect((await mandate(a.body.mandate.id)).status).toBe('rejected')
    const b = await send('post', 'ann', '/mandates', m())
    expect((await send('post', 'ann', `/mandates/${b.body.mandate.id}/cancel`)).status).toBe(200)
    expect((await mandate(b.body.mandate.id)).status).toBe('cancelled')
    expect((await decide('admin', b.body.approvalRequestId)).status).toBe(409)
    expect(await payments({ mandateId: b.body.mandate.id })).toHaveLength(0)
  })

  it('mandates are private to their company', async () => {
    expect((await get('ann', '/mandates?scope=all')).status).toBe(403)
    expect((await get('fin', '/mandates?scope=all')).body.mandates.every((x: { workspaceId: string }) => x.workspaceId === co.id)).toBe(true)
    expect((await get('boss', '/mandates?scope=all', other)).body.mandates).toHaveLength(0)
    const some = (await get('fin', '/mandates?scope=all')).body.mandates[0]
    expect((await request(app).post(`/api/charity/mandates/${some.id}/cancel`).set(as('boss', other)).send({ workspaceId: other.id })).status).toBe(404)
    void and
  })
})

describe('track record and currencies', () => {
  it('records who asked, who approved (every partner), who chose the account and the ledger entry', async () => {
    const created = await send('post', 'ann', '/mandates', { ...base, amount: 400, frequency: 'monthly', startDate: today(), occurrences: 3 })
    const approvalId = created.body.approvalRequestId as string
    await decide('owner', approvalId); await decide('admin', approvalId)
    await drain()
    const acct = await newAccount('5000.00')
    await send('put', 'fin', `/mandates/${created.body.mandate.id}/account`, { accountId: acct })
    await svc.runDueMandates()
    const record = (await get('ann', `/mandates/${created.body.mandate.id}/record`)).body
    expect(record.approval.requestedBy.name).toBe('ann')
    expect(record.approval.policy).toMatchObject({ name: 'Large commitment', mode: 'unanimous' })
    expect(record.approval.approvedBy.map((x: { name: string }) => x.name).sort()).toEqual(['admin', 'owner'])
    expect(record.approval.stages[0].approvers.every((a: { decision: string }) => a.decision === 'approve')).toBe(true)
    const actions = record.approval.timeline.map((e: { action: string }) => e.action)
    expect(actions).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved_by', 'approval.approved', 'charity.mandate_activated', 'charity.mandate_account_chosen', 'charity.mandate_payment_recorded']))
    expect(record.approval.timeline.find((e: { action: string }) => e.action === 'charity.mandate_account_chosen').by).toBe('fin')
    expect(record.payments).toHaveLength(1)
    expect(record.mandate).toMatchObject({ occurrencesDone: 1, totalOccurrences: 3 })
    expect((await get('fin', `/mandates/${created.body.mandate.id}/record`)).status).toBe(200)
    expect((await get('cat', `/mandates/${created.body.mandate.id}/record`)).status).toBe(404)
    expect((await request(app).get(`/api/charity/mandates/${created.body.mandate.id}/record?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)

    const one = await send('post', 'ann', '/requests', { ...base, amount: 80 })
    await decide('owner', one.body.approvalRequestId)
    await drain()
    await send('put', 'fin', `/requests/${one.body.charityRequest.id}/account`, { accountId: acct })
    const donation = (await get('ann', `/requests/${one.body.charityRequest.id}/record`)).body
    expect(donation.donation).toMatchObject({ status: 'paid', currency: 'USD' })
    expect(donation.approval.approvedBy.map((x: { name: string }) => x.name)).toEqual(['owner'])
    expect(donation.approval.timeline.map((e: { action: string }) => e.action)).toContain('charity.payment_recorded')
  })

  it('totals each currency on its own: dollars in USD, rupees in PKR', async () => {
    const rupees = await newAccount('900000.00', 'PKR')
    const d = await send('post', 'ann', '/requests', { ...base, amount: 150000, currency: 'PKR' })
    expect(d.status, JSON.stringify(d.body)).toBe(201)
    await decide('owner', d.body.approvalRequestId)
    await drain()
    const usdAccount = await newAccount('1000.00')
    const wrong = await send('put', 'fin', `/requests/${d.body.charityRequest.id}/account`, { accountId: usdAccount })
    expect(wrong.status).toBe(400)
    expect((await send('put', 'fin', `/requests/${d.body.charityRequest.id}/account`, { accountId: rupees })).body.paid).toBe(true)
    expect(await balance(rupees)).toBe(750000)
    expect(await balance(usdAccount)).toBe(1000)
    const summary = (await get('fin', '/summary')).body.byCurrency as Array<{ currency: string; paidTotal: string; paidCount: number; committedRemaining: string }>
    const usdRow = summary.find((s) => s.currency === 'USD')!
    const pkrRow = summary.find((s) => s.currency === 'PKR')!
    expect(pkrRow.paidTotal).toBe('150000.00')
    expect(Number(usdRow.paidTotal)).toBeLessThan(150000)
    expect(Number(usdRow.paidTotal)).toBeGreaterThan(0)
    expect((await get('ann', '/summary')).status).toBe(403)
  })
})
