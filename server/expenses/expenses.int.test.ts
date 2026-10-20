import request from 'supertest'
import { eq } from 'drizzle-orm'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let storageRoot = ''
let previousStorageRoot: string | undefined

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/expenses${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/expenses${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const decide = (who: string, id: string, decision = 'approve') => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment: decision === 'approve' ? undefined : 'Not a business expense' })
const claimRow = async (id: string) => (await db.select().from(schema.financeExpenses).where(eq(schema.financeExpenses.id, id)))[0]
const balance = async (id: string) => Number((await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, id)))[0].currentBalance)
async function newAccount(amount: string, currency = 'USD') {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, currency, openingBalance: amount, currentBalance: amount }).returning()
  return a.id as string
}
const body = { category: 'travel', description: 'Taxi to the client site', amount: '45.50', currency: 'USD' }
async function submitApproved(who = 'ann', extra: object = {}) {
  const created = await post(who, '/claims', { ...body, ...extra })
  expect(created.status).toBe(201)
  expect((await decide('owner', created.body.approvalRequestId)).status).toBe(200)
  await queue.drain(new Date())
  return created.body.claim.id as string
}

beforeAll(async () => {
  assertTestDatabase()
  previousStorageRoot = process.env.FILE_STORAGE_ROOT
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-expense-receipts-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ExpenseCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('ExpenseOther', { boss: 'OWNER' })
  const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'expense', riskClass: 'high', currency: 'USD', name: 'Expense claims', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 5000 })
  expect(policy.status).toBe(201)
})

afterAll(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_ROOT
  else process.env.FILE_STORAGE_ROOT = previousStorageRoot
})

describe('submitting a claim', () => {
  it('validates input and permissions', async () => {
    expect((await post('ann', '/claims', { ...body, amount: 0 })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, amount: '1.234' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, category: '' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, description: '' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, currency: 'dollars' })).status).toBe(400)
    expect((await post('ann', '/claims', { ...body, expenseDate: '2999-01-01' })).status).toBe(400)
    expect((await post('client1', '/claims', body)).status).toBe(403)
    expect((await request(app).post('/api/expenses/claims').send({ workspaceId: co.id, ...body })).status).toBe(401)
    expect((await request(app).post('/api/expenses/claims').set(as('boss', other)).send({ workspaceId: co.id, ...body })).status).toBe(403)
  })

  it('needs an approval policy and records nothing when refused', async () => {
    const t = await createTenant('NoPolicyExpenseCo', { owner: 'OWNER', ann: 'EMPLOYEE' })
    const res = await post('ann', '/claims', body, t)
    expect(res.status).toBe(409)
    expect((await get('ann', '/claims', t)).body.claims).toEqual([])
  })

  it('creates a pending claim that does not count as a company expense yet', async () => {
    const res = await post('ann', '/claims', body)
    expect(res.status).toBe(201)
    expect(res.body.claim.status).toBe('pending_approval')
    expect(res.body.claim.employeeUserId).toBe(co.users.ann.id)
    expect(Number(res.body.claim.amount)).toBe(45.5)
  })
})

describe('visibility', () => {
  it('shows employees only their own claims, and finance all of them', async () => {
    const annClaim = (await post('ann', '/claims', { ...body, description: 'Ann visibility claim' })).body.claim.id
    const bobClaim = (await post('bob', '/claims', { ...body, description: 'Bob visibility claim' })).body.claim.id
    const annList = (await get('ann', '/claims')).body.claims.map((c: { id: string }) => c.id)
    expect(annList).toContain(annClaim)
    expect(annList).not.toContain(bobClaim)
    expect((await get('ann', '/claims?scope=all')).status).toBe(403)
    const all = (await get('fin', '/claims?scope=all')).body.claims.map((c: { id: string }) => c.id)
    expect(all).toEqual(expect.arrayContaining([annClaim, bobClaim]))
    expect((await get('boss', '/claims', other)).body.claims).toEqual([])
  })

  it('does not list expenses that finance entered directly', async () => {
    const direct = await request(app).post('/api/finance/company/expenses').set(as('fin')).send({ workspaceId: co.id, category: 'office', description: 'Printer paper', amount: '12.00' })
    expect(direct.status).toBe(201)
    const all = (await get('fin', '/claims?scope=all')).body.claims.map((c: { id: string }) => c.id)
    expect(all).not.toContain(direct.body.id)
  })
})

