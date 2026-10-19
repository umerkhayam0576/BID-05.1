import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let pool: import('pg').Pool
let schema: typeof import('../db/app-schema')
let svc: typeof import('./service')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/ledger${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/ledger${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const today = () => new Date().toISOString().slice(0, 10)

async function account(code: string, type: 'asset' | 'liability' | 'equity' | 'income' | 'expense', currency: string, t: TestTenant = co) {
  const [a] = await db.insert(schema.ledgerAccounts).values({ workspaceId: t.id, code: `${code}-${Math.random().toString(36).slice(2, 7)}`, name: `Test ${code}`, accountType: type, currency }).returning()
  return a.id as string
}
const post2 = (cash: string, income: string, amount: string, currency = 'USD', extra: Partial<import('./service').JournalInput> = {}) =>
  db.transaction((tx: any) => svc.postJournal(tx, { workspaceId: co.id, entryDate: today(), memo: 'Test sale', currency, sourceType: 'test', lines: [{ accountId: cash, debit: amount }, { accountId: income, credit: amount }], ...extra }))

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  ;({ pool } = await import('../db') as unknown as { pool: import('pg').Pool })
  schema = await import('../db/app-schema')
  svc = await import('./service')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LedgerCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('LedgerOther', { boss: 'OWNER' })
})

describe('the ledger enforces double entry in the database itself', () => {
  it('refuses an unbalanced entry, a one-line entry and an entry in the wrong currency, even with raw SQL', async () => {
    const cash = await account('1000', 'asset', 'USD')
    const income = await account('4000', 'income', 'USD')
    const pkr = await account('1000', 'asset', 'PKR')
    const raw = async (lines: Array<[string, string, string]>, currency = 'USD') => {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const e = await client.query(`insert into app_journal_entries (workspace_id, entry_number, entry_date, memo, currency, source_type) values ($1, 90000 + floor(random()*9000)::int, current_date, 'raw', $2, 'raw') returning id`, [co.id, currency])
        for (const [acct, d, c] of lines) await client.query(`insert into app_journal_lines (workspace_id, entry_id, account_id, debit, credit) values ($1, $2, $3, $4, $5)`, [co.id, e.rows[0].id, acct, d, c])
        await client.query('commit')
        return 'committed'
      } catch (error) {
        await client.query('rollback').catch(() => undefined)
        return (error as Error).message
      } finally { client.release() }
    }
    expect(await raw([[cash, '100', '0'], [income, '0', '99.99']])).toMatch(/not balanced/)
    expect(await raw([[cash, '100', '0']])).toMatch(/at least two lines/)
    expect(await raw([[pkr, '100', '0'], [income, '0', '100']])).toMatch(/entry currency/)
    expect(await raw([[cash, '100', '0'], [income, '0', '100']], 'PKR')).toMatch(/entry currency/)
    expect(await raw([[cash, '-5', '0'], [income, '0', '-5']])).toMatch(/violates check constraint/)
    expect(await raw([[cash, '5', '5'], [income, '0', '0']])).toMatch(/violates check constraint/)
    expect(await raw([[cash, '100', '0'], [income, '0', '100']])).toBe('committed')
  })

  it('refuses an account belonging to another company', async () => {
    const mine = await account('1000', 'asset', 'USD')
    const theirs = await account('4000', 'income', 'USD', other)
    const failure = await post2(mine, theirs, '10.00').catch((e: Error & { cause?: Error }) => e)
    expect(String((failure as Error & { cause?: Error }).cause?.message ?? (failure as Error).message)).toMatch(/same company/)
  })

  it('never lets an entry be changed, deleted or the ledger emptied', async () => {
    const cash = await account('1000', 'asset', 'USD')
    const income = await account('4000', 'income', 'USD')
    const { entry } = await post2(cash, income, '25.00')
    await expect(pool.query(`update app_journal_entries set memo = 'x' where id = $1`, [entry.id])).rejects.toThrow(/append-only/)
    await expect(pool.query(`delete from app_journal_entries where id = $1`, [entry.id])).rejects.toThrow(/append-only/)
    await expect(pool.query(`update app_journal_lines set debit = 1 where entry_id = $1`, [entry.id])).rejects.toThrow(/append-only/)
    await expect(pool.query(`delete from app_journal_lines where entry_id = $1`, [entry.id])).rejects.toThrow(/append-only/)
    await expect(pool.query('truncate app_journal_lines')).rejects.toThrow(/append-only/)
    await expect(pool.query('truncate app_journal_entries')).rejects.toThrow(/append-only/)
  })
})

