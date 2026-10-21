import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/** The company dashboard: real figures only, shown according to the person's role; details and valuations are changed by owners and administrators. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/entities/${t.id}${path}`).set(as(who, t))
const send = (method: 'post' | 'patch', who: string, path: string, body: object = {}, t: TestTenant = co) => request(app)[method](`/api/entities/${t.id}${path}`).set(as(who, t)).send(body)
const year = new Date().getUTCFullYear()

async function journal(workspaceId: string, date: string, memo: string, lines: Array<{ account: string; debit?: string; credit?: string }>) {
  const accounts = await db.select().from(schema.ledgerAccounts)
  await db.transaction(async (tx: typeof db) => {
    const [entry] = await tx.insert(schema.journalEntries).values({ workspaceId, entryNumber: Math.floor(Math.random() * 1e9), entryDate: date, memo, currency: 'USD', sourceType: 'test' }).returning()
    for (const l of lines) await tx.insert(schema.journalLines).values({ workspaceId, entryId: entry.id, accountId: accounts.find((a: { workspaceId: string; code: string }) => a.workspaceId === workspaceId && a.code === l.account)!.id, debit: l.debit ?? '0', credit: l.credit ?? '0' })
  })
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('DashCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('DashOther', { boss: 'OWNER' })
  await db.insert(schema.entityOwnerships).values([
    { workspaceId: co.id, userId: co.users.owner.id, ownershipPercent: '60', profitSharePercent: '50', entityRole: 'owner' },
    { workspaceId: co.id, userId: co.users.ann.id, ownershipPercent: '15', profitSharePercent: '20', entityRole: 'member' },
  ])
  await db.insert(schema.ledgerAccounts).values([
    { workspaceId: co.id, code: '1000', name: 'Bank', accountType: 'asset', currency: 'USD' },
    { workspaceId: co.id, code: '4000', name: 'Consulting income', accountType: 'income', currency: 'USD' },
    { workspaceId: co.id, code: '6000', name: 'Rent', accountType: 'expense', currency: 'USD' },
  ])
  await journal(co.id, `${year}-02-10`, 'invoice paid', [{ account: '1000', debit: '10000.00' }, { account: '4000', credit: '10000.00' }])
  await journal(co.id, `${year}-03-05`, 'rent', [{ account: '6000', debit: '2500.00' }, { account: '1000', credit: '2500.00' }])
  await journal(co.id, `${year - 1}-12-31`, 'last year', [{ account: '1000', debit: '777.00' }, { account: '4000', credit: '777.00' }])
})

describe('company dashboard', () => {
  it('shows the owner everything: ownership, the year\'s profit and loss, and their own share of the profit', async () => {
    const d = (await get('owner', '/dashboard')).body
    expect(d.company).toMatchObject({ name: 'DashCo' })
    expect(d.you).toMatchObject({ ownershipPercent: '60.0000', profitSharePercent: '50.0000' })
    expect(d.can).toMatchObject({ seeMoney: true, seeOwners: true, editDetails: true })
    expect(d.owners.rows).toHaveLength(2)
    expect(d.owners).toMatchObject({ ownedPercent: '75', unallocatedPercent: '25' })
    const usd = d.profitAndLoss.find((p: { currency: string }) => p.currency === 'USD')
    expect(usd).toMatchObject({ income: '10000.00', expenses: '2500.00', netIncome: '7500.00' })
    expect(usd.months).toHaveLength(12)
    expect(usd.months[1]).toMatchObject({ income: '10000.00' })
    expect(usd.months[2]).toMatchObject({ expenses: '2500.00', net: '-2500.00' })
    expect(d.yourProfit).toEqual([{ currency: 'USD', netIncome: '7500.00', attributed: '3750.00' }])
  })
  it('keeps last year out of this year and lets the year be chosen', async () => {
    const last = (await get('owner', `/dashboard?year=${year - 1}`)).body.profitAndLoss.find((p: { currency: string }) => p.currency === 'USD')
    expect(last).toMatchObject({ income: '777.00', expenses: '0.00' })
  })
  it('shows an employee the profile and their own stake, but no money and not other people\'s shares', async () => {
    const d = (await get('ann', '/dashboard')).body
    expect(d.you.ownershipPercent).toBe('15.0000')
    expect(d.can).toMatchObject({ seeMoney: false, seeOwners: false, editDetails: false })
    expect(d.profitAndLoss).toBeUndefined()
    expect(d.owners).toBeNull()
    expect(d.governance).toBeUndefined()
  })
  it('shows finance people the money but not the owners\' table', async () => {
    const d = (await get('fin', '/dashboard')).body
    expect(d.can).toMatchObject({ seeMoney: true, seeOwners: false })
    expect(d.profitAndLoss).toBeDefined()
    expect(d.owners).toBeNull()
  })
  it('turns away clients, strangers and bad ids', async () => {
    expect((await get('client1', '/dashboard')).status).toBe(403)
    expect((await request(app).get(`/api/entities/${co.id}/dashboard`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get('/api/entities/not-an-id/dashboard').set(as('owner'))).status).toBe(403)
  })
})

describe('valuations', () => {
  it('records a valuation, keeps the history, and works out each owner\'s equity from it', async () => {
    expect((await send('post', 'ann', '/valuations', { amount: '1000000', currency: 'USD' })).status).toBe(403)
    expect((await send('post', 'owner', '/valuations', { amount: '-5', currency: 'USD' })).status).toBe(400)
    expect((await send('post', 'owner', '/valuations', { amount: '1000000', currency: 'dollars' })).status).toBe(400)
    expect((await send('post', 'owner', '/valuations', { amount: '1000000', currency: 'USD', asOf: '2999-01-01' })).status).toBe(400)
    expect((await send('post', 'owner', '/valuations', { amount: '1000000', currency: 'USD', asOf: `${year}-01-01`, method: 'magic' })).status).toBe(400)
    expect((await send('post', 'owner', '/valuations', { amount: '1000000', currency: 'USD', asOf: `${year}-01-01`, method: 'independent_appraisal', note: 'Appraised' })).status).toBe(201)
    expect((await send('post', 'owner', '/valuations', { amount: '1200000.50', currency: 'USD', asOf: `${year}-06-01` })).status).toBe(201)
    const d = (await get('owner', '/dashboard')).body
    expect(d.valuation).toMatchObject({ amount: '1200000.50', yourEquityValue: '720000.30' })
    expect((await get('ann', '/dashboard')).body.valuation.yourEquityValue).toBe('180000.08')
    expect((await get('owner', '/valuations')).body.valuations).toHaveLength(2)
    expect((await get('ann', '/valuations')).status).toBe(403)
  })
})

describe('company details', () => {
  it('lets an owner correct the details, with checks, and records who did it', async () => {
    expect((await send('patch', 'ann', '', { name: 'Hacked' })).status).toBe(403)
    expect((await send('patch', 'owner', '', {})).status).toBe(400)
    expect((await send('patch', 'owner', '', { name: '  ' })).status).toBe(400)
    expect((await send('patch', 'owner', '', { legalStructure: 'cult' })).status).toBe(400)
    expect((await send('patch', 'owner', '', { industryType: 'other' })).status).toBe(400)
    expect((await send('patch', 'owner', '', { currency: 'usd1' })).status).toBe(400)
    const ok = await send('patch', 'owner', '', { name: 'DashCo Holdings', legalStructure: 'corporation', country: 'Canada', taxId: 'TX-12345', industryType: 'other', industryLabel: 'Steel detailing' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    const d = (await get('owner', '/dashboard')).body.company
    expect(d).toMatchObject({ name: 'DashCo Holdings', legalStructure: 'corporation', country: 'Canada', taxId: 'TX-12345', industryLabel: 'Steel detailing' })
    expect((await get('ann', '/dashboard')).body.company.taxId).toBeNull()
    const audit = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>
    expect(audit.some((a) => a.action === 'company.updated')).toBe(true)
  })
  it('will not change the currency once there are money accounts', async () => {
    await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: 'Main', accountType: 'bank', currency: 'USD', currentBalance: '0', openingBalance: '0', createdByUserId: co.users.owner.id } as never)
    expect((await send('patch', 'owner', '', { currency: 'EUR' })).status).toBe(409)
    expect((await send('patch', 'owner', '', { currency: 'USD' })).status).toBe(400) // unchanged and nothing else: nothing to change
  })
})
