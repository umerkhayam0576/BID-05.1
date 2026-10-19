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
let usd: string
let pkr: string

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const id = (who: string) => co.users[who].id
const pay = {
  get: (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/payments${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t)),
  post: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/payments${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
  put: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).put(`/api/payments${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
}
const ledger = (who: string, path: string) => request(app).get(`/api/ledger${path}${path.includes('?') ? '&' : '?'}workspaceId=${co.id}`).set(as(who))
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
const row = async (requestId: string) => (await db.select().from(schema.paymentRequests).where(eq(schema.paymentRequests.id, requestId)))[0]
const year = new Date().getUTCFullYear()
const req1 = (who: string, body: Record<string, unknown>) => pay.post(who, '/requests', { payeeName: 'Print Shop', purpose: 'Flyers', amount: 100, currency: 'USD', category: 'office', ...body })
const budgetOf = async (name: string) => ((await pay.get('fin', '/budgets')).body.budgets as Array<{ name: string; paid: string; committed: string; pending: string; remaining: string; limitAmount: string }>).find((b) => b.name === name)!

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('PaymentCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('PaymentOther', { boss: 'OWNER' })
  usd = await newAccount(10000, 'USD')
  pkr = await newAccount(2000000, 'PKR')
  const policy = (body: object) => request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, riskClass: 'high', ...body })
  for (const body of [
    { requestType: 'payment', name: 'Small USD', mode: 'single', eligibleRoles: ['OWNER'], currency: 'USD', amountMax: 1000 },
    { requestType: 'payment', name: 'Large USD', mode: 'unanimous', eligibleUserIds: [id('owner'), id('admin')], currency: 'USD', amountMin: 1000 },
    { requestType: 'payment', name: 'PKR payments', mode: 'single', eligibleRoles: ['OWNER'], currency: 'PKR', amountMax: 500000 },
    { requestType: 'budget_change', name: 'Budget changes', mode: 'unanimous', eligibleUserIds: [id('owner'), id('admin')] },
  ]) expect((await policy(body)).status).toBe(201)
  const budget = (body: object) => pay.post('fin', '/budgets', { periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, ...body })
  expect((await budget({ name: 'Office USD', category: 'office', currency: 'USD', limitAmount: 2000 })).status).toBe(201)
  expect((await budget({ name: 'Office PKR', category: 'office', currency: 'PKR', limitAmount: 1000000 })).status).toBe(201)
})

describe('payment requests', () => {
  it('are validated, need the permission and a policy for their currency and amount, and record nothing when refused', async () => {
    expect((await req1('ann', { amount: 0 })).status).toBe(400)
    expect((await req1('ann', { amount: '10.123' })).status).toBe(400)
    expect((await req1('ann', { currency: 'dollars' })).status).toBe(400)
    expect((await req1('ann', { payeeName: '' })).status).toBe(400)
    expect((await req1('client1', {})).status).toBe(403)
    expect((await request(app).post('/api/payments/requests').send({ workspaceId: co.id })).status).toBe(401)
    expect((await request(app).post('/api/payments/requests').set(as('boss', other)).send({ workspaceId: co.id, payeeName: 'x', purpose: 'x', amount: 1, currency: 'USD' })).status).toBe(403)
    const before = (await db.select().from(schema.paymentRequests).where(eq(schema.paymentRequests.workspaceId, co.id))).length
    const eur = await req1('ann', { currency: 'EUR' })
    expect(eur.status).toBe(409)
    expect(eur.body.error).toMatch(/No approval policy covers a payment request of 100 EUR/)
    expect((await db.select().from(schema.paymentRequests).where(eq(schema.paymentRequests.workspaceId, co.id))).length).toBe(before)
  })

  it('approval is not payment: finance chooses the account, then it is recorded once as an expense in the ledger', async () => {
    const created = await req1('ann', { amount: 250.5 })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const rid = created.body.paymentRequest.id as string
    const approvalId = created.body.approvalRequestId as string
    expect((await decide('ann', approvalId)).status).toBe(403)
    expect((await decide('fin', approvalId)).status).toBe(403)
    expect((await decide('owner', approvalId)).body.request.state).toBe('approved')
    await settle()
    expect(await row(rid)).toMatchObject({ status: 'approved', paidAt: null })
    expect(await balance(usd)).toBe(10000)
    expect((await pay.put('ann', `/requests/${rid}/account`, { accountId: usd })).status).toBe(403)
    expect((await pay.put('fin', `/requests/${rid}/account`, { accountId: pkr })).status).toBe(400)
    const set = await pay.put('fin', `/requests/${rid}/account`, { accountId: usd })
    expect(set.body.paid).toBe(true)
    expect(await balance(usd)).toBe(9749.5)
    const paid = await row(rid)
    expect(paid.status).toBe('paid')
    const entry = (await ledger('fin', `/entries/${paid.journalEntryId}`)).body
    expect(entry.entry).toMatchObject({ currency: 'USD', sourceType: 'payment_request' })
    const expenseLine = entry.lines.find((l: { debit: string }) => l.debit === '250.50')
    expect(expenseLine.account).toMatch(/Operating expenses \(USD\)/)
    expect(expenseLine.dimension).toMatchObject({ category: 'office', paymentRequestId: rid })
    expect(entry.lines.find((l: { credit: string }) => l.credit === '250.50').account).toMatch(/^Bank:/)
    expect((await pay.put('fin', `/requests/${rid}/account`, { accountId: usd })).status).toBe(409)
    await settle()
    expect(await balance(usd)).toBe(9749.5)
    const recon = (await ledger('fin', '/reconciliation')).body.accounts.find((a: { financeAccountId: string }) => a.financeAccountId === usd)
    expect(recon).toMatchObject({ inLedger: true, inStep: true, difference: '0.00' })
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved', 'payment.account_chosen', 'payment.recorded', 'approval.executed']))
  })

  it('never overdraws the paying account', async () => {
    const poor = await newAccount(10, 'USD')
    const created = await req1('ann', { amount: 90, category: 'misc' })
    await decide('owner', created.body.approvalRequestId)
    await settle()
    const set = await pay.put('fin', `/requests/${created.body.paymentRequest.id}/account`, { accountId: poor })
    expect(set.body.paid).toBe(false)
    expect(await balance(poor)).toBe(10)
    expect((await row(created.body.paymentRequest.id)).status).toBe('approved')
  })

  it('rejection and cancellation pay nothing', async () => {
    const a = await req1('ann', { category: 'misc' })
    expect((await decide('owner', a.body.approvalRequestId, 'reject', 'No budget')).status).toBe(200)
    expect((await row(a.body.paymentRequest.id)).status).toBe('rejected')
    const b = await req1('ann', { category: 'misc' })
    expect((await pay.post('bob', `/requests/${b.body.paymentRequest.id}/cancel`)).status).toBe(403)
    expect((await pay.post('ann', `/requests/${b.body.paymentRequest.id}/cancel`)).status).toBe(200)
    expect((await row(b.body.paymentRequest.id)).status).toBe('cancelled')
  })

  it('shows the full track record: who asked, who approved, the rule and every event', async () => {
    const a = await req1('ann', { amount: 1500, category: 'misc' })
    expect((await decide('owner', a.body.approvalRequestId)).body.request.state).toBe('pending')
    await decide('admin', a.body.approvalRequestId)
    await settle()
    await pay.put('fin', `/requests/${a.body.paymentRequest.id}/account`, { accountId: usd })
    const record = (await pay.get('ann', `/requests/${a.body.paymentRequest.id}/record`)).body.approval
    expect(record.requestedBy.name).toBe('ann')
    expect(record.policy).toMatchObject({ name: 'Large USD', mode: 'unanimous' })
    expect(record.approvedBy.map((x: { name: string }) => x.name).sort()).toEqual(['admin', 'owner'])
    expect(record.timeline.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved_by', 'approval.approved', 'payment.recorded']))
    expect(record.state).toBe('approved')
    expect((await pay.get('fin', `/requests/${a.body.paymentRequest.id}/record`)).status).toBe(200)
    expect((await pay.get('bob', `/requests/${a.body.paymentRequest.id}/record`)).status).toBe(404)
    expect((await request(app).get(`/api/approvals/requests/${a.body.approvalRequestId}/record?workspaceId=${co.id}`).set(as('owner'))).status).toBe(200)
  })
})

describe('currencies are kept apart', () => {
  it('a rupee payment is judged by the rupee policy, paid from a rupee account, and never touches USD', async () => {
    const usdBefore = await balance(usd)
    const created = await req1('ann', { currency: 'PKR', amount: 45000, category: 'office' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const [approval] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect((approval.policySnapshot as { policyName: string }).policyName).toBe('PKR payments')
    expect(approval.currency).toBe('PKR')
    await decide('owner', created.body.approvalRequestId)
    await settle()
    const wrong = await pay.put('fin', `/requests/${created.body.paymentRequest.id}/account`, { accountId: usd })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error).toMatch(/holds USD, but the payment is in PKR/)
    expect((await pay.put('fin', `/requests/${created.body.paymentRequest.id}/account`, { accountId: pkr })).body.paid).toBe(true)
    expect(await balance(pkr)).toBe(1955000)
    expect(await balance(usd)).toBe(usdBefore)
    const entry = (await ledger('fin', `/entries/${(await row(created.body.paymentRequest.id)).journalEntryId}`)).body.entry
    expect(entry.currency).toBe('PKR')
  })

  it('a USD budget never absorbs a rupee payment, and budgets report each currency on its own', async () => {
    const usdBudget = await budgetOf('Office USD')
    const pkrBudget = await budgetOf('Office PKR')
    expect(Number(pkrBudget.paid)).toBe(45000)
    expect(Number(pkrBudget.remaining)).toBe(955000)
    expect(Number(usdBudget.paid)).toBe(250.5)
    const wrongCurrency = await req1('ann', { currency: 'PKR', amount: 10, budgetId: (await pay.get('fin', '/budgets')).body.budgets.find((b: { name: string }) => b.name === 'Office USD').id })
    expect(wrongCurrency.status).toBe(400)
    expect(wrongCurrency.body.error).toMatch(/never mix currencies/)
  })

  it('summaries are per currency with no combined figure', async () => {
    const summary = (await pay.get('fin', '/summary')).body.byCurrency as Array<{ currency: string; paid: string }>
    expect(summary.find((s) => s.currency === 'USD')!.paid).toBe('1750.50')
    expect(summary.find((s) => s.currency === 'PKR')!.paid).toBe('45000.00')
    expect(Object.keys(summary[0])).not.toContain('total')
    const report = (await ledger('fin', '/report')).body.byCurrency as Array<{ currency: string; expenses: string; balanced: boolean }>
    expect(report.find((r) => r.currency === 'PKR')!.expenses).toBe('45000.00')
    expect(Number(report.find((r) => r.currency === 'USD')!.expenses)).toBe(1750.5)
    expect(report.every((r) => r.balanced)).toBe(true)
  })
})

describe('budgets', () => {
  it('reserve pending requests, refuse overspending without a reason, and flag it for the approvers when a reason is given', async () => {
    expect((await pay.post('fin', '/budgets', { name: 'Tight', category: 'tight', currency: 'USD', limitAmount: 500, periodStart: `${year}-01-01`, periodEnd: `${year}-12-31` })).status).toBe(201)
    const a = await req1('ann', { category: 'tight', amount: 300 })
    expect(a.status).toBe(201)
    expect(a.body.budget.name).toBe('Tight')
    expect(Number((await budgetOf('Tight')).pending)).toBe(300)
    expect(Number((await budgetOf('Tight')).remaining)).toBe(200)
    const over = await req1('ann', { category: 'tight', amount: 250 })
    expect(over.status).toBe(409)
    expect(over.body.error).toMatch(/would exceed the budget "Tight": 200\.00 USD remains/)
    const forced = await req1('ann', { category: 'tight', amount: 250, overBudgetReason: 'Urgent client event' })
    expect(forced.status).toBe(201)
    expect(forced.body.overBudget).toBe(true)
    const [approval] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, forced.body.approvalRequestId))
    expect(approval.justification).toMatch(/EXCEEDS the budget by 50\.00/)
    expect(approval.justification).toMatch(/Urgent client event/)
    const exact = await req1('ann', { category: 'tight', amount: 0 })
    expect(exact.status).toBe(400)
    // Cancelling frees the reservation.
    await pay.post('ann', `/requests/${a.body.paymentRequest.id}/cancel`)
    expect(Number((await budgetOf('Tight')).pending)).toBe(250)
  })

  it('simultaneous requests cannot together exceed the budget', async () => {
    await pay.post('fin', '/budgets', { name: 'Race', category: 'race', currency: 'USD', limitAmount: 1000, periodStart: `${year}-01-01`, periodEnd: `${year}-12-31` })
    const results = await Promise.all(Array.from({ length: 6 }, () => req1('ann', { category: 'race', amount: 300 })))
    expect(results.filter((r) => r.status === 201)).toHaveLength(3)
    expect(results.filter((r) => r.status === 409)).toHaveLength(3)
    expect(Number((await budgetOf('Race')).pending)).toBe(900)
  })

  it('only finance can create or close budgets; a budget needs sensible values', async () => {
    const body = { name: 'X', currency: 'USD', limitAmount: 10, periodStart: `${year}-01-01`, periodEnd: `${year}-12-31` }
    expect((await pay.post('ann', '/budgets', body)).status).toBe(403)
    expect((await pay.post('fin', '/budgets', { ...body, limitAmount: 0 })).status).toBe(400)
    expect((await pay.post('fin', '/budgets', { ...body, currency: 'US' })).status).toBe(400)
    expect((await pay.post('fin', '/budgets', { ...body, periodEnd: `${year - 1}-01-01` })).status).toBe(400)
    expect((await pay.get('ann', '/budgets')).status).toBe(403)
    const made = await pay.post('fin', '/budgets', { ...body, name: 'Temp' })
    expect((await pay.post('ann', `/budgets/${made.body.budget.id}/close`)).status).toBe(403)
    expect((await pay.post('fin', `/budgets/${made.body.budget.id}/close`)).status).toBe(200)
    expect((await pay.post('fin', `/budgets/${made.body.budget.id}/close`)).status).toBe(404)
    expect((await pay.get('boss', '/budgets', other)).body.budgets).toHaveLength(0)
  })

  it('a limit changes only through an approval, never below what is committed', async () => {
    const budget = (await pay.get('fin', '/budgets')).body.budgets.find((b: { name: string }) => b.name === 'Tight')
    expect((await pay.post('ann', `/budgets/${budget.id}/change`, { newLimit: 900, reason: 'x' })).status).toBe(403)
    const low = await pay.post('fin', `/budgets/${budget.id}/change`, { newLimit: 100, reason: 'Cut' })
    expect(low.status).toBe(409)
    expect((await pay.post('fin', `/budgets/${budget.id}/change`, { newLimit: 900, reason: '' })).status).toBe(400)
    const ok = await pay.post('fin', `/budgets/${budget.id}/change`, { newLimit: 900, reason: 'Event season' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect((await pay.post('fin', `/budgets/${budget.id}/change`, { newLimit: 950, reason: 'again' })).status).toBe(409)
    expect(Number((await budgetOf('Tight')).limitAmount)).toBe(500)
    expect((await decide('fin', ok.body.approvalRequestId)).status).toBe(403)
    await decide('owner', ok.body.approvalRequestId)
    expect(Number((await budgetOf('Tight')).limitAmount)).toBe(500)
    await decide('admin', ok.body.approvalRequestId)
    await settle()
    expect(Number((await budgetOf('Tight')).limitAmount)).toBe(900)
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${ok.body.approvalRequestId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toContain('budget.limit_changed')
  })
})

describe('isolation', () => {
  it('people see their own requests; finance sees all; another company sees nothing', async () => {
    expect((await pay.get('bob', '/requests')).body.requests).toHaveLength(0)
    expect((await pay.get('ann', '/requests')).body.requests.length).toBeGreaterThan(0)
    expect((await pay.get('ann', '/requests?scope=all')).status).toBe(403)
    expect((await pay.get('fin', '/requests?scope=all')).body.requests.every((r: { workspaceId: string }) => r.workspaceId === co.id)).toBe(true)
    expect((await pay.get('boss', '/requests?scope=all', other)).body.requests).toHaveLength(0)
    expect((await pay.get('client1', '/requests')).status).toBe(403)
  })
})
