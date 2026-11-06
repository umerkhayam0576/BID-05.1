import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { pipeline } from 'node:stream/promises'
import { db } from '../db'
import { recordAudit } from '../audit/auditLog'
import { getAuthenticatedUserId, requireWorkspaceRole } from '../auth/middleware'
import {
  agreementApprovals, agreementParties, agreementSignatures, agreements, legalDocumentAuditLogs, legalDocumentVersions, legalDocuments, memberships, users, workspaces,
} from '../db/app-schema'
import { FileTooLargeError, InvalidFileError, maxFileBytes, mediaTypeForFileName, openStoredFile, removeStoredFile, safeFileName, storeFile } from '../projects/fileStorage'
import { companyAllowedExtensions } from '../projects/fileTypes'

/**
 * The legal side of a company: documents kept as versions (an older version is never overwritten) and agreements that move from a draft through
 * approval and signature to being in force. Everything is confidential to owners, administrators and managers, and every step is written to
 * the legal history and to the company's tamper-evident audit trail. Mounted at /api/ownership-legal next to the ownership routes.
 *
 * Signing here is the company recording that a signature happened (who, when, which provider, which reference). It is not an e-signature service.
 */
export const legalRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OWNERS = ['owner', 'admin'] as const
const READERS = ['owner', 'admin', 'manager'] as const
const DOC_STATUSES = ['draft', 'active', 'superseded', 'expired', 'archived']
const SIGN_PROVIDERS = ['manual', 'docusign', 'adobe_sign', 'dropbox_sign', 'other']

class LegalError extends Error { constructor(public status: number, message: string) { super(message) } }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof LegalError) return res.status(error.status).json({ error: error.message })
  if (error instanceof FileTooLargeError) return res.status(413).json({ error: error.message })
  if (error instanceof InvalidFileError) return res.status(400).json({ error: error.message })
  const status = (error as { status?: number })?.status
  if (status === 403) return res.status(403).json({ error: (error as Error).message || 'Permission denied' })
  console.error('[legal]', fallback, (error as Error)?.message)
  return res.status(500).json({ error: fallback })
}

legalRoutes.param('workspaceId', async (req, res, next, value) => {
  try {
    const [bySlug] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, String(value))).limit(1)
    const resolved = bySlug?.id ?? String(value)
    if (!UUID.test(resolved)) return res.status(403).json({ error: 'Workspace access denied' })
    req.params.workspaceId = resolved
    next()
  } catch (error) { next(error) }
})

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const realDate = (v: unknown): string | null | undefined => {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw new LegalError(400, 'Dates must look like 2026-12-31')
  return v
}
const uuid = (v: unknown, what: string) => { const s = typeof v === 'string' ? v : ''; if (!UUID.test(s)) throw new LegalError(404, `${what} not found`); return s }

async function readAccess(req: Request) { await requireWorkspaceRole(req, req.params.workspaceId, [...READERS]) }
async function ownerAccess(req: Request) { await requireWorkspaceRole(req, req.params.workspaceId, [...OWNERS]); return getAuthenticatedUserId(req) }

async function log(workspaceId: string, actor: string, action: string, ref: { documentId?: string; agreementId?: string }, before: unknown, after: unknown) {
  await db.insert(legalDocumentAuditLogs).values({ workspaceId, documentId: ref.documentId ?? null, agreementId: ref.agreementId ?? null, actorUserId: actor, action, beforeData: before ?? null, afterData: after ?? null })
}

async function documentOf(workspaceId: string, id: string) {
  const [row] = await db.select().from(legalDocuments).where(and(eq(legalDocuments.id, id), eq(legalDocuments.workspaceId, workspaceId))).limit(1)
  if (!row) throw new LegalError(404, 'Legal document not found')
  return row
}
async function agreementOf(workspaceId: string, id: string) {
  const [row] = await db.select().from(agreements).where(and(eq(agreements.id, id), eq(agreements.workspaceId, workspaceId))).limit(1)
  if (!row) throw new LegalError(404, 'Agreement not found')
  return row
}

/* --------------------------------------------------------------------- documents */

