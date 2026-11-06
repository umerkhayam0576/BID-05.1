import { readFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { Client } from 'pg'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/** The Personal Wealth Hub: every figure comes from the person's own records and the companies they own part of; nothing is invented or converted. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let co: TestTenant
let other: TestTenant
const year = new Date().getUTCFullYear()
const today = new Date().toISOString().slice(0, 10)

const as = (t: TestTenant, who: string) => bearer(t.users[who])
const wealth = async (t: TestTenant, who: string) => (await request(app).get('/api/personal-finance/wealth').set(as(t, who))).body
const cents = (v: string) => Math.round(Number(v) * 100)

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
  co = await createTenant('WealthCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE' })
  other = await createTenant('WealthOther', { boss: 'OWNER' })
  await db.insert(schema.entityOwnerships).values([
    { workspaceId: co.id, userId: co.users.owner.id, ownershipPercent: '60', profitSharePercent: '50', entityRole: 'owner' },
    { workspaceId: co.id, userId: co.users.ann.id, ownershipPercent: '15', profitSharePercent: '20', entityRole: 'member' },
  ])
  await db.insert(schema.ledgerAccounts).values([
    { workspaceId: co.id, code: '1000', name: 'Bank', accountType: 'asset', currency: 'USD' },
    { workspaceId: co.id, code: '4000', name: 'Consulting income', accountType: 'income', currency: 'USD' },
    { workspaceId: co.id, code: '6000', name: 'Rent', accountType: 'expense', currency: 'USD' },
  ])
  await journal(co.id, `${year}-01-10`, 'invoice paid', [{ account: '1000', debit: '10000.00' }, { account: '4000', credit: '10000.00' }])
  await journal(co.id, `${year}-01-20`, 'rent', [{ account: '6000', debit: '2500.00' }, { account: '1000', credit: '2500.00' }])
  await db.insert(schema.entityValuations).values({ workspaceId: co.id, amount: '200000.00', currency: 'USD', asOf: `${year}-01-31`, recordedByUserId: co.users.owner.id })
  // A paid distribution of 4,000 (the owner's 50% = 2,000), and one declared but not paid.
  const [paid] = await db.insert(schema.distributions).values({ workspaceId: co.id, requesterUserId: co.users.owner.id, currency: 'USD', totalAmount: '4000.00', reason: 'Q1 partner payout', status: 'paid', paidAt: new Date() }).returning()
  await db.insert(schema.distributionLines).values([
    { workspaceId: co.id, distributionId: paid.id, partnerUserId: co.users.owner.id, profitSharePercent: '50', amount: '2000.00', status: 'paid', paidAt: new Date() },
    { workspaceId: co.id, distributionId: paid.id, partnerUserId: co.users.ann.id, profitSharePercent: '20', amount: '800.00', status: 'paid', paidAt: new Date() },
  ])
  const [declared] = await db.insert(schema.distributions).values({ workspaceId: co.id, requesterUserId: co.users.owner.id, currency: 'USD', totalAmount: '1000.00', reason: 'Q2 partner payout', status: 'approved' }).returning()
  await db.insert(schema.distributionLines).values({ workspaceId: co.id, distributionId: declared.id, partnerUserId: co.users.owner.id, profitSharePercent: '50', amount: '500.00', status: 'pending' })
})

describe('with no records at all', () => {
  it('shows zeros, not samples', async () => {
    const w = await wealth(other, 'boss')
    expect(w.currency).toBe('USD')
    expect(w.totals).toMatchObject({ cash: '0.00', netWorth: '0.00', companyInterests: '0.00', distributionsReceived: '0.00' })
    expect(w.accounts).toEqual([])
    expect(w.companies).toEqual([])
    expect(w.ledger).toEqual([])
    expect(w.governance).toEqual([])
    expect(w.demoBank.connected).toBe(false)
    expect((await request(app).get('/api/personal-finance/wealth')).status).toBe(401)
  })
})

describe('the demo bank', () => {
  it('is labelled as a demo, and every figure is exactly what its own transactions add up to', async () => {
    const created = await request(app).post('/api/personal-finance/demo-bank').set(as(co, 'owner'))
    expect(created.status).toBe(201)
    expect((await request(app).post('/api/personal-finance/demo-bank').set(as(co, 'owner'))).status).toBe(409)
    const w = await wealth(co, 'owner')
    expect(w.demoBank.connected).toBe(true)
    expect(w.accounts).toHaveLength(2)
    expect(w.accounts.every((a: { demo: boolean; institutionName: string }) => a.demo && a.institutionName === 'Demo Bank (sample data)')).toBe(true)

    // Recompute from the raw rows, independently of the endpoint.
    const rows = await db.select().from(schema.personalTransactions).where(eq(schema.personalTransactions.userId, co.users.owner.id))
    const accounts = await db.select().from(schema.personalAccounts).where(eq(schema.personalAccounts.userId, co.users.owner.id))
    let cash = 0
    for (const a of accounts) {
      let balance = cents(a.openingBalance)
      for (const t of rows.filter((r: { accountId: string }) => r.accountId === a.id)) balance += (t.transactionType === 'income' ? 1 : -1) * cents(t.amount)
      cash += balance
      expect(cents(w.accounts.find((x: { id: string }) => x.id === a.id).balance)).toBe(balance)
    }
    expect(cents(w.totals.cash)).toBe(cash)
    expect(cents(w.totals.personalNetWorth)).toBe(cash)
    // Moves between the two accounts are not income or spending.
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
    const recent = rows.filter((r: { transactionDate: string; category: string | null }) => r.transactionDate >= since && r.category !== 'Transfer')
    const sum = (type: string) => recent.filter((r: { transactionType: string }) => r.transactionType === type).reduce((t: number, r: { amount: string }) => t + cents(r.amount), 0)
    expect(cents(w.totals.inflow30Days)).toBe(sum('income'))
    expect(cents(w.totals.outflow30Days)).toBe(sum('expense'))
    expect(w.inflowByCategory.every((c: { category: string }) => c.category !== 'Transfer')).toBe(true)
    // It started from the two opening balances, so it is never empty.
    expect(cash).toBeGreaterThan(12_000_00)
  })

  it('belongs to one person only, and can be disconnected cleanly', async () => {
    expect((await wealth(co, 'fin')).accounts).toEqual([])
    expect((await request(app).delete('/api/personal-finance/demo-bank').set(as(co, 'fin'))).status).toBe(404)
    expect((await request(app).delete('/api/personal-finance/demo-bank').set(as(co, 'owner'))).status).toBe(200)
    const w = await wealth(co, 'owner')
    expect(w.accounts).toEqual([])
    expect(w.totals.cash).toBe('0.00')
    expect((await db.select().from(schema.personalTransactions).where(eq(schema.personalTransactions.userId, co.users.owner.id)))).toHaveLength(0)
    // Connect it again for the tests that follow.
    expect((await request(app).post('/api/personal-finance/demo-bank').set(as(co, 'owner'))).status).toBe(201)
  })
})

describe('the stake in a company', () => {
  it('uses the company\'s recorded valuation, the share of its profit, and what it has really paid', async () => {
    const w = await wealth(co, 'owner')
    expect(w.companies).toHaveLength(1)
    expect(w.companies[0]).toMatchObject({ name: 'WealthCo', ownershipPercent: '60.0000', equityValue: '120000.00', profitAttributed: '3750.00', distributionsPaid: '2000.00', distributionsPending: '500.00', capitalContributed: '0.00' })
    expect(w.totals).toMatchObject({ companyInterests: '120000.00', profitAttributed: '3750.00', distributionsReceived: '2000.00', unpaidDeclaredDistributions: '500.00' })
    expect(cents(w.totals.netWorth)).toBe(cents(w.totals.personalNetWorth) + 120_000_00)
    const payout = w.ledger.find((e: { classification: string }) => e.classification === 'Distribution Payout')
    expect(payout).toMatchObject({ entityName: 'WealthCo', cashEffect: 2000, scopeDetails: 'Q1 partner payout' })
    expect(w.ledger.find((e: { classification: string }) => e.classification === 'Profit Allocation')).toMatchObject({ cashEffect: 3750, isAccruedNonCash: true })
  })

  it('keeps a company on the personal dashboard of the person who registered it only, not on the other partners\' dashboards', async () => {
    const w = await wealth(co, 'ann')
    expect(w.companies).toEqual([])
    expect(w.ledger.some((e: { classification: string }) => e.classification === 'Profit Allocation')).toBe(false)
    expect(w.totals).toMatchObject({ companyInterests: '0.00', profitAttributed: '0.00' })
  })

  it('a person with no stake sees nothing of the company', async () => {
    expect((await wealth(co, 'fin')).companies).toEqual([])
    expect((await wealth(co, 'fin')).ledger).toEqual([])
  })
})

describe('money put into a company, and repayments', () => {
  let accountId = ''
  it('a contribution leaves the account, counts as capital invested, and can be taken back out', async () => {
    const before = await wealth(co, 'owner')
    accountId = before.accounts.find((a: { name: string }) => a.name === 'Demo Checking').id
    const post = (body: object) => request(app).post('/api/personal-finance/wealth/events').set(as(co, 'owner')).send({ workspaceId: co.id, accountId, eventDate: today, ...body })
    expect((await post({ kind: 'distribution', amount: '10' })).status).toBe(400)
    expect((await post({ kind: 'capital_contribution', amount: '0' })).status).toBe(400)
    expect((await post({ kind: 'capital_contribution', amount: '10.123' })).status).toBe(400)
    expect((await post({ kind: 'capital_contribution', amount: '10', eventDate: '2999-01-01' })).status).toBe(400)
    expect((await post({ kind: 'capital_contribution', amount: '99999999' })).status).toBe(409) // more than the account holds
    expect((await post({ kind: 'capital_contribution', amount: '10', workspaceId: other.id })).status).toBe(403) // not an owner there
    const made = await post({ kind: 'capital_contribution', amount: '1000.00', notes: 'Working capital' })
    expect(made.status).toBe(201)
    const after = await wealth(co, 'owner')
    expect(cents(after.accounts.find((a: { id: string }) => a.id === accountId).balance)).toBe(cents(before.accounts.find((a: { id: string }) => a.id === accountId).balance) - 100_000)
    expect(after.totals.capitalInvested).toBe('1000.00')
    expect(after.companies[0].capitalContributed).toBe('1000.00')
    expect(after.ledger.find((e: { classification: string }) => e.classification === 'Capital Contribution')).toMatchObject({ cashEffect: -1000, scopeDetails: 'Working capital' })
    // Others cannot remove it; the owner can, and the account is whole again.
    expect((await request(app).delete(`/api/personal-finance/wealth/events/${made.body.id}`).set(as(co, 'ann'))).status).toBe(404)
    expect((await request(app).delete(`/api/personal-finance/wealth/events/${made.body.id}`).set(as(co, 'owner'))).status).toBe(200)
    const restored = await wealth(co, 'owner')
    expect(restored.accounts.find((a: { id: string }) => a.id === accountId).balance).toBe(before.accounts.find((a: { id: string }) => a.id === accountId).balance)
    expect(restored.totals.capitalInvested).toBe('0.00')
  })

  it('a repayment from the company adds to the account', async () => {
    const before = await wealth(co, 'owner')
    const res = await request(app).post('/api/personal-finance/wealth/events').set(as(co, 'owner')).send({ kind: 'loan_repayment', workspaceId: co.id, accountId, amount: '250.50', eventDate: today })
    expect(res.status).toBe(201)
    const after = await wealth(co, 'owner')
    expect(cents(after.totals.cash)).toBe(cents(before.totals.cash) + 25_050)
    expect(after.ledger.find((e: { classification: string }) => e.classification === 'Loan Repayment')).toMatchObject({ cashEffect: 250.5 })
  })
})

describe('other currencies, property, debts and decisions', () => {
  it('lists money in another currency apart instead of adding it up', async () => {
    const before = await wealth(co, 'owner')
    await db.insert(schema.personalAccounts).values({ userId: co.users.owner.id, name: 'Euro savings', accountType: 'savings', currency: 'EUR', openingBalance: '5000.00' })
    const after = await wealth(co, 'owner')
    expect(after.totals.cash).toBe(before.totals.cash)
    expect(after.notCounted).toContainEqual({ kind: 'account', name: 'Euro savings', currency: 'EUR', amount: '5000.00' })
  })

  it('counts property equity, investments and debts into net worth', async () => {
    const before = await wealth(co, 'owner')
    await db.insert(schema.personalProperties).values({ userId: co.users.owner.id, name: 'Flat', propertyType: 'residential', currentValue: '300000.00', mortgageBalance: '200000.00', currency: 'USD' })
    await db.insert(schema.personalAssets).values({ userId: co.users.owner.id, name: 'Index fund', assetType: 'investment', currentValue: '40000.00', currency: 'USD' })
    await db.insert(schema.personalLiabilities).values({ userId: co.users.owner.id, name: 'Car loan', liabilityType: 'loan', currentBalance: '8000.00', originalBalance: '10000.00', currency: 'USD' } as never)
    const w = await wealth(co, 'owner')
    expect(w.totals).toMatchObject({ propertyEquity: '100000.00', investments: '40000.00', debts: '8000.00', liabilities: '208000.00' })
    expect(cents(w.totals.personalNetWorth)).toBe(cents(before.totals.personalNetWorth) + 100_000_00 + 40_000_00 - 8_000_00)
    expect(w.investments).toEqual([expect.objectContaining({ name: 'Index fund', value: '40000.00' })])
  })

  it('lists the ownership changes waiting on a decision, with who is moving from what to what', async () => {
    await db.insert(schema.ownershipChangeRequests).values({
      workspaceId: co.id, requestedByUserId: co.users.owner.id, status: 'pending', reason: 'Realign after Ann joined full time', effectiveDate: `${year + 1}-01-01`,
      proposedOwnership: [{ userId: co.users.owner.id, ownershipPercent: '50', profitSharePercent: '50', votingPercent: '50' }, { userId: co.users.ann.id, ownershipPercent: '50', profitSharePercent: '50', votingPercent: '50' }],
    })
    const w = await wealth(co, 'owner')
    expect(w.governance).toHaveLength(1)
    expect(w.governance[0]).toMatchObject({ entityName: 'WealthCo', status: 'pending', summary: 'Realign after Ann joined full time' })
    expect(w.governance[0].priorOwnership).toEqual(expect.arrayContaining([{ name: 'You', percent: 60 }]))
    expect(w.governance[0].proposedOwnership.map((p: { percent: number }) => p.percent)).toEqual([50, 50])
    expect((await wealth(other, 'boss')).governance).toEqual([])
  })
})

describe('the upgrade script', () => {
  it('database/personal_wealth_upgrade.sql can be run on an existing database, more than once', async () => {
    const script = readFileSync(path.join(process.cwd(), 'database', 'personal_wealth_upgrade.sql'), 'utf8')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      await client.query(script)
      await client.query(script)
      expect((await client.query(`select to_regclass('app_personal_wealth_events') as t`)).rows[0].t).toBe('app_personal_wealth_events')
    } finally { await client.end() }
  })
})
