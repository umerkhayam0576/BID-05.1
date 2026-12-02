import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync } from 'fflate'
import request from 'supertest'
import { and, eq, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** A company's right to a complete copy of its data and to be erased: who may ask, what is in the copy, what is removed, what stays, and that nothing else is touched. */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('../platform/grant')
let tables: typeof import('./tables')
let deletion: typeof import('./deletion')
let ledger: typeof import('../ledger/service')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let doomed: TestTenant
let survivor: TestTenant
let workdir = ''
let storage = ''
const PASSWORD = 'correct horse battery staple 7'
const keep: Record<string, string | undefined> = {}
const NAMES = ['FILE_STORAGE_ROOT', 'EXPORT_DIR', 'INTEGRATION_ENCRYPTION_KEY']

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const plat = (method: 'get' | 'post', p: string, body: object = {}, who: TestUser = admin) => request(app)[method](`/api/platform${p}`).set(bearer(who)).send(body)
const mine = (method: 'get' | 'post', p: string, who: TestUser, body: object = {}, t: TestTenant = doomed) => {
  const url = `/api/data-rights${p}`
  return method === 'get' ? request(app).get(`${url}${url.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(bearer(who)) : request(app).post(url).set(bearer(who)).send({ workspaceId: t.id, ...body })
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** What the database says when it refuses a statement (the reason is in the error's cause), or 'allowed'. */
const refusal = async (query: Promise<unknown>) => { try { await query; return 'allowed' } catch (e: any) { return String(e?.cause?.message ?? e?.message) } }

/** Every company table with a row count for one company. */
async function counts(workspaceId: string) {
  const out: Record<string, number> = {}
  for (const t of await tables.companyTables()) {
    const res = await db.execute(sql`select count(*)::int as n from ${sql.raw(tables.safeIdentifier(t.name))} where workspace_id = ${workspaceId}`) as unknown as { rows?: Array<{ n: number }> } | Array<{ n: number }>
    out[t.name] = (Array.isArray(res) ? res : res.rows ?? [])[0]?.n ?? 0
  }
  return out
}

async function seed(t: TestTenant, label: string) {
  const ownerHeaders = bearer(t.users.owner)
  const client = await request(app).post('/api/projects/clients').set(ownerHeaders).send({ workspaceId: t.id, name: `${label} Client Ltd`, email: `${label.toLowerCase()}-client@example.test` })
  expect(client.status).toBe(201)
  const project = await request(app).post('/api/projects').set(ownerHeaders).send({ workspaceId: t.id, name: `${label} Tower`, clientId: client.body.id })
  expect(project.status).toBe(201)
  expect((await request(app).post('/api/workspace/invitations').set(ownerHeaders).send({ workspaceId: t.id, email: `${label.toLowerCase()}-new@example.test`, role: 'employee' })).status).toBe(201)
  // A stored file, with the record that points at it.
  const [deliverable] = await db.insert(schema.projectDeliverables).values({ workspaceId: t.id, projectId: project.body.id, title: `${label} drawings`, createdByUserId: t.users.owner.id }).returning()
  const fileId = randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
  mkdirSync(path.join(storage, t.id), { recursive: true })
  writeFileSync(path.join(storage, t.id, fileId), `${label} drawing contents`)
  await db.insert(schema.deliverableVersions).values({ workspaceId: t.id, deliverableId: deliverable.id, version: 1, fileName: 'plan.pdf', fileSizeBytes: 30, storageRef: `${t.id}/${fileId}`, uploadedByUserId: t.users.owner.id })
  // Money in the ledger (a table that refuses changes), and the platform's invoice to the company.
  const account = await request(app).post('/api/finance/company/accounts').set(ownerHeaders).send({ workspaceId: t.id, name: 'Operating', openingBalance: 0, currency: 'USD' })
  const [finance] = await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, account.body.id))
  await db.transaction(async (tx: any) => {
    const bank = await ledger.ensureBankAccount(tx, t.id, finance, t.users.owner.id)
    const revenue = await ledger.ensureSystemAccount(tx, t.id, 'revenue', 'USD')
    await ledger.postJournal(tx, { workspaceId: t.id, entryDate: new Date().toISOString().slice(0, 10), memo: `${label} sale`, currency: 'USD', sourceType: 'test', idempotencyKey: `seed-${t.id}`, createdByUserId: t.users.owner.id, lines: [{ accountId: bank, debit: '500.00' }, { accountId: revenue, credit: '500.00' }] })
  })
  await db.insert(schema.platformInvoices).values({ workspaceId: t.id, invoiceNumber: `INV-9999-${randomBytes(3).toString('hex')}`, planName: 'Team', periodStart: '2026-11-01', periodEnd: '2026-11-30', amount: '120.00', currency: 'USD', issuedOn: '2026-11-01', dueOn: '2026-11-15' })
  await db.insert(schema.personalWealthEvents).values({ userId: t.users.owner.id, workspaceId: t.id, kind: 'capital_contribution', amount: '100.00', currency: 'USD', eventDate: '2026-11-01' })
  return { client: client.body.id as string }
}

beforeAll(async () => {
  assertTestDatabase()
  for (const n of NAMES) keep[n] = process.env[n]
  workdir = mkdtempSync(path.join(os.tmpdir(), 'refay-data-rights-'))
  storage = path.join(workdir, 'private-storage'); mkdirSync(storage)
  process.env.FILE_STORAGE_ROOT = storage
  process.env.EXPORT_DIR = path.join(workdir, 'exports')
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('../platform/grant')
  tables = await import('./tables')
  deletion = await import('./deletion')
  ledger = await import('../ledger/service')
  const { hashPassword, createSessionToken: mk, hashSessionToken: hs, SESSION_COOKIE_NAME: cookieName } = await import('../auth/service')
  createSessionToken = mk; hashSessionToken = hs; SESSION_COOKIE_NAME = cookieName
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Data Rights Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
  doomed = await createTenant('Doomed Co', { owner: 'OWNER', manager: 'ADMIN', worker: 'EMPLOYEE', client: 'CLIENT' })
  survivor = await createTenant('Survivor Co', { owner: 'OWNER', worker: 'EMPLOYEE' })
  const hash = await hashPassword(PASSWORD)
  for (const u of [doomed.users.owner, doomed.users.manager, survivor.users.owner]) await db.insert(schema.userCredentials).values({ userId: u.id, passwordHash: hash }).onConflictDoNothing()
  await seed(doomed, 'Doomed')
  await seed(survivor, 'Survivor')
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.jobs).where(like(schema.jobs.dedupeKey, 'deletion-%'))
  for (const n of NAMES) { if (keep[n] === undefined) delete process.env[n]; else process.env[n] = keep[n] }
  try { rmSync(workdir, { recursive: true, force: true }) } catch { /* briefly held on Windows */ }
})

describe('who may ask', () => {
  it('only the owner may copy or delete; an admin may look; everyone else and other companies may not', async () => {
    expect((await mine('post', '/exports', doomed.users.manager, { password: PASSWORD })).status).toBe(403)
    expect((await mine('post', '/exports', doomed.users.worker, { password: PASSWORD })).status).toBe(403)
    expect((await mine('post', '/deletion', doomed.users.manager, { password: PASSWORD, confirmName: 'Doomed Co' })).status).toBe(403)
    expect((await mine('get', '', doomed.users.manager)).body).toMatchObject({ canAct: false, exports: [], deletion: null })
    expect((await mine('get', '', doomed.users.owner)).body).toMatchObject({ canAct: true, graceDays: 14 })
    expect((await mine('get', '', doomed.users.worker)).status).toBe(403)
    expect((await mine('get', '', doomed.users.client)).status).toBe(403)
    expect((await mine('get', '', survivor.users.owner, {}, doomed)).status).toBe(403)
    expect((await request(app).get(`/api/data-rights?workspaceId=${doomed.id}`)).status).toBe(401)
  })

  it('needs the owner\'s password again, and the company name typed for a deletion', async () => {
    expect((await mine('post', '/exports', doomed.users.owner, {})).status).toBe(403)
    expect((await mine('post', '/exports', doomed.users.owner, { password: 'not it at all' })).status).toBe(403)
    expect((await mine('post', '/deletion', doomed.users.owner, { password: PASSWORD, confirmName: 'Another Co' })).status).toBe(400)
    expect((await mine('post', '/deletion', doomed.users.owner, { password: 'nope nope nope', confirmName: 'Doomed Co' })).status).toBe(403)
    expect((await mine('get', '', doomed.users.owner)).body.deletion).toBeNull()
  })
})

describe('a copy of the data', () => {
  let exportId = ''
  it('is made in the background and is ready to download', async () => {
    const started = await mine('post', '/exports', doomed.users.owner, { password: PASSWORD })
    expect(started.status).toBe(202)
    exportId = started.body.id
    let row: { id: string; status: string } | undefined
    for (let i = 0; i < 60; i++) { row = (await mine('get', '', doomed.users.owner)).body.exports.find((e: { id: string }) => e.id === exportId); if (row?.status !== 'working') break; await sleep(500) }
    expect(row?.status).toBe('ready')
  })

  it('holds every table as a spreadsheet file, the stored files, a manifest and a README, and nothing from another company', async () => {
    const download = await mine('get', `/exports/${exportId}/download`, doomed.users.owner).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))) })
    expect(download.status).toBe(200)
    expect(download.headers['content-type']).toBe('application/zip')
    const files = unzipSync(new Uint8Array(download.body as Buffer))
    const text = (name: string) => Buffer.from(files[name] ?? new Uint8Array()).toString('utf8')
    for (const name of ['manifest.json', 'README.txt', 'data/company.csv', 'data/people.csv', 'data/clients.csv', 'data/projects.csv', 'data/journal_entries.csv', 'data/journal_lines.csv', 'data/audit_logs.csv', 'files/index.csv']) expect(Object.keys(files), name).toContain(name)
    expect(text('data/clients.csv')).toContain('Doomed Client Ltd')
    expect(text('data/projects.csv')).toContain('Doomed Tower')
    expect(text('data/journal_entries.csv')).toContain('Doomed sale')
    expect(text('data/people.csv')).toContain(await emailOf(doomed.users.manager))
    // The stored file, under a readable name, with its contents.
    const stored = Object.keys(files).find((n) => n.startsWith('files/deliverable_versions/') && n.endsWith('plan.pdf'))
    expect(stored).toBeTruthy()
    expect(text(stored!)).toBe('Doomed drawing contents')
    expect(text('files/index.csv')).toContain('included')
    // Nothing of the other company, in any file.
    for (const [name, bytes] of Object.entries(files)) expect(Buffer.from(bytes).toString('utf8'), name).not.toContain('Survivor')
    const manifest = JSON.parse(text('manifest.json'))
    expect(manifest.company.name).toBe('Doomed Co')
    expect(manifest.tables.clients).toBe(1)
    expect(manifest.files).toMatchObject({ count: 1, missing: 0 })
  })

  it('leaves out secrets, and says so', async () => {
    const download = await mine('get', `/exports/${exportId}/download`, doomed.users.owner).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))) })
    const files = unzipSync(new Uint8Array(download.body as Buffer))
    const text = (name: string) => Buffer.from(files[name]).toString('utf8')
    const invites = text('data/workspace_invitations.csv')
    expect(invites.split('\r\n')[0]).not.toMatch(/token_hash/)
    expect(invites).toContain('doomed-new@example.test')
    const leftOut = JSON.parse(text('manifest.json')).leftOut
    expect(leftOut.columns).toContain('workspace_invitations.token_hash')
    expect(Object.keys(files).some((n) => /oauth_states|company_exports/.test(n))).toBe(false)
    expect(text('README.txt')).toContain('Secrets are never exported')
  })

  it('is the owner\'s alone, is recorded, and stops working after it expires', async () => {
    expect((await mine('get', `/exports/${exportId}/download`, doomed.users.manager)).status).toBe(403)
    expect((await mine('get', `/exports/${exportId}/download`, survivor.users.owner, {}, survivor)).status).toBe(404)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${doomed.id}&limit=100`).set(bearer(doomed.users.owner))
    expect(JSON.stringify(audit.body)).toContain('data.export_requested')
    expect(JSON.stringify(audit.body)).toContain('data.export_downloaded')
    await db.update(schema.companyExports).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.companyExports.id, exportId))
    expect((await mine('get', `/exports/${exportId}/download`, doomed.users.owner)).status).toBe(410)
    const { purgeExports, exportDir } = await import('./export')
    expect(await purgeExports()).toBeGreaterThanOrEqual(1)
    expect(existsSync(path.join(exportDir(), `refay-data-${exportId.slice(0, 8)}.zip`))).toBe(false)
    expect((await mine('get', `/exports/${exportId}/download`, doomed.users.owner)).status).toBe(409)
  })
})

