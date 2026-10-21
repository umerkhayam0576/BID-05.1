import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { bucketOf } from './routes'

/** The phone's home page: deliveries, reminders, projects and the money picture, limited to what each person may see. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const home = (who: string, t: TestTenant = co) => request(app).get(`/api/home?workspaceId=${t.id}`).set(as(who, t))
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)
const thisMonth = () => new Date().toISOString().slice(0, 7)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('HomeCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('HomeOther', { boss: 'OWNER' })

  const client = (await request(app).post('/api/projects/clients').set(as('owner')).send({ workspaceId: co.id, name: 'Apex Fabrication' })).body.id
  const p1 = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Frame detailing', clientId: client, budget: 100, dueDate: iso(-3) })).body.id
  const p2 = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Warehouse layout', budget: 100, dueDate: iso(40) })).body.id
  await request(app).post(`/api/projects/${p1}/access`).set(as('owner')).send({ workspaceId: co.id, userId: co.users.ann.id, accessRole: 'member' })
  const { eq } = await import('drizzle-orm')
  const add = async (project: string, title: string, dueDate: string | null, status: string) => {
    const made = await request(app).post(`/api/projects/${project}/deliverables`).set(as('owner')).send({ workspaceId: co.id, title, ...(dueDate ? { dueDate } : {}) })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    await db.update(schema.projectDeliverables).set({ status, ...(status === 'submitted' ? { submittedAt: new Date() } : {}), ...(status === 'accepted' ? { acceptedAt: new Date() } : {}) }).where(eq(schema.projectDeliverables.id, made.body.id))
  }
  await add(p1, 'Late drawings', iso(-2), 'draft')
  await add(p1, 'Today drawings', iso(0), 'draft')
  await add(p1, 'Sent to client', iso(-1), 'submitted')
  await add(p1, 'Accepted set', iso(-5), 'accepted')
  await add(p2, 'Secret layout', iso(0), 'draft') // a project ann is not on

  // A reminder for the owner due earlier today.
  const rem = await request(app).post('/api/comms/reminders').set(as('owner')).send({ workspaceId: co.id, title: 'Call the bank', dueAt: new Date(Date.now() - 3600_000).toISOString(), audience: { mode: 'none' } })
  expect(rem.status, JSON.stringify(rem.body)).toBe(201)

  // Money: one bank account, income and spending this month, an open invoice that is late.
  const [acct] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: 'Main bank', accountType: 'bank', currency: 'USD', openingBalance: '0', currentBalance: '8000.00' }).returning()
  const d = iso(0)
  await db.insert(schema.financeTransactions).values([
    { workspaceId: co.id, accountId: acct.id, transactionType: 'income', category: 'Consulting', description: 'Invoice paid', amount: '10000.00', transactionDate: d, createdByUserId: co.users.owner.id },
    { workspaceId: co.id, accountId: acct.id, transactionType: 'adjustment', category: 'Rent', description: 'Office', amount: '-1500.00', transactionDate: d, createdByUserId: co.users.owner.id },
    { workspaceId: co.id, accountId: acct.id, transactionType: 'adjustment', category: 'Software', description: 'Tools', amount: '-500.00', transactionDate: d, createdByUserId: co.users.owner.id },
    { workspaceId: co.id, accountId: acct.id, transactionType: 'transfer', category: 'Transfer', description: 'Move', amount: '-999.00', transactionDate: d, createdByUserId: co.users.owner.id },
  ])
  await db.insert(schema.financeInvoices).values([
    { workspaceId: co.id, clientId: client, invoiceNumber: 'INV-1', issueDate: iso(-60), dueDate: iso(-40), subtotal: '3000', totalAmount: '3000.00', paidAmount: '1000.00', currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id },
    { workspaceId: co.id, clientId: client, invoiceNumber: 'INV-2', issueDate: iso(-5), dueDate: iso(25), subtotal: '500', totalAmount: '500.00', paidAmount: '0', currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id },
  ])
})

describe('how a deliverable is sorted for the day', () => {
  it('puts each into one bucket', () => {
    const t = '2026-10-21'
    expect(bucketOf('draft', '2026-10-20', t)).toBe('overdue')
    expect(bucketOf('draft', t, t)).toBe('due_today')
    expect(bucketOf('internal_review', '2026-11-01', t)).toBe('in_review')
    expect(bucketOf('submitted', '2026-10-01', t)).toBe('awaiting_client')
    expect(bucketOf('revision_requested', null, t)).toBe('revision')
    expect(bucketOf('accepted', '2026-10-01', t)).toBe('accepted')
    expect(bucketOf('draft', null, t)).toBe('upcoming')
  })
})

describe('home page', () => {
  it('shows the owner every delivery, grouped, with delivered work', async () => {
    const h = (await home('owner')).body
    expect(h.deliveries.counts).toMatchObject({ overdue: 1, dueToday: 2, awaitingClient: 1, deliveredThisWeek: 1, acceptedThisMonth: 1 })
    const buckets = h.deliveries.items.map((i: { title: string; bucket: string }) => `${i.bucket}:${i.title}`)
    expect(buckets).toEqual(expect.arrayContaining(['overdue:Late drawings', 'due_today:Today drawings', 'due_today:Secret layout', 'awaiting_client:Sent to client', 'accepted:Accepted set']))
    expect(h.deliveries.items[0].bucket).toBe('overdue')
    expect(h.projects.byStatus).toMatchObject({ planning: 2 })
    expect(h.projects.late[0]).toMatchObject({ name: 'Frame detailing', daysLate: 3 })
    expect(h.reminders).toEqual([expect.objectContaining({ title: 'Call the bank', overdue: true })])
    expect(h.can).toMatchObject({ seeMoney: true, manageProjects: true })
  })
  it('shows an employee only the projects they are on, and no money', async () => {
    const h = (await home('ann')).body
    expect(h.deliveries.items.map((i: { title: string }) => i.title)).not.toContain('Secret layout')
    expect(h.deliveries.counts.dueToday).toBe(1)
    expect(h.finance).toBeNull()
    expect(h.can.seeMoney).toBe(false)
    expect((await home('bob')).body.deliveries.items).toEqual([])
  })
  it('shows cash flow, where the money went, and what clients owe', async () => {
    const f = (await home('fin')).body.finance
    expect(f.mainCurrency).toBe('USD')
    const usd = f.currencies.find((c: { currency: string }) => c.currency === 'USD')
    expect(usd.cash).toBe('8000.00')
    expect(usd.months).toHaveLength(6)
    expect(usd.months[5]).toMatchObject({ month: thisMonth(), moneyIn: '10000.00', moneyOut: '2000.00', net: '8000.00' })
    expect(usd.thisMonth).toMatchObject({ moneyIn: '10000.00', moneyOut: '2000.00', net: '8000.00' })
    expect(usd.spendingByCategory).toEqual([{ category: 'Rent', amount: '1500.00' }, { category: 'Software', amount: '500.00' }])
    expect(usd.incomeByCategory).toEqual([{ category: 'Consulting', amount: '10000.00' }])
    expect(usd.receivables).toMatchObject({ total: '2500.00', overdue: '2000.00', ageing: { current: '500.00', days1to30: '0.00', days31to60: '2000.00', days61plus: '0.00' } })
    expect(usd.receivables.topClients).toEqual([{ client: 'Apex Fabrication', amount: '2500.00', overdue: '2000.00' }])
    expect(usd.runwayMonths).toBeGreaterThan(0)
    expect(f.accounts).toEqual([expect.objectContaining({ name: 'Main bank', balance: '8000.00' })])
  })
  it('turns away clients and strangers', async () => {
    expect((await home('client1')).status).toBe(403)
    expect((await request(app).get(`/api/home?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get('/api/home').set(as('owner'))).status).toBe(400)
  })
})
