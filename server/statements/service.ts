import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { memberships, monthlyStatements, statementSettings, users, workspaces } from '../db/app-schema'
import { recordSystemAudit } from '../audit/auditLog'
import { BlockedError, enqueue, registerHandler } from '../jobs/queue'
import { emailConfigured, isDeliverableAddress, sendEmail, MAX_EMAIL_ATTACHMENT_BYTES } from '../jobs/email'
import { decryptSecret, encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { buildFigures, detailLines, hashFigures, isPeriod, previousPeriod } from './figures'
import type { StatementFigures } from './figures'
import { emailSubject, emailText, toCsv, toPdf } from './render'

/**
 * Monthly statements. Once a month each company's previous month is frozen (figures + hash) and emailed to its owners, plus any extra
 * addresses the company added, so a copy of the books always exists outside the portal. One statement per company per month; sending
 * it again re-sends the same frozen figures. Each address is its own job, so one bad address never blocks the others.
 */

export class StatementError extends Error { constructor(public status: number, message: string) { super(message) } }

export const MAX_EXTRA_RECIPIENTS = 5
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface StatementSettings { enabled: boolean; sendDay: number; extraRecipients: string[]; passwordSet: boolean; passwordAvailable: boolean }

export async function getSettings(workspaceId: string): Promise<StatementSettings> {
  const [row] = await db.select().from(statementSettings).where(eq(statementSettings.workspaceId, workspaceId)).limit(1)
  return {
    enabled: row?.enabled ?? true, sendDay: row?.sendDay ?? 1, extraRecipients: ((row?.extraRecipients as string[] | undefined) ?? []),
    passwordSet: Boolean(row?.pdfPasswordEnc), passwordAvailable: secretStorageAvailable(),
  }
}

export async function saveSettings(workspaceId: string, userId: string, body: Record<string, unknown>): Promise<StatementSettings> {
  const before = await getSettings(workspaceId)
  const set: Partial<typeof statementSettings.$inferInsert> = {}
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
  await db.insert(statementSettings).values({ workspaceId, ...set, updatedByUserId: userId, updatedAt: now })
    .onConflictDoUpdate({ target: statementSettings.workspaceId, set: { ...set, updatedByUserId: userId, updatedAt: now } })
  const after = await getSettings(workspaceId)
  await recordSystemAudit({ workspaceId, action: 'statements.settings_changed', entityType: 'statement_settings', before: { enabled: before.enabled, sendDay: before.sendDay, extraRecipients: before.extraRecipients, passwordSet: before.passwordSet }, after: { enabled: after.enabled, sendDay: after.sendDay, extraRecipients: after.extraRecipients, passwordSet: after.passwordSet }, source: 'human', reason: `Changed by ${userId}` })
  return after
}

/** The company's owners plus the extra addresses, each once. */
export async function recipientsFor(workspaceId: string): Promise<string[]> {
  const owners = await db.select({ email: users.email }).from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner'), eq(memberships.status, 'active'), eq(users.status, 'active'))) as Array<{ email: string }>
  const { extraRecipients } = await getSettings(workspaceId)
  return [...new Set([...owners.map((o) => o.email.trim().toLowerCase()), ...extraRecipients])].filter((a) => a && isDeliverableAddress(a))
}

export type StatementRow = typeof monthlyStatements.$inferSelect

/** Makes (or finds) the statement for a month. A month that already has one keeps its frozen figures. */
export async function makeStatement(workspaceId: string, period: string, origin: 'scheduled' | 'manual', userId: string | null, now = new Date()): Promise<{ statement: StatementRow; created: boolean }> {
  if (!isPeriod(period)) throw new StatementError(400, 'The month must look like 2026-10')
  if (period >= now.toISOString().slice(0, 7)) throw new StatementError(400, 'A statement can only be made for a month that has finished')
  const [existing] = await db.select().from(monthlyStatements).where(and(eq(monthlyStatements.workspaceId, workspaceId), eq(monthlyStatements.period, period))).limit(1)
  if (existing) return { statement: existing, created: false }
  const figures = await buildFigures(workspaceId, period, now)
  const [row] = await db.insert(monthlyStatements).values({ workspaceId, period, figures, figuresHash: hashFigures(figures), origin, generatedByUserId: userId }).onConflictDoNothing().returning()
  if (!row) {
    const [again] = await db.select().from(monthlyStatements).where(and(eq(monthlyStatements.workspaceId, workspaceId), eq(monthlyStatements.period, period))).limit(1)
    return { statement: again, created: false }
  }
  await recordSystemAudit({ workspaceId, action: 'statements.made', entityType: 'monthly_statement', entityId: row.id, after: { period, hash: row.figuresHash, origin }, source: origin === 'scheduled' ? 'automation' : 'human', reason: origin === 'scheduled' ? 'Monthly statement run' : `Requested by ${userId}` })
  return { statement: row, created: true }
}

/** Queues the email to every recipient who has not been sent this statement (or all of them when `again` is set). Returns the addresses queued. */
export async function queueDeliveries(statement: StatementRow, opts: { again?: boolean } = {}): Promise<string[]> {
  const to = await recipientsFor(statement.workspaceId)
  const deliveries = (statement.deliveries ?? {}) as Record<string, { status: string }>
  const queued: string[] = []
  for (const address of to) {
    if (!opts.again && deliveries[address]?.status === 'sent') continue
    const stamp = opts.again ? `:${Date.now()}` : ''
    const fresh = await enqueue({ workspaceId: statement.workspaceId, kind: 'monthly_statement', dedupeKey: `statement:${statement.id}:${address}${stamp}`, payload: { statementId: statement.id, to: address } })
    if (fresh || opts.again) {
      await db.execute(sql`update app_monthly_statements set deliveries = jsonb_set(deliveries, ${`{${JSON.stringify(address)}}`}::text[], ${JSON.stringify({ status: 'queued', at: new Date().toISOString() })}::jsonb, true) where id = ${statement.id}`)
      queued.push(address)
    }
  }
  return queued
}

export async function listStatements(workspaceId: string) {
  return db.select().from(monthlyStatements).where(eq(monthlyStatements.workspaceId, workspaceId)).orderBy(desc(monthlyStatements.period))
}
export async function getStatement(workspaceId: string, id: string) {
  const [row] = await db.select().from(monthlyStatements).where(and(eq(monthlyStatements.workspaceId, workspaceId), eq(monthlyStatements.id, id))).limit(1)
  return row ?? null
}

/** The PDF and CSV for a statement, as they would be attached to the email. */
export async function attachmentsFor(statement: StatementRow, opts: { password?: string } = {}) {
  const figures = statement.figures as StatementFigures
  const detail = await detailLines(statement.workspaceId, statement.period, statement.createdAt)
  const pdf = toPdf(figures, detail, statement.id, statement.figuresHash, opts.password)
  const csv = Buffer.from(toCsv(figures, detail, statement.id, statement.figuresHash), 'utf8')
  return { figures, detail, pdf, csv }
}

async function markDelivery(id: string, address: string, value: { status: string; error?: string }) {
  await db.execute(sql`update app_monthly_statements set deliveries = jsonb_set(deliveries, ${`{${JSON.stringify(address)}}`}::text[], ${JSON.stringify({ ...value, at: new Date().toISOString() })}::jsonb, true) where id = ${id}`)
}

async function password(workspaceId: string): Promise<string | undefined> {
  const [row] = await db.select({ enc: statementSettings.pdfPasswordEnc }).from(statementSettings).where(eq(statementSettings.workspaceId, workspaceId)).limit(1)
  if (!row?.enc) return undefined
  try { return decryptSecret(row.enc) } catch { return undefined }
}

export function registerStatementHandler() {
  registerHandler('monthly_statement', async (job) => {
    const payload = job.payload as { statementId: string; to: string }
    if (!job.workspaceId) throw Object.assign(new Error('A statement email needs a company'), { fatal: true })
    const statement = await getStatement(job.workspaceId, payload.statementId)
    if (!statement) return
    if (!isDeliverableAddress(payload.to)) { await markDelivery(statement.id, payload.to, { status: 'failed', error: 'Not a valid address' }); throw Object.assign(new Error('The address is not valid'), { fatal: true }) }
    if (!emailConfigured()) throw new BlockedError('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
    try {
      const pw = await password(job.workspaceId)
      const { figures, pdf, csv } = await attachmentsFor(statement, { password: pw })
      const attachments = [{ filename: `statement-${statement.period}.pdf`, content: pdf, contentType: 'application/pdf' }]
      // The plain CSV would undo the password, so with a password the PDF is the only attachment (it holds every line too).
      if (!pw) attachments.push({ filename: `statement-${statement.period}.csv`, content: csv, contentType: 'text/csv' })
      if (attachments.reduce((t, a) => t + a.content.length, 0) > MAX_EMAIL_ATTACHMENT_BYTES) attachments.splice(1)
      await sendEmail({ to: payload.to, subject: emailSubject(figures), text: emailText(figures, statement.id, statement.figuresHash, { protectedPdf: Boolean(pw), link: process.env.APP_URL?.trim() }), attachments })
      await markDelivery(statement.id, payload.to, { status: 'sent' })
    } catch (error) {
      if (error instanceof BlockedError) throw error
      await markDelivery(statement.id, payload.to, { status: 'failed', error: error instanceof Error ? error.message.slice(0, 200) : 'Could not send' })
      throw error
    }
  })
}

const BATCH = 20

/**
 * Run by the scheduler every minute. For every live company that has a ledger and no statement yet for last month, once its chosen day
 * of the month has come: freeze the month and queue the emails. Cheap when there is nothing to do.
 */
export async function scanMonthlyStatements(now: Date): Promise<number> {
  const period = previousPeriod(now)
  const { to } = (await import('./figures')).periodRange(period)
  const day = now.getUTCDate()
  const due = await db.execute(sql`
    select w.id from app_workspaces w
    left join app_statement_settings s on s.workspace_id = w.id
    where w.status = 'active' and coalesce(s.enabled, true) and coalesce(s.send_day, 1) <= ${day}
      and w.created_at <= ${`${to}T23:59:59Z`}
      and not exists (select 1 from app_monthly_statements m where m.workspace_id = w.id and m.period = ${period})
      and exists (select 1 from app_ledger_accounts a where a.workspace_id = w.id)
    order by w.created_at limit ${BATCH}`) as unknown as { rows?: Array<{ id: string }> } | Array<{ id: string }>
  let queued = 0
  for (const { id } of (Array.isArray(due) ? due : due.rows ?? [])) {
    try {
      const { statement } = await makeStatement(id, period, 'scheduled', null, now)
      queued += (await queueDeliveries(statement)).length
    } catch (error) {
      console.error('[statements] could not make the statement for', id, error instanceof Error ? error.message : error)
    }
  }
  return queued
}

export { workspaces }
