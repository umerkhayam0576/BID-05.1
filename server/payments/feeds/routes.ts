import { randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm'
import { db } from '../../db'
import { assertPermission, resolveAuthorizationContext } from '../../auth/authorization'
import type { AuthorizationContext } from '../../auth/authorization'
import { recordAudit, recordSystemAudit, verifyAuditChain } from '../../audit/auditLog'
import { buildApprovalRecord } from '../../approvals/record'
import { rateLimit } from '../../middleware/rateLimit'
import { decryptSecret, encryptSecret, hashToken, newWebhookToken, secretStorageAvailable } from '../../telephony/crypto'
import { auditLogs, entityOwnerships, financeAccounts, financeInvoices, journalEntries, journalLines, ledgerAccounts, paymentConnections, paymentMovements, paymentRequests, users } from '../../db/app-schema'
import { PROVIDERS, PROVIDER_INFO, WEBHOOK_PROVIDERS, FeedError, adapterFor, genericMovement } from './adapters'
import type { Provider } from './adapters'
import { parseStatement } from './statementImport'
import { POST_ACTIONS, csvLine, ingestMovements, postMovement, suggestMatches, summaryFor } from './service'
import type { ConnectionRow, PostAction } from './service'

/**
 * Payment and bank feeds. Mounted at /api/payment-feeds (people) and /api/payment-webhooks (providers).
 *
 *  - Seeing the money history (movements, how each was paid and approved, the audit trail): finance.view, or being a partner (an active ownership record).
 *  - Handling movements (match to an invoice, record, ignore) and importing statements: finance.manage.
 *  - Connecting a provider and rotating its secrets: integrations.manage.
 */
export const paymentFeedRoutes = Router()
export const paymentWebhookRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new FeedError(404, 'Not found'); return id }

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new FeedError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new FeedError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new FeedError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}

/** Finance staff, and every active partner of the company: partners can always see and check the money history. */
async function assertCanViewMoney(workspaceId: string, ctx: AuthorizationContext) {
  if (ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage')) return
  const [partner] = await db.select({ id: entityOwnerships.id }).from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.userId, ctx.userId), eq(entityOwnerships.status, 'active'))).limit(1)
  if (!partner) throw new FeedError(403, 'Permission denied: finance.view or partner access')
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof FeedError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  if ((error as { code?: string; cause?: { code?: string } })?.code === '23505' || (error as { cause?: { code?: string } })?.cause?.code === '23505') return res.status(409).json({ error: 'That already exists' })
  return res.status(500).json({ error: fallback })
}

const publicConnection = (c: ConnectionRow) => ({
  id: c.id, provider: c.provider, label: c.label, status: c.status, defaultAccountId: c.defaultAccountId, lastEventAt: c.lastEventAt, lastError: c.lastError, createdAt: c.createdAt,
  receivesWebhooks: Boolean(c.webhookTokenHash), hasSecret: Boolean(c.webhookSecretEncrypted),
})
const webhookPath = (token: string) => `/api/payment-webhooks/${token}`

async function checkAccount(workspaceId: string, accountId: unknown): Promise<string | null> {
  if (accountId === undefined || accountId === null || accountId === '') return null
  if (typeof accountId !== 'string' || !UUID.test(accountId.trim())) throw new FeedError(400, 'Choose a valid account')
  const [account] = await db.select({ id: financeAccounts.id }).from(financeAccounts).where(and(eq(financeAccounts.id, accountId.trim()), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
  if (!account) throw new FeedError(400, 'That account is not part of this company')
  return account.id
}

async function loadConnection(workspaceId: string, id: string): Promise<ConnectionRow> {
  const [row] = await db.select().from(paymentConnections).where(and(eq(paymentConnections.id, id), eq(paymentConnections.workspaceId, workspaceId))).limit(1)
  if (!row) throw new FeedError(404, 'Not found')
  return row
}

async function manualConnection(workspaceId: string, userId: string): Promise<ConnectionRow> {
  const [existing] = await db.select().from(paymentConnections).where(and(eq(paymentConnections.workspaceId, workspaceId), eq(paymentConnections.provider, 'manual'))).limit(1)
  if (existing) return existing
  const [created] = await db.insert(paymentConnections).values({ workspaceId, provider: 'manual', label: 'Manual entries', createdByUserId: userId }).returning()
  return created
}

/* ------------------------------------------------------------------ providers and connections */

paymentFeedRoutes.get('/providers', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    return res.json({ secretStorageAvailable: secretStorageAvailable(), providers: PROVIDERS.map((id) => ({ id, ...PROVIDER_INFO[id] })) })
  } catch (error) { return fail(res, error, 'Could not load providers') }
})

