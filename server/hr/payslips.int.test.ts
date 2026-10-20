import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let co: TestTenant
let other: TestTenant
let eurRun = ''

const month = new Date().toISOString().slice(0, 7)
const year = Number(month.slice(0, 4))
const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const getJson = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/workspace/hr${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))

async function runAndPay(currency: string, balance: string, finalStatus: 'paid' | 'approved' | 'draft') {
  const created = await request(app).post('/api/workspace/hr/payroll-runs').set(as('finance')).send({ workspaceId: co.id, month, currency })
  expect(created.status).toBe(201)
  const url = `/api/workspace/hr/payroll-runs/${created.body.runId}`
  if (finalStatus !== 'draft') expect((await request(app).patch(url).set(as('finance')).send({ workspaceId: co.id, status: 'approved' })).status).toBe(200)
  if (finalStatus === 'paid') {
    const [account] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: `Pay ${currency}`, currency, openingBalance: balance, currentBalance: balance }).returning()
    expect((await request(app).patch(url).set(as('finance')).send({ workspaceId: co.id, status: 'paid', accountId: account.id })).status).toBe(200)
  }
  return created.body.runId as string
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('PayslipCo', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('PayslipOther', { boss: 'OWNER' })
  await createEmployee(co, 'ann', { name: 'Ann Payee', compensation: { month, amount: '2000.00', currency: 'USD' } })
  await createEmployee(co, 'bob', { name: 'Bob Payee', compensation: { month, amount: '3000.00', currency: 'USD' } })
  // Cat is paid in EUR, so a second run exists in another currency.
  await createEmployee(co, 'cat', { name: 'Cat Payee', compensation: { month, amount: '500.00', currency: 'EUR' } })
})

describe('payslips', () => {
  it('exist only once the run is paid', async () => {
    const draftRun = await runAndPay('EUR', '0', 'draft')
    expect((await getJson('cat', `/me/payslips?year=${year}`)).body.payslips).toHaveLength(0)
    const approvedBefore = await request(app).patch(`/api/workspace/hr/payroll-runs/${draftRun}`).set(as('finance')).send({ workspaceId: co.id, status: 'approved' })
    expect(approvedBefore.status).toBe(200)
    expect((await getJson('cat', `/me/payslips?year=${year}`)).body.payslips).toHaveLength(0)
    eurRun = draftRun // stays approved; paid later in the history tests
  })

  it('show an employee only their own pay, with the gross-only disclaimer', async () => {
    await runAndPay('USD', '10000.00', 'paid')
    const ann = await getJson('ann', `/me/payslips?year=${year}`)
    expect(ann.status).toBe(200)
    expect(ann.body.payslips).toHaveLength(1)
    expect(ann.body.payslips[0]).toMatchObject({ period: month, currency: 'USD', grossAmount: '2000.00', employeeName: 'Ann Payee' })
    expect(ann.body.payslips[0].note).toMatch(/No tax, deductions or net pay/)
    const bob = await getJson('bob', `/me/payslips?year=${year}`)
    expect(bob.body.payslips).toHaveLength(1)
    expect(bob.body.payslips[0].grossAmount).toBe('3000.00')
    expect(JSON.stringify(ann.body)).not.toContain('Bob Payee')
  })

  it('a single payslip opens for its owner only, and the view is audited', async () => {
    const annSlip = (await getJson('ann', `/me/payslips?year=${year}`)).body.payslips[0]
    const bobSlip = (await getJson('bob', `/me/payslips?year=${year}`)).body.payslips[0]
    expect((await getJson('ann', `/me/payslips/${annSlip.id}`)).status).toBe(200)
    expect((await getJson('ann', `/me/payslips/${bobSlip.id}`)).status).toBe(404)
    expect((await getJson('ann', '/me/payslips/not-an-id')).status).toBe(404)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))
    expect((audit.body.logs as Array<{ action: string }>).some((l) => l.action === 'payslip.viewed')).toBe(true)
  })

  it('are refused to clients, people without an employee record, strangers and the signed-out', async () => {
    expect((await getJson('client1', '/me/payslips')).status).toBe(403)
    expect((await getJson('owner', '/me/payslips')).status).toBe(404)
    expect((await request(app).get(`/api/workspace/hr/me/payslips?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get(`/api/workspace/hr/me/payslips?workspaceId=${co.id}`)).status).toBe(401)
    expect((await getJson('ann', '/me/payslips?year=1999')).status).toBe(400)
  })

  it('only list paid runs in the requested year', async () => {
    expect((await getJson('ann', `/me/payslips?year=${year - 1}`)).body.payslips).toHaveLength(0)
  })
})

describe('payroll history', () => {
  it('shows every run of the year with status and head count, and totals paid runs per currency', async () => {
    const [account] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: 'Pay EUR', currency: 'EUR', openingBalance: '5000.00', currentBalance: '5000.00' }).returning()
    expect((await request(app).patch(`/api/workspace/hr/payroll-runs/${eurRun}`).set(as('finance')).send({ workspaceId: co.id, status: 'paid', accountId: account.id })).status).toBe(200)
    const res = await getJson('hr', `/payroll-history?year=${year}`)
    // The HR role has no payroll view in some setups; the finance role always does.
    const history = res.status === 200 ? res : await getJson('finance', `/payroll-history?year=${year}`)
    expect(history.status).toBe(200)
    const periods = history.body.runs.map((r: { period: string; currency: string; status: string }) => `${r.period} ${r.currency} ${r.status}`)
    expect(periods).toEqual(expect.arrayContaining([`${month} USD paid`, `${month} EUR paid`]))
    const usd = history.body.runs.find((r: { currency: string; status: string }) => r.currency === 'USD' && r.status === 'paid')
    expect(usd).toMatchObject({ totalGross: '5000.00', employees: 2 })
    expect(history.body.paidByCurrency).toEqual([{ currency: 'EUR', totalGross: '500.00' }, { currency: 'USD', totalGross: '5000.00' }])
    expect(history.body.note).toMatch(/Gross pay/)
  })

  it('is closed to employees, clients and other companies', async () => {
    expect((await getJson('ann', `/payroll-history?year=${year}`)).status).toBe(403)
    expect((await getJson('client1', `/payroll-history?year=${year}`)).status).toBe(403)
    expect((await request(app).get(`/api/workspace/hr/payroll-history?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await getJson('finance', '/payroll-history?year=abc')).status).toBe(400)
  })
})
