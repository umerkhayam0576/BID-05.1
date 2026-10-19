import request from 'supertest'
import { and, eq, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const owner = () => bearer(co.users.owner)
let seq = 0

async function newAccount(opening: number) {
  const res = await request(app).post('/api/finance/company/accounts').set(owner()).send({ workspaceId: co.id, name: `Acct ${++seq}`, openingBalance: opening })
  expect(res.status).toBe(201)
  return res.body.id as string
}

async function balance(accountId: string) {
  const [row] = await db.select({ b: schema.financeAccounts.currentBalance }).from(schema.financeAccounts).where(eq(schema.financeAccounts.id, accountId))
  return Number(row.b)
}

/** opening balance plus every posted ledger entry must equal the stored balance. */
async function expectLedgerReconciles(accountId: string) {
  const [account] = await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, accountId))
  const [sum] = await db.select({ total: sql<string>`coalesce(sum(${schema.financeTransactions.amount}), 0)` }).from(schema.financeTransactions)
    .where(and(eq(schema.financeTransactions.accountId, accountId), eq(schema.financeTransactions.status, 'posted')))
  expect((Number(account.openingBalance) * 100 + Number(sum.total) * 100) / 100).toBeCloseTo(Number(account.currentBalance), 2)
}

const post = (accountId: string, body: Record<string, unknown>) =>
  request(app).post('/api/finance/company/transactions').set(owner()).send({ workspaceId: co.id, accountId, description: 'Test entry', ...body })

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LedgerCo', { owner: 'OWNER', worker: 'EMPLOYEE', borrower: 'EMPLOYEE' })
  other = await createTenant('LedgerOther', { boss: 'OWNER' })
})

describe('company ledger', () => {
  it('income and adjustments change the balance and are recorded exactly', async () => {
    const account = await newAccount(100)
    expect((await post(account, { transactionType: 'income', amount: 50.25 })).status).toBe(201)
    expect((await post(account, { transactionType: 'adjustment', amount: -20.1 })).status).toBe(201)
    expect((await post(account, { transactionType: 'adjustment', amount: 5 })).status).toBe(201)
    expect(await balance(account)).toBeCloseTo(135.15, 2)
    await expectLedgerReconciles(account)
  })

  it('rejects zero, negative income, unknown types, and overdrawing adjustments (nothing is recorded)', async () => {
    const account = await newAccount(50)
    expect((await post(account, { transactionType: 'income', amount: 0 })).status).toBe(400)
    expect((await post(account, { transactionType: 'income', amount: -5 })).status).toBe(400)
    expect((await post(account, { transactionType: 'refund', amount: 5 })).status).toBe(400)
    expect((await post(account, { transactionType: 'adjustment', amount: -60 })).status).toBe(400)
    expect(await balance(account)).toBe(50)
    await expectLedgerReconciles(account)
  })

  it('cannot post to another company\'s account', async () => {
    const theirs = (await request(app).post('/api/finance/company/accounts').set(bearer(other.users.boss)).send({ workspaceId: other.id, name: 'T', openingBalance: 10 })).body.id
    expect((await post(theirs, { transactionType: 'income', amount: 5 })).status).toBe(400)
  })

  it('concurrent postings never lose an update', async () => {
    const account = await newAccount(0)
    const results = await Promise.all(Array.from({ length: 12 }, () => post(account, { transactionType: 'income', amount: 10 })))
    expect(results.every((r) => r.status === 201)).toBe(true)
    expect(await balance(account)).toBe(120)
    await expectLedgerReconciles(account)
  })

  it('stays reconciled across loans, repayments and manual entries', async () => {
    const account = await newAccount(1000)
    const loan = await request(app).post('/api/finance/company/loans').set(owner()).send({
      workspaceId: co.id, borrowerUserId: co.users.borrower.id, borrowerName: 'B', loanNumber: `LED-${Date.now()}`, principalAmount: 400, disbursementAccountId: account,
    })
    expect(loan.status).toBe(201)
    await request(app).post(`/api/finance/company/loans/${loan.body.loan.id}/payments`).set(owner()).send({ workspaceId: co.id, accountId: account, amount: 150, principalAmount: 150 })
    await post(account, { transactionType: 'income', amount: 33.33 })
    await post(account, { transactionType: 'adjustment', amount: -10.01 })
    expect(await balance(account)).toBeCloseTo(1000 - 400 + 150 + 33.33 - 10.01, 2)
    await expectLedgerReconciles(account)
  })
})

