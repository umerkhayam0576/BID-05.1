import { randomBytes, createHash } from 'node:crypto'
import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let ledger: typeof import('../ledger/service')
let statements: typeof import('./service')
let figuresLib: typeof import('./figures')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path = '', t: TestTenant = co) => request(app).get(`/api/statements${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const put = (who: string, body: object, t: TestTenant = co) => request(app).put('/api/statements/settings').set(as(who, t)).send({ workspaceId: t.id, ...body })
const send = (who: string, period: string, t: TestTenant = co) => request(app).post('/api/statements/send').set(as(who, t)).send({ workspaceId: t.id, period })
const drain = () => queue.drain(new Date(Date.now() + 2000))

interface Captured { to: string[]; raw: string }
const inbox: Captured[] = []
let smtp: SMTPServer
const saved: Record<string, string | undefined> = {}
const decoded = (mail: Captured) => mail.raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))

const now = new Date()
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
const twoMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 7)
const thisMonth = now.toISOString().slice(0, 7)

async function bankAccount(t: TestTenant, name: string, currency = 'USD') {
  const created = await request(app).post('/api/finance/company/accounts').set(as('owner', t)).send({ workspaceId: t.id, name, openingBalance: 0, currency })
  expect(created.status).toBe(201)
  const [finance] = await db.select().from(schema.financeAccounts).where(eq(schema.financeAccounts.id, created.body.id))
  return db.transaction((tx: any) => ledger.ensureBankAccount(tx, t.id, finance, t.users.owner.id)) as Promise<string>
}
async function entry(t: TestTenant, date: string, sourceType: string, lines: (b: { bank: string; sys: (k: any, c?: string) => Promise<string> }) => Promise<Array<{ accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }>>, bank: string, key: string) {
  await db.transaction(async (tx: any) => {
    const sys = (k: any, c = 'USD') => ledger.ensureSystemAccount(tx, t.id, k, c)
    await ledger.postJournal(tx, { workspaceId: t.id, entryDate: date, memo: `${sourceType} ${key}`, currency: 'USD', sourceType, idempotencyKey: `${key}-${t.id}`, createdByUserId: t.users.owner.id, lines: await lines({ bank, sys }) })
  })
}

let bank = ''
beforeAll(async () => {
  assertTestDatabase()
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY']) saved[key] = process.env[key]
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  delete process.env.SMTP_HOST; delete process.env.SMTP_FROM
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  ledger = await import('../ledger/service')
  statements = await import('./service')
  figuresLib = await import('./figures')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('StatementCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('StatementOther', { boss: 'OWNER' })

  bank = await bankAccount(co, 'Operating')
  // Before the month: 500 in the bank. In the month: 1000 received, 300 on rent, 200 on payroll. After the month: a sale that must not count.
  await entry(co, `${twoMonthsAgo}-15`, 'opening_balance', async ({ bank: b, sys }) => [{ accountId: b, debit: '500.00' }, { accountId: await sys('opening_balance'), credit: '500.00' }], bank, 'open')
  await entry(co, `${lastMonth}-10`, 'invoice_payment', async ({ bank: b, sys }) => [{ accountId: b, debit: '1000.00' }, { accountId: await sys('revenue'), credit: '1000.00' }], bank, 'sale')
  await entry(co, `${lastMonth}-12`, 'expense_claim', async ({ bank: b, sys }) => [{ accountId: await sys('operating_expenses'), debit: '300.00', dimension: { category: 'rent' } }, { accountId: b, credit: '300.00' }], bank, 'rent')
  await entry(co, `${lastMonth}-20`, 'payroll_run', async ({ bank: b, sys }) => [{ accountId: await sys('payroll_expense'), debit: '200.00' }, { accountId: b, credit: '200.00' }], bank, 'pay')
  await entry(co, `${thisMonth}-01`, 'invoice_payment', async ({ bank: b, sys }) => [{ accountId: b, debit: '777.00' }, { accountId: await sys('revenue'), credit: '777.00' }], bank, 'later')

  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
    },
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))
  const port = (smtp.server.address() as { port: number }).port
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_FROM: 'noreply@bidexact.test', SMTP_ALLOW_INSECURE: 'true', APP_URL: 'https://portal.example.test' })
})

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
})

describe('who may see and send statements', () => {
  it('is finance staff only; making one is for people who manage finance', async () => {
    expect((await get('ann')).status).toBe(403)
    expect((await get('client1')).status).toBe(403)
    expect((await get('fin')).status).toBe(200)
    expect((await send('ann', lastMonth)).status).toBe(403)
    expect((await put('ann', { enabled: false })).status).toBe(403)
  })

  it('only makes statements for months that have finished and look like a month', async () => {
    expect((await send('fin', thisMonth)).status).toBe(400)
    expect((await send('fin', '2026-13')).status).toBe(400)
    expect((await send('fin', '')).status).toBe(400)
  })
})

describe('the figures of a month', () => {
  let id = ''
  it('come from the ledger for that month only', async () => {
    const made = await send('fin', lastMonth)
    expect(made.status).toBe(201)
    id = made.body.statement.id
    const one = (await get('fin', `/${id}`)).body
    const usd = one.figures.currencies.find((c: { currency: string }) => c.currency === 'USD')
    expect(usd.cash).toEqual({ opening: '500.00', closing: '1000.00', change: '500.00' })
    expect(usd.revenue.total).toBe('1000.00')
    expect(usd.expenses.total).toBe('500.00')
    expect(usd.netResult).toBe('500.00')
    expect(usd.moneyIn.lines).toEqual([{ label: 'Invoice payments from clients', amount: '1000.00' }])
    expect(usd.moneyOut.total).toBe('500.00')
    expect(usd.moneyOut.lines.map((l: { label: string }) => l.label).sort()).toEqual(['Expense claims paid', 'Payroll'])
  })

  it('carry a fingerprint that can be recomputed, and stay frozen when the books change later', async () => {
    const one = (await get('fin', `/${id}`)).body
    expect(one.hash).toBe(createHash('sha256').update(figuresLib.canonical(one.figures)).digest('hex'))
    await entry(co, `${lastMonth}-25`, 'invoice_payment', async ({ bank: b, sys }) => [{ accountId: b, debit: '50.00' }, { accountId: await sys('revenue'), credit: '50.00' }], bank, 'backdated')
    const again = await send('fin', lastMonth)
    expect(again.status).toBe(200)
    expect(again.body.madeNow).toBe(false)
    expect((await get('fin', `/${id}`)).body.hash).toBe(one.hash)
  })

  it('is private to the company', async () => {
    expect((await get('boss', `/${id}`, other)).status).toBe(404)
    expect((await get('boss', '', other)).body.statements).toEqual([])
  })

  it('can be downloaded as a PDF and a CSV that carry the same fingerprint', async () => {
    const pdf = await get('fin', `/${id}/pdf`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))) })
    expect(pdf.status).toBe(200)
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')
    const csv = await get('fin', `/${id}/csv`)
    expect(csv.status).toBe(200)
    expect(csv.text).toContain((await get('fin', `/${id}`)).body.hash)
    expect(csv.text).toContain('Invoice payments from clients')
    expect(csv.text).toContain('Every ledger line of the month')
    // The line added after the statement was made is not part of it.
    expect(csv.text).not.toContain('backdated')
  })
})

describe('the email', () => {
  it('goes to the owner with the totals in the text and a PDF and CSV attached', async () => {
    inbox.length = 0
    const [row] = await db.select().from(schema.monthlyStatements).where(eq(schema.monthlyStatements.workspaceId, co.id))
    expect(Object.keys(row.deliveries)).toHaveLength(1)
    await drain()
    // The month was sent when first made, and once more when the earlier test asked for it again.
    expect(inbox).toHaveLength(2)
    const [ownerRow] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.owner.id))
    for (const mail of inbox) expect(mail.to).toEqual([ownerRow.email.toLowerCase()])
    const text = decoded(inbox[0])
    expect(text).toContain('Monthly statement for StatementCo')
    expect(text).toContain('Revenue earned:   1,000.00 USD')
    expect(text).toContain('Expenses:         500.00 USD')
    expect(text).toContain('Net result:       500.00 USD')
    expect(text).toContain('statement-' + lastMonth + '.pdf')
    expect(text).toContain('statement-' + lastMonth + '.csv')
    const [after] = await db.select().from(schema.monthlyStatements).where(eq(schema.monthlyStatements.workspaceId, co.id))
    expect(Object.values(after.deliveries as Record<string, { status: string }>).map((d) => d.status)).toEqual(['sent'])
  })

  it('is sent again, to everyone, when asked', async () => {
    inbox.length = 0
    const again = await send('fin', lastMonth)
    expect(again.body.queued).toBe(1)
    await drain()
    expect(inbox).toHaveLength(1)
  })

  it('also goes to extra addresses, and with a password only the protected PDF is attached', async () => {
    expect((await put('fin', { extraRecipients: ['not an address'] })).status).toBe(400)
    expect((await put('fin', { extraRecipients: ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test', 'e@x.test', 'f@x.test'] })).status).toBe(400)
    expect((await put('fin', { pdfPassword: 'short' })).status).toBe(400)
    const saved = await put('fin', { extraRecipients: ['Accountant@Firm.test'], pdfPassword: 'a-long-password' })
    expect(saved.status).toBe(200)
    expect(saved.body.settings).toMatchObject({ passwordSet: true, extraRecipients: ['accountant@firm.test'] })
    expect(JSON.stringify(saved.body)).not.toContain('a-long-password')
    inbox.length = 0
    await send('fin', lastMonth)
    await drain()
    expect(inbox.map((m) => m.to[0]).sort()).toHaveLength(2)
    expect(inbox.map((m) => m.to[0])).toContain('accountant@firm.test')
    for (const mail of inbox) {
      const text = decoded(mail)
      expect(text).toContain('.pdf')
      expect(text).not.toContain('.csv')
    }
    expect((await put('fin', { pdfPassword: null, extraRecipients: [] })).body.settings).toMatchObject({ passwordSet: false, extraRecipients: [] })
  })

  it('waits, without being lost, when email is not set up', async () => {
    const host = process.env.SMTP_HOST
    delete process.env.SMTP_HOST
    inbox.length = 0
    await send('fin', lastMonth)
    await drain()
    expect(inbox).toHaveLength(0)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, co.id)).orderBy(schema.jobs.createdAt).limit(500).then((rows: any[]) => rows.filter((j) => j.kind === 'monthly_statement').slice(-1))
    expect(job.status).toBe('blocked')
    process.env.SMTP_HOST = host
    await queue.requeue(co.id)
    await drain()
    expect(inbox).toHaveLength(1)
  })
})

describe('the monthly run', () => {
  // The run looks at the month before the date it is given, so a company made today is covered by a run in early next month.
  const nextMonth = (day: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day, 8))

  it('makes one statement per company, once, on or after the chosen day, and only for companies with books and that are switched on', async () => {
    const live = await createTenant('RunLive', { owner: 'OWNER' })
    const late = await createTenant('RunLate', { owner: 'OWNER' })
    const off = await createTenant('RunOff', { owner: 'OWNER' })
    const empty = await createTenant('RunEmpty', { owner: 'OWNER' })
    for (const t of [live, late, off]) {
      const b = await bankAccount(t, 'Main')
      await entry(t, `${thisMonth}-02`, 'invoice_payment', async ({ bank: x, sys }) => [{ accountId: x, debit: '10.00' }, { accountId: await sys('revenue'), credit: '10.00' }], b, 'run')
    }
    await db.insert(schema.statementSettings).values({ workspaceId: late.id, sendDay: 20 })
    await db.insert(schema.statementSettings).values({ workspaceId: off.id, enabled: false })

    const first = await statements.scanMonthlyStatements(nextMonth(5))
    expect(first).toBeGreaterThanOrEqual(1)
    const periodOf = async (t: TestTenant) => (await db.select().from(schema.monthlyStatements).where(eq(schema.monthlyStatements.workspaceId, t.id))).map((s: { period: string }) => s.period)
    expect(await periodOf(live)).toEqual([thisMonth])
    expect(await periodOf(late)).toEqual([])
    expect(await periodOf(off)).toEqual([])
    expect(await periodOf(empty)).toEqual([])

    // Running again the same day changes nothing; on its chosen day the late company gets its statement.
    const jobsBefore = (await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, live.id))).length
    await statements.scanMonthlyStatements(nextMonth(5))
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, live.id))).length).toBe(jobsBefore)
    await statements.scanMonthlyStatements(nextMonth(20))
    expect(await periodOf(late)).toEqual([thisMonth])
    expect(await periodOf(off)).toEqual([])
  })

  it('does not email a company that is still waiting for approval', async () => {
    const waiting = await createTenant('RunWaiting', { owner: 'OWNER' })
    await db.update(schema.workspaces).set({ status: 'pending' }).where(eq(schema.workspaces.id, waiting.id))
    const b = await bankAccount(waiting, 'Main')
    await entry(waiting, `${thisMonth}-02`, 'invoice_payment', async ({ bank: x, sys }) => [{ accountId: x, debit: '10.00' }, { accountId: await sys('revenue'), credit: '10.00' }], b, 'wait')
    await statements.scanMonthlyStatements(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 5, 8)))
    expect(await db.select().from(schema.monthlyStatements).where(eq(schema.monthlyStatements.workspaceId, waiting.id))).toEqual([])
  })
})
