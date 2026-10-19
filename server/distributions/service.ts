import { randomUUID } from 'node:crypto'
import { and, eq, ne } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { BlockedError } from '../jobs/queue'
import { distributionLines, distributions, entityOwnerships, financeAccounts, financeTransactions, memberships } from '../db/app-schema'
import { ApprovalError, cancelRequest, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'
import { currencyOf, money } from '../payments/service'

/**
 * Partner distributions. Shares come from the profit-share percentages at the moment of the proposal and are frozen with it. The
 * proposal is decided by the approval engine (type "partner_distribution"); paying records the distribution in the double-entry ledger
 * and one ledger transaction per partner, once. Amounts are split in whole cents (largest remainder), so the parts add up exactly.
 */

const TOTAL_UNITS = 1_000_000n // 100.0000% in units of 0.0001%
const todayText = () => new Date().toISOString().slice(0, 10)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function units(percent: string): bigint {
  const [whole, fraction = ''] = percent.split('.')
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0').slice(0, 4))
}

/** Splits an amount (in cents) by shares so the parts add up exactly: floor each share, then give the leftover cents to the largest remainders. */
export function allocate(totalCents: bigint, shares: Array<{ userId: string; units: bigint }>): Array<{ userId: string; cents: bigint }> {
  const base = shares.map((s) => ({ userId: s.userId, cents: (totalCents * s.units) / TOTAL_UNITS, remainder: (totalCents * s.units) % TOTAL_UNITS }))
  let left = totalCents - base.reduce((t, b) => t + b.cents, 0n)
  const order = [...base].sort((a, b) => (a.remainder === b.remainder ? (a.userId < b.userId ? -1 : 1) : a.remainder > b.remainder ? -1 : 1))
  for (const b of order) { if (left <= 0n) break; b.cents += 1n; left -= 1n }
  return base.map((b) => ({ userId: b.userId, cents: b.cents }))
}

export async function proposeDistribution(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor, body } = input
  const amount = money(body.amount, 'amount')
  const currency = currencyOf(body.currency)
  const reason = text(body.reason, 2000)
  if (!reason) throw new ApprovalError(400, 'Say what this distribution is (for example "Q3 profit distribution")')
  const owners = await db.select({ userId: entityOwnerships.userId, profit: entityOwnerships.profitSharePercent }).from(entityOwnerships)
    .innerJoin(memberships, and(eq(memberships.workspaceId, entityOwnerships.workspaceId), eq(memberships.userId, entityOwnerships.userId), eq(memberships.status, 'active'), ne(memberships.role, 'client')))
    .where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.status, 'active'))) as Array<{ userId: string; profit: string }>
  const partners = owners.filter((o) => units(o.profit) > 0n).map((o) => ({ userId: o.userId, units: units(o.profit), percent: o.profit }))
  if (!partners.length) throw new ApprovalError(409, 'No partner has a profit share, so there is nobody to distribute to')
  const sum = partners.reduce((t, p) => t + p.units, 0n)
  if (sum !== TOTAL_UNITS) throw new ApprovalError(409, `Profit shares must total exactly 100% before a distribution (they total ${Number(sum) / 10_000}%). Fix them with an ownership change first.`)
  const parts = allocate(cents(amount), partners)
  const id = randomUUID()
  const { request: approval } = await submitRequest({
    workspaceId, requestType: 'partner_distribution', title: `Distribute ${amount} ${currency} to partners`, requesterUserId: actor.userId, amount: Number(amount), currency,
    justification: `${reason}\n\nShares: ${parts.map((p) => `${partners.find((x) => x.userId === p.userId)!.percent}% = ${fromCents(p.cents)}`).join(', ')}`, linkedEntityType: 'distribution', linkedEntityId: id, idempotencyKey: `distribution:${id}`,
  }, actor)
  try {
    const row = await db.transaction(async (tx: any) => {
      const [d] = await tx.insert(distributions).values({ id, workspaceId, requesterUserId: actor.userId, currency, totalAmount: amount, reason, status: 'pending', approvalRequestId: approval.id }).returning()
      await tx.insert(distributionLines).values(parts.map((p) => ({ workspaceId, distributionId: id, partnerUserId: p.userId, profitSharePercent: partners.find((x) => x.userId === p.userId)!.percent, amount: fromCents(p.cents) })))
      return d
    })
    return { distribution: row, approvalRequestId: approval.id, lines: parts.map((p) => ({ partnerUserId: p.userId, amount: fromCents(p.cents) })) }
  } catch (error) {
    await cancelRequest({ workspaceId, requestId: approval.id, actorUserId: actor.userId, reason: 'The distribution could not be recorded' }, actor).catch(() => undefined)
    throw error
  }
}

type PayResult = { posted: true } | { posted: false; reason: string }