describe('company expenses', () => {
  it('records a submitted expense and rejects non-positive amounts', async () => {
    const base = { workspaceId: co.id, category: 'Travel', description: 'Site visit' }
    const ok = await request(app).post('/api/finance/company/expenses').set(owner()).send({ ...base, amount: 42.5 })
    expect(ok.status).toBe(201)
    expect(ok.body.status).toBe('submitted')
    expect((await request(app).post('/api/finance/company/expenses').set(owner()).send({ ...base, amount: 0 })).status).toBe(400)
    expect((await request(app).post('/api/finance/company/expenses').set(owner()).send({ ...base, amount: -3 })).status).toBe(400)
  })
})

describe('company invoices', () => {
  const invoice = (body: Record<string, unknown> = {}, who = owner(), tenant: TestTenant = co) =>
    request(app).post('/api/finance/company/invoices').set(who).send({
      workspaceId: tenant.id, invoiceNumber: `INV-${Date.now().toString(36)}-${++seq}`, issueDate: '2026-01-10', dueDate: '2026-02-10', amount: 250, client: 'Client', project: 'Project', ...body,
    })
  const pay = (invoiceNumber: string, body: Record<string, unknown> = {}, who = owner(), tenant: TestTenant = co) =>
    request(app).post(`/api/finance/company/invoices/${invoiceNumber}/payments`).set(who).send({ workspaceId: tenant.id, amount: 250, paymentMethod: 'wire_transfer', ...body })

  it('creates an issued invoice, and refuses duplicates, zero amounts and impossible dates', async () => {
    const number = `INV-DUP-${Date.now()}`
    const first = await invoice({ invoiceNumber: number })
    expect(first.status).toBe(201)
    expect(first.body.status).toBe('issued')
    expect(first.body.totalAmount).toBe('250.00')
    expect((await invoice({ invoiceNumber: number })).status).toBe(409)
    expect((await invoice({ amount: 0 })).status).toBe(400)
    expect((await invoice({ issueDate: '2026-02-31' })).status).toBe(400)
    expect((await invoice({ currency: 'DOLLARS' })).status).toBe(400)
  })

  it('the same invoice number may exist in two companies', async () => {
    const number = `INV-SHARED-${Date.now()}`
    expect((await invoice({ invoiceNumber: number })).status).toBe(201)
    expect((await invoice({ invoiceNumber: number }, bearer(other.users.boss), other)).status).toBe(201)
  })

  it('accepts exactly one full payment, rejects wrong amounts and methods', async () => {
    const created = await invoice()
    const number = created.body.invoiceNumber as string
    expect((await pay(number, { amount: 100 })).status).toBe(400)
    expect((await pay(number, { paymentMethod: 'cash' })).status).toBe(400)
    const paid = await pay(number)
    expect(paid.status).toBe(201)
    expect(paid.body.invoice.status).toBe('paid')
    expect(paid.body.invoice.paidAmount).toBe('250.00')
    expect((await pay(number)).status).toBe(400)
  })

  it('concurrent payments record the invoice as paid exactly once', async () => {
    const number = (await invoice()).body.invoiceNumber as string
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => pay(number)))
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    const payments = await request(app).get(`/api/finance/company/payments?workspaceId=${co.id}`).set(owner())
    expect(payments.body.filter((p: { reference: string }) => p.reference === number)).toHaveLength(1)
  })

  it('another company cannot pay or see this company\'s invoice', async () => {
    const number = (await invoice()).body.invoiceNumber as string
    const attack = await pay(number, {}, bearer(other.users.boss), other)
    expect(attack.status).toBe(400)
    const theirList = await request(app).get(`/api/finance/company/invoices?workspaceId=${other.id}`).set(bearer(other.users.boss))
    expect(JSON.stringify(theirList.body)).not.toContain(number)
  })
})

