import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

async function newAccount(tenant: TestTenant, balance: string, currency = 'USD', name = 'Payroll account') {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: tenant.id, name, currency, openingBalance: balance, currentBalance: balance }).returning()
  return a.id as string
}
const accountBalance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)

const month = new Date().toISOString().slice(0, 7)
const today = new Date().toISOString().slice(0, 10)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('HrCo', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', worker: 'EMPLOYEE', other: 'EMPLOYEE' })
  await createEmployee(co, 'worker', { name: 'Wendy Worker', compensation: { month, amount: '4000.00', currency: 'USD' } })
  await createEmployee(co, 'other', { name: 'Oscar Other', compensation: { month, amount: '2500.50', currency: 'USD' } })
})

describe('payroll lifecycle', () => {
  let runId: string
  const finance = () => bearer(co.users.finance)

  it('creates a draft with the exact gross total', async () => {
    const res = await request(app).post('/api/workspace/hr/payroll-runs').set(finance()).send({ workspaceId: co.id, month, currency: 'USD' })
    expect(res.status).toBe(201)
    runId = res.body.runId
    const list = await request(app).get(`/api/workspace/hr/payroll-runs?workspaceId=${co.id}&month=${month}`).set(finance())
    expect(list.status).toBe(200)
    expect(list.body.runs).toHaveLength(1)
    expect(list.body.runs[0].status).toBe('draft')
    expect(list.body.runs[0].totalGross).toBe('6500.50')
    expect(list.body.runs[0].items).toHaveLength(2)
  })

  it('refuses a duplicate run for the same month and currency', async () => {
    const res = await request(app).post('/api/workspace/hr/payroll-runs').set(finance()).send({ workspaceId: co.id, month, currency: 'USD' })
    expect(res.status).toBe(409)
  })

  it('rejects illegal transitions (draft cannot be paid directly)', async () => {
    const res = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(finance()).send({ workspaceId: co.id, status: 'paid' })
    expect(res.status).toBe(409)
  })

  it('does not let HR or employees change payroll', async () => {
    for (const user of [co.users.hr, co.users.worker]) {
      const res = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(bearer(user)).send({ workspaceId: co.id, status: 'approved' })
      expect(res.status).toBe(403)
    }
  })

  it('rejects unknown statuses', async () => {
    const res = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(finance()).send({ workspaceId: co.id, status: 'deleted' })
    expect(res.status).toBe(400)
  })

  it('goes draft to approved to paid and records who and when', async () => {
    const approved = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(finance()).send({ workspaceId: co.id, status: 'approved' })
    expect(approved.status).toBe(200)
    const accountId = await newAccount(co, '10000.00')
    const paid = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(finance()).send({ workspaceId: co.id, status: 'paid', accountId })
    expect(paid.status).toBe(200)
    expect(await accountBalance(accountId)).toBe(3499.5)
    const list = await request(app).get(`/api/workspace/hr/payroll-runs?workspaceId=${co.id}&month=${month}`).set(finance())
    expect(list.body.runs[0].status).toBe('paid')
    expect(list.body.runs[0].approvedAt).toBeTruthy()
    expect(list.body.runs[0].paidAt).toBeTruthy()
  })

  it('a paid run is final: it cannot be cancelled or re-approved', async () => {
    for (const status of ['cancelled', 'approved']) {
      const res = await request(app).patch(`/api/workspace/hr/payroll-runs/${runId}`).set(finance()).send({ workspaceId: co.id, status })
      expect(res.status).toBe(409)
    }
  })

  it('a draft can be cancelled and is then final', async () => {
    const tenant = await createTenant('CancelCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    await createEmployee(tenant, 'worker', { compensation: { month, amount: '900.00', currency: 'GBP' } })
    const created = await request(app).post('/api/workspace/hr/payroll-runs').set(bearer(tenant.users.finance)).send({ workspaceId: tenant.id, month, currency: 'GBP' })
    const url = `/api/workspace/hr/payroll-runs/${created.body.runId}`
    expect((await request(app).patch(url).set(bearer(tenant.users.finance)).send({ workspaceId: tenant.id, status: 'cancelled' })).status).toBe(200)
    expect((await request(app).patch(url).set(bearer(tenant.users.finance)).send({ workspaceId: tenant.id, status: 'approved' })).status).toBe(409)
  })

  it('concurrent approvals: exactly one wins', async () => {
    const other = await createTenant('RaceCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    await createEmployee(other, 'worker', { compensation: { month, amount: '100.00', currency: 'EUR' } })
    const created = await request(app).post('/api/workspace/hr/payroll-runs').set(bearer(other.users.finance)).send({ workspaceId: other.id, month, currency: 'EUR' })
    expect(created.status).toBe(201)
    const results = await Promise.all([1, 2, 3, 4].map(() =>
      request(app).patch(`/api/workspace/hr/payroll-runs/${created.body.runId}`).set(bearer(other.users.finance)).send({ workspaceId: other.id, status: 'approved' })))
    const statuses = results.map((r) => r.status).sort()
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    expect(statuses.filter((s) => s === 409)).toHaveLength(3)
  })
})

describe('paying payroll records the outflow in the ledger', () => {
  async function approvedRun(tenant: TestTenant, currency: string, amount: string) {
    await createEmployee(tenant, 'worker', { compensation: { month, amount, currency } })
    const created = await request(app).post('/api/workspace/hr/payroll-runs').set(bearer(tenant.users.finance)).send({ workspaceId: tenant.id, month, currency })
    expect(created.status).toBe(201)
    const url = `/api/workspace/hr/payroll-runs/${created.body.runId}`
    expect((await request(app).patch(url).set(bearer(tenant.users.finance)).send({ workspaceId: tenant.id, status: 'approved' })).status).toBe(200)
    return url
  }
  const pay = (url: string, tenant: TestTenant, body: object, who = 'finance') => request(app).patch(url).set(bearer(tenant.users[who])).send({ workspaceId: tenant.id, status: 'paid', ...body })

  it('needs an account, of the right currency, with enough money; otherwise the run stays approved', async () => {
    const t = await createTenant('PayrollPostCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    const url = await approvedRun(t, 'USD', '1000.00')
    expect((await pay(url, t, {})).status).toBe(400)
    expect((await pay(url, t, { accountId: 'nope' })).status).toBe(400)
    expect((await pay(url, t, { accountId: '00000000-0000-0000-0000-000000000000' })).status).toBe(400)
    const eur = await newAccount(t, '5000.00', 'EUR')
    expect((await pay(url, t, { accountId: eur })).status).toBe(400)
    const poor = await newAccount(t, '999.99')
    const short = await pay(url, t, { accountId: poor })
    expect(short.status).toBe(409)
    expect(short.body.error).toMatch(/Insufficient funds/)
    expect(await accountBalance(poor)).toBe(999.99)
    const [run] = await db.select().from(schema.hrPayrollRuns).where(eq(schema.hrPayrollRuns.workspaceId, t.id))
    expect(run.status).toBe('approved')
    expect(await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, t.id))).toHaveLength(0)
  })

  it("an account from another company is refused", async () => {
    const t = await createTenant('PayrollForeignCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    const url = await approvedRun(t, 'USD', '500.00')
    const foreign = await newAccount(co, '9000.00', 'USD', 'Foreign account')
    expect((await pay(url, t, { accountId: foreign })).status).toBe(400)
    expect(await accountBalance(foreign)).toBe(9000)
  })

  it('posts exactly one balanced entry and debits the account once', async () => {
    const t = await createTenant('PayrollLedgerCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    const url = await approvedRun(t, 'USD', '1234.56')
    const accountId = await newAccount(t, '5000.00')
    expect((await pay(url, t, { accountId })).status).toBe(200)
    expect(await accountBalance(accountId)).toBe(3765.44)
    const entries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, t.id))
    const payrollEntries = entries.filter((e: { sourceType: string }) => e.sourceType === 'payroll_run')
    expect(payrollEntries).toHaveLength(1)
    const lines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, payrollEntries[0].id))
    expect(lines.reduce((sum: number, l: { debit: string }) => sum + Number(l.debit), 0)).toBeCloseTo(1234.56, 2)
    expect(lines.reduce((sum: number, l: { credit: string }) => sum + Number(l.credit), 0)).toBeCloseTo(1234.56, 2)
    const { reconcile } = await import('../ledger/service')
    expect((await reconcile(t.id)).every((r: { inStep: boolean | null }) => r.inStep !== false)).toBe(true)
    // A second attempt changes nothing.
    expect((await pay(url, t, { accountId })).status).toBe(409)
    expect(await accountBalance(accountId)).toBe(3765.44)
  })

  it('simultaneous payments: exactly one wins and the money leaves once', async () => {
    const t = await createTenant('PayrollRaceCo', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE' })
    const url = await approvedRun(t, 'USD', '800.00')
    const accountId = await newAccount(t, '2000.00')
    const results = await Promise.all([1, 2, 3, 4].map(() => pay(url, t, { accountId })))
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409])
    expect(await accountBalance(accountId)).toBe(1200)
  })

  it('needs finance rights as well as payroll rights', async () => {
    const t = await createTenant('PayrollRightsCo', { owner: 'OWNER', finance: 'FINANCE', hr: 'HR', worker: 'EMPLOYEE' })
    const url = await approvedRun(t, 'USD', '300.00')
    const accountId = await newAccount(t, '1000.00')
    expect((await pay(url, t, { accountId }, 'hr')).status).toBe(403)
    expect((await pay(url, t, { accountId }, 'worker')).status).toBe(403)
    expect(await accountBalance(accountId)).toBe(1000)
  })
})