paymentFeedRoutes.get('/connections', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    const rows = await db.select().from(paymentConnections).where(eq(paymentConnections.workspaceId, workspaceId)).orderBy(asc(paymentConnections.createdAt))
    return res.json({ canManage: ctx.permissions.includes('integrations.manage'), canHandle: ctx.permissions.includes('finance.manage'), connections: rows.map(publicConnection) })
  } catch (error) { return fail(res, error, 'Could not load connections') }
})

// The secret (generic format) and the webhook address are shown ONCE, here. Only the address's hash and the encrypted secret are kept.
paymentFeedRoutes.post('/connections', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'integrations.manage')
    const provider = req.body?.provider as Provider
    if (!(PROVIDERS as readonly string[]).includes(provider) || provider === 'manual') throw new FeedError(400, `provider must be one of ${PROVIDERS.filter((p) => p !== 'manual').join(', ')}`)
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 120) : ''
    if (!label) throw new FeedError(400, 'Give the connection a name')
    const defaultAccountId = await checkAccount(workspaceId, req.body?.defaultAccountId)
    let token: string | null = null
    let secret: string | null = null
    let shownSecret: string | null = null
    if (WEBHOOK_PROVIDERS.includes(provider)) {
      if (!secretStorageAvailable()) throw new FeedError(503, 'Secure storage for secrets is not set up on this server (INTEGRATION_ENCRYPTION_KEY). Statement import still works without it')
      token = newWebhookToken()
      if (provider === 'generic_webhook') { shownSecret = randomBytes(32).toString('hex'); secret = shownSecret }
      else {
        const supplied = typeof req.body?.secret === 'string' ? req.body.secret.trim() : ''
        if (supplied.length < 8 || supplied.length > 300) throw new FeedError(400, `Paste the signing secret ${PROVIDER_INFO[provider].name} gave you for this webhook`)
        secret = supplied
      }
    }
    const [row] = await db.insert(paymentConnections).values({
      workspaceId, provider, label, defaultAccountId, createdByUserId: ctx.userId,
      webhookTokenHash: token ? hashToken(token) : null, webhookSecretEncrypted: secret ? encryptSecret(secret) : null,
    }).returning()
    await recordAudit(req, { workspaceId, action: 'payment_connection.created', entityType: 'payment_connection', entityId: row.id, after: { provider, label, receivesWebhooks: Boolean(token) } })
    return res.status(201).json({ connection: publicConnection(row), webhookUrlPath: token ? webhookPath(token) : null, signingSecret: shownSecret, shownOnce: true })
  } catch (error) { return fail(res, error, 'Could not create the connection') }
})

paymentFeedRoutes.patch('/connections/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'integrations.manage')
    const before = await loadConnection(workspaceId, idParam(req.params.id))
    const changes: Record<string, unknown> = { updatedAt: new Date() }
    if (req.body?.label !== undefined) { const l = String(req.body.label).trim().slice(0, 120); if (!l) throw new FeedError(400, 'Give the connection a name'); changes.label = l }
    if (req.body?.status !== undefined) { if (req.body.status !== 'active' && req.body.status !== 'disabled') throw new FeedError(400, 'status must be active or disabled'); changes.status = req.body.status }
    if (req.body?.defaultAccountId !== undefined) changes.defaultAccountId = await checkAccount(workspaceId, req.body.defaultAccountId)
    const [row] = await db.update(paymentConnections).set(changes).where(eq(paymentConnections.id, before.id)).returning()
    await recordAudit(req, { workspaceId, action: 'payment_connection.updated', entityType: 'payment_connection', entityId: before.id, before: { label: before.label, status: before.status }, after: { label: row.label, status: row.status } })
    return res.json({ connection: publicConnection(row) })
  } catch (error) { return fail(res, error, 'Could not update the connection') }
})