legalRoutes.patch('/:workspaceId/legal-documents/:documentId', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const doc = await documentOf(workspaceId, uuid(req.params.documentId, 'Legal document'))
    const changes: Record<string, unknown> = {}
    if (req.body?.title !== undefined) { const v = text(req.body.title, 200); if (!v) throw new LegalError(400, 'A document needs a title'); changes.title = v }
    if (req.body?.documentType !== undefined) { const v = text(req.body.documentType, 80); if (!v) throw new LegalError(400, 'Say what kind of document this is'); changes.documentType = v }
    if (req.body?.counterparty !== undefined) changes.counterparty = text(req.body.counterparty, 200) || null
    if (req.body?.status !== undefined) { if (!DOC_STATUSES.includes(req.body.status)) throw new LegalError(400, 'Unknown status'); changes.status = req.body.status }
    const eff = realDate(req.body?.effectiveDate); if (eff !== undefined) changes.effectiveDate = eff
    const exp = realDate(req.body?.expirationDate); if (exp !== undefined) changes.expirationDate = exp
    const effective = (changes.effectiveDate ?? doc.effectiveDate) as string | null
    const expires = (changes.expirationDate ?? doc.expirationDate) as string | null
    if (effective && expires && expires < effective) throw new LegalError(400, 'The expiry cannot be before the effective date')
    if (!Object.keys(changes).length) throw new LegalError(400, 'Nothing to change')
    await db.update(legalDocuments).set({ ...changes, updatedAt: new Date() }).where(eq(legalDocuments.id, doc.id))
    await log(workspaceId, actor, 'document.updated', { documentId: doc.id }, Object.fromEntries(Object.keys(changes).map((k) => [k, (doc as Record<string, unknown>)[k]])), changes)
    await recordAudit(req, { workspaceId, action: 'legal_document.updated', entityType: 'legal_document', entityId: doc.id, after: changes })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not update the document') }
})

/** Adds a file as the next version of a document. The earlier versions stay exactly as they were. */
legalRoutes.post('/:workspaceId/legal-documents/:documentId/versions', async (req, res) => {
  let stored: Awaited<ReturnType<typeof storeFile>> | null = null
  let committed = false
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const doc = await documentOf(workspaceId, uuid(req.params.documentId, 'Legal document'))
    if (!req.is('application/octet-stream')) throw new LegalError(415, 'Upload the file as application/octet-stream')
    let fileName: string
    let notes: string
    let versionLabel: string
    try {
      fileName = safeFileName(decodeURIComponent(String(req.header('x-file-name') ?? '')), await companyAllowedExtensions(workspaceId))
      notes = decodeURIComponent(String(req.header('x-file-note') ?? '')).slice(0, 1000)
      versionLabel = decodeURIComponent(String(req.header('x-version-label') ?? '')).replace(/\s+/g, ' ').trim().slice(0, 40)
    } catch (error) {
      if (error instanceof InvalidFileError || error instanceof URIError) throw new LegalError(400, error.message)
      throw error
    }
    const limit = maxFileBytes()
    const length = req.header('content-length')
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) throw new LegalError(413, 'File exceeds the configured upload limit')
    stored = await storeFile(workspaceId, req, limit)
    const created = await db.transaction(async (tx: typeof db) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(legalDocumentVersions).where(eq(legalDocumentVersions.documentId, doc.id))
      const label = versionLabel || `v${n + 1}`
      const [dup] = await tx.select({ id: legalDocumentVersions.id }).from(legalDocumentVersions).where(and(eq(legalDocumentVersions.documentId, doc.id), eq(legalDocumentVersions.versionLabel, label))).limit(1)
      if (dup) throw new LegalError(409, `This document already has a version called "${label}"`)
      const [version] = await tx.insert(legalDocumentVersions).values({
        workspaceId, documentId: doc.id, versionLabel: label, filePath: stored!.storageRef, fileName, mimeType: mediaTypeForFileName(fileName), fileSize: stored!.sizeBytes,
        status: 'active', uploadedByUserId: actor, notes: notes || null,
      }).returning()
      await tx.update(legalDocumentVersions).set({ status: 'superseded' }).where(and(eq(legalDocumentVersions.documentId, doc.id), sql`${legalDocumentVersions.id} <> ${version.id}`))
      await tx.update(legalDocuments).set({ currentVersionId: version.id, updatedAt: new Date() }).where(eq(legalDocuments.id, doc.id))
      return version
    })
    committed = true
    await log(workspaceId, actor, 'document.version_uploaded', { documentId: doc.id }, null, { versionLabel: created.versionLabel, fileName, bytes: stored.sizeBytes, sha256: stored.sha256 })
    await recordAudit(req, { workspaceId, action: 'legal_document.version_uploaded', entityType: 'legal_document', entityId: doc.id, after: { version: created.versionLabel, fileName, sizeBytes: stored.sizeBytes, sha256: stored.sha256 } })
    return res.status(201).json({ version: { id: created.id, label: created.versionLabel, fileName, sizeBytes: stored.sizeBytes } })
  } catch (error) {
    if (stored && !committed) { try { await removeStoredFile(stored.storageRef) } catch (cleanup) { console.error('[legal] could not remove an unsaved file', (cleanup as Error)?.message) } }
    return fail(res, error, 'Could not upload the version')
  }
})