describe('approval and reimbursement', () => {
  it('the requester cannot approve their own claim', async () => {
    const created = await post('ann', '/claims', body)
    expect((await decide('ann', created.body.approvalRequestId)).status).toBeGreaterThanOrEqual(400)
    expect((await claimRow(created.body.claim.id)).status).toBe('pending_approval')
  })

  it('approval marks the claim approved but pays nothing', async () => {
    const accountId = await newAccount('500.00')
    const id = await submitApproved()
    expect((await claimRow(id)).status).toBe('approved')
    expect(await balance(accountId)).toBe(500)
  })

  it('finance reimburses once, from a chosen account, and the ledger balances', async () => {
    const accountId = await newAccount('500.00')
    const id = await submitApproved()
    expect((await post('ann', `/claims/${id}/reimburse`, { accountId })).status).toBe(403)
    const first = await post('fin', `/claims/${id}/reimburse`, { accountId })
    expect(first.status).toBe(200)
    const again = await post('fin', `/claims/${id}/reimburse`, { accountId })
    expect(again.status).toBe(200)
    expect(await balance(accountId)).toBe(454.5)
    expect((await claimRow(id)).status).toBe('reimbursed')
    const entries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceId, id))
    expect(entries).toHaveLength(1)
    const reconcile = await (await import('../ledger/service')).reconcile(co.id)
    expect(JSON.stringify(reconcile)).not.toMatch(/"balanced":false/)
  })

  it('a reimbursed claim also shows in the claimant personal finance, once, when they have an account in that currency', async () => {
    const [mine] = await db.insert(schema.personalAccounts).values({ userId: co.users.ann.id, name: 'Ann current', currency: 'USD' }).returning()
    const accountId = await newAccount('500.00')
    const id = await submitApproved()
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId })).status).toBe(200)
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId })).status).toBe(200)
    const rows = await db.select().from(schema.personalTransactions).where(eq(schema.personalTransactions.sourceId, id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ userId: co.users.ann.id, accountId: mine.id, transactionType: 'income', category: 'expense_reimbursement', amount: '45.50' })
    // A person with no personal account gets no invented record.
    const second = await submitApproved('bob')
    expect((await post('fin', `/claims/${second}/reimburse`, { accountId })).status).toBe(200)
    expect(await db.select().from(schema.personalTransactions).where(eq(schema.personalTransactions.sourceId, second))).toHaveLength(0)
  })

  it('refuses a wrong-currency, missing or underfunded account, and leaves the claim approved', async () => {
    const id = await submitApproved()
    const pkr = await newAccount('500.00', 'PKR')
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId: pkr })).status).toBe(400)
    expect((await post('fin', `/claims/${id}/reimburse`, { accountId: 'not-an-id' })).status).toBe(400)
    const poor = await newAccount('10.00')
    const res = await post('fin', `/claims/${id}/reimburse`, { accountId: poor })
    expect(res.status).toBe(409)
    expect(await balance(poor)).toBe(10)
    expect((await claimRow(id)).status).toBe('approved')
  })

  it('a pending claim cannot be reimbursed', async () => {
    const accountId = await newAccount('500.00')
    const created = await post('ann', '/claims', body)
    expect((await post('fin', `/claims/${created.body.claim.id}/reimburse`, { accountId })).status).toBe(409)
    expect(await balance(accountId)).toBe(500)
  })

  it('rejection and cancellation end the claim', async () => {
    const rejected = await post('ann', '/claims', body)
    expect((await decide('owner', rejected.body.approvalRequestId, 'reject')).status).toBe(200)
    await queue.drain(new Date())
    expect((await claimRow(rejected.body.claim.id)).status).toBe('rejected')

    const cancelled = await post('ann', '/claims', body)
    expect((await post('bob', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBeGreaterThanOrEqual(400)
    expect((await post('ann', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBe(200)
    expect((await claimRow(cancelled.body.claim.id)).status).toBe('cancelled')
    expect((await post('ann', `/claims/${cancelled.body.claim.id}/cancel`)).status).toBe(409)
  })
})

// Real files start with a recognisable signature; the server checks it against the file name.
const HEADERS: Record<string, Buffer> = { pdf: Buffer.from('%PDF-1.4\n'), png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) }
const withHeader = (fileName: string, text: string) => Buffer.concat([HEADERS[fileName.split('.').pop()!] ?? Buffer.alloc(0), Buffer.from(text)])
const upload = (who: string, claimId: string, fileName: string, rawContents: string | Buffer = `${fileName} contents`) => {
  const contents = typeof rawContents === 'string' ? withHeader(fileName, rawContents) : rawContents
  return request(app).post(`/api/expenses/claims/${claimId}/receipts?workspaceId=${co.id}`).set(as(who)).set('X-File-Name', encodeURIComponent(fileName)).type('application/octet-stream').send(contents)
}

describe('receipts', () => {
  it('the claimant attaches, lists and downloads a receipt; the bytes round-trip', async () => {
    const id = (await post('ann', '/claims', body)).body.claim.id
    const res = await upload('ann', id, 'taxi.pdf', 'taxi receipt')
    expect(res.status).toBe(201)
    expect(res.body.receipt.storageRef).toBeUndefined()
    const list = await get('ann', `/claims/${id}/receipts`)
    expect(list.body.receipts).toHaveLength(1)
    const file = await get('ann', `/claims/${id}/receipts/${res.body.receipt.id}/download`).buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))) })
    expect(file.status).toBe(200)
    expect(file.headers['content-disposition']).toContain('taxi.pdf')
    expect((file.body as Buffer).toString()).toBe('%PDF-1.4\ntaxi receipt')
  })

  it('refuses unsuitable files, duplicates and too many receipts', async () => {
    const id = (await post('ann', '/claims', body)).body.claim.id
    expect((await upload('ann', id, 'macro.exe')).status).toBe(400)
    expect((await upload('ann', id, 'plan.dwg')).status).toBe(400)
    expect((await upload('ann', id, '../escape.pdf')).status).toBe(400)
    expect((await upload('ann', id, 'empty.pdf', Buffer.alloc(0))).status).toBe(400)
    // The server refuses an oversize upload from its declared length and closes the connection, so the client may see 413 or a reset.
    const oversize = await upload('ann', id, 'big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1)).then((r) => r.status, () => 413)
    expect(oversize).toBe(413)
    // Content must match the file name: HTML or a program renamed to .pdf / .png is refused, and nothing is kept.
    expect((await upload('ann', id, 'page.pdf', Buffer.from('<html><script>alert(1)</script></html>'))).status).toBe(400)
    expect((await upload('ann', id, 'fake.png', Buffer.from('MZ  not an image'))).status).toBe(400)
    expect((await upload('ann', id, 'swapped.jpg', Buffer.concat([HEADERS.png, Buffer.from('x')]))).status).toBe(400)
    expect((await get('ann', `/claims/${id}/receipts`)).body.receipts).toHaveLength(0)
    expect((await upload('ann', id, 'a.pdf', 'same bytes')).status).toBe(201)
    expect((await upload('ann', id, 'b.pdf', 'same bytes')).status).toBe(409)
    for (const n of [2, 3, 4, 5]) expect((await upload('ann', id, `r${n}.png`, `receipt ${n}`)).status).toBe(201)
    expect((await upload('ann', id, 'r6.png', 'receipt 6')).status).toBe(409)
    expect((await get('ann', `/claims/${id}/receipts`)).body.receipts).toHaveLength(5)
  })

  it('only the claimant can attach or remove; others cannot see them unless they are finance or an approver', async () => {
    const id = (await post('ann', '/claims', body)).body.claim.id
    expect((await upload('bob', id, 'bobs.pdf')).status).toBe(403)
    expect((await upload('fin', id, 'fins.pdf')).status).toBe(403)
    const receipt = (await upload('ann', id, 'mine.pdf', 'ann receipt')).body.receipt
    expect((await get('bob', `/claims/${id}/receipts`)).status).toBe(404)
    expect((await get('bob', `/claims/${id}/receipts/${receipt.id}/download`)).status).toBe(404)
    expect((await get('fin', `/claims/${id}/receipts`)).status).toBe(200)
    expect((await get('owner', `/claims/${id}/receipts/${receipt.id}/download`)).status).toBe(200)
    expect((await get('boss', `/claims/${id}/receipts`, other)).status).toBe(404)
    expect((await request(app).delete(`/api/expenses/claims/${id}/receipts/${receipt.id}?workspaceId=${co.id}`).set(as('bob'))).status).toBe(403)
    expect((await request(app).delete(`/api/expenses/claims/${id}/receipts/${receipt.id}?workspaceId=${co.id}`).set(as('ann'))).status).toBe(200)
    expect((await get('ann', `/claims/${id}/receipts`)).body.receipts).toHaveLength(0)
  })

  it('receipts are locked once the claim is decided', async () => {
    const id = await submitApproved('ann')
    expect((await upload('ann', id, 'late.pdf')).status).toBe(409)
  })
})

