import { randomUUID } from 'node:crypto'
import { and, eq, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit, verifyAuditChain } from '../audit/auditLog'
import { jobs, memberships, schedulerRuns, supportAccessGrants, workspaces } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { emailConfigured } from '../jobs/email'

/**
 * Platform support access. There is no standing or hidden access to a company. A support person (listed by the operator in the
 * PLATFORM_SUPPORT_USER_IDS setting) must ask, the COMPANY decides through its own approval policy (type "support_access"; with no such
 * policy support cannot get in), access lasts at most 24 hours, the company can revoke it at any time, and every use is recorded in the
 * company's own audit trail. What support can see is limited to technical diagnostics: no customer, employee or financial records.
 */

export const isPlatformSupport = (userId: string) => (process.env.PLATFORM_SUPPORT_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean).includes(userId)

export async function requestSupportAccess(input: { supportUserId: string; workspaceId: string; reason: unknown; hours: unknown; actor: Actor }) {
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 1000) : ''
  if (!reason) throw new ApprovalError(400, 'Say why access is needed (for example the support ticket)')
  const hours = Number(input.hours ?? 4)
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new ApprovalError(400, 'Access can last from 1 to 24 whole hours')
  const [workspace] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, input.workspaceId)).limit(1)
  if (!workspace) throw new ApprovalError(404, 'Company not found')
  const [open] = await db.select({ id: supportAccessGrants.id }).from(supportAccessGrants).where(and(eq(supportAccessGrants.workspaceId, input.workspaceId), eq(supportAccessGrants.supportUserId, input.supportUserId), sql`${supportAccessGrants.status} in ('requested', 'active')`)).limit(1)
  if (open) throw new ApprovalError(409, 'You already have a pending or active access for this company')
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId: input.workspaceId, requestType: 'support_access', title: `Platform support asks for ${hours} hour${hours === 1 ? '' : 's'} of diagnostic access`, requesterUserId: input.supportUserId,
    justification: `${reason}\n\nIf approved, support can see technical diagnostics only (background job status, scheduler health, audit-chain integrity, headcount). Not customer, employee or financial records. Every use is logged here, and you can revoke it at any time.`,
    linkedEntityType: 'support_grant', linkedEntityId: id, idempotencyKey: `support-grant:${id}`,
  }, input.actor)
  try {
    const [row] = await db.insert(supportAccessGrants).values({ id, workspaceId: input.workspaceId, supportUserId: input.supportUserId, reason, requestedHours: hours, status: 'requested', approvalRequestId: approval.id }).returning()
    return { grant: row, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId: input.workspaceId, requestId: approval.id, actorUserId: input.supportUserId, reason: 'The request could not be recorded' }, input.actor).catch(() => undefined)
    throw error
  }
}

/** Technical health only. Nothing here identifies a customer, an employee or a transaction. */
export async function diagnostics(workspaceId: string) {
  const byStatus = await db.select({ status: jobs.status, count: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.workspaceId, workspaceId)).groupBy(jobs.status)
  const problems = await db.select({ kind: jobs.kind, status: jobs.status, attempts: jobs.attempts, lastError: jobs.lastError, updatedAt: jobs.updatedAt }).from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), sql`${jobs.status} in ('failed', 'blocked', 'dead')`)).orderBy(sql`${jobs.updatedAt} desc`).limit(20)
  const runs = await db.select({ name: schedulerRuns.name, lastRunAt: schedulerRuns.lastRunAt, lastError: schedulerRuns.lastError }).from(schedulerRuns)
  const [{ members }] = await db.select({ members: sql<number>`count(*)::int` }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active')))
  const chain = await verifyAuditChain(workspaceId)
  return {
    jobs: Object.fromEntries(byStatus.map((r: { status: string; count: number }) => [r.status, r.count])),
    failingJobs: problems.map((p: { kind: string; status: string; attempts: number; lastError: string | null; updatedAt: Date }) => ({ kind: p.kind, status: p.status, attempts: p.attempts, error: p.lastError?.slice(0, 200) ?? null, at: p.updatedAt })),
    scheduler: runs,
    emailConfigured: emailConfigured(),
    activeMembers: members,
    auditChain: { ok: chain.ok, checked: chain.checked, problem: chain.problem },
    excluded: 'Customer, employee, financial, document and message content is not available to support.',
  }
}

/** Marks lapsed grants expired and records it. Run by the scheduler. */
export async function expireSupportGrants(now = new Date()): Promise<number> {
  const rows = await db.update(supportAccessGrants).set({ status: 'expired', updatedAt: now }).where(and(eq(supportAccessGrants.status, 'active'), lte(supportAccessGrants.expiresAt, now))).returning()
  for (const g of rows as Array<typeof supportAccessGrants.$inferSelect>) {
    await recordSystemAudit({ workspaceId: g.workspaceId, action: 'support_access.expired', entityType: 'support_grant', entityId: g.id, source: 'admin', correlationId: g.approvalRequestId, reason: 'The approved time ended' })
  }
  return rows.length
}

registerExecutor('support_access', async (request) => {
  if (request.linkedEntityType !== 'support_grant' || !request.linkedEntityId) return { note: 'Nothing to carry out.' }
  const now = new Date()
  const [grant] = await db.select().from(supportAccessGrants).where(and(eq(supportAccessGrants.id, request.linkedEntityId), eq(supportAccessGrants.workspaceId, request.workspaceId))).limit(1)
  if (!grant) throw new Error('The access request no longer exists')
  if (grant.status !== 'requested') return { note: `Already ${grant.status}.` }
  // The clock starts when the company approves, not when support asked.
  const [active] = await db.update(supportAccessGrants).set({ status: 'active', activatedAt: now, expiresAt: new Date(now.getTime() + grant.requestedHours * 3_600_000), updatedAt: now }).where(and(eq(supportAccessGrants.id, grant.id), eq(supportAccessGrants.status, 'requested'))).returning()
  if (active) await recordSystemAudit({ workspaceId: grant.workspaceId, action: 'support_access.granted', entityType: 'support_grant', entityId: grant.id, source: 'admin', after: { supportUserId: grant.supportUserId, hours: grant.requestedHours, expiresAt: active.expiresAt }, reason: grant.reason, correlationId: request.id })
  return { note: `Support access is active until ${active?.expiresAt?.toISOString()}.` }
})

registerFinalizer('support_access', async (request, outcome) => {
  if (request.linkedEntityType !== 'support_grant' || !request.linkedEntityId) return
  await db.update(supportAccessGrants).set({ status: outcome === 'cancelled' ? 'cancelled' : 'rejected', updatedAt: new Date() }).where(and(eq(supportAccessGrants.id, request.linkedEntityId), eq(supportAccessGrants.workspaceId, request.workspaceId), eq(supportAccessGrants.status, 'requested')))
})
