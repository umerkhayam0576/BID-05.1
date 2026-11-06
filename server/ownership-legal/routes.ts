import { Router } from 'express'
import { and, asc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { getAuthenticatedUserId, requireWorkspaceMembership, requireWorkspaceRole } from '../auth/middleware'
import {
  agreements,
  agreementApprovals,
  agreementParties,
  agreementSignatures,
  legalDocumentAuditLogs,
  legalDocumentVersions,
  legalDocuments,
  ownershipChangeRequests,
  ownershipHistory,
  entityOwnerships,
  users,
  workspaces,
} from '../db/app-schema'

import { ApprovalError, cancelRequest } from '../approvals/engine'
import { proposeOwnershipChange } from '../approvals/ownership'

export const ownershipLegalRoutes = Router()

const ownerRoles = ['owner', 'admin'] as const

function errorStatus(error: any) {
  return error?.status === 403 ? 403 : 500
}

/** Legal documents and agreements are confidential: only owners, admins and managers may read them. */
async function requireInternalMember(req: Parameters<typeof requireWorkspaceMembership>[0], workspaceId: string) {
  return requireWorkspaceRole(req, workspaceId, ['owner', 'admin', 'manager'])
}

function validPercent(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 && n <= 100
}

async function resolveWorkspaceId(workspaceRef: string) {
  const [workspace] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, workspaceRef)).limit(1)
  if (workspace) return workspace.id
  return workspaceRef
}

// Every route accepts either the workspace id or its slug; anything else is refused before reaching the database.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
ownershipLegalRoutes.param('workspaceId', async (req, res, next, value) => {
  try {
    const resolved = await resolveWorkspaceId(String(value))
    if (!UUID_PATTERN.test(resolved)) return res.status(403).json({ error: 'Workspace access denied' })
    req.params.workspaceId = resolved
    next()
  } catch (error) {
    next(error)
  }
})

ownershipLegalRoutes.get('/:workspaceId/ownership', async (req, res) => {
  try {
    const workspaceId = await resolveWorkspaceId(req.params.workspaceId)
    await requireWorkspaceRole(req, workspaceId, [...ownerRoles])

    const [owners, history, requests] = await Promise.all([
      db.select({
        userId: entityOwnerships.userId,
        displayName: users.displayName,
        email: users.email,
        ownershipPercent: entityOwnerships.ownershipPercent,
        profitSharePercent: entityOwnerships.profitSharePercent,
        entityRole: entityOwnerships.entityRole,
        status: entityOwnerships.status,
      })
        .from(entityOwnerships)
        .innerJoin(users, sql`${users.id}::text = ${entityOwnerships.userId}`)
        .where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.status, 'active'))),
      db.select().from(ownershipHistory)
        .where(eq(ownershipHistory.workspaceId, workspaceId))
        .orderBy(asc(ownershipHistory.effectiveFrom)),
      db.select().from(ownershipChangeRequests)
        .where(eq(ownershipChangeRequests.workspaceId, workspaceId))
        .orderBy(asc(ownershipChangeRequests.createdAt)),
    ])

    return res.json({ owners, history, changeRequests: requests })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to fetch ownership' })
  }
})

// A change of ownership is a proposal that must be approved under the company's "ownership_change" policy. Nothing changes until it is
// approved, and then only on the stated effective date.
ownershipLegalRoutes.post('/:workspaceId/ownership/change-requests', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, [...ownerRoles])
    const { proposedOwnership, reason, effectiveDate, agreementId } = req.body || {}
    const result = await proposeOwnershipChange({ workspaceId: req.params.workspaceId, actor: { userId, req }, proposedOwnership, effectiveDate, reason, agreementId })
    return res.status(201).json({ changeRequest: result.changeRequest, approvalRequestId: result.approval.id })
  } catch (error: any) {
    if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to create ownership change request' })
  }
})

ownershipLegalRoutes.post('/:workspaceId/ownership/change-requests/:id/cancel', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, [...ownerRoles])
    const [cr] = await db.select().from(ownershipChangeRequests).where(and(eq(ownershipChangeRequests.id, req.params.id), eq(ownershipChangeRequests.workspaceId, req.params.workspaceId))).limit(1)
    if (!cr || !cr.approvalRequestId) return res.status(404).json({ error: 'Change request not found' })
    if (cr.status !== 'pending') return res.status(409).json({ error: `A change that is ${cr.status} cannot be cancelled` })
    await cancelRequest({ workspaceId: req.params.workspaceId, requestId: cr.approvalRequestId, actorUserId: userId, reason: typeof req.body?.reason === 'string' ? req.body.reason : null, allowAnyone: true }, { userId, req })
    return res.json({ cancelled: true })
  } catch (error: any) {
    if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to cancel' })
  }
})

ownershipLegalRoutes.get('/:workspaceId/legal-documents', async (req, res) => {
  try {
    await requireInternalMember(req, req.params.workspaceId)

    const rows = await db.select().from(legalDocuments)
      .where(eq(legalDocuments.workspaceId, req.params.workspaceId))
      .orderBy(asc(legalDocuments.createdAt))
    // The file currently in force, so a list can show its name and size without opening every document.
    const versions = await db.select({ id: legalDocumentVersions.id, fileName: legalDocumentVersions.fileName, fileSize: legalDocumentVersions.fileSize, mimeType: legalDocumentVersions.mimeType })
      .from(legalDocumentVersions).where(eq(legalDocumentVersions.workspaceId, req.params.workspaceId))
    const byId = new Map<string, { id: string; fileName: string; fileSize: number; mimeType: string }>(versions.map((v: { id: string; fileName: string; fileSize: number; mimeType: string }) => [v.id, v]))
    const documents = rows.map((d: typeof legalDocuments.$inferSelect) => ({ ...d, currentVersion: d.currentVersionId ? byId.get(d.currentVersionId) ?? null : null }))

    return res.json({ documents })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to fetch legal documents' })
  }
})

