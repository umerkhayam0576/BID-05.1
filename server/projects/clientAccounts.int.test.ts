import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const accounts = (who: string, t: TestTenant = co) => request(app).get(`/api/projects/clients/accounts?workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(path).set(as(who, t)).send({ workspaceId: t.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ClientAccountsCo', { owner: 'OWNER', employee: 'EMPLOYEE' })
  other = await createTenant('ClientAccountsOther', { boss: 'OWNER' })
})

describe('Client accounts', () => {
  it('shows each client with open projects and what was invoiced and paid, per currency', async () => {
    const created = await post('owner', '/api/projects/clients', { name: 'Jason Miller', company: 'Hensel Phelps', email: 'jm@hp.example', phone: '+1 555 0100', agreementTier: 'MASTER AGREEMENT', division: 'Commercial', contactTitle: 'Pre-Con Director' })
    expect(created.status).toBe(201)
    const project = await post('owner', '/api/projects', { name: 'Tower fit-out', clientId: created.body.id })
    expect(project.status).toBe(201)
    await post('owner', '/api/projects', { name: 'Garage', clientId: created.body.id })

    // One invoice through the project, one typed by the client's company name (matched to the record), one in another currency.
    expect((await post('owner', '/api/finance/company/invoices', { invoiceNumber: 'HP-1', issueDate: '2026-01-01', dueDate: '2026-01-31', amount: 1000, currency: 'USD', client: 'x', project: 'y', projectId: project.body.id })).status).toBe(201)
    expect((await post('owner', '/api/finance/company/invoices', { invoiceNumber: 'HP-2', issueDate: '2026-01-02', dueDate: '2099-01-31', amount: 500, currency: 'USD', client: 'hensel phelps', project: 'Garage' })).status).toBe(201)
    expect((await post('owner', '/api/finance/company/invoices', { invoiceNumber: 'HP-3', issueDate: '2026-01-03', dueDate: '2099-01-31', amount: 200, currency: 'EUR', client: 'Hensel Phelps', project: 'Garage' })).status).toBe(201)
    const { db } = await import('../db')
    const { financeInvoices } = await import('../db/app-schema')
    const { and, eq } = await import('drizzle-orm')
    await db.update(financeInvoices).set({ paidAmount: '400.00' }).where(and(eq(financeInvoices.workspaceId, co.id), eq(financeInvoices.invoiceNumber, 'HP-1')))

    const res = await accounts('owner')
    expect(res.status).toBe(200)
    expect(res.body.canManage).toBe(true)
    const row = res.body.accounts.find((a: { id: string }) => a.id === created.body.id)
    expect(row).toMatchObject({ name: 'Jason Miller', company: 'Hensel Phelps', agreementTier: 'MASTER AGREEMENT', division: 'Commercial', contactTitle: 'Pre-Con Director', activeProjects: 2 })
    const usd = row.money.find((m: { currency: string }) => m.currency === 'USD')
    expect(usd).toMatchObject({ invoiced: 1500, paid: 400, overdueInvoices: 1 })
    expect(row.money.find((m: { currency: string }) => m.currency === 'EUR')).toMatchObject({ invoiced: 200, paid: 0 })
  })

  it('lists the company cash movements with who and how, one account currency each, and leaves transfers out', async () => {
    const account = await post('owner', '/api/finance/company/accounts', { name: 'Operating', openingBalance: 1000, currency: 'USD' })
    expect(account.status).toBe(201)
    const income = await post('owner', '/api/finance/company/transactions', { accountId: account.body.id, transactionType: 'income', amount: 750, category: 'Client Milestone Revenue', description: 'Phase 2', counterparty: 'Hensel Phelps', paymentMethod: 'Wire Transfer', reference: 'WIRE-9' })
    expect(income.status, JSON.stringify(income.body)).toBe(201)
    const out = await post('owner', '/api/finance/company/transactions', { accountId: account.body.id, transactionType: 'adjustment', amount: -200, category: 'Software & Technology', description: 'Licences' })
    expect(out.status).toBe(201)

    const res = await request(app).get(`/api/finance/company/cash-movements?workspaceId=${co.id}`).set(as('owner'))
    expect(res.status).toBe(200)
    const moved = res.body.movements as Array<{ description: string; amount: string; currency: string; account: string; counterparty: string | null; paymentMethod: string | null; reference: string | null }>
    expect(moved.find((m) => m.description === 'Phase 2')).toMatchObject({ amount: '750.00', currency: 'USD', account: 'Operating', counterparty: 'Hensel Phelps', paymentMethod: 'Wire Transfer', reference: 'WIRE-9' })
    expect(moved.find((m) => m.description === 'Licences')).toMatchObject({ amount: '-200.00', counterparty: null })

    expect((await request(app).get(`/api/finance/company/cash-movements?workspaceId=${co.id}`).set(as('employee'))).status).toBeGreaterThanOrEqual(400)
    const outsider = await request(app).get(`/api/finance/company/cash-movements?workspaceId=${other.id}`).set(as('boss', other))
    expect(outsider.body.movements).toEqual([])
  })

  it('needs the clients permission and keeps companies apart', async () => {
    expect((await accounts('employee')).status).toBe(403)
    const outsider = await accounts('boss', other)
    expect(outsider.status).toBe(200)
    expect(outsider.body.accounts).toEqual([])
  })
})
