import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { companySubscriptions, memberships, notifications, platformInvoices, platformPlans, platformSettings, users, workspaces } from '../db/app-schema'
import { isDeliverableAddress } from '../jobs/email'
import { enqueue } from '../jobs/queue'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * What Refay Management bills each company for its plan. One invoice per company per period, then paid or voided (never edited, never deleted). This is the
 * platform's own bookkeeping: it records what is owed and what was received; it does not charge a card. By default everything is manual (create, send, mark
 * paid). With automatic billing on, a daily pass creates the invoices that are coming up, ends trials, and marks a subscription past due when an invoice has
 * been unpaid for a week after its due date.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY = 86_400_000
export const DUE_DAYS = 14
export const LEAD_DAYS = 7
export const PAST_DUE_AFTER_DAYS = 7
const AUTO = 'auto_billing'
const AUTO_LAST_DAY = 'auto_billing_last_day'
const PAY_HOW = 'payment_instructions'

const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (s: string) => new Date(`${s}T00:00:00Z`)
export const addDays = (s: string, n: number) => iso(new Date(utc(s).getTime() + n * DAY))
/** One month or one year after a date, keeping the day where it exists (Jan 31 + 1 month = Feb 28/29). */
export function addInterval(s: string, interval: 'month' | 'year'): string {
  const [y, m, d] = s.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + (interval === 'month' ? 1 : 12), 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return iso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))))
}
const periodEnd = (start: string, interval: 'month' | 'year') => addDays(addInterval(start, interval), -1)

export async function autoBillingOn(): Promise<boolean> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, AUTO)).limit(1)
  return (row?.value as { enabled?: boolean } | undefined)?.enabled === true
}

/** How a company should pay (bank details, a payment link): written once by the platform and shown on invoices, in emails and to the company's owners. */
export async function getPaymentInstructions(): Promise<string> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, PAY_HOW)).limit(1)
  return typeof (row?.value as { text?: string } | undefined)?.text === 'string' ? (row!.value as { text: string }).text : ''
}

export async function setPaymentInstructions(actor: PlatformIdentity, text: unknown) {
  if (typeof text !== 'string') throw new PlatformActionError(400, 'Write how companies should pay')
  const clean = text.replace(/\r/g, '').trim().slice(0, 1000)
  await db.transaction(async (tx: any) => {
    const now = new Date()
    await tx.insert(platformSettings).values({ key: PAY_HOW, value: { text: clean }, updatedByUserId: actor.userId, updatedAt: now })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: { text: clean }, updatedByUserId: actor.userId, updatedAt: now } })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.payment_instructions_changed', targetType: 'setting', targetId: PAY_HOW, details: { length: clean.length } }, tx)
  })
  return { text: clean }
}

export async function setAutoBilling(actor: PlatformIdentity, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new PlatformActionError(400, 'Say whether automatic billing is on or off')
  const before = await autoBillingOn()
  await db.transaction(async (tx: any) => {
    const now = new Date()
    await tx.insert(platformSettings).values({ key: AUTO, value: { enabled }, updatedByUserId: actor.userId, updatedAt: now })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: { enabled }, updatedByUserId: actor.userId, updatedAt: now } })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.auto_billing_changed', targetType: 'setting', targetId: AUTO, details: { from: before, to: enabled } }, tx)
  })
  return { enabled }
}

interface Sub { id: string; workspaceId: string; planId: string; status: string; priceAmount: string; currency: string; billingInterval: 'month' | 'year'; startedOn: string; trialEndsOn: string | null }

/** The period the next invoice would cover, or why there is none. The first invoice covers the CURRENT period; nothing is billed for the past. */
export function nextPeriod(sub: Sub, lastPeriodEnd: string | null, today: string): { start: string; end: string } | { blocked: string } {
  if (sub.status === 'cancelled') return { blocked: 'The subscription has ended' }
  if (Number(sub.priceAmount) <= 0) return { blocked: 'Nothing to bill: the price is zero' }
  if (sub.status === 'trialing' && (!sub.trialEndsOn || sub.trialEndsOn > today)) return { blocked: sub.trialEndsOn ? `Still in trial until ${sub.trialEndsOn}` : 'Still in trial' }
  let start: string
  if (lastPeriodEnd) start = addDays(lastPeriodEnd, 1)
  else {
    start = sub.status === 'trialing' && sub.trialEndsOn ? sub.trialEndsOn : sub.startedOn
    while (addInterval(start, sub.billingInterval) <= today) start = addInterval(start, sub.billingInterval)
  }
  return { start, end: periodEnd(start, sub.billingInterval) }
}