describe('employee clock-in and clock-out', () => {
  const worker = () => bearer(co.users.worker)
  const clock = (action: string, who = worker()) => request(app).post('/api/workspace/hr/me/clock').set(who).send({ workspaceId: co.id, action })

  it('cannot clock out before clocking in', async () => {
    expect((await clock('out')).status).toBe(409)
  })
  it('clocks in once per day', async () => {
    expect((await clock('in')).status).toBe(201)
    expect((await clock('in')).status).toBe(409)
  })
  it('clocks out once per day and shows in the monthly view', async () => {
    expect((await clock('out')).status).toBe(200)
    expect((await clock('out')).status).toBe(409)
    const me = await request(app).get(`/api/workspace/hr/me?workspaceId=${co.id}&month=${month}`).set(worker())
    expect(me.status).toBe(200)
    expect(me.body.canClock).toBe(true)
    const row = me.body.attendance.find((a: { attendanceDate: string }) => a.attendanceDate.slice(0, 10) === today)
    expect(row.clockIn).toBeTruthy()
    expect(row.clockOut).toBeTruthy()
  })
  it('rejects invalid actions', async () => {
    expect((await clock('sideways')).status).toBe(400)
  })
  it('an owner without a linked employee record cannot clock in', async () => {
    expect((await clock('in', bearer(co.users.owner))).status).toBe(404)
  })
  it('employees only ever see their own records', async () => {
    const other = await request(app).get(`/api/workspace/hr/me?workspaceId=${co.id}&month=${month}`).set(bearer(co.users.other))
    expect(other.status).toBe(200)
    expect(other.body.employee.name).toBe('Oscar Other')
    expect(other.body.attendance).toHaveLength(0)
  })
})

