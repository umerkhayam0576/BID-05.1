import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import type { AuthorizationContext } from '../auth/authorization'
import { approvalRequests, expenseReceipts, financeAccounts, financeExpenses } from '../db/app-schema'
import { recordAudit } from '../audit/auditLog'
import { FileTooLargeError, InvalidFileError, mediaTypeForFileName, openStoredFile, removeStoredFile, safeFileName, storeFile } from '../projects/fileStorage'
import { ApprovalError, cancelRequest, runExecution } from '../approvals/engine'
import { buildApprovalRecord, canReadRecord } from '../approvals/record'
import { CLAIM_LINKED_TYPE, createExpenseClaim, reimburseClaim } from './service'

/** Employee expense claims: submit, follow, cancel, and (finance) record the reimbursement. Mounted at /api/expenses. */
export const expenseRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ApprovalError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ApprovalError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new ApprovalError(403, 'Permission denied: staff only')
  return { workspaceId, ctx, actor: { userId: ctx.userId, role: ctx.role.code, req } }
}
const seesAll = (ctx: AuthorizationContext) => ['finance.view', 'finance.manage', 'expenses.manage', 'governance.manage'].some((p) => ctx.permissions.includes(p))
const idParam = (v: unknown) => { const id = typeof v === 'string' ? v.trim() : ''; if (!UUID.test(id)) throw new ApprovalError(404, 'Not found'); return id }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

/** The approval request behind a claim; its existence is what makes a row an employee claim rather than a finance-entered expense. */
async function approvalFor(workspaceId: string, claimId: string) {
  const [approval] = await db.select().from(approvalRequests)
    .where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.requestType, 'expense'), eq(approvalRequests.linkedEntityType, CLAIM_LINKED_TYPE), eq(approvalRequests.linkedEntityId, claimId))).limit(1)
  return approval ?? null
}

expenseRoutes.get('/meta', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const canReimburse = ctx.permissions.includes('finance.manage')
    const accounts = canReimburse
      ? await db.select({ id: financeAccounts.id, name: financeAccounts.name, currency: financeAccounts.currency, currentBalance: financeAccounts.currentBalance }).from(financeAccounts).where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
      : []
    return res.json({ userId: ctx.userId, canSubmit: ctx.permissions.includes('approvals.request'), canSeeAll: seesAll(ctx), canReimburse, accounts })
  } catch (error) { return fail(res, error, 'Could not load expense settings') }
})

expenseRoutes.get('/claims', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const all = req.query.scope === 'all'
    if (all && !seesAll(ctx)) throw new ApprovalError(403, 'Permission denied: finance.view')
    const approvals = await db.select().from(approvalRequests)
      .where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.requestType, 'expense'), eq(approvalRequests.linkedEntityType, CLAIM_LINKED_TYPE), ...(all ? [] : [eq(approvalRequests.requesterUserId, ctx.userId)])))
      .orderBy(desc(approvalRequests.submittedAt)).limit(200)
    const ids = approvals.map((a: { linkedEntityId: string | null }) => a.linkedEntityId).filter((id: string | null): id is string => Boolean(id))
    const rows = ids.length ? await db.select().from(financeExpenses).where(and(eq(financeExpenses.workspaceId, workspaceId), inArray(financeExpenses.id, ids))) : []
    const byId = new Map(rows.map((r: { id: string }) => [r.id, r]))
    const claims = approvals.flatMap((a: { id: string; linkedEntityId: string | null }) => {
      const claim = a.linkedEntityId ? byId.get(a.linkedEntityId) : undefined
      return claim ? [{ ...(claim as object), approvalRequestId: a.id }] : []
    })
    return res.json({ claims })
  } catch (error) { return fail(res, error, 'Could not load expense claims') }
})

expenseRoutes.post('/claims', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'approvals.request')
    return res.status(201).json(await createExpenseClaim({ workspaceId, actor, body: req.body ?? {} }))
  } catch (error) { return fail(res, error, 'Could not submit the expense claim') }
})

