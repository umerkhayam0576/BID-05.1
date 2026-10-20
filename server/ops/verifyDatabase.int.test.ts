import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'
import { findMissingFiles, verifyDatabase } from './verifyDatabase'

let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let co: TestTenant
let tempDir = ''

// The database is shared with other test files, so these tests look at the records they create rather than demanding a spotless database.
const check = async (name: string, options: Parameters<typeof verifyDatabase>[0] = { storageRoot: null }) =>
  (await verifyDatabase(options)).checks.find((c) => c.name === name)!

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  tempDir = mkdtempSync(path.join(os.tmpdir(), 'bidexact-verify-'))
  co = await createTenant('VerifyCo', { owner: 'OWNER', worker: 'EMPLOYEE' })
  await createEmployee(co, 'worker')
})
afterAll(() => { if (tempDir) rmSync(tempDir, { recursive: true, force: true }) })

describe('verifyDatabase', () => {
  it('finds every table and the database-level protections on a correctly built database', async () => {
    const tables = await check('All tables exist')
    expect(tables).toMatchObject({ ok: true })
    expect(tables.detail).toMatch(/\d+ tables present/)
    expect(await check('Audit log and ledger protections are in place')).toMatchObject({ ok: true })
    expect(await check('Every ledger entry balances')).toMatchObject({ ok: true })
    expect(await check('Every ledger entry has lines')).toMatchObject({ ok: true })
  })

  it('reports a missing table and stops there', async () => {
    const fakeSchema = path.join(tempDir, 'schema.sql')
    writeFileSync(fakeSchema, 'CREATE TABLE "app_users" (id int);\nCREATE TABLE "app_table_that_is_gone" (id int);\n')
    const report = await verifyDatabase({ storageRoot: null, schemaFile: fakeSchema })
    expect(report.ok).toBe(false)
    const missing = report.checks.find((c) => c.name === 'All tables exist')!
    expect(missing).toMatchObject({ ok: false, severity: 'fail' })
    expect(missing.detail).toContain('app_table_that_is_gone')
    expect(report.checks.some((c) => c.name === 'Every ledger entry balances')).toBe(false) // later checks are not trusted on a broken database
  })

  it('flags money marked done with no ledger entry, and not records that have one', async () => {
    const [run] = await db.insert(schema.hrPayrollRuns).values({ workspaceId: co.id, periodMonth: '2034-01-01', currency: 'USD', status: 'paid', totalGross: '100.00', createdByUserId: co.users.owner.id }).returning()
    const [claim] = await db.insert(schema.financeExpenses).values({ workspaceId: co.id, employeeUserId: co.users.worker.id, category: 'travel', description: 'Taxi', amount: '12.00', currency: 'USD', expenseDate: '2034-01-02', status: 'reimbursed' }).returning()
    const [advance] = await db.insert(schema.hrAdvances).values({ workspaceId: co.id, employeeId: co.users.worker.employeeId!, requestedByUserId: co.users.worker.id, amount: '50.00', currency: 'USD', installments: 1, installmentAmount: '50.00', reason: 'Rent', status: 'disbursed' }).returning()

    const payroll = await check('Paid payroll runs are in the ledger')
    expect(payroll.ok).toBe(false)
    expect(payroll.detail).toContain(run.id)
    expect((await check('Reimbursed expense claims are in the ledger')).detail).toContain(claim.id)
    expect((await check('Disbursed advances are in the ledger')).detail).toContain(advance.id)

    // Once each has its ledger entry, none of them is reported.
    const { postJournal, ensureSystemAccount } = await import('../ledger/service')
    await db.transaction(async (tx: any) => {
      const expense = await ensureSystemAccount(tx, co.id, 'operating_expenses', 'USD')
      const revenue = await ensureSystemAccount(tx, co.id, 'other_income', 'USD')
      for (const [sourceType, sourceId] of [['payroll_run', run.id], ['expense_claim', claim.id], ['employee_advance', advance.id]]) {
        await postJournal(tx, { workspaceId: co.id, entryDate: '2034-01-03', memo: 'test', currency: 'USD', sourceType, sourceId, idempotencyKey: `verify:${sourceId}`, lines: [{ accountId: expense, debit: '1.00' }, { accountId: revenue, credit: '1.00' }] })
      }
    })
    expect((await check('Paid payroll runs are in the ledger')).detail).not.toContain(run.id)
    expect((await check('Reimbursed expense claims are in the ledger')).detail).not.toContain(claim.id)
    expect((await check('Disbursed advances are in the ledger')).detail).not.toContain(advance.id)
  })

  it('finds missing stored files and stops reporting them once they are present', () => {
    const root = path.join(tempDir, 'files')
    const present = `${co.id}/00000000-0000-4000-8000-0000000000aa`
    const absent = `${co.id}/00000000-0000-4000-8000-0000000000bb`
    mkdirSync(path.join(root, co.id), { recursive: true })
    writeFileSync(path.join(root, present), 'x')
    expect(findMissingFiles(root, [present, absent])).toEqual([absent])
    writeFileSync(path.join(root, absent), 'x')
    expect(findMissingFiles(root, [present, absent])).toEqual([])
    expect(findMissingFiles(path.join(tempDir, 'nowhere'), [present])).toEqual([present])
  })

  it('checks the file references in the database against a storage folder and explains how to fix a mismatch', async () => {
    const [expense] = await db.insert(schema.financeExpenses).values({ workspaceId: co.id, employeeUserId: co.users.worker.id, category: 'meals', description: 'Lunch', amount: '9.00', currency: 'USD', expenseDate: '2034-02-01', status: 'pending_approval' }).returning()
    await db.insert(schema.expenseReceipts).values({ workspaceId: co.id, expenseId: expense.id, fileName: 'lunch.pdf', mediaType: 'application/pdf', fileSizeBytes: 10, sha256: 'a'.repeat(64), storageRef: `${co.id}/00000000-0000-4000-8000-0000000000cc`, uploadedByUserId: co.users.worker.id })
    const emptyRoot = path.join(tempDir, 'empty-storage')
    mkdirSync(emptyRoot, { recursive: true })
    const result = await check('Stored files are present', { storageRoot: emptyRoot })
    expect(result.ok).toBe(false)
    expect(result.severity).toBe('fail')
    expect(result.detail).toMatch(/referenced files are missing from/)
    expect(result.detail).toMatch(/same point in time as the database/)
  })

  it('skips the file check when told to, and says so', async () => {
    const skipped = await check('Stored files are present', { storageRoot: null })
    expect(skipped).toMatchObject({ ok: true, severity: 'info' })
    expect(skipped.detail).toMatch(/file storage was not checked/)
  })

  it('refuses to run without a database address', async () => {
    const saved = process.env.DATABASE_URL
    delete process.env.DATABASE_URL
    try { await expect(verifyDatabase({})).rejects.toThrow(/DATABASE_URL/) } finally { process.env.DATABASE_URL = saved }
  })
})