ownershipLegalRoutes.post('/:workspaceId/legal-documents', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, [...ownerRoles])

    const { title, documentType, status = 'draft', effectiveDate, expirationDate, counterparty } = req.body || {}
    if (!title?.trim() || !documentType?.trim()) {
      return res.status(400).json({ error: 'title and documentType are required' })
    }

    const [document] = await db.insert(legalDocuments).values({
      workspaceId: req.params.workspaceId,
      title: title.trim(),
      documentType: documentType.trim(),
      counterparty: typeof counterparty === 'string' && counterparty.trim() ? counterparty.trim().slice(0, 200) : null,
      status,
      effectiveDate: effectiveDate || null,
      expirationDate: expirationDate || null,
      createdByUserId: userId,
    }).returning()

    await db.insert(legalDocumentAuditLogs).values({
      workspaceId: req.params.workspaceId,
      documentId: document.id,
      actorUserId: userId,
      action: 'document.created',
      afterData: document,
    })

    return res.status(201).json({ document })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to create legal document' })
  }
})

ownershipLegalRoutes.get('/:workspaceId/legal-documents/:documentId', async (req, res) => {
  try {
    await requireInternalMember(req, req.params.workspaceId)

    const [document] = await db.select().from(legalDocuments).where(and(
      eq(legalDocuments.id, req.params.documentId),
      eq(legalDocuments.workspaceId, req.params.workspaceId),
    )).limit(1)
    if (!document) return res.status(404).json({ error: 'Legal document not found' })

    const [versions, audits] = await Promise.all([
      db.select().from(legalDocumentVersions)
        .where(and(eq(legalDocumentVersions.documentId, document.id), eq(legalDocumentVersions.workspaceId, req.params.workspaceId)))
        .orderBy(asc(legalDocumentVersions.createdAt)),
      db.select().from(legalDocumentAuditLogs)
        .where(and(eq(legalDocumentAuditLogs.documentId, document.id), eq(legalDocumentAuditLogs.workspaceId, req.params.workspaceId)))
        .orderBy(asc(legalDocumentAuditLogs.createdAt)),
    ])

    return res.json({ document, versions, auditHistory: audits })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to fetch legal document' })
  }
})

ownershipLegalRoutes.get('/:workspaceId/agreements', async (req, res) => {
  try {
    await requireInternalMember(req, req.params.workspaceId)

    const rows = await db.select().from(agreements)
      .where(eq(agreements.workspaceId, req.params.workspaceId))
      .orderBy(asc(agreements.createdAt))

    return res.json({ agreements: rows })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to fetch agreements' })
  }
})

ownershipLegalRoutes.post('/:workspaceId/agreements', async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req)
    await requireWorkspaceRole(req, req.params.workspaceId, [...ownerRoles])

    const { title, agreementType, documentId, effectiveDate, expirationDate } = req.body || {}
    if (!title?.trim() || !agreementType?.trim()) {
      return res.status(400).json({ error: 'title and agreementType are required' })
    }

    const result = await db.transaction(async (tx: any) => {
      const [agreement] = await tx.insert(agreements).values({
        workspaceId: req.params.workspaceId,
        documentId: documentId || null,
        title: title.trim(),
        agreementType: agreementType.trim(),
        status: 'draft',
        effectiveDate: effectiveDate || null,
        expirationDate: expirationDate || null,
        createdByUserId: userId,
      }).returning()

      await tx.insert(legalDocumentAuditLogs).values({
        workspaceId: req.params.workspaceId,
        agreementId: agreement.id,
        actorUserId: userId,
        action: 'agreement.created',
        afterData: agreement,
      })

      return agreement
    })

    return res.status(201).json({ agreement: result })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to create agreement' })
  }
})

ownershipLegalRoutes.get('/:workspaceId/agreements/:agreementId', async (req, res) => {
  try {
    await requireInternalMember(req, req.params.workspaceId)

    const [agreement] = await db.select().from(agreements).where(and(
      eq(agreements.id, req.params.agreementId),
      eq(agreements.workspaceId, req.params.workspaceId),
    )).limit(1)
    if (!agreement) return res.status(404).json({ error: 'Agreement not found' })

    const [parties, approvals, signatures] = await Promise.all([
      db.select().from(agreementParties).where(and(eq(agreementParties.agreementId, agreement.id), eq(agreementParties.workspaceId, req.params.workspaceId))),
      db.select().from(agreementApprovals).where(and(eq(agreementApprovals.agreementId, agreement.id), eq(agreementApprovals.workspaceId, req.params.workspaceId))),
      db.select().from(agreementSignatures).where(and(eq(agreementSignatures.agreementId, agreement.id), eq(agreementSignatures.workspaceId, req.params.workspaceId))),
    ])

    return res.json({ agreement, parties, approvals, signatures })
  } catch (error: any) {
    return res.status(errorStatus(error)).json({ error: error.message || 'Failed to fetch agreement' })
  }
})