describe('generic expense approvals', () => {
  it('an approved expense request that is not a claim has nothing to run', async () => {
    const created = await request(app).post('/api/approvals/requests').set(as('ann')).send({ workspaceId: co.id, requestType: 'expense', title: 'Booth deposit', amount: 450, currency: 'USD', category: 'events', justification: 'Quarterly event' })
    expect(created.status).toBe(201)
    const id = created.body.request?.id ?? created.body.id
    expect((await decide('owner', id)).status).toBe(200)
    const [row] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id))
    expect(row.state).toBe('approved')
    expect(row.executionState).toBe('not_applicable')
  })

  it('a claim still runs its executor', async () => {
    const created = await post('ann', '/claims', body)
    await decide('owner', created.body.approvalRequestId)
    const [row] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect(row.executionState).toBe('not_started')
    await queue.drain(new Date())
    const [done] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, created.body.approvalRequestId))
    expect(done.executionState).toBe('completed')
  })
})

describe('company totals', () => {
  it('count a claim only once it is approved', async () => {
    const t = await createTenant('ExpenseTotalsCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE' })
    expect((await request(app).post('/api/approvals/policies').set(bearer(t.users.owner)).send({ workspaceId: t.id, requestType: 'expense', riskClass: 'high', currency: 'USD', name: 'Expense claims', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 5000 })).status).toBe(201)
    const total = async () => Number((await request(app).get(`/api/finance/company/dashboard?workspaceId=${t.id}`).set(bearer(t.users.fin))).body.metrics.totalExpenses)
    const created = await request(app).post('/api/expenses/claims').set(bearer(t.users.ann)).send({ workspaceId: t.id, ...body })
    expect(created.status).toBe(201)
    expect(await total()).toBe(0)
    await request(app).post(`/api/approvals/requests/${created.body.approvalRequestId}/decide`).set(bearer(t.users.owner)).send({ workspaceId: t.id, decision: 'approve' })
    await queue.drain(new Date())
    expect(await total()).toBe(45.5)
  })
})