describe('posting through the service', () => {
  it('works in whole cents, rejects bad lines, and returns the same entry for a repeated idempotency key', async () => {
    const cash = await account('1000', 'asset', 'USD')
    const income = await account('4000', 'income', 'USD')
    const key = `k-${Math.random()}`
    const a = await post2(cash, income, '0.10', 'USD', { idempotencyKey: key })
    const b = await post2(cash, income, '0.10', 'USD', { idempotencyKey: key })
    expect(a.replayed).toBe(false)
    expect(b.replayed).toBe(true)
    expect(b.entry.id).toBe(a.entry.id)
    // 0.1 + 0.2 style sums that fail in floating point balance here.
    await db.transaction((tx: any) => svc.postJournal(tx, { workspaceId: co.id, entryDate: today(), memo: 'thirds', currency: 'USD', sourceType: 'test', lines: [{ accountId: cash, debit: '0.30' }, { accountId: income, credit: '0.10' }, { accountId: income, credit: '0.20' }] }))
    await expect(post2(cash, income, '5.00', 'USD', { lines: [{ accountId: cash, debit: '5.00' }, { accountId: income, credit: '4.99' }] })).rejects.toThrow(/does not balance/)
    await expect(post2(cash, income, '5.00', 'USD', { lines: [{ accountId: cash, debit: '5.00', credit: '5.00' }, { accountId: income, credit: '0' }] as never })).rejects.toThrow(/debit or a credit/)
    await expect(post2(cash, income, '5.00', 'usd')).rejects.toThrow(/currency/)
    await expect(post2(cash, income, '5.00', 'USD', { lines: [{ accountId: cash, debit: '5.00' }] })).rejects.toThrow(/two lines/)
  })

  it('numbers entries without gaps or duplicates even when many are posted at once', async () => {
    const cash = await account('1000', 'asset', 'USD')
    const income = await account('4000', 'income', 'USD')
    await Promise.all(Array.from({ length: 12 }, () => post2(cash, income, '1.00')))
    const rows = await db.select({ n: schema.journalEntries.entryNumber }).from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))
    const all = rows.map((r: { n: number }) => r.n).sort((a: number, b: number) => a - b)
    expect(new Set(all).size).toBe(all.length)
    // The twelve just posted are the highest numbers and run without a gap.
    const last = all.slice(-12)
    expect(last[last.length - 1] - last[0]).toBe(11)
  })

  it('a mistake is corrected with a reversing entry, once', async () => {
    const cash = await account('1000', 'asset', 'USD')
    const income = await account('4000', 'income', 'USD')
    const { entry } = await post2(cash, income, '40.00')
    expect((await post('ann', `/entries/${entry.id}/reverse`, { reason: 'x' })).status).toBe(403)
    expect((await post('fin', `/entries/${entry.id}/reverse`, {})).status).toBe(400)
    expect((await post('boss', `/entries/${entry.id}/reverse`, { reason: 'x' }, other)).status).toBe(404)
    const rev = await post('fin', `/entries/${entry.id}/reverse`, { reason: 'Posted twice by mistake' })
    expect(rev.status, JSON.stringify(rev.body)).toBe(201)
    expect(rev.body.entry.reversalOfId).toBe(entry.id)
    expect((await post('fin', `/entries/${entry.id}/reverse`, { reason: 'again' })).status).toBe(409)
    expect((await post('fin', `/entries/${rev.body.entry.id}/reverse`, { reason: 'undo undo' })).status).toBe(409)
    const detail = (await get('fin', `/entries/${rev.body.entry.id}`)).body
    expect(detail.lines.find((l: { accountId: string }) => l.accountId === cash)).toMatchObject({ debit: '0.00', credit: '40.00' })
    const tb = (await get('fin', '/trial-balance?currency=USD')).body
    const net = (id: string) => tb.accounts.find((a: { id: string }) => a.id === id)
    expect(net(cash).balance).toBe('0.00')
    expect(net(income).balance).toBe('0.00')
  })
})

describe('reports keep every currency apart', () => {
  it('shows USD and PKR separately, each balanced, and never a combined total', async () => {
    const usdCash = await account('1000', 'asset', 'USD'); const usdInc = await account('4000', 'income', 'USD')
    const pkrCash = await account('1000', 'asset', 'PKR'); const pkrInc = await account('4000', 'income', 'PKR')
    await post2(usdCash, usdInc, '125.50')
    await post2(pkrCash, pkrInc, '35000.00', 'PKR')
    const tb = (await get('fin', '/trial-balance')).body
    expect(tb.totals.every((t: { balanced: boolean }) => t.balanced)).toBe(true)
    expect(tb.totals.map((t: { currency: string }) => t.currency)).toEqual(expect.arrayContaining(['USD', 'PKR']))
    const report = (await get('fin', '/report')).body
    const usd = report.byCurrency.find((r: { currency: string }) => r.currency === 'USD')
    const pkr = report.byCurrency.find((r: { currency: string }) => r.currency === 'PKR')
    expect(Number(pkr.income)).toBeGreaterThanOrEqual(35000)
    expect(Number(usd.income)).toBeLessThan(35000)
    expect(report.byCurrency.every((r: { balanced: boolean }) => r.balanced)).toBe(true)
    expect(JSON.stringify(report)).not.toMatch(/"total"/)
    expect((await get('fin', '/trial-balance?currency=PKR')).body.accounts.every((a: { currency: string }) => a.currency === 'PKR')).toBe(true)
  })
})

describe('access', () => {
  it('needs finance rights, and a company sees only its own books', async () => {
    expect((await get('ann', '/trial-balance')).status).toBe(403)
    expect((await get('client1', '/accounts')).status).toBe(403)
    expect((await request(app).get(`/api/ledger/accounts?workspaceId=${co.id}`)).status).toBe(401)
    expect((await request(app).get(`/api/ledger/accounts?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    const mine = (await get('fin', '/accounts')).body.accounts as Array<{ workspaceId: string }>
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((a) => a.workspaceId === co.id)).toBe(true)
    expect((await get('boss', '/entries', other)).body.entries.every((e: { workspaceId: string }) => e.workspaceId === other.id)).toBe(true)
  })
})
