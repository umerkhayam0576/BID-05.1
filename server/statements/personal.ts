import { and, desc, eq, sql } from 'drizzle-orm'
import { Router } from 'express'
import type { Response } from 'express'
import { db } from '../db'
import { getAuthenticatedUserId } from '../auth/middleware'
import { personalStatements, personalStatementSettings, users } from '../db/app-schema'
import { BlockedError, enqueue, registerHandler } from '../jobs/queue'
import { emailConfigured, isDeliverableAddress, sendEmail, MAX_EMAIL_ATTACHMENT_BYTES } from '../jobs/email'
import { decryptSecret, encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { hashFigures, isPeriod, monthName, periodRange, previousPeriod } from './figures'
import { buildPersonalFigures, personalDetail } from './personalFigures'
import type { PersonalFigures } from './personalFigures'
import { personalCsv, personalPdf, personalSubject, personalText } from './personalRender'
import { MAX_EXTRA_RECIPIENTS, StatementError } from './service'

/**
 * Personal monthly statements: the same saved, emailed record as a company's, for a person's own money (Personal Wealth Hub). It goes to the
 * person's own email (plus any extra addresses they add). Nobody else can see it; a company never sees its owner's personal figures.
 */

export const personalStatementRoutes = Router()

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export type PersonalStatementRow = typeof personalStatements.$inferSelect

export interface PersonalSettings { enabled: boolean; sendDay: number; extraRecipients: string[]; passwordSet: boolean; passwordAvailable: boolean }

export async function getPersonalSettings(userId: string): Promise<PersonalSettings> {
  const [row] = await db.select().from(personalStatementSettings).where(eq(personalStatementSettings.userId, userId)).limit(1)
  return { enabled: row?.enabled ?? true, sendDay: row?.sendDay ?? 1, extraRecipients: (row?.extraRecipients as string[] | undefined) ?? [], passwordSet: Boolean(row?.pdfPasswordEnc), passwordAvailable: secretStorageAvailable() }
}

export async function savePersonalSettings(userId: string, body: Record<string, unknown>): Promise<PersonalSettings> {
  const set: Partial<typeof personalStatementSettings.$inferInsert> = {}
  if (body.enabled !== undefined) { if (typeof body.enabled !== 'boolean') throw new StatementError(400, 'Say whether monthly statements are on or off'); set.enabled = body.enabled }
  if (body.sendDay !== undefined) {
    if (!Number.isInteger(body.sendDay) || (body.sendDay as number) < 1 || (body.sendDay as number) > 28) throw new StatementError(400, 'The day of the month must be a whole number from 1 to 28')
    set.sendDay = body.sendDay as number
  }
  if (body.extraRecipients !== undefined) {
    if (!Array.isArray(body.extraRecipients)) throw new StatementError(400, 'Extra addresses must be a list')
    const list = [...new Set(body.extraRecipients.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : '')))]
    if (list.some((a) => !a || !EMAIL.test(a) || !isDeliverableAddress(a))) throw new StatementError(400, 'One of the extra addresses is not a valid email address')
    if (list.length > MAX_EXTRA_RECIPIENTS) throw new StatementError(400, `At most ${MAX_EXTRA_RECIPIENTS} extra addresses`)
    set.extraRecipients = list
  }
  if (body.pdfPassword !== undefined) {
    if (body.pdfPassword === null || body.pdfPassword === '') set.pdfPasswordEnc = null
    else {
      if (typeof body.pdfPassword !== 'string' || body.pdfPassword.length < 8 || body.pdfPassword.length > 64) throw new StatementError(400, 'The PDF password must be 8 to 64 characters')
      if (!secretStorageAvailable()) throw new StatementError(409, 'The server is not set up to store a password (INTEGRATION_ENCRYPTION_KEY is missing)')
      set.pdfPasswordEnc = encryptSecret(body.pdfPassword)
    }
  }
  const now = new Date()
  await db.insert(personalStatementSettings).values({ userId, ...set, updatedAt: now }).onConflictDoUpdate({ target: personalStatementSettings.userId, set: { ...set, updatedAt: now } })
  return getPersonalSettings(userId)
}

export async function personalRecipients(userId: string): Promise<string[]> {
  const [me] = await db.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, userId)).limit(1)
  const { extraRecipients } = await getPersonalSettings(userId)
  const own = me && me.status === 'active' ? [me.email.trim().toLowerCase()] : []
  return [...new Set([...own, ...extraRecipients])].filter((a) => a && isDeliverableAddress(a))
}