legalRoutes.get('/:workspaceId/legal-documents/:documentId/versions/:versionId/download', async (req, res) => {
  try {
    await readAccess(req)
    const workspaceId = req.params.workspaceId
    const doc = await documentOf(workspaceId, uuid(req.params.documentId, 'Legal document'))
    const [version] = await db.select().from(legalDocumentVersions).where(and(eq(legalDocumentVersions.id, uuid(req.params.versionId, 'Version'), ), eq(legalDocumentVersions.documentId, doc.id), eq(legalDocumentVersions.workspaceId, workspaceId))).limit(1)
    if (!version) throw new LegalError(404, 'Version not found')
    const file = await openStoredFile(version.filePath)
    const name = encodeURIComponent(version.fileName).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(version.fileSize), 'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${name}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' })
    await log(workspaceId, getAuthenticatedUserId(req), 'document.downloaded', { documentId: doc.id }, null, { versionLabel: version.versionLabel })
    await pipeline(file, res)
  } catch (error) {
    if (res.headersSent) return res.destroy(error instanceof Error ? error : undefined)
    return fail(res, error, 'Could not download the file')
  }
})

/* --------------------------------------------------------------------- agreements */

const AGREEMENT_STATES = ['draft', 'pending_approval', 'approved', 'rejected', 'awaiting_signature', 'signed', 'active', 'terminated', 'expired']

legalRoutes.patch('/:workspaceId/agreements/:agreementId', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (!['draft', 'rejected'].includes(a.status)) throw new LegalError(409, 'Only a draft agreement can be edited. Once it is with approvers or signers it is fixed.')
    const changes: Record<string, unknown> = {}
    if (req.body?.title !== undefined) { const v = text(req.body.title, 200); if (!v) throw new LegalError(400, 'An agreement needs a title'); changes.title = v }
    if (req.body?.agreementType !== undefined) { const v = text(req.body.agreementType, 80); if (!v) throw new LegalError(400, 'Say what kind of agreement this is'); changes.agreementType = v }
    if (req.body?.documentId !== undefined) {
      if (req.body.documentId === null || req.body.documentId === '') changes.documentId = null
      else { await documentOf(workspaceId, uuid(req.body.documentId, 'Legal document')); changes.documentId = req.body.documentId }
    }
    const eff = realDate(req.body?.effectiveDate); if (eff !== undefined) changes.effectiveDate = eff
    const exp = realDate(req.body?.expirationDate); if (exp !== undefined) changes.expirationDate = exp
    const e1 = (changes.effectiveDate ?? a.effectiveDate) as string | null
    const e2 = (changes.expirationDate ?? a.expirationDate) as string | null
    if (e1 && e2 && e2 < e1) throw new LegalError(400, 'The expiry cannot be before the effective date')
    if (!Object.keys(changes).length) throw new LegalError(400, 'Nothing to change')
    await db.update(agreements).set({ ...changes, updatedAt: new Date() }).where(eq(agreements.id, a.id))
    await log(workspaceId, actor, 'agreement.updated', { agreementId: a.id }, null, changes)
    await recordAudit(req, { workspaceId, action: 'agreement.updated', entityType: 'agreement', entityId: a.id, after: changes })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not update the agreement') }
})

