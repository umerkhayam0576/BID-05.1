import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let cash: string
let income: string
let pkr: string
let queue: typeof import('../jobs/queue')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const propose = (who: string, body: object, t: TestTenant = co) => request(app).post('/api/ledger/proposals').set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, id: string, decision = 'approve') => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment: 'Reviewed' })
const entries = async () => (await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))).filter((e: { sourceType: string }) => e.sourceType === 'manual_journal')
const account = async (code: string, type: string, currency: string) => (await db.insert(schema.ledgerAccounts).values({ workspaceId: co.id, code: `${code}-${Math.random().toString(36).slice(2, 7)}`, name: code, accountType: type, currency }).returning())[0].id as string
const body = () => ({ entryDate: new Date().toISOString().slice(0, 10), memo: 'Accrue consulting revenue', reason: 'Work delivered, invoice not yet issued', currency: 'USD', lines: [{ accountId: cash, debit: '250.00' }, { accountId: income, credit: '250.00' }] })

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ManualJournalCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE' })
  other = await createTenant('ManualJournalOther', { boss: 'OWNER' })
  cash = await account('1000', 'asset', 'USD')
  income = await account('4000', 'income', 'USD')
  pkr = await account('1000', 'asset', 'PKR')
  const pol = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, name: 'Manual journal', requestType: 'journal_entry', riskClass: 'high', currency: 'USD', mode: 'single', eligibleRoles: ['OWNER'] })
  expect(pol.status).toBe(201)
})

describe('manual journal proposals', () => {
  it('needs finance.manage and valid, balanced lines in one currency; nothing is posted when refused', async () => {
    expect((await propose('ann', body())).status).toBe(403)
    expect((await propose('fin', { ...body(), lines: [{ accountId: cash, debit: '10' }, { accountId: income, credit: '9' }] })).status).toBe(400)
    expect((await propose('fin', { ...body(), lines: [{ accountId: cash, debit: '10' }] })).status).toBe(400)
    expect((await propose('fin', { ...body(), lines: [{ accountId: cash, debit: '10', credit: '10' }, { accountId: income, credit: '10' }] })).status).toBe(400)
    expect((await propose('fin', { ...body(), lines: [{ accountId: pkr, debit: '10' }, { accountId: income, credit: '10' }] })).status).toBe(400)
    expect((await propose('fin', { ...body(), reason: '' })).status).toBe(400)
    expect((await propose('boss', body(), other)).status).toBe(400) // another company's accounts are not visible
    expect(await entries()).toHaveLength(0)
  })

  it('posts to the ledger only after approval, exactly once', async () => {
    const res = await propose('fin', body())
    expect(res.status).toBe(201)
    expect(res.body.proposal.status).toBe('pending')
    expect(await entries()).toHaveLength(0)
    expect((await decide('owner', res.body.approvalRequestId)).status).toBe(200)
    expect((await decide('owner', res.body.approvalRequestId)).status).toBeGreaterThanOrEqual(400)
    await queue.drain(new Date())
    const posted = await entries()
    expect(posted).toHaveLength(1)
    const list = await request(app).get(`/api/ledger/proposals?workspaceId=${co.id}`).set(as('fin'))
    expect(list.body.proposals.find((p: { id: string }) => p.id === res.body.proposal.id).status).toBe('applied')
  })

  it('records nothing when rejected, and a pending proposal can be cancelled', async () => {
    const before = (await entries()).length
    const a = await propose('fin', body())
    expect((await decide('owner', a.body.approvalRequestId, 'reject')).status).toBe(200)
    await queue.drain(new Date())
    const b = await propose('fin', body())
    expect((await request(app).post(`/api/ledger/proposals/${b.body.proposal.id}/cancel`).set(as('fin')).send({ workspaceId: co.id })).status).toBe(200)
    expect((await entries()).length).toBe(before)
    const rows = (await request(app).get(`/api/ledger/proposals?workspaceId=${co.id}`).set(as('fin'))).body.proposals
    expect(rows.find((p: { id: string }) => p.id === a.body.proposal.id).status).toBe('rejected')
    expect(rows.find((p: { id: string }) => p.id === b.body.proposal.id).status).toBe('cancelled')
  })
})

describe('approval record', () => {
  it('shows the approver the lines that would be posted', async () => {
    const res = await propose('fin', body())
    const rec = await request(app).get(`/api/approvals/requests/${res.body.approvalRequestId}/record?workspaceId=${co.id}`).set(as('owner'))
    expect(rec.status).toBe(200)
    const record = rec.body.approval ?? rec.body.record ?? rec.body
    expect(record.journalProposal.lines).toHaveLength(2)
    expect(record.journalProposal.lines.map((l: { debit: string | null }) => l.debit)).toContain('250.00')
  })
})