describe('invoice payments post to the company ledger', () => {
  let tenant: TestTenant
  const as = () => bearer(tenant.users.owner)
  const account = async (opening: number, currency = 'USD') =>
    (await request(app).post('/api/finance/company/accounts').set(as()).send({ workspaceId: tenant.id, name: `A${++seq}`, openingBalance: opening, currency })).body.id as string
  const makeInvoice = async (amount = 1000, currency = 'USD') =>
    (await request(app).post('/api/finance/company/invoices').set(as()).send({ workspaceId: tenant.id, invoiceNumber: `LP-${Date.now().toString(36)}-${++seq}`, issueDate: '2026-03-01', dueDate: '2026-04-01', amount, currency, client: 'C', project: 'P' })).body.invoiceNumber as string
  const pay = (invoiceNumber: string, body: Record<string, unknown> = {}) =>
    request(app).post(`/api/finance/company/invoices/${invoiceNumber}/payments`).set(as()).send({ workspaceId: tenant.id, amount: 1000, paymentMethod: 'credit_card', ...body })
  const invoiceStatus = async (invoiceNumber: string) =>
    (await request(app).get(`/api/finance/company/invoices?workspaceId=${tenant.id}`).set(as())).body.find((i: { invoiceNumber: string }) => i.invoiceNumber === invoiceNumber).status

  beforeAll(async () => { tenant = await createTenant('InvLedgerCo', { owner: 'OWNER' }) })

  it('with no account, the payment is recorded and the response says it is not on the ledger', async () => {
    const number = await makeInvoice()
    const res = await pay(number)
    expect(res.status).toBe(201)
    expect(res.body.ledger.posted).toBe(false)
  })

  it('with exactly one account in the invoice currency it is credited net of the processing fee, and the ledger reconciles', async () => {
    const solo = await createTenant('SoloAcctCo', { owner: 'OWNER' })
    const acct = (await request(app).post('/api/finance/company/accounts').set(bearer(solo.users.owner)).send({ workspaceId: solo.id, name: 'Main', openingBalance: 500 })).body.id as string
    const number = (await request(app).post('/api/finance/company/invoices').set(bearer(solo.users.owner)).send({ workspaceId: solo.id, invoiceNumber: `SOLO-${Date.now()}`, issueDate: '2026-03-01', dueDate: '2026-04-01', amount: 1000, client: 'C', project: 'P' })).body.invoiceNumber
    const res = await request(app).post(`/api/finance/company/invoices/${number}/payments`).set(bearer(solo.users.owner)).send({ workspaceId: solo.id, amount: 1000, paymentMethod: 'credit_card' })
    expect(res.status).toBe(201)
    expect(res.body.ledger.posted).toBe(true)
    const fee = Number(res.body.ledger.fee)
    expect(fee).toBeGreaterThan(0)
    const [row] = await db.select({ b: schema.financeAccounts.currentBalance }).from(schema.financeAccounts).where(eq(schema.financeAccounts.id, acct))
    expect(Number(row.b)).toBeCloseTo(500 + 1000 - fee, 2)
    const entries = await db.select().from(schema.financeTransactions).where(eq(schema.financeTransactions.accountId, acct))
    expect(entries.map((e: { category: string }) => e.category).sort()).toEqual(['invoice_payment', 'payment_processing_fee'])
    await expectLedgerReconciles(acct)
  })

  it('with several accounts an explicit account is used; none is guessed', async () => {
    const first = await account(0)
    const second = await account(0)
    const implicit = await pay(await makeInvoice())
    expect(implicit.body.ledger.posted).toBe(false)
    const res = await pay(await makeInvoice(), { accountId: second, paymentMethod: 'wire_transfer' })
    expect(res.status).toBe(201)
    expect(res.body.ledger.accountId).toBe(second)
    expect(await balance(first)).toBe(0)
    expect(await balance(second)).toBeGreaterThan(0)
    await expectLedgerReconciles(second)
  })

  it('a wrong-currency or foreign account is refused and the invoice stays unpaid', async () => {
    const euro = await account(0, 'EUR')
    const number = await makeInvoice()
    expect((await pay(number, { accountId: euro })).status).toBe(400)
    const foreign = (await request(app).post('/api/finance/company/accounts').set(bearer(other.users.boss)).send({ workspaceId: other.id, name: 'F', openingBalance: 0 })).body.id
    expect((await pay(number, { accountId: foreign })).status).toBe(400)
    expect(await invoiceStatus(number)).toBe('issued')
    expect(await balance(euro)).toBe(0)
  })
})