expenseRoutes.post('/claims/:id/cancel', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    const claimId = idParam(req.params.id)
    const [claim] = await db.select().from(financeExpenses).where(and(eq(financeExpenses.id, claimId), eq(financeExpenses.workspaceId, workspaceId))).limit(1)
    const approval = claim ? await approvalFor(workspaceId, claimId) : null
    if (!claim || !approval) throw new ApprovalError(404, 'Not found')
    if (claim.status !== 'pending_approval') throw new ApprovalError(409, `A claim that is ${claim.status.replace('_', ' ')} cannot be cancelled`)
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: ctx.userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: ctx.permissions.includes('governance.manage') }, actor)
    return res.json({ cancelled: true })
  } catch (error) { return fail(res, error, 'Could not cancel the claim') }
})

// Finance records the reimbursement from a chosen account, once. An approved claim that cannot be paid yet (no funds) stays approved.
expenseRoutes.post('/claims/:id/reimburse', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'finance.manage')
    const claimId = idParam(req.params.id)
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose an account')
    if (!(await approvalFor(workspaceId, claimId))) throw new ApprovalError(404, 'Not found')
    const result = await reimburseClaim({ workspaceId, claimId, accountId, actorUserId: ctx.userId })
    if (!result.reimbursed) return res.status(409).json({ error: result.reason })
    return res.json(result)
  } catch (error) { return fail(res, error, 'Could not record the reimbursement') }
})

// Retry the carry-out step when an approval is decided but the claim still shows pending (for example after a job failure).
expenseRoutes.post('/claims/:id/sync', async (req, res) => {
  try {
    const { workspaceId, ctx, actor } = await context(req)
    assertPermission(ctx, 'governance.manage')
    const approval = await approvalFor(workspaceId, idParam(req.params.id))
    if (!approval) throw new ApprovalError(404, 'Not found')
    await runExecution(approval.id, actor)
    return res.json({ synced: true })
  } catch (error) { return fail(res, error, 'Could not refresh the claim') }
})

expenseRoutes.get('/claims/:id/record', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    const claimId = idParam(req.params.id)
    const [claim] = await db.select().from(financeExpenses).where(and(eq(financeExpenses.id, claimId), eq(financeExpenses.workspaceId, workspaceId))).limit(1)
    const request = claim ? await approvalFor(workspaceId, claimId) : null
    const approval = request ? await buildApprovalRecord(workspaceId, request.id) : null
    if (!claim || !approval || !(claim.employeeUserId === ctx.userId || seesAll(ctx) || canReadRecord(approval, ctx.userId, ctx.permissions))) throw new ApprovalError(404, 'Not found')
    return res.json({ claim: { id: claim.id, category: claim.category, description: claim.description, amount: claim.amount, currency: claim.currency, expenseDate: claim.expenseDate, status: claim.status }, approval })
  } catch (error) { return fail(res, error, 'Could not load the record') }
})

/* ------------------------------------------------------------------ receipts */

const RECEIPT_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg']
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024
const RECEIPTS_PER_CLAIM = 5
const OPEN_STATUSES = ['pending_approval', 'needs_revision']