describe('asking for a deletion', () => {
  it('schedules it after a waiting period, keeps the company working, tells the owners, and can be cancelled', async () => {
    const asked = await mine('post', '/deletion', doomed.users.owner, { password: PASSWORD, confirmName: '  doomed co ', reason: 'We closed the business' })
    expect(asked.status).toBe(201)
    const days = (new Date(asked.body.scheduledFor).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(13.9)
    expect(days).toBeLessThan(14.1)
    expect((await mine('post', '/deletion', doomed.users.owner, { password: PASSWORD, confirmName: 'Doomed Co' })).status).toBe(409)
    // The company carries on as normal while it waits.
    expect((await request(app).get(`/api/projects/clients?workspaceId=${doomed.id}`).set(bearer(doomed.users.owner))).status).toBe(200)
    const notices = await db.select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, doomed.id), eq(schema.notifications.type, 'data_deletion')))
    expect(notices.map((n: { recipientUserId: string }) => n.recipientUserId).sort()).toEqual([doomed.users.owner.id, doomed.users.manager.id].sort())
    expect((await mine('get', '', doomed.users.manager)).body.deletion).toMatchObject({ onHold: false })
    // Cancelling needs the password too, and removes nothing.
    expect((await mine('post', '/deletion/cancel', doomed.users.owner, {})).status).toBe(403)
    expect((await mine('post', '/deletion/cancel', doomed.users.owner, { password: PASSWORD })).body.status).toBe('cancelled')
    expect((await mine('get', '', doomed.users.owner)).body.deletion).toBeNull()
    expect((await counts(doomed.id)).app_clients).toBe(1)
    expect((await mine('post', '/deletion/cancel', doomed.users.owner, { password: PASSWORD })).status).toBe(404)
  })

  it('shows platform staff the request, and lets only an administrator hold it', async () => {
    const asked = await mine('post', '/deletion', doomed.users.owner, { password: PASSWORD, confirmName: 'Doomed Co' })
    const list = (await plat('get', '/deletions', {}, support)).body
    const row = list.deletions.find((d: { id: string }) => d.id === asked.body.id)
    expect(row).toMatchObject({ company: 'Doomed Co', status: 'pending', onHold: false, openInvoices: 1 })
    expect((await plat('post', `/deletions/${asked.body.id}/hold`, { reason: 'Unpaid invoice dispute' }, support)).status).toBe(403)
    expect((await plat('post', `/deletions/${asked.body.id}/hold`, { reason: 'x' })).status).toBe(400)
    expect((await plat('post', `/deletions/${asked.body.id}/hold`, { reason: 'Unpaid invoice dispute' })).body.onHold).toBe(true)
    expect((await mine('get', '', doomed.users.owner)).body.deletion.onHold).toBe(true)
    await expect(deletion.executeDeletion(asked.body.id)).rejects.toThrow(/hold/)
  })
})