describe('leave requests', () => {
  let requestId: string
  const worker = () => bearer(co.users.worker)

  it('an employee can request leave, and invalid dates are rejected', async () => {
    const bad = await request(app).post('/api/workspace/hr/me/leave-requests').set(worker()).send({ workspaceId: co.id, leaveType: 'annual', startDate: `${month}-10`, endDate: `${month}-09` })
    expect(bad.status).toBe(400)
    const ok = await request(app).post('/api/workspace/hr/me/leave-requests').set(worker()).send({ workspaceId: co.id, leaveType: 'annual', startDate: `${month}-10`, endDate: `${month}-12`, reason: 'Family event' })
    expect(ok.status).toBe(201)
    requestId = ok.body.leaveRequestId
  })

  it('the employee cannot approve their own request', async () => {
    const res = await request(app).patch(`/api/workspace/hr/leave-requests/${requestId}`).set(worker()).send({ workspaceId: co.id, status: 'approved' })
    expect(res.status).toBe(403)
  })

  it('HR sees the request, approves it once, and cannot re-decide it', async () => {
    const hr = bearer(co.users.hr)
    const list = await request(app).get(`/api/workspace/hr/leave-requests?workspaceId=${co.id}&month=${month}`).set(hr)
    expect(list.body.leaveRequests.some((r: { id: string }) => r.id === requestId)).toBe(true)
    expect((await request(app).patch(`/api/workspace/hr/leave-requests/${requestId}`).set(hr).send({ workspaceId: co.id, status: 'approved' })).status).toBe(200)
    expect((await request(app).patch(`/api/workspace/hr/leave-requests/${requestId}`).set(hr).send({ workspaceId: co.id, status: 'declined' })).status).toBe(404)
  })
})

describe('attendance records', () => {
  it('HR records attendance; a second record for the same day is a conflict', async () => {
    const hr = bearer(co.users.hr)
    const employeeId = co.users.other.employeeId
    const body = { workspaceId: co.id, employeeId, attendanceDate: `${month}-03`, status: 'present' }
    expect((await request(app).post('/api/workspace/hr/attendance').set(hr).send(body)).status).toBe(201)
    expect((await request(app).post('/api/workspace/hr/attendance').set(hr).send(body)).status).toBe(409)
  })
  it('rejects clock-out earlier than clock-in and impossible dates', async () => {
    const hr = bearer(co.users.hr)
    const employeeId = co.users.other.employeeId
    const reversed = await request(app).post('/api/workspace/hr/attendance').set(hr).send({ workspaceId: co.id, employeeId, attendanceDate: `${month}-04`, clockIn: `${month}-04T10:00:00Z`, clockOut: `${month}-04T09:00:00Z` })
    expect(reversed.status).toBe(400)
    const impossible = await request(app).post('/api/workspace/hr/attendance').set(hr).send({ workspaceId: co.id, employeeId, attendanceDate: '2026-02-31' })
    expect(impossible.status).toBe(400)
  })
  it('employees cannot record attendance for others', async () => {
    const res = await request(app).post('/api/workspace/hr/attendance').set(bearer(co.users.worker)).send({ workspaceId: co.id, employeeId: co.users.other.employeeId, attendanceDate: `${month}-05` })
    expect(res.status).toBe(403)
  })
})