// The first bytes of a real PDF, PNG or JPEG. The file name alone proves nothing, so the content must agree with it.
const SIGNATURES: Record<string, number[]> = { '.pdf': [0x25, 0x50, 0x44, 0x46, 0x2d], '.png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], '.jpg': [0xff, 0xd8, 0xff], '.jpeg': [0xff, 0xd8, 0xff] }
async function contentMatchesName(storageRef: string, fileName: string): Promise<boolean> {
  const signature = SIGNATURES[fileName.slice(fileName.lastIndexOf('.')).toLowerCase()]
  if (!signature) return false
  const stream = await openStoredFile(storageRef)
  const head: Buffer = await new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let length = 0
    stream.on('data', (chunk: Buffer) => { chunks.push(chunk); length += chunk.length; if (length >= signature.length) stream.destroy() })
    stream.on('close', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
  return signature.every((byte, i) => head[i] === byte)
}

async function loadClaim(req: Request) {
  const { workspaceId, ctx, actor } = await context(req)
  const claimId = idParam(req.params.id)
  const [claim] = await db.select().from(financeExpenses).where(and(eq(financeExpenses.id, claimId), eq(financeExpenses.workspaceId, workspaceId))).limit(1)
  const approval = claim ? await approvalFor(workspaceId, claimId) : null
  if (!claim || !approval) throw new ApprovalError(404, 'Not found')
  return { workspaceId, ctx, actor, claim, approval }
}
const publicReceipt = (r: typeof expenseReceipts.$inferSelect) => ({ id: r.id, fileName: r.fileName, mediaType: r.mediaType, fileSizeBytes: r.fileSizeBytes, createdAt: r.createdAt })

// Who may see a claim's receipts: the claimant, finance, and anyone who can read its approval record (the approvers).
async function canSeeReceipts(workspaceId: string, ctx: AuthorizationContext, claim: typeof financeExpenses.$inferSelect, approvalId: string) {
  if (claim.employeeUserId === ctx.userId || seesAll(ctx)) return true
  const record = await buildApprovalRecord(workspaceId, approvalId)
  return Boolean(record) && canReadRecord(record!, ctx.userId, ctx.permissions)
}

expenseRoutes.get('/claims/:id/receipts', async (req, res) => {
  try {
    const { workspaceId, ctx, claim, approval } = await loadClaim(req)
    if (!(await canSeeReceipts(workspaceId, ctx, claim, approval.id))) throw new ApprovalError(404, 'Not found')
    const rows = await db.select().from(expenseReceipts).where(and(eq(expenseReceipts.workspaceId, workspaceId), eq(expenseReceipts.expenseId, claim.id))).orderBy(expenseReceipts.createdAt)
    return res.json({ receipts: rows.map(publicReceipt) })
  } catch (error) { return fail(res, error, 'Could not load receipts') }
})

expenseRoutes.post('/claims/:id/receipts', async (req, res) => {
  let stored: Awaited<ReturnType<typeof storeFile>> | null = null
  let committed = false
  try {
    const { workspaceId, ctx, claim } = await loadClaim(req)
    if (claim.employeeUserId !== ctx.userId) throw new ApprovalError(403, 'Permission denied: only the person who made the claim can attach receipts')
    if (!OPEN_STATUSES.includes(claim.status)) throw new ApprovalError(409, `Receipts cannot be added to a claim that is ${claim.status.replace('_', ' ')}`)
    if (!req.is('application/octet-stream')) throw new ApprovalError(415, 'Upload the file as application/octet-stream')
    let fileName: string
    try { fileName = safeFileName(decodeURIComponent(String(req.header('x-file-name') ?? ''))) } catch (error) {
      if (error instanceof InvalidFileError || error instanceof URIError) throw new ApprovalError(400, error.message)
      throw error
    }
    if (!RECEIPT_EXTENSIONS.some((ext) => fileName.toLowerCase().endsWith(ext))) throw new ApprovalError(400, 'A receipt must be a PDF or a PNG or JPEG image')
    const contentLength = req.header('content-length')
    if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > RECEIPT_MAX_BYTES)) throw new ApprovalError(413, 'A receipt can be at most 10 MB')

    stored = await storeFile(workspaceId, req, RECEIPT_MAX_BYTES)
    if (!(await contentMatchesName(stored.storageRef, fileName))) throw new ApprovalError(400, 'The file content does not match its type. A receipt must be a real PDF, PNG or JPEG file.')
    const receipt = await db.transaction(async (tx: any) => {
      const [locked] = await tx.select().from(financeExpenses).where(eq(financeExpenses.id, claim.id)).for('update').limit(1)
      if (!OPEN_STATUSES.includes(locked.status)) throw new ApprovalError(409, `Receipts cannot be added to a claim that is ${locked.status.replace('_', ' ')}`)
      const existing = await tx.select({ id: expenseReceipts.id, sha256: expenseReceipts.sha256 }).from(expenseReceipts).where(eq(expenseReceipts.expenseId, claim.id))
      if (existing.length >= RECEIPTS_PER_CLAIM) throw new ApprovalError(409, `A claim can have at most ${RECEIPTS_PER_CLAIM} receipts`)
      if (existing.some((r: { sha256: string }) => r.sha256 === stored!.sha256)) throw new ApprovalError(409, 'This file is already attached to the claim')
      const [row] = await tx.insert(expenseReceipts).values({ workspaceId, expenseId: claim.id, fileName, mediaType: mediaTypeForFileName(fileName), fileSizeBytes: stored!.sizeBytes, sha256: stored!.sha256, storageRef: stored!.storageRef, uploadedByUserId: ctx.userId }).returning()
      return row
    })
    committed = true
    await recordAudit(req, { workspaceId, action: 'expense.receipt_attached', entityType: 'expense_claim', entityId: claim.id, after: { fileName, sizeBytes: stored.sizeBytes, sha256: stored.sha256 } })
    return res.status(201).json({ receipt: publicReceipt(receipt) })
  } catch (error) {
    if (stored && !committed) await removeStoredFile(stored.storageRef).catch((e: Error) => console.error('[expenses] could not remove an uncommitted receipt:', e.message))
    if (error instanceof FileTooLargeError) return res.status(413).json({ error: 'A receipt can be at most 10 MB' })
    if (error instanceof InvalidFileError) return res.status(400).json({ error: error.message })
    return fail(res, error, 'Could not attach the receipt')
  }
})