export async function makePersonalStatement(userId: string, period: string, origin: 'scheduled' | 'manual', now = new Date()) {
  if (!isPeriod(period)) throw new StatementError(400, 'The month must look like 2026-10')
  if (period >= now.toISOString().slice(0, 7)) throw new StatementError(400, 'A statement can only be made for a month that has finished')
  const find = async () => (await db.select().from(personalStatements).where(and(eq(personalStatements.userId, userId), eq(personalStatements.period, period))).limit(1))[0]
  const existing = await find()
  if (existing) return { statement: existing, created: false }
  const figures = await buildPersonalFigures(userId, period, now)
  const [row] = await db.insert(personalStatements).values({ userId, period, figures, figuresHash: hashFigures(figures), origin }).onConflictDoNothing().returning()
  return row ? { statement: row, created: true } : { statement: await find(), created: false }
}

const mark = (id: string, address: string, value: { status: string; error?: string }) =>
  db.execute(sql`update app_personal_statements set deliveries = jsonb_set(deliveries, ${`{${JSON.stringify(address)}}`}::text[], ${JSON.stringify({ ...value, at: new Date().toISOString() })}::jsonb, true) where id = ${id}`)

export async function queuePersonalDeliveries(statement: PersonalStatementRow, opts: { again?: boolean } = {}): Promise<string[]> {
  const deliveries = (statement.deliveries ?? {}) as Record<string, { status: string }>
  const queued: string[] = []
  for (const address of await personalRecipients(statement.userId)) {
    if (!opts.again && deliveries[address]?.status === 'sent') continue
    const fresh = await enqueue({ kind: 'personal_statement', dedupeKey: `personal-statement:${statement.id}:${address}${opts.again ? `:${Date.now()}` : ''}`, payload: { statementId: statement.id, to: address } })
    if (fresh || opts.again) { await mark(statement.id, address, { status: 'queued' }); queued.push(address) }
  }
  return queued
}

export async function personalFiles(statement: PersonalStatementRow, password?: string) {
  const figures = statement.figures as PersonalFigures
  const detail = await personalDetail(statement.userId, statement.period, statement.createdAt)
  return { figures, pdf: personalPdf(figures, detail, statement.id, statement.figuresHash, password), csv: Buffer.from(personalCsv(figures, detail, statement.id, statement.figuresHash), 'utf8') }
}

export function registerPersonalStatementHandler() {
  registerHandler('personal_statement', async (job) => {
    const payload = job.payload as { statementId: string; to: string }
    const [statement] = await db.select().from(personalStatements).where(eq(personalStatements.id, payload.statementId)).limit(1)
    if (!statement) return
    if (!isDeliverableAddress(payload.to)) { await mark(statement.id, payload.to, { status: 'failed', error: 'Not a valid address' }); throw Object.assign(new Error('The address is not valid'), { fatal: true }) }
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    try {
      const [row] = await db.select({ enc: personalStatementSettings.pdfPasswordEnc }).from(personalStatementSettings).where(eq(personalStatementSettings.userId, statement.userId)).limit(1)
      let pw: string | undefined
      try { pw = row?.enc ? decryptSecret(row.enc) : undefined } catch { pw = undefined }
      const { figures, pdf, csv } = await personalFiles(statement, pw)
      const attachments = [{ filename: `personal-statement-${statement.period}.pdf`, content: pdf, contentType: 'application/pdf' }]
      if (!pw) attachments.push({ filename: `personal-statement-${statement.period}.csv`, content: csv, contentType: 'text/csv' })
      if (attachments.reduce((t, a) => t + a.content.length, 0) > MAX_EMAIL_ATTACHMENT_BYTES) attachments.splice(1)
      await sendEmail({ to: payload.to, subject: personalSubject(figures), text: personalText(figures, statement.id, statement.figuresHash, { protectedPdf: Boolean(pw), link: process.env.APP_URL?.trim() }), attachments })
      await mark(statement.id, payload.to, { status: 'sent' })
    } catch (error) {
      if (error instanceof BlockedError) throw error
      await mark(statement.id, payload.to, { status: 'failed', error: error instanceof Error ? error.message.slice(0, 200) : 'Could not send' })
      throw error
    }
  })
}

