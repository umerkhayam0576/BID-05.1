import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { ledgerAccounts, manualJournalProposals } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, fromCents, postJournal } from './service'

/**
 * Manual journal entries. Nobody posts one directly: a proposal is submitted to the approval engine (request type "journal_entry") and
 * the entry reaches the ledger only when it is approved, once.
 */

const MAX_LINES = 50
interface ProposalLine { accountId: string; debit?: string; credit?: string; note?: string }

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const isDateText = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function amount(v: unknown, label: string): string | undefined {
  if (v === undefined || v === null || v === '' || v === 0 || v === '0') return undefined
  const t = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t) || Number(t) <= 0) throw new ApprovalError(400, `${label} must be an amount above zero with at most two decimals`)
  return fromCents(cents(t))
}

/** Validates the body and returns clean lines. Accounts must be active, in this company and in the entry's currency. */
async function parse(workspaceId: string, body: Record<string, unknown>) {
  const currency = text(body.currency, 3).toUpperCase()
  const memo = text(body.memo, 500)
  const reason = text(body.reason, 2000)
  const entryDate = text(body.entryDate, 10)
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApprovalError(400, 'A three-letter currency code is required')
  if (!memo) throw new ApprovalError(400, 'Describe the entry')
  if (!reason) throw new ApprovalError(400, 'Say why this entry is needed')
  if (!isDateText(entryDate)) throw new ApprovalError(400, 'entryDate is required, as YYYY-MM-DD')
  if (!Array.isArray(body.lines) || body.lines.length < 2 || body.lines.length > MAX_LINES) throw new ApprovalError(400, `An entry needs from 2 to ${MAX_LINES} lines`)
  const lines: ProposalLine[] = (body.lines as Array<Record<string, unknown>>).map((l, i) => {
    const accountId = typeof l?.accountId === 'string' ? l.accountId : ''
    if (!UUID.test(accountId)) throw new ApprovalError(400, `Line ${i + 1}: choose an account`)
    const debit = amount(l.debit, `Line ${i + 1} debit`)
    const credit = amount(l.credit, `Line ${i + 1} credit`)
    if (Boolean(debit) === Boolean(credit)) throw new ApprovalError(400, `Line ${i + 1} must be either a debit or a credit, above zero`)
    const note = text(l.note, 200)
    return { accountId, ...(debit ? { debit } : {}), ...(credit ? { credit } : {}), ...(note ? { note } : {}) }
  })
  let debit = 0n
  let credit = 0n
  for (const l of lines) { debit += l.debit ? cents(l.debit) : 0n; credit += l.credit ? cents(l.credit) : 0n }
  if (debit !== credit) throw new ApprovalError(400, `The entry does not balance: debits ${fromCents(debit)}, credits ${fromCents(credit)}`)
  const ids = [...new Set(lines.map((l) => l.accountId))]
  const accounts = await db.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.workspaceId, workspaceId), inArray(ledgerAccounts.id, ids))) as Array<typeof ledgerAccounts.$inferSelect>
  if (accounts.length !== ids.length) throw new ApprovalError(400, 'One of the accounts was not found in this company')
  for (const a of accounts) {
    if (a.status !== 'active') throw new ApprovalError(400, `Account ${a.code} is not active`)
    if (a.currency !== currency) throw new ApprovalError(400, `Account ${a.code} holds ${a.currency}, but the entry is in ${currency}`)
  }
  return { currency, memo, reason, entryDate, lines, total: fromCents(debit) }
}

export async function proposeJournalEntry(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor } = input
  const p = await parse(workspaceId, input.body)
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'journal_entry', title: `Manual journal entry: ${p.memo.slice(0, 120)}`, requesterUserId: actor.userId, amount: Number(p.total), currency: p.currency,
    category: 'journal_entry', justification: p.reason, linkedEntityType: 'manual_journal_proposal', linkedEntityId: id, idempotencyKey: `journal-proposal:${id}`,
  }, actor)
  try {
    const [row] = await db.insert(manualJournalProposals).values({ id, workspaceId, requesterUserId: actor.userId, entryDate: p.entryDate, memo: p.memo, reason: p.reason, currency: p.currency, totalAmount: p.total, lines: p.lines, status: 'pending', approvalRequestId: approval.id }).returning()
    return { proposal: row, approvalRequestId: approval.id }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The proposal could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

export const listProposals = (workspaceId: string, requesterUserId?: string) =>
  db.select().from(manualJournalProposals)
    .where(requesterUserId ? and(eq(manualJournalProposals.workspaceId, workspaceId), eq(manualJournalProposals.requesterUserId, requesterUserId)) : eq(manualJournalProposals.workspaceId, workspaceId))
    .orderBy(desc(manualJournalProposals.createdAt)).limit(200)

/** Posts an approved proposal to the ledger, at most once (row lock plus the entry's idempotency key). */
async function apply(proposalId: string, workspaceId: string, approvalRequestId: string) {
  return db.transaction(async (tx: any) => {
    const [p] = await tx.select().from(manualJournalProposals).where(and(eq(manualJournalProposals.id, proposalId), eq(manualJournalProposals.workspaceId, workspaceId))).for('update').limit(1)
    if (!p || p.status !== 'pending') return null
    const lines = p.lines as ProposalLine[]
    const { entry } = await postJournal(tx, {
      workspaceId, entryDate: p.entryDate, memo: p.memo, currency: p.currency, sourceType: 'manual_journal', sourceId: p.id, idempotencyKey: `manual-journal:${p.id}`, createdByUserId: p.requesterUserId,
      lines: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, dimension: { approvalRequestId, ...(l.note ? { note: l.note } : {}) } })),
    })
    await tx.update(manualJournalProposals).set({ status: 'applied', journalEntryId: entry.id, appliedAt: new Date(), updatedAt: new Date() }).where(eq(manualJournalProposals.id, p.id))
    return { p, entry }
  })
}

registerExecutor('journal_entry', async (request) => {
  if (!request.linkedEntityId) return { note: 'No journal proposal is attached to this approval, so there is nothing to carry out.' }
  const done = await apply(request.linkedEntityId, request.workspaceId, request.id)
  if (!done) return { note: 'The proposal was already applied or is no longer pending.' }
  await recordSystemAudit({ workspaceId: request.workspaceId, action: 'ledger.manual_entry_posted', entityType: 'journal_entry', entityId: done.entry.id, after: { entryNumber: done.entry.entryNumber, total: done.p.totalAmount, currency: done.p.currency }, reason: 'Approved manual journal entry posted to the ledger', correlationId: request.id })
  await notifyUsers(request.workspaceId, [done.p.requesterUserId], { type: 'ledger', title: 'Your journal entry was approved and posted', body: done.p.memo, entityType: 'journal_entry', entityId: done.entry.id })
  return { note: `Posted as entry ${done.entry.entryNumber}.` }
})

registerFinalizer('journal_entry', async (request, outcome) => {
  if (!request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  await db.update(manualJournalProposals).set({ status, updatedAt: new Date() }).where(and(eq(manualJournalProposals.id, request.linkedEntityId), eq(manualJournalProposals.workspaceId, request.workspaceId), eq(manualJournalProposals.status, 'pending')))
})