// A new address (and, for our own format, a new secret). The old ones stop working at once.
paymentFeedRoutes.post('/connections/:id/rotate', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'integrations.manage')
    const before = await loadConnection(workspaceId, idParam(req.params.id))
    if (!before.webhookTokenHash) throw new FeedError(409, 'This connection does not receive webhooks')
    if (!secretStorageAvailable()) throw new FeedError(503, 'Secure storage for secrets is not set up on this server')
    const token = newWebhookToken()
    const changes: Record<string, unknown> = { webhookTokenHash: hashToken(token), updatedAt: new Date() }
    let shownSecret: string | null = null
    if (before.provider === 'generic_webhook') { shownSecret = randomBytes(32).toString('hex'); changes.webhookSecretEncrypted = encryptSecret(shownSecret) }
    else if (typeof req.body?.secret === 'string' && req.body.secret.trim().length >= 8) changes.webhookSecretEncrypted = encryptSecret(req.body.secret.trim())
    await db.update(paymentConnections).set(changes).where(eq(paymentConnections.id, before.id))
    await recordAudit(req, { workspaceId, action: 'payment_connection.rotated', entityType: 'payment_connection', entityId: before.id, after: { provider: before.provider, secretChanged: Boolean(changes.webhookSecretEncrypted) } })
    return res.json({ webhookUrlPath: webhookPath(token), signingSecret: shownSecret, shownOnce: true })
  } catch (error) { return fail(res, error, 'Could not rotate the secrets') }
})

/* ------------------------------------------------------------------ getting movements in */

paymentFeedRoutes.post('/connections/:id/import', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const connection = await loadConnection(workspaceId, idParam(req.params.id))
    if (connection.status !== 'active') throw new FeedError(409, 'This connection is disabled')
    if (typeof req.body?.csv !== 'string' || !req.body.csv.trim()) throw new FeedError(400, 'Paste or upload the statement as CSV text')
    const parsed = parseStatement(req.body.csv, { defaultCurrency: typeof req.body.defaultCurrency === 'string' ? req.body.defaultCurrency : undefined, defaultMethod: typeof req.body.defaultMethod === 'string' ? req.body.defaultMethod : undefined })
    if (parsed.errors.length > 0) {
      return res.status(422).json({ error: `The statement was not imported because ${parsed.errors.length} line${parsed.errors.length === 1 ? ' has' : 's have'} a problem. Fix them and try again`, errors: parsed.errors.slice(0, 50), rows: parsed.rows })
    }
    const batch = `imp-${randomUUID()}`
    const result = await ingestMovements(connection, parsed.movements, 'import', batch, ctx.userId)
    await recordAudit(req, { workspaceId, action: 'payment_feed.imported', entityType: 'payment_connection', entityId: connection.id, after: { batch, rows: parsed.rows, created: result.created, duplicates: result.duplicates } })
    return res.status(201).json({ batch, rows: parsed.rows, created: result.created, duplicates: result.duplicates })
  } catch (error) { return fail(res, error, 'Could not import the statement') }
})

paymentFeedRoutes.post('/movements', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const connection = await manualConnection(workspaceId, ctx.userId)
    const raw = { ...(req.body?.movement ?? req.body ?? {}) } as Record<string, unknown>
    if (!raw.id) raw.id = `manual-${randomUUID()}`
    delete raw.workspaceId
    const movement = genericMovement(raw)
    const result = await ingestMovements(connection, [movement], 'manual', null, ctx.userId)
    if (result.created === 0) throw new FeedError(409, 'A manual entry with that id already exists')
    await recordAudit(req, { workspaceId, action: 'payment_movement.entered', entityType: 'payment_movement', entityId: result.createdIds[0], after: { direction: movement.direction, amount: movement.amount, currency: movement.currency } })
    return res.status(201).json({ id: result.createdIds[0] })
  } catch (error) { return fail(res, error, 'Could not record the movement') }
})

/* ------------------------------------------------------------------ history */

