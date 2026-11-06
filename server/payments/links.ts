import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  deliveries, financeInvoices, financePayments, invoicePaymentLinks, paymentMovements, projectAccess, projects, projectSettings, users, workspaces,
} from '../db/app-schema'
import { enqueue } from '../jobs/queue'
import { notifyUsers } from '../communications/routes'
import { notifyHolders } from '../communications/activity'
import { recordSystemAudit } from '../audit/auditLog'

/**
 * Getting paid through a payment link, and everything that follows a payment.
 *
 * A link is just an address the client opens: a Stripe page made here, or the link of any other gateway pasted in. The client pays
 * however that page allows. When the gateway tells us (a signed webhook) the payment is recorded against the invoice, the people
 * involved are told what was paid and what is left, and a project waiting for its deposit starts by itself. Nothing is invented:
 * a payment is only applied when it names the link or invoice it belongs to, in the invoice's currency, and never twice.
 */

type InvoiceRow = typeof financeInvoices.$inferSelect
type PaymentRow = typeof financePayments.$inferSelect

const cents = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 100)
const fixed = (c: number) => (c / 100).toFixed(2)
export const moneyText = (value: string | number, currency: string) => `${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
export const owingOf = (invoice: Pick<InvoiceRow, 'totalAmount' | 'paidAmount'>) => Math.max(0, cents(invoice.totalAmount) - cents(invoice.paidAmount))

const OPEN_STATUS = sql`not in ('draft', 'void', 'cancelled', 'paid')`

/** Active client contacts of a project: the people who hear about its money and its deliveries. */
export async function clientUsersOfProject(projectId: string): Promise<string[]> {
  const rows = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, projectId), eq(projectAccess.accessRole, 'client')))
  return rows.map((r: { userId: string }) => r.userId)
}

async function managersOfProject(projectId: string): Promise<string[]> {
  const rows = await db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, projectId), eq(projectAccess.accessRole, 'manager')))
  return rows.map((r: { userId: string }) => r.userId)
}

/** What each currency still owes on a project's open invoices (nothing for a project that is fully paid). */
export async function owingOnProject(workspaceId: string, projectId: string): Promise<Array<{ currency: string; amount: string; invoices: string[] }>> {
  const rows = await db.select().from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), eq(financeInvoices.projectId, projectId), sql`${financeInvoices.status} ${OPEN_STATUS}`)) as InvoiceRow[]
  const by = new Map<string, { currency: string; total: number; invoices: string[] }>()
  for (const invoice of rows) {
    const owing = owingOf(invoice)
    if (owing <= 0) continue
    const entry = by.get(invoice.currency) ?? { currency: invoice.currency, total: 0, invoices: [] }
    entry.total += owing
    entry.invoices.push(invoice.invoiceNumber)
    by.set(invoice.currency, entry)
  }
  return Array.from(by.values()).sort((a, b) => a.currency.localeCompare(b.currency)).map((e) => ({ currency: e.currency, amount: fixed(e.total), invoices: e.invoices }))
}

/** One text message per person, when the company has turned texts on. A person with no phone number is skipped by the job itself. */
export async function queueClientTexts(workspaceId: string, userIds: string[], text: string, dedupeKey: string): Promise<number> {
  const [settings] = await db.select({ on: projectSettings.smsClients }).from(projectSettings).where(eq(projectSettings.workspaceId, workspaceId)).limit(1)
  if (!settings?.on) return 0
  let queued = 0
  for (const userId of userIds) {
    if (await enqueue({ workspaceId, kind: 'sms', dedupeKey: `${dedupeKey}:${userId}`, payload: { userId, text } })) queued++
  }
  return queued
}

/** An in-app notice and an email to the project's client contacts (and a text when switched on). */
export async function noticeToClients(workspaceId: string, projectId: string, notice: { title: string; body: string; emailSubject?: string; emailText?: string; emailFooter?: string; text?: string; dedupeKey: string; entityType?: string; entityId?: string }) {
  const clientIds = await clientUsersOfProject(projectId)
  for (const userId of clientIds) {
    await enqueue({
      workspaceId, kind: 'client_notify', dedupeKey: `${notice.dedupeKey}:${userId}`,
      payload: {
        recipientUserIds: [userId], projectId, inApp: true, email: true, type: 'payment', title: notice.title, body: notice.body,
        emailSubject: notice.emailSubject ?? notice.title, emailText: notice.emailText ?? notice.body, emailFooter: notice.emailFooter,
        entityType: notice.entityType, entityId: notice.entityId,
      },
    })
  }
  if (notice.text) await queueClientTexts(workspaceId, clientIds, notice.text, `sms:${notice.dedupeKey}`)
  return clientIds.length
}

export async function activeLinks(workspaceId: string, invoiceId: string) {
  return db.select().from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.workspaceId, workspaceId), eq(invoicePaymentLinks.invoiceId, invoiceId), eq(invoicePaymentLinks.status, 'active'))).orderBy(asc(invoicePaymentLinks.createdAt)) as Promise<Array<typeof invoicePaymentLinks.$inferSelect>>
}

/**
 * Everything that follows money arriving on an invoice. Safe to call after any recorded payment; it only reads and notifies, apart from
 * closing the invoice's payment links and starting a project whose deposit has now arrived. A failure here never undoes the payment.
 */
export async function afterInvoicePayment(workspaceId: string, invoice: InvoiceRow, payment: PaymentRow, options: { notifyFinance?: boolean } = {}) {
  const owing = owingOf(invoice)
  const paidText = moneyText(payment.amount, invoice.currency)
  const [project] = invoice.projectId ? await db.select().from(projects).where(and(eq(projects.id, invoice.projectId), eq(projects.workspaceId, workspaceId))).limit(1) : []
  const where = project ? `${project.name}: ` : ''

  // The invoice's payment links are closed once it is paid in full, and a Stripe page is switched off so it cannot collect more.
  if (owing === 0) {
    const closed = await db.update(invoicePaymentLinks).set({ status: 'paid', updatedAt: new Date() }).where(and(eq(invoicePaymentLinks.workspaceId, workspaceId), eq(invoicePaymentLinks.invoiceId, invoice.id), eq(invoicePaymentLinks.status, 'active'))).returning() as Array<typeof invoicePaymentLinks.$inferSelect>
    for (const link of closed) await switchOffStripeLink(link).catch((error) => console.error('[stripe] could not switch off a paid invoice link', error instanceof Error ? error.message : error))
  }

  const headline = owing === 0 ? `${where}invoice ${invoice.invoiceNumber} is paid in full (${paidText} received)` : `${where}${paidText} received on invoice ${invoice.invoiceNumber}; ${moneyText(fixed(owing), invoice.currency)} is left to pay`
  const staff = project ? await managersOfProject(project.id) : []
  const notice = { type: 'payment', title: owing === 0 ? 'Invoice paid in full' : 'Payment received', body: headline, entityType: 'invoice', entityId: invoice.id }
  if (staff.length) await notifyUsers(workspaceId, staff, notice)
  if (options.notifyFinance) await notifyHolders(workspaceId, ['finance.manage'], null, notice)

  if (project) {
    const body = owing === 0 ? `Thank you. Invoice ${invoice.invoiceNumber} is paid in full (${paidText} received).` : `We received ${paidText} for invoice ${invoice.invoiceNumber}. ${moneyText(fixed(owing), invoice.currency)} is left to pay.`
    await noticeToClients(workspaceId, project.id, {
      title: owing === 0 ? 'Your invoice is paid in full' : 'We received your payment', body, emailSubject: owing === 0 ? `Invoice ${invoice.invoiceNumber} is paid in full` : `Payment received for invoice ${invoice.invoiceNumber}`,
      emailText: `${project.name}\n${body}`, emailFooter: 'This is a receipt for your records. Your project portal shows every invoice and payment', text: `${body}`.slice(0, 300),
      dedupeKey: `payment-notice:${payment.id}`, entityType: 'invoice', entityId: invoice.id,
    })
    const { autoActivateProject } = await import('../projects/operations')
    const started = await autoActivateProject(workspaceId, project.id, payment.recordedByUserId)
    if (started.activated) {
      const due = started.dueDate ? ` Delivery is planned for ${started.dueDate}.` : ''
      await notifyUsers(workspaceId, staff, { type: 'job', title: 'Project started: payment received', body: `${project.name} is now active.${due}`, entityType: 'project', entityId: project.id })
      await noticeToClients(workspaceId, project.id, {
        title: 'Your project has started', body: `${project.name} is now active.${due}`, emailFooter: 'You can follow progress and review deliveries in your project portal',
        text: `${project.name} has started.${due}`.slice(0, 300), dedupeKey: `project-started:${project.id}`, entityType: 'project', entityId: project.id,
      })
    }
  }
}

/** Best effort: a Stripe payment page is switched off once the invoice is paid, so it cannot collect more. */
async function switchOffStripeLink(link: typeof invoicePaymentLinks.$inferSelect) {
  if (link.provider !== 'stripe' || !link.externalRef?.startsWith('plink_') || !process.env.STRIPE_SECRET_KEY) return
  const { stripe } = await import('../stripe/client')
  await stripe.paymentLinks.update(link.externalRef, { active: false })
}

export interface GatewayPayment {
  workspaceId: string
  invoiceId: string
  amount: string
  currency: string
  /** The gateway's own id for the payment; the same one is never applied twice. */
  externalRef: string
  method?: string | null
  provider: string
  feeAmount?: string | null
  paidOn?: string
  accountId?: string | null
}

export type GatewayResult =
  | { status: 'applied'; payment: PaymentRow; invoice: InvoiceRow; owing: string; overpaid: string | null }
  | { status: 'duplicate' }
  | { status: 'needs_review'; reason: string }

const asInvoiceMethod = (method: string | null | undefined): 'credit_card' | 'ach_debit' | 'wire_transfer' => {
  const m = (method ?? '').toLowerCase()
  if (m.includes('card')) return 'credit_card'
  if (m.includes('ach') || m.includes('us_bank')) return 'ach_debit'
  return 'wire_transfer'
}

/**
 * Applies one payment that a gateway reported. Anything that does not fit (another currency, an invoice that is already paid, a
 * void invoice) is NOT applied: finance is told and decides, because the money has arrived and must not vanish silently.
 * More than the invoice still owes is applied up to what is owed, and finance is told about the extra.
 */
export async function applyGatewayPayment(input: GatewayPayment): Promise<GatewayResult> {
  const { workspaceId } = input
  const review = async (reason: string): Promise<GatewayResult> => {
    await notifyHolders(workspaceId, ['finance.manage'], null, { type: 'payment', title: 'A payment needs your attention', body: `${moneyText(input.amount, input.currency)} came in through ${input.provider} (${input.externalRef}): ${reason}`.slice(0, 480), entityType: 'invoice', entityId: input.invoiceId })
    return { status: 'needs_review', reason }
  }
  const [existing] = await db.select({ id: financePayments.id }).from(financePayments).where(and(eq(financePayments.workspaceId, workspaceId), eq(financePayments.externalRef, input.externalRef))).limit(1)
  if (existing) return { status: 'duplicate' }
  const [invoice] = await db.select().from(financeInvoices).where(and(eq(financeInvoices.id, input.invoiceId), eq(financeInvoices.workspaceId, workspaceId))).limit(1) as [InvoiceRow | undefined]
  if (!invoice) return review('the invoice could not be found')
  if (invoice.currency !== input.currency) return review(`the invoice ${invoice.invoiceNumber} is in ${invoice.currency}, but the payment was in ${input.currency}`)
  if (['draft', 'void', 'cancelled'].includes(invoice.status)) return review(`invoice ${invoice.invoiceNumber} is ${invoice.status}`)
  const owing = owingOf(invoice)
  if (owing <= 0) return review(`invoice ${invoice.invoiceNumber} was already paid in full`)
  const paid = cents(input.amount)
  if (paid <= 0) return review('the amount is not above zero')
  const applied = Math.min(paid, owing)

  const [link] = await db.select({ createdByUserId: invoicePaymentLinks.createdByUserId }).from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.workspaceId, workspaceId), eq(invoicePaymentLinks.invoiceId, invoice.id))).limit(1)
  const userId = link?.createdByUserId ?? invoice.createdByUserId
  const { recordInvoicePaymentTx } = await import('../finance/routes')
  let result
  try {
    result = await db.transaction(async (tx: any) => recordInvoicePaymentTx(tx, {
      workspaceId, userId, invoiceNumber: invoice.invoiceNumber, amount: fixed(applied), paymentMethod: asInvoiceMethod(input.method),
      requestedAccountId: input.accountId ?? '', paymentDate: input.paidOn ?? new Date().toISOString().slice(0, 10), partial: true, externalRef: input.externalRef,
      feeOverride: input.feeAmount ? Number(input.feeAmount) : undefined,
    }))
  } catch (error) {
    // The same gateway payment arriving twice at once: the second one loses the race on the unique reference and is a duplicate.
    if ((error as { code?: string }).code === '23505' || /app_finance_payments_external_ref_unique/.test(String((error as Error)?.message))) return { status: 'duplicate' }
    return review(error instanceof Error ? error.message : 'it could not be recorded')
  }
  const overpaid = paid > applied ? fixed(paid - applied) : null
  await recordSystemAudit({
    workspaceId, action: 'invoice.payment_received_online', entityType: 'invoice_payment', entityId: result.payment.id,
    after: { invoiceNumber: invoice.invoiceNumber, amount: fixed(applied), provider: input.provider, reference: input.externalRef, ledger: result.ledger },
  })
  await afterInvoicePayment(workspaceId, result.invoice, result.payment, { notifyFinance: true }).catch((error) => console.error('[payments] follow-up failed', error instanceof Error ? error.message : error))
  if (overpaid) await notifyHolders(workspaceId, ['finance.manage'], null, { type: 'payment', title: 'A client paid more than they owed', body: `Invoice ${invoice.invoiceNumber}: ${moneyText(overpaid, invoice.currency)} more than the balance came in through ${input.provider} (${input.externalRef}). Refund it or keep it as credit.`, entityType: 'invoice', entityId: invoice.id })
  if (!result.ledger.posted) await notifyHolders(workspaceId, ['finance.manage'], null, { type: 'payment', title: 'A payment is not in the ledger yet', body: `Invoice ${invoice.invoiceNumber}: ${moneyText(fixed(applied), invoice.currency)} was recorded, but the company has no single account in ${invoice.currency} to put it in. Choose the account.`, entityType: 'invoice', entityId: invoice.id })
  return { status: 'applied', payment: result.payment, invoice: result.invoice, owing: fixed(owingOf(result.invoice)), overpaid }
}

/**
 * Payments that arrived through a connected gateway (a signed webhook) are applied by themselves when they point at an invoice that has
 * a payment link, in the right currency, naming the invoice number. Everything else stays in the finance team's list to match by hand.
 * Returns how many were applied.
 */
export async function autoApplyMovements(workspaceId: string, connection: { createdByUserId: string; defaultAccountId: string | null }, movementIds: string[]): Promise<number> {
  if (!movementIds.length) return 0
  const { postMovement } = await import('./feeds/service')
  const movements = await db.select().from(paymentMovements).where(and(eq(paymentMovements.workspaceId, workspaceId), inArray(paymentMovements.id, movementIds))) as Array<typeof paymentMovements.$inferSelect>
  let applied = 0
  for (const movement of movements) {
    try {
      if (movement.direction !== 'in' || movement.status !== 'succeeded' || movement.matchState !== 'unmatched') continue
      const reference = (movement.reference ?? '').trim()
      if (!reference) continue
      const [invoice] = await db.select().from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), eq(financeInvoices.invoiceNumber, reference))).limit(1) as [InvoiceRow | undefined]
      if (!invoice || invoice.currency !== movement.currency || ['draft', 'void', 'cancelled', 'paid'].includes(invoice.status)) continue
      if (cents(movement.amount) > owingOf(invoice)) continue
      if ((await activeLinks(workspaceId, invoice.id)).length === 0) continue
      // Already recorded from the link's own notice (the same gateway payment seen twice): just close the movement.
      const [already] = await db.select({ id: financePayments.id, invoiceId: financePayments.invoiceId }).from(financePayments).where(and(eq(financePayments.workspaceId, workspaceId), eq(financePayments.externalRef, `${movement.provider}:${movement.externalId}`))).limit(1)
      if (already) {
        await db.update(paymentMovements).set({ matchState: 'matched', invoiceId: already.invoiceId, handledByUserId: connection.createdByUserId, handledAt: new Date(), handlingNote: 'Already recorded from the payment link', updatedAt: new Date() }).where(eq(paymentMovements.id, movement.id))
        continue
      }
      if (!connection.defaultAccountId) continue
      await postMovement({ workspaceId, movementId: movement.id, userId: connection.createdByUserId, action: 'invoice', invoiceNumber: invoice.invoiceNumber, accountId: connection.defaultAccountId, allowPartial: true, note: 'Applied automatically: the payment names this invoice and it has a payment link' })
      const [fresh] = await db.select().from(financeInvoices).where(eq(financeInvoices.id, invoice.id)).limit(1) as [InvoiceRow]
      const [payment] = await db.select().from(financePayments).where(and(eq(financePayments.workspaceId, workspaceId), eq(financePayments.invoiceId, invoice.id))).orderBy(sql`${financePayments.createdAt} desc`).limit(1) as [PaymentRow]
      await recordSystemAudit({ workspaceId, action: 'invoice.payment_received_online', entityType: 'invoice_payment', entityId: payment.id, after: { invoiceNumber: invoice.invoiceNumber, amount: movement.amount, provider: movement.provider, reference: movement.externalId } })
      await afterInvoicePayment(workspaceId, fresh, payment, { notifyFinance: true })
      applied++
    } catch (error) {
      console.error('[payments] could not apply a movement automatically', movement.id, error instanceof Error ? error.message : error)
    }
  }
  return applied
}

/** Who a link email goes to: the project's client contacts, otherwise the client's address on file. */
export async function paymentLinkRecipients(workspaceId: string, invoice: InvoiceRow): Promise<string[]> {
  const addresses = new Set<string>()
  if (invoice.projectId) {
    const ids = await clientUsersOfProject(invoice.projectId)
    if (ids.length) for (const row of await db.select({ email: users.email }).from(users).where(inArray(users.id, ids)) as Array<{ email: string | null }>) if (row.email) addresses.add(row.email.toLowerCase())
  }
  if (addresses.size === 0 && invoice.clientId) {
    const { clients } = await import('../db/app-schema')
    const [client] = await db.select({ email: clients.email }).from(clients).where(and(eq(clients.id, invoice.clientId), eq(clients.workspaceId, workspaceId))).limit(1)
    if (client?.email) addresses.add(client.email.toLowerCase())
  }
  return Array.from(addresses)
}

export async function companyName(workspaceId: string): Promise<string> {
  const [row] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  return row?.name ?? 'Your supplier'
}

/** When the first delivery on each project went out, so payment reminders count from delivery. */
export async function firstDeliveries(workspaceId: string, projectIds: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>()
  if (!projectIds.length) return out
  const rows = await db.select({ projectId: deliveries.projectId, first: sql<Date>`min(${deliveries.publishedAt})` }).from(deliveries).where(and(eq(deliveries.workspaceId, workspaceId), inArray(deliveries.projectId, projectIds))).groupBy(deliveries.projectId) as Array<{ projectId: string; first: Date }>
  for (const row of rows) out.set(row.projectId, new Date(row.first))
  return out
}
