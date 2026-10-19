import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lte, ne } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { entityOwnerships, memberships, ownershipChangeRequests, ownershipHistory } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from './engine'
import type { Actor } from './engine'

/**
 * Ownership changes. Ownership is separate from roles, always totals exactly 100%, takes effect on a stated date, and only after the
 * company's approval policy for "ownership_change" has approved it. Percentages are handled as whole units of 0.0001% so that nothing
 * ever depends on floating-point rounding.
 */

const UNIT = 10_000n // 1% = 10,000 units
const TOTAL = 100n * UNIT
const PERCENT = /^\d{1,3}(\.\d{1,4})?$/

export interface ProposedOwner { userId: string; ownershipPercent: string; profitSharePercent: string; votingPercent: string }

function units(value: unknown): bigint | null {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!PERCENT.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const n = BigInt(whole) * UNIT + BigInt(fraction.padEnd(4, '0'))
  return n > TOTAL ? null : n
}
const fromUnits = (n: bigint) => `${n / UNIT}.${String(n % UNIT).padStart(4, '0')}`
const today = (now = new Date()) => now.toISOString().slice(0, 10)

export async function validateProposal(workspaceId: string, raw: unknown): Promise<ProposedOwner[]> {
  if (!Array.isArray(raw) || raw.length === 0) throw new ApprovalError(400, 'proposedOwnership must be a non-empty list')
  if (raw.length > 50) throw new ApprovalError(400, 'At most 50 owners can be listed')
  const rows: Array<{ userId: string; own: bigint; profit: bigint; voting: bigint }> = []
  for (const item of raw as Array<Record<string, unknown>>) {
    const userId = typeof item?.userId === 'string' ? item.userId.trim() : ''
    const own = units(item?.ownershipPercent ?? 0)
    const profit = units(item?.profitSharePercent ?? item?.ownershipPercent ?? 0)
    const voting = units(item?.votingPercent ?? item?.ownershipPercent ?? 0)
    if (!userId || own === null || profit === null || voting === null) throw new ApprovalError(400, 'Each owner needs a user and percentages between 0 and 100 with at most four decimals')
    rows.push({ userId, own, profit, voting })
  }
  if (new Set(rows.map((r) => r.userId)).size !== rows.length) throw new ApprovalError(400, 'A person can be listed only once')
  const sum = (pick: (r: (typeof rows)[number]) => bigint) => rows.reduce((total, r) => total + pick(r), 0n)
  if (sum((r) => r.own) !== TOTAL) throw new ApprovalError(400, `Ownership must total exactly 100% (it totals ${fromUnits(sum((r) => r.own)).replace(/\.?0+$/, '')}%)`)
  if (sum((r) => r.profit) !== TOTAL) throw new ApprovalError(400, 'Profit shares must total exactly 100%')
  if (sum((r) => r.voting) !== TOTAL) throw new ApprovalError(400, 'Voting rights must total exactly 100%')
  const members = await db.select({ userId: memberships.userId }).from(memberships).where(and(
    eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client'), inArray(memberships.userId, rows.map((r) => r.userId)),
  ))
  const known = new Set(members.map((m: { userId: string }) => m.userId))
  if (rows.some((r) => !known.has(r.userId))) throw new ApprovalError(400, 'Every owner must be an active member of this company. Invite them first.')
  return rows.map((r) => ({ userId: r.userId, ownershipPercent: fromUnits(r.own), profitSharePercent: fromUnits(r.profit), votingPercent: fromUnits(r.voting) }))
}