export async function payDistribution(distributionId: string): Promise<PayResult | null> {
  const outcome = await db.transaction(async (tx: any) => {
    const [d] = await tx.select().from(distributions).where(eq(distributions.id, distributionId)).for('update').limit(1)
    if (!d || !['approved', 'paid'].includes(d.status)) return null
    if (d.status === 'paid') return { d, result: { posted: true } as PayResult, fresh: false }
    const block = (reason: string) => ({ d, result: { posted: false, reason } as PayResult, fresh: false })
    if (!d.accountId) return block('No paying account has been chosen yet. Someone with finance rights must choose one.')
    const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, d.accountId), eq(financeAccounts.workspaceId, d.workspaceId))).for('update').limit(1)
    if (!account || account.status !== 'active') return block('The paying account is missing or not active.')
    if (account.currency !== d.currency) return block(`The paying account holds ${account.currency}, but the distribution is in ${d.currency}.`)
    if (cents(account.currentBalance) < cents(d.totalAmount)) return block(`Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${d.totalAmount} is needed.`)
    const lines = await tx.select().from(distributionLines).where(eq(distributionLines.distributionId, d.id)) as Array<typeof distributionLines.$inferSelect>
    const bank = await ensureBankAccount(tx, d.workspaceId, account, d.requesterUserId)
    const equity = await ensureSystemAccount(tx, d.workspaceId, 'owner_distributions', d.currency)
    const { entry } = await postJournal(tx, {
      workspaceId: d.workspaceId, entryDate: todayText(), memo: `Partner distribution: ${d.reason}`, currency: d.currency, sourceType: 'distribution', sourceId: d.id, idempotencyKey: `distribution:${d.id}`, createdByUserId: d.requesterUserId,
      lines: [...lines.filter((l) => cents(l.amount) > 0n).map((l) => ({ accountId: equity, debit: l.amount, dimension: { partnerUserId: l.partnerUserId, distributionId: d.id, approvalRequestId: d.approvalRequestId } })), { accountId: bank, credit: d.totalAmount }],
    })
    for (const l of lines) {
      const [txn] = await tx.insert(financeTransactions).values({
        workspaceId: d.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'partner_distribution', description: `Partner distribution to ${l.partnerUserId}`, amount: fromCents(-cents(l.amount)), transactionDate: todayText(),
        reference: `DIST-${d.id.slice(0, 8)}`, createdByUserId: d.requesterUserId, status: 'posted', metadata: { source: 'approval-engine', distributionId: d.id, partnerUserId: l.partnerUserId, approvalRequestId: d.approvalRequestId },
      }).returning({ id: financeTransactions.id })
      await tx.update(distributionLines).set({ status: 'paid', transactionId: txn.id, paidAt: new Date() }).where(eq(distributionLines.id, l.id))
    }
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(d.totalAmount)) }).where(eq(financeAccounts.id, account.id))
    const [paid] = await tx.update(distributions).set({ status: 'paid', paidAt: new Date(), journalEntryId: entry.id, updatedAt: new Date() }).where(eq(distributions.id, d.id)).returning()
    return { d: paid, result: { posted: true } as PayResult, fresh: true, lines }
  })
  if (!outcome) return null
  if (outcome.fresh) {
    await recordSystemAudit({ workspaceId: outcome.d.workspaceId, action: 'distribution.recorded', entityType: 'distribution', entityId: outcome.d.id, after: { total: outcome.d.totalAmount, currency: outcome.d.currency, partners: (outcome.lines as Array<{ partnerUserId: string; amount: string }>).map((l) => ({ partnerUserId: l.partnerUserId, amount: l.amount })), journalEntryId: outcome.d.journalEntryId }, reason: 'Approved distribution recorded in the company ledger', correlationId: outcome.d.approvalRequestId })
    await notifyUsers(outcome.d.workspaceId, (outcome.lines as Array<{ partnerUserId: string }>).map((l) => l.partnerUserId), { type: 'distribution', title: 'A partner distribution was recorded', body: `${outcome.d.reason}`, entityType: 'distribution', entityId: outcome.d.id })
  }
  return outcome.result
}

registerExecutor('partner_distribution', async (request) => {
  if (request.linkedEntityType === 'distribution' && request.linkedEntityId) {
    await db.update(distributions).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(distributions.id, request.linkedEntityId), eq(distributions.workspaceId, request.workspaceId), eq(distributions.status, 'pending')))
    const result = await payDistribution(request.linkedEntityId)
    if (result && !result.posted) throw new BlockedError(result.reason)
    return { note: 'Recorded in the company ledger.' }
  }
  return { note: 'Nothing to carry out.' }
})

registerFinalizer('partner_distribution', async (request, outcome) => {
  if (request.linkedEntityType !== 'distribution' || !request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  await db.update(distributions).set({ status, updatedAt: new Date() }).where(and(eq(distributions.id, request.linkedEntityId), eq(distributions.workspaceId, request.workspaceId), eq(distributions.status, 'pending')))
})
