import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let seq = 0

const as = () => bearer(co.users.owner)
const account = async (opening: number, currency: string) => (await request(app).post('/api/finance/company/accounts').set(as()).send({ workspaceId: co.id, name: `${currency}-${++seq}`, openingBalance: opening, currency })).body.id as string
const txn = (accountId: string, body: Record<string, unknown>) => request(app).post('/api/finance/company/transactions').set(as()).send({ workspaceId: co.id, accountId, description: 'Test', transactionDate: '2026-05-01', ...body })
const invoice = async (amount: number, currency: string) => (await request(app).post('/api/finance/company/invoices').set(as()).send({ workspaceId: co.id, invoiceNumber: `JF-${Date.now().toString(36)}-${++seq}`, issueDate: '2026-03-01', dueDate: '2026-04-01', amount, currency, client: 'C', project: 'P' })).body.invoiceNumber as string
const recon = async (accountId: string) => ((await request(app).get(`/api/ledger/reconciliation?workspaceId=${co.id}`).set(as())).body.accounts as Array<{ financeAccountId: string; inLedger: boolean; inStep: boolean | null; difference: string | null }>).find((a) => a.financeAccountId === accountId)!
const report = async () => (await request(app).get(`/api/ledger/report?workspaceId=${co.id}`).set(as())).body.byCurrency as Array<{ currency: string; income: string; expenses: string; assets: string; balanced: boolean }>

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('JournalFlowCo', { owner: 'OWNER' })
})

describe('older money flows are now journaled, so the books stay in step with the bank', () => {
  it('manual transactions: income and adjustments each balance and keep the ledger equal to the account', async () => {
    const usd = await account(500, 'USD')
    expect((await recon(usd)).inLedger).toBe(false)
    expect((await txn(usd, { transactionType: 'income', amount: 200 })).status).toBe(201)
    expect(await recon(usd)).toMatchObject({ inLedger: true, inStep: true, difference: '0.00' })
    expect((await txn(usd, { transactionType: 'adjustment', amount: -75.25, category: 'bank_fee' })).status).toBe(201)
    expect(await recon(usd)).toMatchObject({ inStep: true, difference: '0.00' })
    // A refused overdraft leaves no entry and no balance change.
    const before = (await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))).length
    expect((await txn(usd, { transactionType: 'adjustment', amount: -99999 })).status).toBe(400)
    expect((await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))).length).toBe(before)
    expect(await recon(usd)).toMatchObject({ inStep: true })
  })

  it('invoice payments: revenue is credited, the processing fee is an expense, the bank gets the net', async () => {
    const usd = await account(0, 'USD')
    const number = await invoice(1000, 'USD')
    const paid = await request(app).post(`/api/finance/company/invoices/${number}/payments`).set(as()).send({ workspaceId: co.id, amount: 1000, paymentMethod: 'credit_card', accountId: usd })
    expect(paid.status, JSON.stringify(paid.body)).toBe(201)
    expect(paid.body.ledger.posted).toBe(true)
    expect(await recon(usd)).toMatchObject({ inLedger: true, inStep: true })
    const entry = (await db.select().from(schema.journalEntries).where(and(eq(schema.journalEntries.workspaceId, co.id), eq(schema.journalEntries.sourceType, 'invoice_payment'))))[0]
    const lines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, entry.id))
    expect(lines.some((l: { credit: string }) => l.credit === '1000.00')).toBe(true)
    expect(lines.length).toBe(3)
    const feeLine = lines.find((l: { debit: string }) => Number(l.debit) > 0 && Number(l.debit) < 100)
    expect(feeLine).toBeTruthy()
    // A payment without a fee (a transfer) is two lines.
    const n2 = await invoice(300, 'USD')
    expect((await request(app).post(`/api/finance/company/invoices/${n2}/payments`).set(as()).send({ workspaceId: co.id, amount: 300, paymentMethod: 'wire_transfer', accountId: usd })).status).toBe(201)
    expect(await recon(usd)).toMatchObject({ inStep: true })
  })

  it('rupee and dollar flows stay in separate, balanced books', async () => {
    const pkr = await account(100000, 'PKR')
    const n = await invoice(50000, 'PKR')
    expect((await request(app).post(`/api/finance/company/invoices/${n}/payments`).set(as()).send({ workspaceId: co.id, amount: 50000, paymentMethod: 'wire_transfer', accountId: pkr })).status).toBe(201)
    expect((await txn(pkr, { transactionType: 'adjustment', amount: -1500 })).status).toBe(201)
    expect(await recon(pkr)).toMatchObject({ inStep: true })
    const r = await report()
    const rupees = r.find((x) => x.currency === 'PKR')!
    const dollars = r.find((x) => x.currency === 'USD')!
    expect(Number(rupees.income)).toBeGreaterThanOrEqual(50000)
    expect(Number(rupees.expenses)).toBe(1500)
    expect(Number(dollars.income)).toBeLessThan(50000)
    expect(r.every((x) => x.balanced)).toBe(true)
    const tb = (await request(app).get(`/api/ledger/trial-balance?workspaceId=${co.id}`).set(as())).body
    expect(tb.totals.every((t: { balanced: boolean }) => t.balanced)).toBe(true)
  })
})