legalRoutes.post('/:workspaceId/agreements/:agreementId/parties', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (!['draft', 'rejected'].includes(a.status)) throw new LegalError(409, 'Parties can only be changed while the agreement is a draft')
    const partyName = text(req.body?.partyName, 160)
    const role = text(req.body?.role, 60) || 'party'
    if (!partyName) throw new LegalError(400, 'Give the party a name')
    let userId: string | null = null
    if (req.body?.userId) {
      userId = uuid(req.body.userId, 'Person')
      const [m] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active'))).limit(1)
      if (!m) throw new LegalError(400, 'That person is not part of this company')
    }
    const [party] = await db.insert(agreementParties).values({ workspaceId, agreementId: a.id, userId, partyName, role }).returning()
    await log(workspaceId, actor, 'agreement.party_added', { agreementId: a.id }, null, { partyName, role })
    return res.status(201).json({ id: party.id })
  } catch (error) { return fail(res, error, 'Could not add the party') }
})

legalRoutes.delete('/:workspaceId/agreements/:agreementId/parties/:partyId', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (!['draft', 'rejected'].includes(a.status)) throw new LegalError(409, 'Parties can only be changed while the agreement is a draft')
    const gone = await db.delete(agreementParties).where(and(eq(agreementParties.id, uuid(req.params.partyId, 'Party'), ), eq(agreementParties.agreementId, a.id), eq(agreementParties.workspaceId, workspaceId))).returning({ id: agreementParties.id })
    if (!gone.length) throw new LegalError(404, 'Party not found')
    await log(workspaceId, actor, 'agreement.party_removed', { agreementId: a.id }, null, { partyId: req.params.partyId })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not remove the party') }
})

/** Sends a draft to named approvers (owners or administrators). Approval is separate from signature. */
legalRoutes.post('/:workspaceId/agreements/:agreementId/request-approval', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (!['draft', 'rejected'].includes(a.status)) throw new LegalError(409, 'Only a draft agreement can be sent for approval')
    const ids: string[] = Array.isArray(req.body?.approverUserIds) ? [...new Set<string>(req.body.approverUserIds.map(String))] : []
    if (!ids.length || ids.length > 10) throw new LegalError(400, 'Choose between 1 and 10 approvers')
    ids.forEach((i) => uuid(i, 'Approver'))
    const eligible = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), inArray(memberships.role, [...OWNERS]), inArray(memberships.userId, ids)))
    if (eligible.length !== ids.length) throw new LegalError(400, 'Approvers must be owners or administrators of this company')
    const [{ parties }] = await db.select({ parties: sql<number>`count(*)::int` }).from(agreementParties).where(eq(agreementParties.agreementId, a.id))
    if (!parties) throw new LegalError(409, 'Add at least one party before asking for approval')
    await db.transaction(async (tx: typeof db) => {
      await tx.delete(agreementApprovals).where(eq(agreementApprovals.agreementId, a.id))
      await tx.insert(agreementApprovals).values(ids.map((approverUserId) => ({ workspaceId, agreementId: a.id, approverUserId })))
      await tx.update(agreements).set({ status: 'pending_approval', updatedAt: new Date() }).where(eq(agreements.id, a.id))
    })
    await log(workspaceId, actor, 'agreement.approval_requested', { agreementId: a.id }, { status: a.status }, { status: 'pending_approval', approvers: ids.length })
    await recordAudit(req, { workspaceId, action: 'agreement.approval_requested', entityType: 'agreement', entityId: a.id, after: { approvers: ids.length } })
    return res.json({ ok: true, status: 'pending_approval' })
  } catch (error) { return fail(res, error, 'Could not request approval') }
})