describe('running the deletion', () => {
  it('does not run before its date, or while held, and reminds the owners a day ahead', async () => {
    const [pending] = await db.select().from(schema.companyDeletions).where(and(eq(schema.companyDeletions.workspaceId, doomed.id), eq(schema.companyDeletions.status, 'pending')))
    expect(await deletion.processDataRights(new Date(), { only: [doomed.id] })).toBe(0)
    await db.update(schema.companyDeletions).set({ scheduledFor: new Date(Date.now() + 12 * 3_600_000) }).where(eq(schema.companyDeletions.id, pending.id))
    expect(await deletion.processDataRights(new Date(), { only: [doomed.id] })).toBe(1)
    expect(await deletion.processDataRights(new Date(), { only: [doomed.id] })).toBe(0)
    expect((await db.select().from(schema.companyDeletions).where(eq(schema.companyDeletions.id, pending.id)))[0].reminderSentAt).toBeTruthy()
    // Its date has come, but it is on hold.
    await db.update(schema.companyDeletions).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(schema.companyDeletions.id, pending.id))
    expect(await deletion.processDataRights(new Date(), { only: [doomed.id] })).toBe(0)
    expect((await counts(doomed.id)).app_clients).toBe(1)
    expect((await plat('post', `/deletions/${pending.id}/release`)).body.onHold).toBe(false)
  })

  it('a failure removes nothing and leaves the company exactly as it was', async () => {
    await db.execute(sql`create or replace function app_test_block_clients() returns trigger as $$ begin raise exception 'test: cannot delete'; end; $$ language plpgsql`)
    await db.execute(sql`create trigger app_test_block_clients before delete on app_clients for each row execute function app_test_block_clients()`)
    const [pending] = await db.select().from(schema.companyDeletions).where(and(eq(schema.companyDeletions.workspaceId, doomed.id), eq(schema.companyDeletions.status, 'pending')))
    const before = await counts(doomed.id)
    const result = await deletion.executeDeletion(pending.id)
    await db.execute(sql`drop trigger app_test_block_clients on app_clients`)
    expect(result.status).toBe('failed')
    expect(await counts(doomed.id)).toEqual(before)
    expect(existsSync(path.join(storage, doomed.id))).toBe(true)
    expect((await db.select({ status: schema.workspaces.status }).from(schema.workspaces).where(eq(schema.workspaces.id, doomed.id)))[0].status).toBe('active')
    expect((await db.select().from(schema.companyDeletions).where(eq(schema.companyDeletions.id, pending.id)))[0]).toMatchObject({ status: 'failed' })
    // The protection on the audit log and the ledger is still in force after the failure.
    expect(await refusal(db.execute(sql`delete from app_audit_logs where workspace_id = ${survivor.id}`))).toMatch(/append-only/)
  })

  it('erases every row and file of the company, and nothing of anyone else', async () => {
    const asked = await mine('post', '/deletion', doomed.users.owner, { password: PASSWORD, confirmName: 'Doomed Co' })
    expect(asked.status).toBe(201)
    await db.update(schema.companyDeletions).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(schema.companyDeletions.id, asked.body.id))
    // A copy it asked for earlier goes too.
    const exp = await mine('post', '/exports', doomed.users.owner, { password: PASSWORD })
    for (let i = 0; i < 60; i++) { const r = (await mine('get', '', doomed.users.owner)).body.exports.find((e: { id: string }) => e.id === exp.body.id); if (r?.status !== 'working') break; await sleep(500) }
    const exportFile = path.join(process.env.EXPORT_DIR!, `refay-data-${String(exp.body.id).slice(0, 8)}.zip`)
    expect(existsSync(exportFile)).toBe(true)

    const survivorBefore = await counts(survivor.id)
    const peopleBefore = await db.select({ id: schema.users.id }).from(schema.users)
    expect(Object.values(await counts(doomed.id)).reduce((a, b) => a + b, 0)).toBeGreaterThan(10)

    expect(await deletion.processDataRights(new Date(), { only: [doomed.id] })).toBeGreaterThanOrEqual(1)

    // Nothing left with the company's id in any table.
    const after = await counts(doomed.id)
    for (const t of await tables.companyTables()) {
      if (tables.KEEP_ON_DELETE.has(t.name) || tables.UNLINK_ON_DELETE.has(t.name)) continue
      expect(after[t.name], t.name).toBe(0)
    }
    expect((await db.execute(sql`select count(*)::int as n from app_role_permissions where role_id not in (select id from app_roles)`) as unknown as { rows: Array<{ n: number }> }).rows?.[0]?.n ?? 0).toBe(0)
    // The other company is exactly as it was, including its file.
    expect(await counts(survivor.id)).toEqual(survivorBefore)
    expect(existsSync(path.join(storage, survivor.id))).toBe(true)
    expect(existsSync(path.join(storage, doomed.id))).toBe(false)
    expect(existsSync(exportFile)).toBe(false)
    // People's accounts stay; their place in the company is gone.
    expect((await db.select({ id: schema.users.id }).from(schema.users)).length).toBe(peopleBefore.length)
    expect((await db.select().from(schema.memberships).where(eq(schema.memberships.workspaceId, doomed.id))).length).toBe(0)
    expect((await mine('get', '', doomed.users.owner)).status).toBe(403)
  })

  it('keeps only what must be kept: the company\'s husk, the platform\'s invoices, and the record of the deletion', async () => {
    const [company] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, doomed.id))
    expect(company).toMatchObject({ status: 'deleted', country: null, taxId: null })
    expect(company.name).toBe(`Deleted company ${doomed.id.slice(0, 8)}`)
    expect((await db.select().from(schema.platformInvoices).where(eq(schema.platformInvoices.workspaceId, doomed.id))).length).toBe(1)
    const [done] = await db.select().from(schema.companyDeletions).where(and(eq(schema.companyDeletions.workspaceId, doomed.id), eq(schema.companyDeletions.status, 'executed')))
    expect(done.companyName).toBe('Doomed Co')
    expect((done.summary as { total: number; removed: Record<string, number> }).total).toBeGreaterThan(10)
    expect((done.summary as { removed: Record<string, number> }).removed.clients).toBe(1)
    // The person's own record of money put into the company stays, with the link to the company cut.
    const [event] = await db.select().from(schema.personalWealthEvents).where(eq(schema.personalWealthEvents.userId, doomed.users.owner.id))
    expect(event).toMatchObject({ workspaceId: null, amount: '100.00' })
    const events = (await plat('get', '/audit-logs')).body.events as Array<{ action: string; details: { removed: Record<string, number> } }>
    const log = events.find((e) => e.action === 'platform.company_deleted')
    expect(log?.details.removed.clients).toBe(1)
    expect(JSON.stringify(log)).not.toContain('Doomed Client Ltd')
    const list = (await plat('get', '/deletions')).body.deletions.find((d: { company: string; status: string }) => d.company === 'Doomed Co' && d.status === 'executed')
    expect(list).toMatchObject({ openInvoices: 1 })
    expect(list.removed.total).toBeGreaterThan(10)
  })

  it('is told to the owners by email, and the protection on the audit log and ledger is back in force', async () => {
    const jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, 'deletion-done:%'))
    const to = jobs.map((j: { payload: { to: string } }) => j.payload.to)
    expect(to).toContain(await emailOf(doomed.users.owner))
    expect(await refusal(db.execute(sql`delete from app_audit_logs where workspace_id = ${survivor.id}`))).toMatch(/append-only/)
    expect(await refusal(db.execute(sql`update app_journal_lines set debit = debit where workspace_id = ${survivor.id}`))).toMatch(/append-only/)
    expect(await refusal(db.execute(sql`delete from app_journal_entries where workspace_id = ${survivor.id}`))).toMatch(/append-only/)
  })
})