function movementFilters(workspaceId: string, q: Request['query']) {
  const where = [eq(paymentMovements.workspaceId, workspaceId)]
    if (typeof q.state === 'string' && ['unmatched', 'matched', 'ignored'].includes(q.state)) where.push(eq(paymentMovements.matchState, q.state))
    if (typeof q.direction === 'string' && ['in', 'out'].includes(q.direction)) where.push(eq(paymentMovements.direction, q.direction))
    if (typeof q.provider === 'string' && (PROVIDERS as readonly string[]).includes(q.provider)) where.push(eq(paymentMovements.provider, q.provider))
    if (typeof q.connectionId === 'string' && UUID.test(q.connectionId)) where.push(eq(paymentMovements.connectionId, q.connectionId))
    if (typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) where.push(gte(paymentMovements.occurredAt, new Date(`${q.from}T00:00:00Z`)))
    if (typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) where.push(lte(paymentMovements.occurredAt, new Date(`${q.to}T23:59:59Z`)))
  return where
}

paymentFeedRoutes.get('/movements', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    const where = movementFilters(workspaceId, req.query)
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
    const offset = Math.max(Number(req.query.offset) || 0, 0)
    const rows = await db.select({ m: paymentMovements, label: paymentConnections.label }).from(paymentMovements)
      .innerJoin(paymentConnections, eq(paymentConnections.id, paymentMovements.connectionId)).where(and(...where)).orderBy(desc(paymentMovements.occurredAt), desc(paymentMovements.createdAt)).limit(limit).offset(offset) as Array<{ m: typeof paymentMovements.$inferSelect; label: string }>
    const invoiceIds = rows.map((r) => r.m.invoiceId).filter((v): v is string => Boolean(v))
    const requestIds = rows.map((r) => r.m.paymentRequestId).filter((v): v is string => Boolean(v))
    const invoices = invoiceIds.length ? await db.select({ id: financeInvoices.id, number: financeInvoices.invoiceNumber }).from(financeInvoices).where(inArray(financeInvoices.id, invoiceIds)) : []
    const requests = requestIds.length ? await db.select({ id: paymentRequests.id, payee: paymentRequests.payeeName, status: paymentRequests.status }).from(paymentRequests).where(inArray(paymentRequests.id, requestIds)) : []
    const suggestions = await suggestMatches(workspaceId, rows.map((r) => r.m))
    return res.json({
      canHandle: ctx.permissions.includes('finance.manage'), limit, offset,
      movements: rows.map(({ m, label }) => ({
        id: m.id, provider: m.provider, connectionLabel: label, externalId: m.externalId, direction: m.direction, kind: m.kind, amount: m.amount, feeAmount: m.feeAmount, currency: m.currency, status: m.status,
        method: m.method, counterpartyName: m.counterpartyName, reference: m.reference, description: m.description, occurredAt: m.occurredAt, source: m.source, matchState: m.matchState, handledAt: m.handledAt,
        invoiceNumber: invoices.find((i: { id: string }) => i.id === m.invoiceId)?.number ?? null,
        paymentRequest: requests.find((r: { id: string }) => r.id === m.paymentRequestId) ?? null,
        suggestion: suggestions.get(m.id) ?? null,
        approval: m.direction === 'in' ? null : m.paymentRequestId ? 'approved_request' : m.matchState === 'ignored' ? 'ignored' : m.matchState === 'matched' ? 'none_on_record' : 'pending_review',
      })),
    })
  } catch (error) { return fail(res, error, 'Could not load the payment history') }
})

