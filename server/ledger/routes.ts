import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { journalEntries, journalLines, ledgerAccounts } from '../db/app-schema'
import { ApprovalError } from '../approvals/engine'
import { listEntries, reconcile, reportByCurrency, reverseEntry, trialBalance } from './service'

/** Read access to the double-entry ledger, and reversal of entries. Mounted at /api/ledger. */
export const ledgerRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request, permission: 'finance.view' | 'finance.manage') {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ApprovalError(403, 'Permission denied: staff only')
  if (permission === 'finance.view' && !(ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage'))) throw new ApprovalError(403, 'Permission denied: finance.view')
  if (permission === 'finance.manage') assertPermission(ctx, 'finance.manage')
  return { workspaceId, ctx }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const currencyParam = (v: unknown) => { const c = typeof v === 'string' ? v.trim().toUpperCase() : ''; return /^[A-Z]{3}$/.test(c) ? c : undefined }

ledgerRoutes.get('/accounts', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    return res.json({ accounts: await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.workspaceId, workspaceId)).orderBy(asc(ledgerAccounts.currency), asc(ledgerAccounts.code)) })
  } catch (error) { return fail(res, error, 'Could not load accounts') }
})

// Debits and credits per account. Each currency is reported separately; a currency is "balanced" when its debits equal its credits.
ledgerRoutes.get('/trial-balance', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    return res.json(await trialBalance(workspaceId, currencyParam(req.query.currency)))
  } catch (error) { return fail(res, error, 'Could not load the trial balance') }
})

ledgerRoutes.get('/report', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    return res.json({ byCurrency: await reportByCurrency(workspaceId), note: 'Each currency is reported on its own. Currencies are never added together or converted.' })
  } catch (error) { return fail(res, error, 'Could not load the report') }
})

ledgerRoutes.get('/reconciliation', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    return res.json({ accounts: await reconcile(workspaceId), note: 'A difference means money moved through a flow that is not journaled yet (for example manual transactions or invoice receipts).' })
  } catch (error) { return fail(res, error, 'Could not reconcile') }
})

ledgerRoutes.get('/entries', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
    const offset = Math.max(Number(req.query.offset) || 0, 0)
    const entries = await listEntries(workspaceId, { sourceType: typeof req.query.sourceType === 'string' ? req.query.sourceType : undefined, limit, offset })
    return res.json({ entries })
  } catch (error) { return fail(res, error, 'Could not load entries') }
})

ledgerRoutes.get('/entries/:id', async (req, res) => {
  try {
    const { workspaceId } = await context(req, 'finance.view')
    const id = UUID.test(req.params.id) ? req.params.id : ''
    const [entry] = id ? await db.select().from(journalEntries).where(and(eq(journalEntries.id, id), eq(journalEntries.workspaceId, workspaceId))).limit(1) : []
    if (!entry) throw new ApprovalError(404, 'Entry not found')
    const lines = await db.select().from(journalLines).where(eq(journalLines.entryId, entry.id))
    const accounts = lines.length ? await db.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, lines.map((l: { accountId: string }) => l.accountId))) : []
    return res.json({ entry, lines: lines.map((l: { accountId: string }) => ({ ...l, account: accounts.find((a: { id: string }) => a.id === l.accountId)?.name ?? null })) })
  } catch (error) { return fail(res, error, 'Could not load the entry') }
})

// Entries are never edited or deleted. A mistake is corrected by a reversing entry, which stays on the record.
ledgerRoutes.post('/entries/:id/reverse', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req, 'finance.manage')
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : ''
    if (!reason) throw new ApprovalError(400, 'Say why the entry is being reversed')
    if (!UUID.test(req.params.id)) throw new ApprovalError(404, 'Entry not found')
    const result = await reverseEntry(workspaceId, req.params.id, reason, ctx.userId)
    await recordAudit(req, { workspaceId, action: 'ledger.entry_reversed', entityType: 'journal_entry', entityId: req.params.id, actorRole: ctx.role.code, after: { reversalEntryId: result.entry.id }, reason })
    return res.status(201).json({ entry: result.entry })
  } catch (error) { return fail(res, error, 'Could not reverse the entry') }
})