/** An approver decides. Everyone must approve for the agreement to be approved; one refusal sends it back with the reason. */
legalRoutes.post('/:workspaceId/agreements/:agreementId/decide', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (a.status !== 'pending_approval') throw new LegalError(409, 'This agreement is not waiting for approval')
    const decision = req.body?.decision
    if (!['approved', 'rejected'].includes(decision)) throw new LegalError(400, 'Decide "approved" or "rejected"')
    const comments = text(req.body?.comments, 1000)
    if (decision === 'rejected' && !comments) throw new LegalError(400, 'Say what needs to change')
    const status = await db.transaction(async (tx: typeof db) => {
      const [mine] = await tx.select().from(agreementApprovals).where(and(eq(agreementApprovals.agreementId, a.id), eq(agreementApprovals.approverUserId, actor))).limit(1)
      if (!mine) throw new LegalError(403, 'You are not one of the approvers of this agreement')
      if (mine.status !== 'pending') throw new LegalError(409, 'You have already decided')
      await tx.update(agreementApprovals).set({ status: decision, comments: comments || null, decidedAt: new Date() }).where(eq(agreementApprovals.id, mine.id))
      const all = await tx.select({ status: agreementApprovals.status }).from(agreementApprovals).where(eq(agreementApprovals.agreementId, a.id))
      const next = decision === 'rejected' ? 'rejected' : all.every((r: { status: string }) => r.status === 'approved') ? 'approved' : 'pending_approval'
      if (next !== 'pending_approval') await tx.update(agreements).set({ status: next, updatedAt: new Date() }).where(eq(agreements.id, a.id))
      return next
    })
    await log(workspaceId, actor, `agreement.${decision}`, { agreementId: a.id }, { status: a.status }, { status, comments: comments || undefined })
    await recordAudit(req, { workspaceId, action: `agreement.${decision}`, entityType: 'agreement', entityId: a.id, after: { status } })
    return res.json({ ok: true, status })
  } catch (error) { return fail(res, error, 'Could not record the decision') }
})

/** Names who must sign. Allowed once the agreement is approved. */
legalRoutes.post('/:workspaceId/agreements/:agreementId/signatures', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (!['approved', 'awaiting_signature'].includes(a.status)) throw new LegalError(409, 'Signers can be named once the agreement is approved')
    const signerName = text(req.body?.signerName, 160)
    if (!signerName) throw new LegalError(400, 'Give the signer\'s name')
    const signerUserId = req.body?.signerUserId ? uuid(req.body.signerUserId, 'Person') : null
    const [sig] = await db.insert(agreementSignatures).values({ workspaceId, agreementId: a.id, signerUserId, signerName }).returning()
    if (a.status === 'approved') await db.update(agreements).set({ status: 'awaiting_signature', updatedAt: new Date() }).where(eq(agreements.id, a.id))
    await log(workspaceId, actor, 'agreement.signer_added', { agreementId: a.id }, null, { signerName })
    return res.status(201).json({ id: sig.id })
  } catch (error) { return fail(res, error, 'Could not add the signer') }
})

/** Records that a signature happened: who, when, through which provider and which reference. Once everyone has signed, the agreement is signed. */
legalRoutes.post('/:workspaceId/agreements/:agreementId/signatures/:signatureId/sign', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    if (a.status !== 'awaiting_signature') throw new LegalError(409, 'This agreement is not waiting for signatures')
    const provider = String(req.body?.provider ?? 'manual')
    if (!SIGN_PROVIDERS.includes(provider)) throw new LegalError(400, 'Unknown signature provider')
    const reference = text(req.body?.reference, 200)
    if (!reference) throw new LegalError(400, 'Enter the reference of the signed copy (the envelope id, or where the wet-ink copy is kept)')
    const status = await db.transaction(async (tx: typeof db) => {
      const [sig] = await tx.select().from(agreementSignatures).where(and(eq(agreementSignatures.id, uuid(req.params.signatureId, 'Signature'), ), eq(agreementSignatures.agreementId, a.id))).limit(1)
      if (!sig) throw new LegalError(404, 'Signature not found')
      if (sig.status === 'signed') throw new LegalError(409, 'Already recorded as signed')
      await tx.update(agreementSignatures).set({ status: 'signed', signedAt: new Date(), signatureProvider: provider, signatureReference: reference }).where(eq(agreementSignatures.id, sig.id))
      const all = await tx.select({ status: agreementSignatures.status }).from(agreementSignatures).where(eq(agreementSignatures.agreementId, a.id))
      if (all.every((s: { status: string }) => s.status === 'signed')) {
        await tx.update(agreements).set({ status: 'signed', signedDate: new Date().toISOString().slice(0, 10), updatedAt: new Date() }).where(eq(agreements.id, a.id))
        return 'signed'
      }
      return 'awaiting_signature'
    })
    await log(workspaceId, actor, 'agreement.signature_recorded', { agreementId: a.id }, null, { provider, reference, status })
    await recordAudit(req, { workspaceId, action: 'agreement.signature_recorded', entityType: 'agreement', entityId: a.id, after: { provider, status } })
    return res.json({ ok: true, status })
  } catch (error) { return fail(res, error, 'Could not record the signature') }
})

