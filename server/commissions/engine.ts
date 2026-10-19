import { and, desc, eq, isNull, lte, or, gt, sql } from 'drizzle-orm'
import {
  clientAcquisitions, commissionEvents, commissionPolicies, commissions, financeInvoices, financePayments,
  projectDeliverables, projects, salesLeadOwnershipEvents, salesLeads,
} from '../db/app-schema'

/**
 * Commission engine core. All money arithmetic is done in integer cents (BigInt) and integer
 * thousandths of a percent, so results are exact and reproducible from the stored source rows.
 *
 * Supported basis (the only one offered, deliberately): "collected_net_of_tax" = the amount actually
 * received on a recorded payment, minus the tax share of the invoice. Invoiced revenue and margin bases
 * are not implemented and are therefore not selectable.
 */

export type CommissionKind = 'new_client' | 'repeat_client'

/** "123.45" -> 12345n. Rejects anything that is not a plain non-negative decimal with at most 2 places. */
export function toCents(value: string | number): bigint {
  const text = String(value).trim()
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) throw new Error(`Invalid money amount: ${text}`)
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0')
}

export const fromCents = (cents: bigint): string => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`

/** "10.000" -> 10000n (thousandths of a percent). */
export function toThousandths(percent: string | number): bigint {
  const text = String(percent).trim()
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(text)
  if (!match) throw new Error(`Invalid percentage: ${text}`)
  return BigInt(match[1]) * 1000n + BigInt((match[2] ?? '').padEnd(3, '0') || '0')
}

const divRound = (numerator: bigint, denominator: bigint): bigint => (numerator * 2n + denominator) / (denominator * 2n)

/** The part of a payment that is revenue rather than tax: payment x subtotal / total (never above the payment). */
export function commissionableBaseCents(paymentCents: bigint, subtotalCents: bigint, totalCents: bigint): bigint {
  if (totalCents <= 0n || subtotalCents >= totalCents) return paymentCents
  return divRound(paymentCents * subtotalCents, totalCents)
}

export const commissionCents = (baseCents: bigint, rateThousandths: bigint): bigint => divRound(baseCents * rateThousandths, 100_000n)

export type SkipReason =
  | 'payment_not_recorded' | 'no_invoice' | 'no_project' | 'no_client' | 'no_acquisition_record'
  | 'no_policy' | 'outside_repeat_window' | 'zero_amount' | 'already_accrued'

export interface AccrualResult {
  created: Array<typeof commissions.$inferSelect>
  skipped?: SkipReason
}

/**
 * Creates the commission owed on one recorded payment. Idempotent: the unique key
 * (workspace, payment, kind) means a retry, a duplicate webhook or a manual re-run cannot pay twice.
 * `tx` may be a transaction or a savepoint.
 */
export async function accrueCommissionForPayment(tx: any, workspaceId: string, paymentId: string): Promise<AccrualResult> {
  const [payment] = await tx.select().from(financePayments)
    .where(and(eq(financePayments.workspaceId, workspaceId), eq(financePayments.id, paymentId))).limit(1)
  if (!payment || payment.status !== 'recorded') return { created: [], skipped: 'payment_not_recorded' }
  if (!payment.invoiceId) return { created: [], skipped: 'no_invoice' }
  const [invoice] = await tx.select().from(financeInvoices)
    .where(and(eq(financeInvoices.workspaceId, workspaceId), eq(financeInvoices.id, payment.invoiceId))).limit(1)
  if (!invoice) return { created: [], skipped: 'no_invoice' }

  let projectId: string | null = invoice.projectId ?? payment.projectId ?? null
  if (!projectId && invoice.sourceDeliverableId) {
    const [deliverable] = await tx.select({ projectId: projectDeliverables.projectId }).from(projectDeliverables)
      .where(and(eq(projectDeliverables.workspaceId, workspaceId), eq(projectDeliverables.id, invoice.sourceDeliverableId))).limit(1)
    projectId = deliverable?.projectId ?? null
  }
  if (!projectId) return { created: [], skipped: 'no_project' }
  const [project] = await tx.select().from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).limit(1)
  const clientId: string | null = project?.clientId ?? invoice.clientId ?? payment.clientId ?? null
  if (!clientId) return { created: [], skipped: 'no_client' }

  const [acquisition] = await tx.select().from(clientAcquisitions)
    .where(and(eq(clientAcquisitions.workspaceId, workspaceId), eq(clientAcquisitions.clientId, clientId))).limit(1)
  if (!acquisition) return { created: [], skipped: 'no_acquisition_record' }

  // New-client rate: money from the first engagement. Repeat rate: money from every later project.
  const kind: CommissionKind = projectId === acquisition.firstProjectId ? 'new_client' : 'repeat_client'
  const recipientUserId: string = kind === 'new_client' ? acquisition.acquirerUserId : acquisition.accountManagerUserId

  // The policy in force on the payment date; its rate is copied onto the commission so later policy changes never rewrite history.
  const [policy] = await tx.select().from(commissionPolicies).where(and(
    eq(commissionPolicies.workspaceId, workspaceId),
    eq(commissionPolicies.kind, kind),
    lte(commissionPolicies.effectiveFrom, payment.paymentDate),
    or(isNull(commissionPolicies.effectiveTo), gt(commissionPolicies.effectiveTo, payment.paymentDate)),
  )).orderBy(desc(commissionPolicies.effectiveFrom)).limit(1)
  if (!policy) return { created: [], skipped: 'no_policy' }

  if (kind === 'repeat_client' && policy.repeatWindowMonths) {
    const end = new Date(acquisition.acquiredAt)
    end.setUTCMonth(end.getUTCMonth() + policy.repeatWindowMonths)
    if (new Date(`${payment.paymentDate}T00:00:00.000Z`) > end) return { created: [], skipped: 'outside_repeat_window' }
  }

  const base = commissionableBaseCents(toCents(payment.amount), toCents(invoice.subtotal), toCents(invoice.totalAmount))
  const amount = commissionCents(base, toThousandths(policy.ratePercent))
  if (amount <= 0n) return { created: [], skipped: 'zero_amount' }

  const status = acquisition.attributionStatus === 'review_required' ? 'pending_eligibility' : 'estimated'
  const inserted = await tx.insert(commissions).values({
    workspaceId, paymentId, invoiceId: invoice.id, projectId, clientId, kind, recipientUserId, policyId: policy.id,
    ratePercent: policy.ratePercent, basis: policy.basis, baseAmount: fromCents(base), amount: fromCents(amount),
    currency: payment.currency, status,
    statusNote: status === 'pending_eligibility' ? 'Waiting for a manager to confirm who is credited for this client' : null,
  }).onConflictDoNothing().returning()
  if (!inserted.length) return { created: [], skipped: 'already_accrued' }
  await tx.insert(commissionEvents).values({
    workspaceId, commissionId: inserted[0].id, fromStatus: null, toStatus: status, actorUserId: null,
    note: `Accrued from payment ${paymentId} at ${policy.ratePercent}% of ${fromCents(base)}`,
  })
  return { created: inserted }
}

/**
 * Records who won a client, once, at the first conversion. The credited person is whoever owned the lead when it
 * was entered (reassignments do not move credit by themselves). If any ownership change on the lead was flagged
 * for commission review, the record stays "review_required" until a manager resolves it, and commissions wait.
 */
export async function recordClientAcquisition(tx: any, args: { workspaceId: string; clientId: string; leadId: string; firstProjectId: string; fallbackOwnerUserId: string }) {
  const [existing] = await tx.select({ id: clientAcquisitions.id }).from(clientAcquisitions)
    .where(and(eq(clientAcquisitions.workspaceId, args.workspaceId), eq(clientAcquisitions.clientId, args.clientId))).limit(1)
  if (existing) return null
  const events = await tx.select().from(salesLeadOwnershipEvents).where(and(
    eq(salesLeadOwnershipEvents.workspaceId, args.workspaceId),
    or(eq(salesLeadOwnershipEvents.leadId, args.leadId), eq(salesLeadOwnershipEvents.relatedLeadId, args.leadId)),
  )).orderBy(salesLeadOwnershipEvents.createdAt)
  const created = events.find((e: { eventType: string; leadId: string }) => e.eventType === 'created' && e.leadId === args.leadId)
  const [lead] = await tx.select({ ownerUserId: salesLeads.ownerUserId }).from(salesLeads)
    .where(and(eq(salesLeads.workspaceId, args.workspaceId), eq(salesLeads.id, args.leadId))).limit(1)
  const acquirer: string = created?.toOwnerUserId ?? lead?.ownerUserId ?? args.fallbackOwnerUserId
  const needsReview = events.some((e: { commissionAttribution: string }) => e.commissionAttribution === 'review_required')
  const [row] = await tx.insert(clientAcquisitions).values({
    workspaceId: args.workspaceId, clientId: args.clientId, leadId: args.leadId, acquirerUserId: acquirer,
    accountManagerUserId: acquirer, firstProjectId: args.firstProjectId,
    attributionStatus: needsReview ? 'review_required' : 'confirmed',
  }).onConflictDoNothing().returning()
  return row ?? null
}

export const sumByStatusSql = sql`coalesce(sum(${commissions.amount}), 0)::text`
