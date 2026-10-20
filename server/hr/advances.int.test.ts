import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const base = '/api/workspace/hr/advances'
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`${base}${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, approvalId: string, decision = 'approve', t: TestTenant = co) => request(app).post(`/api/approvals/requests/${approvalId}/decide`).set(as(who, t)).send({ workspaceId: t.id, decision, comment: decision === 'approve' ? undefined : 'Not now' })
const ask = (who: string, body: object = {}) => post(who, '', { amount: '300.00', currency: 'USD', installments: 3, reason: 'Rent deposit', ...body })
const advanceRow = async (id: string) => (await db.select().from(schema.hrAdvances).where(eq(schema.hrAdvances.id, id)))[0]
const balance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
async function newAccount(t: TestTenant, amount: string, currency = 'USD') {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: t.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, currency, openingBalance: amount, currentBalance: amount }).returning()
  return a.id as string
}
async function pay(runId: string, accountId: string, t: TestTenant = co) {
  const url = `/api/workspace/hr/payroll-runs/${runId}`
  expect((await request(app).patch(url).set(as('fin', t)).send({ workspaceId: t.id, status: 'approved' })).status).toBe(200)
  return request(app).patch(url).set(as('fin', t)).send({ workspaceId: t.id, status: 'paid', accountId })
}
async function draft(month: string, t: TestTenant = co) {
  const res = await request(app).post('/api/workspace/hr/payroll-runs').set(as('fin', t)).send({ workspaceId: t.id, month, currency: 'USD' })
  expect(res.status).toBe(201)
  const runId = res.body.runId as string
  const items = await db.select().from(schema.hrPayrollItems).where(eq(schema.hrPayrollItems.payrollRunId, runId))
  const deduction = (who: string) => Number(items.find((i: { employeeId: string }) => i.employeeId === t.users[who].employeeId)?.deductionAmount ?? 0)
  return { runId, deduction }
}
async function compensate(t: TestTenant, who: string, month: string, amount: string) {
  await db.insert(schema.employeeCompensation).values({ workspaceId: t.id, employeeId: t.users[who].employeeId!, effectiveMonth: `${month}-01`, grossAmount: amount, currency: 'USD', payFrequency: 'monthly', createdByUserId: t.users.owner.id })
}
async function approveAndDisburse(who: string, accountId: string, body: object = {}) {
  const created = await ask(who, body)
  expect(created.status).toBe(201)
  expect((await decide('owner', created.body.approvalRequestId)).status).toBe(200)
  await queue.drain(new Date())
  expect((await post('fin', `/${created.body.advance.id}/disburse`, { accountId })).status).toBe(200)
  return created.body.advance.id as string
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
  co = await createTenant('AdvanceCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('AdvanceOther', { boss: 'OWNER' })
  for (const who of ['ann', 'bob', 'cat']) await createEmployee(co, who)
  const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'employee_advance', riskClass: 'high', currency: 'USD', name: 'Advances', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 100000 })
  expect(policy.status).toBe(201)
})

describe('requesting an advance', () => {
  it('validates input and permissions', async () => {
    expect((await ask('ann', { amount: 0 })).status).toBe(400)
    expect((await ask('ann', { amount: '10.123' })).status).toBe(400)
    expect((await ask('ann', { currency: 'dollars' })).status).toBe(400)
    expect((await ask('ann', { installments: 0 })).status).toBe(400)
    expect((await ask('ann', { installments: 37 })).status).toBe(400)
    expect((await ask('ann', { installments: 1.5 })).status).toBe(400)
    expect((await ask('ann', { reason: '' })).status).toBe(400)
    expect((await ask('client1')).status).toBe(403)
    expect((await ask('owner')).status).toBe(404) // an owner with no employee record has no pay to repay from
    expect((await request(app).post(base).send({ workspaceId: co.id, amount: 1, currency: 'USD', installments: 1, reason: 'x' })).status).toBe(401)
    expect((await request(app).post(base).set(as('boss', other)).send({ workspaceId: co.id, amount: 1, currency: 'USD', installments: 1, reason: 'x' })).status).toBe(403)
  })

  it('needs an approval policy, and records nothing when refused', async () => {
    const t = await createTenant('NoPolicyAdvanceCo', { owner: 'OWNER', ann: 'EMPLOYEE' })
    await createEmployee(t, 'ann')
    const res = await post('ann', '', { amount: '100', currency: 'USD', installments: 2, reason: 'Travel' }, t)
    expect(res.status).toBe(409)
    expect((await get('ann', '', t)).body.advances).toEqual([])
  })

  it('allows one open advance at a time, and a cancelled one frees the slot', async () => {
    const first = await ask('bob')
    expect(first.status).toBe(201)
    expect(first.body.advance).toMatchObject({ status: 'pending_approval', installments: 3, installmentAmount: '100.00' })
    expect((await ask('bob')).status).toBe(409)
    expect((await post('ann', `/${first.body.advance.id}/cancel`)).status).toBeGreaterThanOrEqual(400)
    expect((await post('bob', `/${first.body.advance.id}/cancel`)).status).toBe(200)
    expect((await advanceRow(first.body.advance.id)).status).toBe('cancelled')
    expect((await post('bob', `/${first.body.advance.id}/cancel`)).status).toBe(409)
    const second = await ask('bob', { amount: '100.00', installments: 1 })
    expect(second.status).toBe(201)
    expect((await post('bob', `/${second.body.advance.id}/cancel`)).status).toBe(200)
  })

  it('rounds the installment up to the cent', async () => {
    const created = await ask('bob', { amount: '100.00', installments: 3 })
    expect(created.body.advance.installmentAmount).toBe('33.34')
    await post('bob', `/${created.body.advance.id}/cancel`)
  })
})

describe('approval, disbursement and repayment through payroll', () => {
  let advanceId = ''
  let account = ''

  it('the borrower cannot approve their own request, and approval pays nothing', async () => {
    account = await newAccount(co, '5000.00')
    const created = await ask('ann')
    advanceId = created.body.advance.id
    expect((await decide('ann', created.body.approvalRequestId)).status).toBeGreaterThanOrEqual(400)
    expect((await advanceRow(advanceId)).status).toBe('pending_approval')
    expect((await decide('owner', created.body.approvalRequestId)).status).toBe(200)
    await queue.drain(new Date())
    expect((await advanceRow(advanceId)).status).toBe('approved')
    expect(await balance(account)).toBe(5000)
  })

  it('finance disburses once, from a chosen account, and the ledger balances', async () => {
    expect((await post('ann', `/${advanceId}/disburse`, { accountId: account })).status).toBe(403)
    expect((await post('fin', `/${advanceId}/disburse`, { accountId: 'nope' })).status).toBe(400)
    expect((await post('fin', `/${advanceId}/disburse`, { accountId: await newAccount(co, '999.00', 'EUR') })).status).toBe(400)
    const poor = await newAccount(co, '50.00')
    expect((await post('fin', `/${advanceId}/disburse`, { accountId: poor })).status).toBe(409)
    expect(await balance(poor)).toBe(50)
    expect((await post('fin', `/${advanceId}/disburse`, { accountId: account })).status).toBe(200)
    expect((await post('fin', `/${advanceId}/disburse`, { accountId: account })).status).toBe(200)
    expect(await balance(account)).toBe(4700)
    expect((await advanceRow(advanceId)).status).toBe('disbursed')
    const entries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceId, advanceId))
    expect(entries).toHaveLength(1)
    const { reconcile } = await import('../ledger/service')
    expect((await reconcile(co.id)).every((r: { inStep: boolean | null }) => r.inStep !== false)).toBe(true)
  })

  it('a payroll draft takes the installment, paying posts net pay, and the repayment counts only once paid', async () => {
    for (const month of ['2031-01', '2031-02', '2031-03', '2031-04', '2031-05']) { await compensate(co, 'ann', month, '1000.00'); await compensate(co, 'bob', month, '500.00') }
    const m1 = await draft('2031-01')
    expect(m1.deduction('ann')).toBe(100)
    expect(m1.deduction('bob')).toBe(0)
    expect(Number((await advanceRow(advanceId)).repaidAmount)).toBe(0) // planned, not yet repaid
    const payAccount = await newAccount(co, '10000.00')
    expect((await pay(m1.runId, payAccount)).status).toBe(200)
    expect(await balance(payAccount)).toBe(8600) // 1500 gross less 100 repaid = 1400 net
    expect(Number((await advanceRow(advanceId)).repaidAmount)).toBe(100)
    const [entry] = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceId, m1.runId))
    const lines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, entry.id))
    const total = (k: 'debit' | 'credit') => lines.reduce((sum: number, l: Record<string, string>) => sum + Number(l[k]), 0)
    expect(total('debit')).toBeCloseTo(1500, 2)
    expect(total('credit')).toBeCloseTo(1500, 2)
    expect(lines).toHaveLength(3)
    const { reconcile } = await import('../ledger/service')
    expect((await reconcile(co.id)).every((r: { inStep: boolean | null }) => r.inStep !== false)).toBe(true)
  })

  it("the payslip shows gross, the repayment and net pay", async () => {
    const slips = await request(app).get(`/api/workspace/hr/me/payslips?workspaceId=${co.id}&year=2031`).set(as('ann'))
    expect(slips.body.payslips[0]).toMatchObject({ period: '2031-01', grossAmount: '1000.00', deductionAmount: '100.00', netAmount: '900.00' })
    const bobSlips = await request(app).get(`/api/workspace/hr/me/payslips?workspaceId=${co.id}&year=2031`).set(as('bob'))
    expect(bobSlips.body.payslips[0]).toMatchObject({ grossAmount: '500.00', deductionAmount: '0.00', netAmount: '500.00' })
  })

  it('open drafts reserve installments, a cancelled draft releases them, and the advance closes when fully repaid', async () => {
    const m2 = await draft('2031-02')
    const m3 = await draft('2031-03')
    const m4 = await draft('2031-04')
    expect(m2.deduction('ann')).toBe(100)
    expect(m3.deduction('ann')).toBe(100)
    expect(m4.deduction('ann')).toBe(0) // 300 - 100 repaid - 200 reserved in open drafts
    expect((await request(app).patch(`/api/workspace/hr/payroll-runs/${m3.runId}`).set(as('fin')).send({ workspaceId: co.id, status: 'cancelled' })).status).toBe(200)
    const m5 = await draft('2031-05')
    expect(m5.deduction('ann')).toBe(100) // the cancelled draft's installment is available again
    const payAccount = await newAccount(co, '10000.00')
    expect((await pay(m2.runId, payAccount)).status).toBe(200)
    expect((await pay(m5.runId, payAccount)).status).toBe(200)
    expect(await advanceRow(advanceId)).toMatchObject({ status: 'repaid', repaidAmount: '300.00' })
    const repayments = (await get('ann', `/${advanceId}/repayments`)).body.repayments
    expect(repayments.map((r: { period: string; state: string }) => `${r.period} ${r.state}`)).toEqual(['2031-01 repaid', '2031-02 repaid', '2031-05 repaid'])
  })

  it('once repaid, the employee can ask again', async () => {
    const again = await ask('ann', { amount: '50.00', installments: 1 })
    expect(again.status).toBe(201)
    await post('ann', `/${again.body.advance.id}/cancel`)
  })
})

describe('deductions never take more than the pay', () => {
  it('caps the deduction at gross pay, lets a zero-net run be paid, and leaves the rest outstanding', async () => {
    await compensate(co, 'cat', '2032-01', '80.00')
    const bankAccount = await newAccount(co, '5000.00')
    const advanceId = await approveAndDisburse('cat', bankAccount, { amount: '1000.00', installments: 1 })
    const run = await draft('2032-01')
    expect(run.deduction('cat')).toBe(80)
    const payAccount = await newAccount(co, '10.00')
    expect((await pay(run.runId, payAccount)).status).toBe(200)
    expect(await balance(payAccount)).toBe(10) // net pay was zero: nothing left the account
    expect(await advanceRow(advanceId)).toMatchObject({ status: 'disbursed', repaidAmount: '80.00' })
    const slip = await request(app).get(`/api/workspace/hr/me/payslips?workspaceId=${co.id}&year=2032`).set(as('cat'))
    expect(slip.body.payslips[0]).toMatchObject({ grossAmount: '80.00', deductionAmount: '80.00', netAmount: '0.00' })
    const { reconcile } = await import('../ledger/service')
    expect((await reconcile(co.id)).every((r: { inStep: boolean | null }) => r.inStep !== false)).toBe(true)
  })
})

describe('who can see advances', () => {
  it('employees see only their own; payroll and finance see all; other companies see nothing', async () => {
    const mine = (await get('ann', '')).body.advances
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((a: { employeeName: string }) => a.employeeName === 'ann')).toBe(true)
    expect((await get('ann', '?scope=all')).status).toBe(403)
    const all = (await get('fin', '?scope=all')).body.advances.map((a: { employeeName: string }) => a.employeeName)
    expect(all).toEqual(expect.arrayContaining(['ann', 'cat']))
    expect((await get('boss', '', other)).body.advances).toEqual([])
    const someId = (await get('fin', '?scope=all')).body.advances[0].id
    expect((await get('bob', `/${someId}/repayments`)).status).toBe(404)
    expect((await get('boss', `/${someId}/repayments`, other)).status).toBe(404)
  })
})
