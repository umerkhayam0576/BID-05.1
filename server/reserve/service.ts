import { and, desc, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { notifyUsers } from '../communications/routes'
import { BlockedError } from '../jobs/queue'
import { financeAccounts, financeTransactions, reserveDrawdowns, reserveFunds } from '../db/app-schema'
import { ApprovalError, registerExecutor, registerFinalizer, submitRequest } from '../approvals/engine'
import type { Actor } from '../approvals/engine'
import { cents, ensureBankAccount, fromCents, postJournal } from '../ledger/service'

/**
 * The emergency (reserve) fund. It is a real company account that is set aside, not a second set of numbers: the balance IS that account's
 * balance. The target is a number of months of running cost, worked out from what the company actually paid out. Money goes in at once (a
 * transfer from another account); money comes out only through an approval (type "reserve_drawdown"), so the reserve cannot be quietly spent.
 */

const todayText = () => new Date().toISOString().slice(0, 10)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function money(v: unknown, label: string): string {
  const t = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t) || Number(t) <= 0) throw new ApprovalError(400, `${label} must be an amount above zero with at most two decimals`)
  return fromCents(cents(t))
}
const months = (v: unknown, label: string): string => {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0 || n > 120) throw new ApprovalError(400, `${label} must be a number of months above 0 and at most 120`)
  return (Math.round(n * 10) / 10).toFixed(1)
}

/** What the company spends in a month: the money paid out of its accounts (in this currency) over the last 90 days, divided by three. Transfers between its own accounts are not spending. */
export async function monthlyRunningCost(workspaceId: string, currency: string, now = new Date()): Promise<string> {
  const since = new Date(now.getTime() - 90 * 86_400_000).toISOString().slice(0, 10)
  const [row] = await db.select({ out: sql<string>`coalesce(sum(-${financeTransactions.amount}), 0)::text` }).from(financeTransactions)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
    .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeAccounts.currency, currency), eq(financeTransactions.status, 'posted'),
      lt(financeTransactions.amount, '0'), ne(financeTransactions.transactionType, 'transfer'), gte(financeTransactions.transactionDate, since)))
  return fromCents(cents(row.out) / 3n)
}

export type ReserveBand = 'healthy' | 'low' | 'critical' | 'unknown'

export async function reserveStatus(workspaceId: string) {
  const [fund] = await db.select().from(reserveFunds).where(eq(reserveFunds.workspaceId, workspaceId)).limit(1)
  if (!fund) return null
  const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, fund.accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
  if (!account) return { fund, account: null, band: 'unknown' as ReserveBand }
  const computed = await monthlyRunningCost(workspaceId, account.currency)
  const monthlyCost = fund.monthlyCostOverride ?? computed
  const balance = cents(account.currentBalance)
  const cost = cents(monthlyCost)
  const target = (cost * BigInt(Math.round(Number(fund.targetMonths) * 10))) / 10n
  const minimum = (cost * BigInt(Math.round(Number(fund.minimumMonths) * 10))) / 10n
  const band: ReserveBand = cost === 0n ? 'unknown' : balance >= target ? 'healthy' : balance >= minimum ? 'low' : 'critical'
  return {
    fund, account, band, monthlyCost, costSource: fund.monthlyCostOverride ? 'set by you' : 'worked out from the last 90 days of money paid out', computedMonthlyCost: computed,
    targetAmount: fromCents(target), minimumAmount: fromCents(minimum), shortfall: fromCents(target > balance ? target - balance : 0n),
    coverageMonths: cost === 0n ? null : Math.round((Number(balance) / Number(cost)) * 10) / 10,
  }
}

async function moveBetween(tx: any, input: { workspaceId: string; fromId: string; toId: string; amount: string; memo: string; userId: string; key: string; sourceType: string; sourceId: string }) {
  const ids = [input.fromId, input.toId].sort()
  const locked = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.workspaceId, input.workspaceId), inArray(financeAccounts.id, ids))).orderBy(financeAccounts.id).for('update')
  const from = locked.find((a: { id: string }) => a.id === input.fromId)
  const to = locked.find((a: { id: string }) => a.id === input.toId)
  if (!from || !to || from.status !== 'active' || to.status !== 'active') throw new ApprovalError(400, 'Both accounts must exist in this company and be active')
  if (from.currency !== to.currency) throw new ApprovalError(400, `The accounts hold different currencies (${from.currency} and ${to.currency})`)
  if (cents(from.currentBalance) < cents(input.amount)) throw new BlockedError(`Insufficient funds: ${from.name} has ${from.currentBalance} ${from.currency} and ${input.amount} is needed.`)
  const fromBank = await ensureBankAccount(tx, input.workspaceId, from, input.userId)
  const toBank = await ensureBankAccount(tx, input.workspaceId, to, input.userId)
  const { entry } = await postJournal(tx, {
    workspaceId: input.workspaceId, entryDate: todayText(), memo: input.memo, currency: from.currency, sourceType: input.sourceType, sourceId: input.sourceId, idempotencyKey: input.key, createdByUserId: input.userId,
    lines: [{ accountId: toBank, debit: input.amount }, { accountId: fromBank, credit: input.amount }],
  })
  const reference = `RSV-${input.sourceId.slice(0, 8)}`
  await tx.insert(financeTransactions).values([
    { workspaceId: input.workspaceId, accountId: from.id, transactionType: 'transfer', category: 'reserve_fund', description: input.memo, amount: fromCents(-cents(input.amount)), transactionDate: todayText(), reference, createdByUserId: input.userId, status: 'posted', metadata: { source: 'reserve-fund', counterAccountId: to.id, journalEntryId: entry.id } },
    { workspaceId: input.workspaceId, accountId: to.id, transactionType: 'transfer', category: 'reserve_fund', description: input.memo, amount: input.amount, transactionDate: todayText(), reference, createdByUserId: input.userId, status: 'posted', metadata: { source: 'reserve-fund', counterAccountId: from.id, journalEntryId: entry.id } },
  ])
  await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(from.currentBalance) - cents(input.amount)) }).where(eq(financeAccounts.id, from.id))
  await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(to.currentBalance) + cents(input.amount)) }).where(eq(financeAccounts.id, to.id))
  return { journalEntryId: entry.id as string, currency: from.currency as string }
}

