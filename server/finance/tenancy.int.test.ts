import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let acme: TestTenant
let globex: TestTenant

const companyReadRoutes = [
  '/api/finance/company/dashboard',
  '/api/finance/company/accounts',
  '/api/finance/company/loan-people',
  '/api/finance/company/loan-eligibility/policies',
  '/api/finance/company/loan-applications',
  '/api/finance/company/loans',
  '/api/finance/company/expenses',
  '/api/finance/company/invoices',
  '/api/finance/company/payments',
  '/api/finance/company/tasks',
  '/api/finance/company/reconciliations',
]

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('FinAcme', { owner: 'OWNER', finance: 'FINANCE', hr: 'HR', worker: 'EMPLOYEE' })
  globex = await createTenant('FinGlobex', { boss: 'OWNER' })
})

describe('company finance: authentication and tenancy', () => {
  it.each(companyReadRoutes)('GET %s requires sign-in', async (path) => {
    expect((await request(app).get(`${path}?workspaceId=${acme.id}`)).status).toBe(401)
  })

  it.each(companyReadRoutes)("GET %s is closed to another company's owner", async (path) => {
    const res = await request(app).get(`${path}?workspaceId=${globex.id}`).set(bearer(acme.users.owner))
    expect(res.status).toBe(403)
  })

  it("an Acme owner cannot write into Globex's books", async () => {
    const expense = await request(app).post('/api/finance/company/expenses').set(bearer(acme.users.owner)).send({ workspaceId: globex.id, description: 'x', amount: 10 })
    expect(expense.status).toBe(403)
    const account = await request(app).post('/api/finance/company/accounts').set(bearer(acme.users.owner)).send({ workspaceId: globex.id, name: 'Sneaky' })
    expect(account.status).toBe(403)
  })
})

describe('company finance: roles inside one company', () => {
  it('the owner can open the finance dashboard', async () => {
    expect((await request(app).get(`/api/finance/company/dashboard?workspaceId=${acme.id}`).set(bearer(acme.users.owner))).status).toBe(200)
  })
  it('the Finance role can read and write company finance', async () => {
    expect((await request(app).get(`/api/finance/company/dashboard?workspaceId=${acme.id}`).set(bearer(acme.users.finance))).status).toBe(200)
    expect((await request(app).get(`/api/finance/company/loans?workspaceId=${acme.id}`).set(bearer(acme.users.finance))).status).toBe(200)
  })
  it('HR and ordinary employees are denied company finance', async () => {
    for (const user of [acme.users.hr, acme.users.worker]) {
      for (const path of ['dashboard', 'loans', 'expenses', 'invoices']) {
        const res = await request(app).get(`/api/finance/company/${path}?workspaceId=${acme.id}`).set(bearer(user))
        expect(res.status).toBe(403)
      }
    }
  })
})

describe('company finance: errors do not leak internals', () => {
  it('a malformed id produces a generic error without SQL or table names', async () => {
    const res = await request(app).get(`/api/finance/company/loans/not-a-uuid/payments?workspaceId=${acme.id}`).set(bearer(acme.users.owner))
    expect(res.status).toBeGreaterThanOrEqual(400)
    const body = JSON.stringify(res.body)
    expect(body).not.toMatch(/select|insert|from "|app_|params|invalid input syntax/i)
  })
})