// The money history as a spreadsheet for the accountant. Same visibility rule as the screen; every export is itself audited.
paymentFeedRoutes.get('/export.csv', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    const rows = await db.select({ m: paymentMovements, label: paymentConnections.label }).from(paymentMovements).innerJoin(paymentConnections, eq(paymentConnections.id, paymentMovements.connectionId))
      .where(and(...movementFilters(workspaceId, req.query))).orderBy(asc(paymentMovements.occurredAt), asc(paymentMovements.createdAt)).limit(20001) as Array<{ m: typeof paymentMovements.$inferSelect; label: string }>
    if (rows.length > 20000) throw new FeedError(413, 'More than 20,000 movements match. Narrow the dates and try again')
    const invoiceIds = rows.map((r) => r.m.invoiceId).filter((v): v is string => Boolean(v))
    const requestIds = rows.map((r) => r.m.paymentRequestId).filter((v): v is string => Boolean(v))
    const handlerIds = Array.from(new Set(rows.map((r) => r.m.handledByUserId).filter((v): v is string => Boolean(v))))
    const invoices = invoiceIds.length ? await db.select({ id: financeInvoices.id, number: financeInvoices.invoiceNumber }).from(financeInvoices).where(inArray(financeInvoices.id, invoiceIds)) : []
    const requests = requestIds.length ? await db.select({ id: paymentRequests.id, payee: paymentRequests.payeeName }).from(paymentRequests).where(inArray(paymentRequests.id, requestIds)) : []
    const people = handlerIds.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, handlerIds)) : []
    const header = ['Date (UTC)', 'Direction', 'Amount', 'Currency', 'Provider fee', 'Status', 'Provider', 'Connection', 'Method', 'Counterparty', 'Reference', 'Description', 'Provider reference', 'How it arrived', 'In the books', 'Invoice', 'Payment request payee', 'Approval', 'Handled by', 'Handled at (UTC)', 'Handling note', 'Evidence fingerprint']
    const lines = [csvLine(header)]
    for (const { m, label } of rows) {
      const approval = m.direction === 'in' ? '' : m.paymentRequestId ? 'approved payment request' : m.matchState === 'ignored' ? 'ignored' : m.matchState === 'matched' ? 'no approval on record' : 'waiting for finance'
      lines.push(csvLine([
        m.occurredAt.toISOString(), m.direction === 'in' ? 'in' : 'out', m.amount, m.currency, m.feeAmount, m.status, PROVIDER_INFO[m.provider as Provider]?.name ?? m.provider, label, m.method, m.counterpartyName, m.reference, m.description, m.externalId,
        m.source, m.matchState === 'matched' ? 'recorded' : m.matchState === 'ignored' ? 'ignored' : 'waiting', invoices.find((i: { id: string }) => i.id === m.invoiceId)?.number, requests.find((r: { id: string }) => r.id === m.paymentRequestId)?.payee,
        approval, people.find((p: { id: string }) => String(p.id) === m.handledByUserId)?.name, m.handledAt?.toISOString(), m.handlingNote, m.rawHash,
      ]))
    }
    await recordAudit(req, { workspaceId, action: 'payment_feed.exported', entityType: 'payment_connection', entityId: undefined, after: { rows: rows.length, filters: { state: req.query.state ?? null, direction: req.query.direction ?? null, from: req.query.from ?? null, to: req.query.to ?? null } } })
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="payment-history-${new Date().toISOString().slice(0, 10)}.csv"`)
    res.setHeader('Cache-Control', 'private, no-store')
    return res.send(`\uFEFF${lines.join('\r\n')}\r\n`)
  } catch (error) { return fail(res, error, 'Could not export the payment history') }
})

paymentFeedRoutes.get('/summary', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    return res.json({ byCurrency: await summaryFor(workspaceId) })
  } catch (error) { return fail(res, error, 'Could not load the summary') }
})

// One movement in full: where it came from, how it was paid, who handled it and how it was approved, the ledger entry, and every audit event about it.
paymentFeedRoutes.get('/movements/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    const id = idParam(req.params.id)
    const [row] = await db.select({ m: paymentMovements, label: paymentConnections.label }).from(paymentMovements).innerJoin(paymentConnections, eq(paymentConnections.id, paymentMovements.connectionId))
      .where(and(eq(paymentMovements.id, id), eq(paymentMovements.workspaceId, workspaceId))).limit(1) as Array<{ m: typeof paymentMovements.$inferSelect; label: string }>
    if (!row) throw new FeedError(404, 'Not found')
    const m = row.m
    const names = new Map<string, string>()
    const nameOf = async (userId: string | null) => {
      if (!userId) return null
      if (!names.has(userId)) { const [u] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1).catch(() => []); names.set(userId, u?.name ?? 'Unknown') }
      return names.get(userId)!
    }
    const [invoice] = m.invoiceId ? await db.select({ number: financeInvoices.invoiceNumber, status: financeInvoices.status, total: financeInvoices.totalAmount }).from(financeInvoices).where(eq(financeInvoices.id, m.invoiceId)).limit(1) : []
    const [request] = m.paymentRequestId ? await db.select().from(paymentRequests).where(eq(paymentRequests.id, m.paymentRequestId)).limit(1) : []
    const approval = request?.approvalRequestId ? await buildApprovalRecord(workspaceId, request.approvalRequestId) : null
    const entry = m.journalEntryId ? await db.select({ id: journalEntries.id, memo: journalEntries.memo, entryDate: journalEntries.entryDate }).from(journalEntries).where(eq(journalEntries.id, m.journalEntryId)).limit(1) : []
    const lines = m.journalEntryId ? await db.select({ account: ledgerAccounts.name, debit: journalLines.debit, credit: journalLines.credit }).from(journalLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId)).where(eq(journalLines.entryId, m.journalEntryId)) : []
    const events = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.entityType, 'payment_movement'), eq(auditLogs.entityId, m.id))).orderBy(asc(auditLogs.createdAt))
    const details = (m.details ?? {}) as Record<string, unknown>
    const howApproved = m.direction === 'in'
      ? (invoice ? { kind: 'invoice', invoiceNumber: invoice.number, invoiceStatus: invoice.status, note: 'Money received and matched to this invoice by finance.' } : m.matchState === 'ignored' ? { kind: 'ignored', note: m.handlingNote } : m.matchState === 'matched' ? { kind: 'income', note: 'Recorded as other income by finance.' } : { kind: 'awaiting_review', note: 'Not yet matched or recorded by finance.' })
      : (request ? { kind: 'payment_request', payee: request.payeeName, purpose: request.purpose, requestStatus: request.status, approval }
        : m.matchState === 'ignored' ? { kind: 'ignored', note: m.handlingNote }
          : m.matchState === 'matched' ? { kind: 'no_approval_on_record', note: m.handlingNote ?? 'Recorded as an expense with no approved payment request behind it.' }
            : { kind: 'awaiting_review', note: 'Money left the account and has not yet been matched to an approved payment request.' })
    return res.json({
      movement: {
        id: m.id, direction: m.direction, kind: m.kind, amount: m.amount, feeAmount: m.feeAmount, currency: m.currency, status: m.status, counterpartyName: m.counterpartyName, reference: m.reference, description: m.description,
        occurredAt: m.occurredAt, matchState: m.matchState,
      },
      howPaid: { provider: PROVIDER_INFO[m.provider as Provider]?.name ?? m.provider, connection: row.label, method: m.method, source: m.source, providerReference: m.externalId, receivedHereAt: m.createdAt, feeReported: details.feeReported === true, evidenceHash: m.rawHash },
      howApproved,
      handledBy: m.handledByUserId ? { name: await nameOf(m.handledByUserId), at: m.handledAt, note: m.handlingNote } : null,
      ledger: entry[0] ? { entryId: entry[0].id, memo: entry[0].memo, date: entry[0].entryDate, lines } : null,
      auditTrail: await Promise.all(events.map(async (e: typeof auditLogs.$inferSelect) => ({ sequence: e.sequence, at: e.createdAt, action: e.action, by: e.source === 'human' ? await nameOf(e.actorUserId ?? null) : 'the system', role: e.actorRole, reason: e.reason }))),
    })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

// Partners can check the company's tamper-evident audit chain themselves.
paymentFeedRoutes.get('/audit/verify', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    await assertCanViewMoney(workspaceId, ctx)
    return res.json(await verifyAuditChain(workspaceId))
  } catch (error) { return fail(res, error, 'Could not verify the audit trail') }
})

/* ------------------------------------------------------------------ handling */

paymentFeedRoutes.post('/movements/:id/post', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const action = req.body?.action as PostAction
    if (!POST_ACTIONS.includes(action)) throw new FeedError(400, `action must be one of ${POST_ACTIONS.join(', ')}`)
    const movementId = idParam(req.params.id)
    const result = await postMovement({
      workspaceId, movementId, userId: ctx.userId, action, accountId: typeof req.body?.accountId === 'string' ? req.body.accountId : null,
      invoiceNumber: typeof req.body?.invoiceNumber === 'string' ? req.body.invoiceNumber : null, paymentRequestId: typeof req.body?.paymentRequestId === 'string' ? req.body.paymentRequestId : null,
      note: typeof req.body?.note === 'string' ? req.body.note : null,
    })
    await recordAudit(req, {
      workspaceId, action: action === 'ignore' ? 'payment_movement.ignored' : 'payment_movement.matched', entityType: 'payment_movement', entityId: movementId,
      after: { handling: action, invoiceNumber: input_invoice(req), paymentRequestId: result.movement.paymentRequestId, accountId: result.movement.accountId, journalEntryId: result.journalEntryId }, reason: result.movement.handlingNote ?? undefined,
    })
    return res.json({ matchState: result.movement.matchState, journalEntryId: result.journalEntryId })
  } catch (error) { return fail(res, error, 'Could not handle the movement') }
})
const input_invoice = (req: Request) => (typeof req.body?.invoiceNumber === 'string' ? req.body.invoiceNumber.trim().slice(0, 100) : null)

/* ------------------------------------------------------------------ the public receiver for providers */

// Public on purpose: a provider cannot sign in. Authenticity comes from the unguessable address AND the provider's signature over the body.
// Anything that fails either check gets the same plain answer and writes nothing but a short error note on the connection.
paymentWebhookRoutes.post('/:token', rateLimit({ name: 'payment-webhook', windowMs: 60_000, max: 300 }), async (req, res) => {
  try {
    const token = String(req.params.token ?? '')
    if (token.length < 20 || token.length > 200) return res.status(404).json({ error: 'Not found' })
    const [connection] = await db.select().from(paymentConnections).where(eq(paymentConnections.webhookTokenHash, hashToken(token))).limit(1)
    if (!connection || connection.status !== 'active' || !connection.webhookSecretEncrypted) return res.status(404).json({ error: 'Not found' })
    const adapter = adapterFor(connection.provider)
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody
    if (!adapter || !rawBody || rawBody.length === 0) return res.status(400).json({ error: 'Invalid request' })
    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v
    try {
      adapter.verify({ rawBody, headers, secret: decryptSecret(connection.webhookSecretEncrypted) })
    } catch (error) {
      await db.update(paymentConnections).set({ lastError: `${new Date().toISOString()}: a delivery failed its signature check`, updatedAt: new Date() }).where(eq(paymentConnections.id, connection.id))
      return res.status(error instanceof FeedError ? error.status : 400).json({ error: 'Invalid signature' })
    }
    let parsed
    try { parsed = adapter.parse(rawBody) } catch (error) {
      const message = error instanceof FeedError ? error.message : 'The payload could not be read'
      await db.update(paymentConnections).set({ lastError: `${new Date().toISOString()}: ${message}`.slice(0, 500), updatedAt: new Date() }).where(eq(paymentConnections.id, connection.id))
      return res.status(error instanceof FeedError ? error.status : 400).json({ error: message })
    }
    if (parsed.movements.length === 0) return res.json({ received: true, recorded: 0, note: parsed.ignored ?? 'Nothing to record' })
    const result = await ingestMovements(connection, parsed.movements, 'webhook')
    for (const movementId of result.createdIds) {
      await recordSystemAudit({ workspaceId: connection.workspaceId, action: 'payment_movement.received', entityType: 'payment_movement', entityId: movementId, after: { provider: connection.provider, connection: connection.label }, reason: 'Received from the provider with a valid signature' })
    }
    // A payment that names an invoice with a payment link is applied to it straight away; the rest waits for finance.
    const { autoApplyMovements } = await import('../links')
    const applied = await autoApplyMovements(connection.workspaceId, connection, [...result.createdIds, ...result.updatedIds])
    return res.json({ received: true, recorded: result.created, duplicates: result.duplicates, updated: result.updated, applied })
  } catch (error) {
    console.error('[payment-webhook] failed', error instanceof Error ? error.message : error)
    return res.status(500).json({ error: 'Could not process the delivery' })
  }
})