/** Every minute: for each active person who uses the Personal Wealth Hub, once their chosen day has come, freeze last month and queue the email. */
export async function scanPersonalStatements(now: Date): Promise<number> {
  const period = previousPeriod(now)
  const { to } = periodRange(period)
  const due = await db.execute(sql`
    select u.id from app_users u
    left join app_personal_statement_settings s on s.user_id = u.id
    where u.status = 'active' and coalesce(s.enabled, true) and coalesce(s.send_day, 1) <= ${now.getUTCDate()}
      and u.created_at <= ${`${to}T23:59:59Z`}
      and not exists (select 1 from app_personal_statements m where m.user_id = u.id and m.period = ${period})
      and exists (select 1 from app_personal_accounts a where a.user_id = u.id and a.status = 'active')
    order by u.created_at limit 20`) as unknown as { rows?: Array<{ id: string }> } | Array<{ id: string }>
  let queued = 0
  for (const { id } of (Array.isArray(due) ? due : due.rows ?? [])) {
    try { queued += (await queuePersonalDeliveries((await makePersonalStatement(id, period, 'scheduled', now)).statement)).length }
    catch (error) { console.error('[statements] could not make a personal statement', error instanceof Error ? error.message : error) }
  }
  return queued
}

// ---- Routes: always the signed-in person's own statements, never anyone else's.
function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof StatementError) return res.status(error.status).json({ error: error.message })
  console.error('[personal-statements]', error instanceof Error ? error.message : error)
  return res.status(500).json({ error: fallback })
}
const me = (req: import('express').Request) => {
  const id = getAuthenticatedUserId(req)
  if (!id) throw new StatementError(401, 'Authentication required')
  return id
}
type Totals = { currencies: Array<{ currency: string; income: { total: string }; spending: { total: string }; saved: string; position: { netWorth: string } }> }
const summary = (row: PersonalStatementRow) => ({
  id: row.id, period: row.period, label: monthName(row.period), hash: row.figuresHash, origin: row.origin, createdAt: row.createdAt, deliveries: row.deliveries,
  totals: (row.figures as Totals).currencies.map((c) => ({ currency: c.currency, income: c.income.total, spending: c.spending.total, saved: c.saved, netWorth: c.position.netWorth })),
})

personalStatementRoutes.get('/', async (req, res) => {
  try {
    const userId = me(req)
    const rows = await db.select().from(personalStatements).where(eq(personalStatements.userId, userId)).orderBy(desc(personalStatements.period))
    res.json({ emailConfigured: emailConfigured(), settings: await getPersonalSettings(userId), recipients: await personalRecipients(userId), statements: rows.map(summary) })
  } catch (error) { fail(res, error, 'Could not load your statements') }
})

personalStatementRoutes.put('/settings', async (req, res) => {
  try { const userId = me(req); res.json({ settings: await savePersonalSettings(userId, req.body ?? {}), recipients: await personalRecipients(userId) }) } catch (error) { fail(res, error, 'Could not save the settings') }
})

personalStatementRoutes.post('/send', async (req, res) => {
  try {
    const userId = me(req)
    const { statement, created } = await makePersonalStatement(userId, typeof req.body?.period === 'string' ? req.body.period : '', 'manual')
    const to = await queuePersonalDeliveries(statement, { again: !created })
    res.status(created ? 201 : 200).json({ statement: summary(statement), queued: to.length, madeNow: created })
  } catch (error) { fail(res, error, 'Could not send the statement') }
})

const mine = async (req: import('express').Request) => {
  const userId = me(req)
  const id = req.params.id
  const [row] = UUID.test(id) ? await db.select().from(personalStatements).where(and(eq(personalStatements.id, id), eq(personalStatements.userId, userId))).limit(1) : []
  if (!row) throw new StatementError(404, 'Statement not found')
  return row
}
personalStatementRoutes.get('/:id', async (req, res) => { try { const row = await mine(req); res.json({ ...summary(row), figures: row.figures }) } catch (error) { fail(res, error, 'Could not load the statement') } })
for (const kind of ['pdf', 'csv'] as const) {
  personalStatementRoutes.get(`/:id/${kind}`, async (req, res) => {
    try {
      const row = await mine(req)
      const files = await personalFiles(row)
      res.setHeader('Content-Type', kind === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename="personal-statement-${row.period}.${kind}"`)
      res.send(kind === 'pdf' ? files.pdf : files.csv)
    } catch (error) { fail(res, error, 'Could not make the file') }
  })
}