async function numberFor(tx: any, year: number): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('platform-invoice-number'))`)
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(platformInvoices).where(sql`${platformInvoices.invoiceNumber} like ${`INV-${year}-%`}`)
  return `INV-${year}-${String(n + 1).padStart(5, '0')}`
}

async function lastPeriodEndOf(tx: any, workspaceId: string): Promise<string | null> {
  const [row] = await tx.select({ end: sql<string | null>`max(${platformInvoices.periodEnd})::text` }).from(platformInvoices).where(and(eq(platformInvoices.workspaceId, workspaceId), sql`${platformInvoices.status} <> 'void'`))
  return row?.end ?? null
}

/** Tells the company's owners and admins in the app that an invoice has been issued. A failure here never undoes the invoice. */
async function noticeInvoiceIssued(invoice: typeof platformInvoices.$inferSelect) {
  try {
    const people = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.workspaceId, invoice.workspaceId), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin']))) as Array<{ userId: string }>
    if (!people.length) return
    await db.insert(notifications).values(people.map((p) => ({ workspaceId: invoice.workspaceId, recipientUserId: p.userId, type: 'platform_invoice', title: `New invoice ${invoice.invoiceNumber}`, body: `${invoice.amount} ${invoice.currency} for ${invoice.planName}, due ${invoice.dueOn}. See Settings, Plan and billing.`, entityType: 'platform_invoice', entityId: invoice.id })))
  } catch (error) { console.error('[billing] could not notify the owners', error instanceof Error ? error.message : error) }
}

/** Creates the next invoice for a company. `actor` is null for the automatic run. */
export async function createInvoice(actor: PlatformIdentity | null, workspaceId: string, now = new Date()) {
  const invoice = await createInvoiceRecord(actor, workspaceId, now)
  await noticeInvoiceIssued(invoice)
  return invoice
}

async function createInvoiceRecord(actor: PlatformIdentity | null, workspaceId: string, now: Date) {
  if (!UUID.test(workspaceId)) throw new PlatformActionError(404, 'Company not found')
  const today = iso(now)
  try {
    return await db.transaction(async (tx: any) => {
      const [sub] = await tx.select({
        id: companySubscriptions.id, workspaceId: companySubscriptions.workspaceId, planId: companySubscriptions.planId, status: companySubscriptions.status, priceAmount: companySubscriptions.priceAmount,
        currency: companySubscriptions.currency, billingInterval: companySubscriptions.billingInterval, startedOn: companySubscriptions.startedOn, trialEndsOn: companySubscriptions.trialEndsOn, planName: platformPlans.name,
      }).from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).where(eq(companySubscriptions.workspaceId, workspaceId)).for('update', { of: companySubscriptions }).limit(1)
      if (!sub) throw new PlatformActionError(409, 'This company has no subscription to bill. Put it on a plan first.')
      const [company] = await tx.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
      if (company?.status !== 'active') throw new PlatformActionError(409, 'Only an active company can be billed')
      const period = nextPeriod(sub as Sub, await lastPeriodEndOf(tx, workspaceId), today)
      if ('blocked' in period) throw new PlatformActionError(409, period.blocked)
      if (period.start > addDays(today, LEAD_DAYS)) throw new PlatformActionError(409, `The next invoice is not due until ${period.start}`)
      const number = await numberFor(tx, now.getUTCFullYear())
      const [invoice] = await tx.insert(platformInvoices).values({
        workspaceId, subscriptionId: sub.id, invoiceNumber: number, planName: sub.planName, periodStart: period.start, periodEnd: period.end, amount: sub.priceAmount, currency: sub.currency,
        issuedOn: today, dueOn: addDays(today, DUE_DAYS), createdByUserId: actor?.userId ?? null,
      }).returning()
      await tx.update(companySubscriptions).set({ renewsOn: addDays(period.end, 1), updatedAt: new Date() }).where(eq(companySubscriptions.id, sub.id))
      await appendPlatformEvent({ actorUserId: actor?.userId ?? null, actorRole: actor?.role ?? null, action: 'platform.invoice_created', targetType: 'company', targetId: workspaceId, reason: actor ? null : 'Automatic billing run', details: { invoiceId: invoice.id, number, amount: sub.priceAmount, currency: sub.currency, period: `${period.start} to ${period.end}` } }, tx)
      return invoice
    })
  } catch (error: any) {
    if (error?.cause?.code === '23505' || /unique/i.test(String(error?.cause?.message ?? error?.message))) throw new PlatformActionError(409, 'That period has already been invoiced')
    throw error
  }
}

async function loadOpen(tx: any, id: string) {
  if (!UUID.test(id)) throw new PlatformActionError(404, 'Invoice not found')
  const [invoice] = await tx.select().from(platformInvoices).where(eq(platformInvoices.id, id)).for('update').limit(1)
  if (!invoice) throw new PlatformActionError(404, 'Invoice not found')
  return invoice as typeof platformInvoices.$inferSelect
}

export async function markPaid(actor: PlatformIdentity, id: string, body: Record<string, unknown>, now = new Date()) {
  const today = iso(now)
  const paidOn = body.paidOn === undefined || body.paidOn === '' ? today : body.paidOn
  if (typeof paidOn !== 'string' || !DATE.test(paidOn) || Number.isNaN(Date.parse(paidOn))) throw new PlatformActionError(400, 'The payment date must look like 2026-12-31')
  if (paidOn > today) throw new PlatformActionError(400, 'The payment date cannot be in the future')
  const method = typeof body.method === 'string' ? body.method.trim().slice(0, 40) : ''
  const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 80) : ''
  return db.transaction(async (tx: any) => {
    const invoice = await loadOpen(tx, id)
    if (invoice.status !== 'open') throw new PlatformActionError(409, `This invoice is already ${invoice.status}`)
    if (paidOn < invoice.issuedOn) throw new PlatformActionError(400, 'The payment date cannot be before the invoice was issued')
    const [paid] = await tx.update(platformInvoices).set({ status: 'paid', paidOn, paymentMethod: method || null, paymentReference: reference || null, updatedAt: new Date() }).where(eq(platformInvoices.id, id)).returning()
    // Paying what was overdue puts the subscription back in good standing, unless something else is still overdue.
    const [stillLate] = await tx.select({ n: sql<number>`count(*)::int` }).from(platformInvoices).where(and(eq(platformInvoices.workspaceId, invoice.workspaceId), eq(platformInvoices.status, 'open'), lt(platformInvoices.dueOn, today)))
    if (stillLate.n === 0) await tx.update(companySubscriptions).set({ status: 'active', updatedAt: new Date() }).where(and(eq(companySubscriptions.workspaceId, invoice.workspaceId), eq(companySubscriptions.status, 'past_due')))
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.invoice_paid', targetType: 'company', targetId: invoice.workspaceId, details: { invoiceId: id, number: invoice.invoiceNumber, amount: invoice.amount, currency: invoice.currency, paidOn, method: method || null, reference: reference || null } }, tx)
    return paid
  })
}

export async function voidInvoice(actor: PlatformIdentity, id: string, reason: unknown) {
  const why = typeof reason === 'string' ? reason.trim().slice(0, 300) : ''
  if (why.length < 3) throw new PlatformActionError(400, 'Say why the invoice is cancelled')
  return db.transaction(async (tx: any) => {
    const invoice = await loadOpen(tx, id)
    if (invoice.status !== 'open') throw new PlatformActionError(409, invoice.status === 'paid' ? 'A paid invoice cannot be cancelled' : 'This invoice is already cancelled')
    const [voided] = await tx.update(platformInvoices).set({ status: 'void', voidReason: why, updatedAt: new Date() }).where(eq(platformInvoices.id, id)).returning()
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.invoice_voided', targetType: 'company', targetId: invoice.workspaceId, reason: why, details: { invoiceId: id, number: invoice.invoiceNumber } }, tx)
    return voided
  })
}

/** Emails the invoice (or, when it is overdue, a reminder) to the company's owners. */
export async function sendInvoice(actor: PlatformIdentity, id: string, now = new Date()) {
  const today = iso(now)
  const [invoice] = UUID.test(id) ? await db.select().from(platformInvoices).where(eq(platformInvoices.id, id)).limit(1) : []
  if (!invoice) throw new PlatformActionError(404, 'Invoice not found')
  if (invoice.status !== 'open') throw new PlatformActionError(409, invoice.status === 'paid' ? 'This invoice is already paid' : 'This invoice is cancelled')
  const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, invoice.workspaceId)).limit(1)
  const owners = await db.select({ id: users.id, email: users.email }).from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(and(eq(memberships.workspaceId, invoice.workspaceId), eq(memberships.role, 'owner'), eq(memberships.status, 'active'), eq(users.status, 'active'))) as Array<{ id: string; email: string }>
  const to = owners.filter((o) => isDeliverableAddress(o.email))
  if (to.length === 0) throw new PlatformActionError(409, 'This company has no owner with a valid email address')
  const instructions = await getPaymentInstructions()
  const late = invoice.dueOn < today
  const subject = `${late ? 'Payment overdue: ' : ''}Invoice ${invoice.invoiceNumber} from Refay Management`
  const text = [
    `Invoice ${invoice.invoiceNumber} for ${company?.name ?? 'your company'}`, '',
    `Plan: ${invoice.planName}`, `Period: ${invoice.periodStart} to ${invoice.periodEnd}`, `Amount: ${invoice.amount} ${invoice.currency}`, `Due: ${invoice.dueOn}${late ? ' (this is now overdue)' : ''}`, '',
    ...(instructions ? ['How to pay:', instructions, ''] : []), 'Please pay by the due date and reply to this email with the payment reference so we can mark it paid.', '', 'Refay Management',
  ].join('\n')
  for (const o of to) await enqueue({ kind: 'plain_email', dedupeKey: `platform-invoice:${id}:${o.id}:${today}`, payload: { to: o.email, subject, text } })
  await db.update(platformInvoices).set({ lastSentAt: now, updatedAt: now }).where(eq(platformInvoices.id, id))
  await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.invoice_sent', targetType: 'company', targetId: invoice.workspaceId, details: { invoiceId: id, number: invoice.invoiceNumber, recipients: to.length, reminder: late } })
  return { sent: to.length }
}

type MoneyByCurrency = Array<{ currency: string; amount: string }>
const sumBy = (rows: Array<{ currency: string; amount: string }>): MoneyByCurrency => {
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.currency, Math.round(((m.get(r.currency) ?? 0) + Number(r.amount)) * 100) / 100)
  return [...m.entries()].sort().map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) }))
}

export async function getBilling(now = new Date()) {
  const today = iso(now)
  const rows = await db.select({ inv: platformInvoices, company: workspaces.name }).from(platformInvoices).innerJoin(workspaces, eq(workspaces.id, platformInvoices.workspaceId)).orderBy(desc(platformInvoices.issuedOn), desc(platformInvoices.invoiceNumber)).limit(300) as Array<{ inv: typeof platformInvoices.$inferSelect; company: string }>
  const invoices = rows.map(({ inv, company }) => {
    const overdue = inv.status === 'open' && inv.dueOn < today
    return { id: inv.id, number: inv.invoiceNumber, companyId: inv.workspaceId, company, plan: inv.planName, periodStart: inv.periodStart, periodEnd: inv.periodEnd, amount: inv.amount, currency: inv.currency, status: inv.status, overdue, daysLate: overdue ? Math.round((utc(today).getTime() - utc(inv.dueOn).getTime()) / DAY) : 0, issuedOn: inv.issuedOn, dueOn: inv.dueOn, paidOn: inv.paidOn, paymentMethod: inv.paymentMethod, paymentReference: inv.paymentReference, voidReason: inv.voidReason, lastSentAt: inv.lastSentAt }
  })
  const open = invoices.filter((i) => i.status === 'open')
  const monthAgo = addDays(today, -30)

  const subs = await db.select({
    id: companySubscriptions.id, workspaceId: companySubscriptions.workspaceId, planId: companySubscriptions.planId, status: companySubscriptions.status, priceAmount: companySubscriptions.priceAmount, currency: companySubscriptions.currency,
    billingInterval: companySubscriptions.billingInterval, startedOn: companySubscriptions.startedOn, trialEndsOn: companySubscriptions.trialEndsOn, plan: platformPlans.name, company: workspaces.name, companyStatus: workspaces.status,
  }).from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).innerJoin(workspaces, eq(workspaces.id, companySubscriptions.workspaceId)).where(sql`${companySubscriptions.status} <> 'cancelled'`) as Array<Sub & { plan: string; company: string; companyStatus: string }>
  const lastEnds = new Map<string, string>()
  if (subs.length) {
    const ends = await db.select({ workspaceId: platformInvoices.workspaceId, end: sql<string>`max(${platformInvoices.periodEnd})::text` }).from(platformInvoices).where(and(inArray(platformInvoices.workspaceId, subs.map((s) => s.workspaceId)), sql`${platformInvoices.status} <> 'void'`)).groupBy(platformInvoices.workspaceId) as Array<{ workspaceId: string; end: string }>
    for (const e of ends) lastEnds.set(e.workspaceId, e.end)
  }
  const upcoming: Array<Record<string, unknown>> = []
  const trials: Array<Record<string, unknown>> = []
  for (const s of subs) {
    if (s.status === 'trialing' && s.trialEndsOn && s.trialEndsOn <= addDays(today, 14)) trials.push({ companyId: s.workspaceId, company: s.company, plan: s.plan, trialEndsOn: s.trialEndsOn, ended: s.trialEndsOn <= today })
    if (s.companyStatus !== 'active') continue
    const p = nextPeriod(s, lastEnds.get(s.workspaceId) ?? null, today)
    if ('blocked' in p) continue
    if (p.start <= addDays(today, 30)) upcoming.push({ companyId: s.workspaceId, company: s.company, plan: s.plan, amount: s.priceAmount, currency: s.currency, periodStart: p.start, periodEnd: p.end, canInvoiceNow: p.start <= addDays(today, LEAD_DAYS) })
  }
  upcoming.sort((a, b) => String(a.periodStart).localeCompare(String(b.periodStart)))
  return {
    autoBilling: await autoBillingOn(), dueDays: DUE_DAYS, paymentInstructions: await getPaymentInstructions(),
    summary: {
      outstanding: sumBy(open), overdue: sumBy(open.filter((i) => i.overdue)), overdueCount: open.filter((i) => i.overdue).length, openCount: open.length,
      paidLast30Days: sumBy(invoices.filter((i) => i.status === 'paid' && i.paidOn && i.paidOn >= monthAgo)),
    },
    invoices, upcoming, trials,
  }
}

/** The daily automatic pass (only when automatic billing is on): invoice what is coming up, end trials that were invoiced, mark long-unpaid subscriptions past due. */
export async function runAutoBilling(now = new Date(), opts: { only?: string[] } = {}): Promise<{ invoiced: number; pastDue: number }> {
  const result = { invoiced: 0, pastDue: 0 }
  if (!(await autoBillingOn())) return result
  const today = iso(now)
  const [last] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, AUTO_LAST_DAY)).limit(1)
  if (!opts.only && (last?.value as { day?: string } | undefined)?.day === today) return result
  if (!opts.only) await db.insert(platformSettings).values({ key: AUTO_LAST_DAY, value: { day: today }, updatedAt: now }).onConflictDoUpdate({ target: platformSettings.key, set: { value: { day: today }, updatedAt: now } })

  const subs = await db.select({ workspaceId: companySubscriptions.workspaceId, status: companySubscriptions.status }).from(companySubscriptions).innerJoin(workspaces, eq(workspaces.id, companySubscriptions.workspaceId)).where(and(sql`${companySubscriptions.status} <> 'cancelled'`, eq(workspaces.status, 'active'), opts.only ? inArray(companySubscriptions.workspaceId, opts.only) : sql`true`)) as Array<{ workspaceId: string; status: string }>
  for (const s of subs) {
    try {
      await createInvoice(null, s.workspaceId, now)
      result.invoiced++
      // A trial that has ended and been invoiced is now a paying subscription.
      await db.update(companySubscriptions).set({ status: 'active', updatedAt: new Date() }).where(and(eq(companySubscriptions.workspaceId, s.workspaceId), eq(companySubscriptions.status, 'trialing')))
    } catch (error) { if (!(error instanceof PlatformActionError)) console.error('[billing] could not invoice', s.workspaceId, error instanceof Error ? error.message : error) }
  }
  const late = await db.select({ workspaceId: platformInvoices.workspaceId }).from(platformInvoices).where(and(eq(platformInvoices.status, 'open'), lt(platformInvoices.dueOn, addDays(today, -PAST_DUE_AFTER_DAYS)), opts.only ? inArray(platformInvoices.workspaceId, opts.only) : sql`true`)) as Array<{ workspaceId: string }>
  for (const w of new Set(late.map((l) => l.workspaceId))) {
    const rows = await db.update(companySubscriptions).set({ status: 'past_due', updatedAt: new Date() }).where(and(eq(companySubscriptions.workspaceId, w), eq(companySubscriptions.status, 'active'))).returning({ id: companySubscriptions.id })
    if (rows.length) { result.pastDue++; await appendPlatformEvent({ actorUserId: null, action: 'platform.subscription_past_due', targetType: 'company', targetId: w, reason: 'Automatic billing run: an invoice has been unpaid for over a week past its due date' }) }
  }
  return result
}
