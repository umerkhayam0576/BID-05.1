import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { approvalDecisions, approvalRequests, auditLogs, ledgerAccounts, manualJournalProposals, users } from '../db/app-schema'
import type { Snapshot } from './engine'

/**
 * The complete track record of one approval request: who asked, under which rule, who was eligible, who approved or rejected (and whether
 * a delegate acted), what happened next, and every audit event tied to it, in order. Built only from stored facts.
 */
export async function buildApprovalRecord(workspaceId: string, approvalRequestId: string) {
  const [request] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.id, approvalRequestId), eq(approvalRequests.workspaceId, workspaceId))).limit(1)
  if (!request) return null
  const snapshot = request.policySnapshot as Snapshot
  const decisions = await db.select().from(approvalDecisions).where(eq(approvalDecisions.requestId, request.id)).orderBy(asc(approvalDecisions.createdAt)) as Array<typeof approvalDecisions.$inferSelect>
  const events = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.correlationId, request.id))).orderBy(asc(auditLogs.sequence)) as Array<typeof auditLogs.$inferSelect>
  const ids = Array.from(new Set([request.requesterUserId, request.beneficiaryUserId ?? '', ...snapshot.stages.flatMap((s) => s.approverUserIds), ...decisions.flatMap((d) => [d.actorUserId, d.slotUserId]), ...events.map((e) => e.actorUserId ?? '')].filter(Boolean)))
  const people = ids.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids)) as Array<{ id: string; name: string }> : []
  const name = new Map(people.map((p) => [String(p.id), p.name]))
  const who = (id: string | null) => (id ? name.get(id) ?? 'Unknown person' : 'The system')
  // A manual journal entry shows exactly what would be posted, so approvers decide on the lines and not just the total.
  let journalProposal: { entryDate: string; memo: string; currency: string; status: string; lines: Array<{ account: string; debit: string | null; credit: string | null; note: string | null }> } | null = null
  if (request.linkedEntityType === 'manual_journal_proposal' && request.linkedEntityId) {
    const [proposal] = await db.select().from(manualJournalProposals).where(and(eq(manualJournalProposals.id, request.linkedEntityId), eq(manualJournalProposals.workspaceId, workspaceId))).limit(1)
    if (proposal) {
      const lines = proposal.lines as Array<{ accountId: string; debit?: string; credit?: string; note?: string }>
      const accounts = await db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name }).from(ledgerAccounts).where(and(eq(ledgerAccounts.workspaceId, workspaceId), inArray(ledgerAccounts.id, lines.map((l) => l.accountId)))) as Array<{ id: string; code: string; name: string }>
      const label = new Map(accounts.map((a) => [a.id, `${a.code} · ${a.name}`]))
      journalProposal = { entryDate: proposal.entryDate, memo: proposal.memo, currency: proposal.currency, status: proposal.status, lines: lines.map((l) => ({ account: label.get(l.accountId) ?? 'Unknown account', debit: l.debit ?? null, credit: l.credit ?? null, note: l.note ?? null })) }
    }
  }
  return {
    journalProposal,
    approvalRequestId: request.id,
    title: request.title,
    requestType: request.requestType,
    amount: request.amount,
    currency: request.currency,
    state: request.state,
    approvalBasis: request.approvalBasis,
    executionState: request.executionState,
    executionNote: request.executionNote,
    requestedBy: { userId: request.requesterUserId, name: who(request.requesterUserId) },
    requestedAt: request.submittedAt,
    decidedAt: request.decidedAt,
    justification: request.justification,
    policy: { name: snapshot.policyName, version: snapshot.version, mode: snapshot.mode, riskClass: snapshot.riskClass },
    stages: snapshot.stages.map((s, i) => ({
      name: s.name, required: s.required,
      approvers: s.approverUserIds.map((u) => {
        const vote = decisions.find((d) => d.stage === i && d.slotUserId === u)
        return { userId: u, name: who(u), decision: vote?.decision ?? null, decidedAt: vote?.createdAt ?? null, actedBy: vote && vote.actorUserId !== u ? who(vote.actorUserId) : null, comment: vote?.comment ?? null }
      }),
    })),
    approvedBy: decisions.filter((d) => d.decision === 'approve').map((d) => ({ name: who(d.actorUserId), onBehalfOf: d.slotUserId !== d.actorUserId ? who(d.slotUserId) : null, at: d.createdAt, comment: d.comment })),
    rejectedBy: decisions.filter((d) => d.decision !== 'approve').map((d) => ({ name: who(d.actorUserId), decision: d.decision, at: d.createdAt, comment: d.comment })),
    timeline: events.map((e) => ({ sequence: e.sequence, at: e.createdAt, action: e.action, by: who(e.actorUserId), role: e.actorRole, source: e.source, reason: e.reason })),
  }
}

/** Who may read a request's record: people involved in it, and people who oversee governance, finance or the audit trail. */
export function canReadRecord(record: { requestedBy: { userId: string }; stages: Array<{ approvers: Array<{ userId: string }> }> }, userId: string, permissions: string[]) {
  return record.requestedBy.userId === userId
    || record.stages.some((s) => s.approvers.some((a) => a.userId === userId))
    || ['governance.manage', 'security.audit', 'finance.view', 'finance.manage'].some((p) => permissions.includes(p))
}