expenseRoutes.get('/claims/:id/receipts/:receiptId/download', async (req, res) => {
  try {
    const { workspaceId, ctx, claim, approval } = await loadClaim(req)
    if (!(await canSeeReceipts(workspaceId, ctx, claim, approval.id))) throw new ApprovalError(404, 'Not found')
    const [receipt] = await db.select().from(expenseReceipts).where(and(eq(expenseReceipts.id, idParam(req.params.receiptId)), eq(expenseReceipts.expenseId, claim.id), eq(expenseReceipts.workspaceId, workspaceId))).limit(1)
    if (!receipt) throw new ApprovalError(404, 'Not found')
    const file = await openStoredFile(receipt.storageRef)
    await recordAudit(req, { workspaceId, action: 'expense.receipt_downloaded', entityType: 'expense_claim', entityId: claim.id, after: { receiptId: receipt.id, fileName: receipt.fileName } })
    const encodedName = encodeURIComponent(receipt.fileName).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    res.setHeader('Content-Type', receipt.mediaType)
    res.setHeader('Content-Length', String(receipt.fileSizeBytes))
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedName}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, no-store')
    file.on('error', () => res.destroy())
    file.pipe(res)
  } catch (error) { return fail(res, error, 'Could not download the receipt') }
})

expenseRoutes.delete('/claims/:id/receipts/:receiptId', async (req, res) => {
  try {
    const { workspaceId, ctx, claim } = await loadClaim(req)
    if (claim.employeeUserId !== ctx.userId) throw new ApprovalError(403, 'Permission denied: only the person who made the claim can remove receipts')
    if (!OPEN_STATUSES.includes(claim.status)) throw new ApprovalError(409, `Receipts cannot be removed from a claim that is ${claim.status.replace('_', ' ')}`)
    const [receipt] = await db.delete(expenseReceipts).where(and(eq(expenseReceipts.id, idParam(req.params.receiptId)), eq(expenseReceipts.expenseId, claim.id), eq(expenseReceipts.workspaceId, workspaceId))).returning()
    if (!receipt) throw new ApprovalError(404, 'Not found')
    await removeStoredFile(receipt.storageRef).catch((e: Error) => console.error('[expenses] could not remove a stored receipt:', e.message))
    await recordAudit(req, { workspaceId, action: 'expense.receipt_removed', entityType: 'expense_claim', entityId: claim.id, after: { fileName: receipt.fileName, sha256: receipt.sha256 } })
    return res.json({ removed: true })
  } catch (error) { return fail(res, error, 'Could not remove the receipt') }
})