export async function proposeOwnershipChange(
  input: { workspaceId: string; actor: Actor & { userId: string }; proposedOwnership: unknown; effectiveDate: unknown; reason?: unknown; agreementId?: unknown },
) {
  const { workspaceId, actor } = input
  const effectiveDate = typeof input.effectiveDate === 'string' ? input.effectiveDate.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || Number.isNaN(Date.parse(`${effectiveDate}T00:00:00Z`)) || new Date(`${effectiveDate}T00:00:00Z`).toISOString().slice(0, 10) !== effectiveDate) {
    throw new ApprovalError(400, 'effectiveDate is required, as YYYY-MM-DD')
  }
  if (effectiveDate < today()) throw new ApprovalError(400, 'An ownership change cannot take effect in the past')
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 2000) : ''
  if (!reason) throw new ApprovalError(400, 'Say why ownership is changing')
  const proposed = await validateProposal(workspaceId, input.proposedOwnership)
  const [open] = await db.select({ id: ownershipChangeRequests.id }).from(ownershipChangeRequests).where(and(eq(ownershipChangeRequests.workspaceId, workspaceId), inArray(ownershipChangeRequests.status, ['pending', 'approved']))).limit(1)
  if (open) throw new ApprovalError(409, 'Another ownership change is still waiting to be decided or applied. Finish or cancel it first.')
  const id = randomUUID()
  const agreementId = typeof input.agreementId === 'string' && /^[0-9a-f-]{36}$/i.test(input.agreementId) ? input.agreementId : null
  // The approval comes first: with no policy, or no one eligible, nothing is recorded and nothing can happen.
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'ownership_change', title: `Change ownership split, effective ${effectiveDate}`, requesterUserId: actor.userId,
    justification: reason, linkedEntityType: 'ownership_change_request', linkedEntityId: id, idempotencyKey: `ownership-change:${id}`,
  }, actor)
  try {
    const [changeRequest] = await db.insert(ownershipChangeRequests).values({
      id, workspaceId, requestedByUserId: actor.userId, status: 'pending', reason, effectiveDate, proposedOwnership: proposed, agreementId, approvalRequestId: approval.id,
    }).returning()
    return { changeRequest, approval }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The change request could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

/** Puts an approved change into effect, exactly once. Returns false when it is not approved yet, not yet due, or already applied. */
export async function applyOwnershipChange(changeRequestId: string, now = new Date()): Promise<boolean> {
  const applied = await db.transaction(async (tx: any) => {
    const [cr] = await tx.select().from(ownershipChangeRequests).where(eq(ownershipChangeRequests.id, changeRequestId)).for('update').limit(1)
    if (!cr || cr.status !== 'approved' || !cr.effectiveDate || cr.effectiveDate > today(now)) return null
    // Re-check at the moment of applying: people may have left, and the split must still be valid.
    const proposed = await validateProposal(cr.workspaceId, cr.proposedOwnership)
    const current = await tx.select().from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, cr.workspaceId), eq(entityOwnerships.status, 'active'))) as Array<typeof entityOwnerships.$inferSelect>
    const [anyHistory] = await tx.select({ id: ownershipHistory.id }).from(ownershipHistory).where(eq(ownershipHistory.workspaceId, cr.workspaceId)).limit(1)
    if (!anyHistory) {
      for (const o of current) {
        if (Number(o.ownershipPercent) > 0) await tx.insert(ownershipHistory).values({ workspaceId: cr.workspaceId, ownerUserId: o.userId, ownershipPercent: o.ownershipPercent, profitSharePercent: o.profitSharePercent, votingPercent: o.ownershipPercent, effectiveFrom: o.createdAt.toISOString().slice(0, 10), effectiveTo: cr.effectiveDate, changeReason: 'Split in force before the first recorded change', status: 'superseded' })
      }
    } else {
      await tx.update(ownershipHistory).set({ effectiveTo: cr.effectiveDate, status: 'superseded' }).where(and(eq(ownershipHistory.workspaceId, cr.workspaceId), isNull(ownershipHistory.effectiveTo), eq(ownershipHistory.status, 'active')))
    }
    for (const p of proposed) {
      await tx.insert(ownershipHistory).values({ workspaceId: cr.workspaceId, ownerUserId: p.userId, ownershipPercent: p.ownershipPercent, profitSharePercent: p.profitSharePercent, votingPercent: p.votingPercent, effectiveFrom: cr.effectiveDate, sourceAgreementId: cr.agreementId, changeReason: cr.reason, status: 'active' })
      await tx.insert(entityOwnerships).values({ workspaceId: cr.workspaceId, userId: p.userId, ownershipPercent: p.ownershipPercent, profitSharePercent: p.profitSharePercent, entityRole: 'member', status: 'active' })
        .onConflictDoUpdate({ target: [entityOwnerships.workspaceId, entityOwnerships.userId], set: { ownershipPercent: p.ownershipPercent, profitSharePercent: p.profitSharePercent, status: 'active', updatedAt: now } })
    }
    const listed = new Set(proposed.map((p) => p.userId))
    for (const o of current) if (!listed.has(o.userId)) await tx.update(entityOwnerships).set({ ownershipPercent: '0', profitSharePercent: '0', updatedAt: now }).where(eq(entityOwnerships.id, o.id))
    await tx.update(ownershipChangeRequests).set({ status: 'applied', appliedAt: now, updatedAt: now }).where(eq(ownershipChangeRequests.id, cr.id))
    return { cr, before: current.map((o) => ({ userId: o.userId, ownershipPercent: o.ownershipPercent, profitSharePercent: o.profitSharePercent })), after: proposed }
  })
  if (!applied) return false
  await recordSystemAudit({
    workspaceId: applied.cr.workspaceId, action: 'ownership.change_applied', entityType: 'ownership_change_request', entityId: applied.cr.id,
    before: { owners: applied.before }, after: { owners: applied.after, effectiveDate: applied.cr.effectiveDate }, reason: applied.cr.reason, correlationId: applied.cr.approvalRequestId,
  })
  return true
}