const MOVES: Record<string, { from: string[]; to: string }> = {
  activate: { from: ['signed'], to: 'active' },
  terminate: { from: ['signed', 'active'], to: 'terminated' },
  expire: { from: ['active'], to: 'expired' },
}
legalRoutes.post('/:workspaceId/agreements/:agreementId/:move(activate|terminate|expire)', async (req, res) => {
  try {
    const actor = await ownerAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    const move = MOVES[req.params.move]
    if (!move.from.includes(a.status)) throw new LegalError(409, `A ${a.status.replace(/_/g, ' ')} agreement cannot be moved that way`)
    const reason = text(req.body?.reason, 500)
    if (req.params.move === 'terminate' && !reason) throw new LegalError(400, 'Say why the agreement is ending')
    await db.update(agreements).set({ status: move.to, updatedAt: new Date() }).where(eq(agreements.id, a.id))
    await log(workspaceId, actor, `agreement.${req.params.move}`, { agreementId: a.id }, { status: a.status }, { status: move.to, reason: reason || undefined })
    await recordAudit(req, { workspaceId, action: `agreement.${req.params.move}`, entityType: 'agreement', entityId: a.id, after: { status: move.to, reason: reason || undefined } })
    return res.json({ ok: true, status: move.to })
  } catch (error) { return fail(res, error, 'Could not change the agreement') }
})

/** Full picture of one agreement, with names instead of ids. */
legalRoutes.get('/:workspaceId/agreements/:agreementId/detail', async (req, res) => {
  try {
    await readAccess(req)
    const workspaceId = req.params.workspaceId
    const a = await agreementOf(workspaceId, uuid(req.params.agreementId, 'Agreement'))
    const [parties, approvals, signatures] = await Promise.all([
      db.select().from(agreementParties).where(eq(agreementParties.agreementId, a.id)).orderBy(asc(agreementParties.createdAt)),
      db.select({ id: agreementApprovals.id, approverUserId: agreementApprovals.approverUserId, name: users.displayName, status: agreementApprovals.status, comments: agreementApprovals.comments, decidedAt: agreementApprovals.decidedAt })
        .from(agreementApprovals).leftJoin(users, sql`${users.id}::text = ${agreementApprovals.approverUserId}`).where(eq(agreementApprovals.agreementId, a.id)),
      db.select().from(agreementSignatures).where(eq(agreementSignatures.agreementId, a.id)).orderBy(asc(agreementSignatures.createdAt)),
    ])
    return res.json({ agreement: a, parties, approvals, signatures })
  } catch (error) { return fail(res, error, 'Could not load the agreement') }
})

/** The legal history of the company, newest first, with who did what. */
legalRoutes.get('/:workspaceId/legal-history', async (req, res) => {
  try {
    await readAccess(req)
    const rows = await db.select({ id: legalDocumentAuditLogs.id, at: legalDocumentAuditLogs.createdAt, action: legalDocumentAuditLogs.action, documentId: legalDocumentAuditLogs.documentId, agreementId: legalDocumentAuditLogs.agreementId, actor: users.displayName, afterData: legalDocumentAuditLogs.afterData })
      .from(legalDocumentAuditLogs).leftJoin(users, sql`${users.id}::text = ${legalDocumentAuditLogs.actorUserId}`).where(eq(legalDocumentAuditLogs.workspaceId, req.params.workspaceId)).orderBy(desc(legalDocumentAuditLogs.createdAt)).limit(200)
    return res.json({ history: rows })
  } catch (error) { return fail(res, error, 'Could not load the legal history') }
})

/** Who in the company can be named as an approver or signer. */
legalRoutes.get('/:workspaceId/legal-people', async (req, res) => {
  try {
    await readAccess(req)
    const rows = await db.select({ userId: memberships.userId, role: memberships.role, name: users.displayName, email: users.email }).from(memberships)
      .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`).where(and(eq(memberships.workspaceId, req.params.workspaceId), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin', 'manager'])))
    return res.json({ people: rows })
  } catch (error) { return fail(res, error, 'Could not load people') }
})

export const AGREEMENT_STATUSES = AGREEMENT_STATES