export async function configureReserve(input: { workspaceId: string; userId: string; body: Record<string, unknown> }) {
  const { workspaceId, body } = input
  const accountId = text(body.accountId, 64)
  if (!UUID.test(accountId)) throw new ApprovalError(400, 'Choose the account that holds the reserve')
  const [account] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
  if (!account || account.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
  const targetMonths = months(body.targetMonths ?? 6, 'targetMonths')
  const minimumMonths = months(body.minimumMonths ?? 3, 'minimumMonths')
  if (Number(minimumMonths) > Number(targetMonths)) throw new ApprovalError(400, 'The minimum cannot be more than the target')
  let monthlyCostOverride: string | null = null
  if (body.monthlyCostOverride !== undefined && body.monthlyCostOverride !== null && body.monthlyCostOverride !== '') monthlyCostOverride = money(body.monthlyCostOverride, 'monthlyCostOverride')
  const [before] = await db.select().from(reserveFunds).where(eq(reserveFunds.workspaceId, workspaceId)).limit(1)
  const values = { accountId, targetMonths, minimumMonths, monthlyCostOverride, updatedByUserId: input.userId, updatedAt: new Date() }
  await db.insert(reserveFunds).values({ workspaceId, ...values }).onConflictDoUpdate({ target: reserveFunds.workspaceId, set: values })
  return { before, after: values, account }
}

export async function depositToReserve(input: { workspaceId: string; userId: string; body: Record<string, unknown> }) {
  const { workspaceId, body } = input
  const [fund] = await db.select().from(reserveFunds).where(eq(reserveFunds.workspaceId, workspaceId)).limit(1)
  if (!fund) throw new ApprovalError(409, 'Set up the reserve fund first')
  const fromId = text(body.fromAccountId, 64)
  if (!UUID.test(fromId)) throw new ApprovalError(400, 'Choose the account the money comes from')
  if (fromId === fund.accountId) throw new ApprovalError(400, 'The money must come from a different account')
  const amount = money(body.amount, 'amount')
  const memo = text(body.memo, 200) || 'Transfer to the reserve fund'
  const id = crypto.randomUUID()
  const moved = await db.transaction(async (tx: any) => {
    try { return await moveBetween(tx, { workspaceId, fromId, toId: fund.accountId, amount, memo, userId: input.userId, key: `reserve-deposit:${id}`, sourceType: 'reserve_deposit', sourceId: id }) }
    catch (error) { if (error instanceof BlockedError) throw new ApprovalError(409, error.message); throw error }
  })
  await recordSystemAudit({ workspaceId, action: 'reserve.deposit', entityType: 'reserve_fund', entityId: fund.id, after: { amount, currency: moved.currency, fromAccountId: fromId, memo, byUserId: input.userId } })
  return { amount, currency: moved.currency }
}

export async function requestDrawdown(input: { workspaceId: string; actor: Actor & { userId: string }; body: Record<string, unknown> }) {
  const { workspaceId, actor, body } = input
  const [fund] = await db.select().from(reserveFunds).where(eq(reserveFunds.workspaceId, workspaceId)).limit(1)
  if (!fund) throw new ApprovalError(409, 'There is no reserve fund to draw from')
  const toId = text(body.toAccountId, 64)
  if (!UUID.test(toId) || toId === fund.accountId) throw new ApprovalError(400, 'Choose a different account to receive the money')
  const amount = money(body.amount, 'amount')
  const reason = text(body.reason, 2000)
  if (!reason) throw new ApprovalError(400, 'Say why the reserve is being used')
  const [from] = await db.select().from(financeAccounts).where(eq(financeAccounts.id, fund.accountId)).limit(1)
  const [to] = await db.select().from(financeAccounts).where(and(eq(financeAccounts.id, toId), eq(financeAccounts.workspaceId, workspaceId))).limit(1)
  if (!from || !to || to.status !== 'active') throw new ApprovalError(400, 'That account was not found or is not active')
  if (from.currency !== to.currency) throw new ApprovalError(400, `The reserve holds ${from.currency} but that account holds ${to.currency}`)
  const pending = await db.select({ amount: reserveDrawdowns.amount }).from(reserveDrawdowns).where(and(eq(reserveDrawdowns.workspaceId, workspaceId), eq(reserveDrawdowns.status, 'pending')))
  const committed = pending.reduce((t: bigint, r: { amount: string }) => t + cents(r.amount), 0n)
  if (cents(amount) + committed > cents(from.currentBalance)) throw new ApprovalError(409, `The reserve holds ${from.currentBalance} ${from.currency}${committed > 0n ? `, of which ${fromCents(committed)} is already requested` : ''}; ${amount} cannot be requested.`)
  const id = crypto.randomUUID()
  const status = await reserveStatus(workspaceId)
  await db.insert(reserveDrawdowns).values({ id, workspaceId, requestedByUserId: actor.userId, fromAccountId: from.id, toAccountId: to.id, amount, currency: from.currency, reason })
  try {
    const { request } = await submitRequest({
      workspaceId, requestType: 'reserve_drawdown', title: `Use ${amount} ${from.currency} from the reserve fund`, requesterUserId: actor.userId, amount: Number(amount), currency: from.currency,
      justification: `${reason}\n\nReserve after this: ${fromCents(cents(from.currentBalance) - cents(amount))} ${from.currency}${status && 'coverageMonths' in status && status.monthlyCost ? ` (about ${(Number(cents(from.currentBalance) - cents(amount)) / Number(cents(status.monthlyCost) || 1n)).toFixed(1)} months of running cost)` : ''}.`,
      linkedEntityType: 'reserve_drawdown', linkedEntityId: id, idempotencyKey: `reserve-drawdown:${id}`,
    }, actor)
    await db.update(reserveDrawdowns).set({ approvalRequestId: request.id }).where(eq(reserveDrawdowns.id, id))
    return { drawdownId: id, approvalRequestId: request.id }
  } catch (error) {
    await db.delete(reserveDrawdowns).where(and(eq(reserveDrawdowns.id, id), eq(reserveDrawdowns.status, 'pending')))
    throw error
  }
}

registerExecutor('reserve_drawdown', async (request) => {
  if (request.linkedEntityType !== 'reserve_drawdown' || !request.linkedEntityId) return { note: 'Nothing to carry out.' }
  const done = await db.transaction(async (tx: any) => {
    const [d] = await tx.select().from(reserveDrawdowns).where(and(eq(reserveDrawdowns.id, request.linkedEntityId!), eq(reserveDrawdowns.workspaceId, request.workspaceId))).for('update').limit(1)
    if (!d || d.status !== 'pending') return null
    const moved = await moveBetween(tx, { workspaceId: d.workspaceId, fromId: d.fromAccountId, toId: d.toAccountId, amount: d.amount, memo: `Reserve fund drawdown: ${d.reason.slice(0, 120)}`, userId: d.requestedByUserId, key: `reserve-drawdown:${d.id}`, sourceType: 'reserve_drawdown', sourceId: d.id })
    await tx.update(reserveDrawdowns).set({ status: 'completed', completedAt: new Date(), journalEntryId: moved.journalEntryId, updatedAt: new Date() }).where(eq(reserveDrawdowns.id, d.id))
    return d
  })
  if (done) {
    await recordSystemAudit({ workspaceId: done.workspaceId, action: 'reserve.drawdown', entityType: 'reserve_fund', entityId: done.id, after: { amount: done.amount, currency: done.currency, toAccountId: done.toAccountId, reason: done.reason, requestedBy: done.requestedByUserId } })
    await notifyUsers(done.workspaceId, [done.requestedByUserId], { type: 'ledger', title: 'Your reserve fund drawdown was approved and moved', body: `${done.amount} ${done.currency}`, entityType: 'reserve_drawdown', entityId: done.id })
  }
  return { note: 'The money was moved out of the reserve fund.' }
})

registerFinalizer('reserve_drawdown', async (request, outcome) => {
  if (request.linkedEntityType !== 'reserve_drawdown' || !request.linkedEntityId) return
  const status = outcome === 'needs_revision' ? 'needs_revision' : outcome === 'cancelled' ? 'cancelled' : 'rejected'
  await db.update(reserveDrawdowns).set({ status, updatedAt: new Date() }).where(and(eq(reserveDrawdowns.id, request.linkedEntityId), eq(reserveDrawdowns.workspaceId, request.workspaceId), eq(reserveDrawdowns.status, 'pending')))
})

export async function recentReserveMovements(workspaceId: string, accountId: string) {
  return db.select({ id: financeTransactions.id, date: financeTransactions.transactionDate, description: financeTransactions.description, amount: financeTransactions.amount, category: financeTransactions.category, type: financeTransactions.transactionType })
    .from(financeTransactions).where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.accountId, accountId), eq(financeTransactions.status, 'posted')))
    .orderBy(desc(financeTransactions.transactionDate), desc(financeTransactions.createdAt)).limit(30)
}