export async function applyDueOwnershipChanges(now = new Date()): Promise<number> {
  const due = await db.select({ id: ownershipChangeRequests.id }).from(ownershipChangeRequests)
    .where(and(eq(ownershipChangeRequests.status, 'approved'), lte(ownershipChangeRequests.effectiveDate, today(now)))).orderBy(asc(ownershipChangeRequests.effectiveDate)).limit(100)
  let count = 0
  for (const row of due as Array<{ id: string }>) {
    try { if (await applyOwnershipChange(row.id, now)) count++ } catch (error) { console.error('ownership change could not be applied', row.id, error instanceof Error ? error.message : error) }
  }
  return count
}

// Approval is not execution: approving marks the change approved; the split changes only on its effective date.
registerExecutor('ownership_change', async (request) => {
  const id = request.linkedEntityId
  if (!id) throw new Error('The approval has no ownership change attached')
  await db.update(ownershipChangeRequests).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(ownershipChangeRequests.id, id), eq(ownershipChangeRequests.workspaceId, request.workspaceId), eq(ownershipChangeRequests.status, 'pending'))).returning({ id: ownershipChangeRequests.id })
  const [now] = await db.select({ status: ownershipChangeRequests.status, effectiveDate: ownershipChangeRequests.effectiveDate }).from(ownershipChangeRequests).where(eq(ownershipChangeRequests.id, id)).limit(1)
  if (!now) throw new Error('The ownership change no longer exists')
  if (now.status === 'approved') {
    if (await applyOwnershipChange(id)) return { note: 'The new split is now in effect.' }
    return { note: `Approved. The new split takes effect on ${now.effectiveDate}.` }
  }
  return { note: now.status === 'applied' ? 'Already in effect.' : undefined }
})

registerFinalizer('ownership_change', async (request, outcome) => {
  if (!request.linkedEntityId) return
  await db.update(ownershipChangeRequests).set({ status: outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected', updatedAt: new Date() })
    .where(and(eq(ownershipChangeRequests.id, request.linkedEntityId), eq(ownershipChangeRequests.workspaceId, request.workspaceId), eq(ownershipChangeRequests.status, 'pending')))
})

