import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { platformInvoices, workspaces } from '../db/app-schema'
import { getPaymentInstructions } from '../platform/billing'
import { usageOverview } from '../platform/limits'
import { subscriptionOf } from '../platform/subscriptions'
import { invoicePdf } from './invoicePdf'

/**
 * What a company owes Refay Management for its plan, shown to the company's own owners and admins: the plan, how much of it they use, the invoices (never
 * a cancelled one), what is due, how to pay, and a PDF of each invoice. Read-only: paying is recorded by the platform. Mounted at /api/billing.
 */
export const companyBillingRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
class BillingError extends Error { constructor(public status: number, message: string) { super(message) } }

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new BillingError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new BillingError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (!['owner', 'admin'].includes(String(ctx.membershipRole).toLowerCase())) throw new BillingError(403, 'Only the owners and admins of a company can see its plan and invoices')
  return { workspaceId, ctx }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof BillingError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[billing]', message)
  return res.status(500).json({ error: fallback })
}

const day = (d = new Date()) => d.toISOString().slice(0, 10)

companyBillingRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId } = await context(req)
    const today = day()
    const [subscription, usage, rows, instructions] = await Promise.all([
      subscriptionOf(workspaceId),
      usageOverview(workspaceId),
      db.select().from(platformInvoices).where(and(eq(platformInvoices.workspaceId, workspaceId), sql`${platformInvoices.status} <> 'void'`)).orderBy(desc(platformInvoices.issuedOn), desc(platformInvoices.invoiceNumber)).limit(100) as Promise<Array<typeof platformInvoices.$inferSelect>>,
      getPaymentInstructions(),
    ])
    const invoices = rows.map((i) => ({ id: i.id, number: i.invoiceNumber, plan: i.planName, periodStart: i.periodStart, periodEnd: i.periodEnd, amount: i.amount, currency: i.currency, status: i.status, issuedOn: i.issuedOn, dueOn: i.dueOn, paidOn: i.paidOn, overdue: i.status === 'open' && i.dueOn < today }))
    const owed = new Map<string, number>()
    for (const i of invoices) if (i.status === 'open') owed.set(i.currency, Math.round(((owed.get(i.currency) ?? 0) + Number(i.amount)) * 100) / 100)
    const mine = usage.companies[0] ?? null
    res.json({
      plan: subscription ? { name: subscription.planName, status: subscription.status, price: subscription.priceAmount, currency: subscription.currency, interval: subscription.billingInterval, startedOn: subscription.startedOn, trialEndsOn: subscription.trialEndsOn, renewsOn: subscription.renewsOn } : null,
      usage: mine ? { seats: mine.seats, storage: mine.storage, limitsEnforced: usage.enforced } : null,
      invoices, owed: [...owed.entries()].map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })), overdueCount: invoices.filter((i) => i.overdue).length,
      howToPay: instructions,
    })
  } catch (error) { fail(res, error, 'Could not load the plan and invoices') }
})

companyBillingRoutes.get('/invoices/:id/pdf', async (req, res) => {
  try {
    const { workspaceId } = await context(req)
    const [invoice] = UUID.test(req.params.id) ? await db.select().from(platformInvoices).where(and(eq(platformInvoices.id, req.params.id), eq(platformInvoices.workspaceId, workspaceId), sql`${platformInvoices.status} <> 'void'`)).limit(1) : []
    if (!invoice) throw new BillingError(404, 'Invoice not found')
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const pdf = invoicePdf({ invoiceNumber: invoice.invoiceNumber, company: company?.name ?? 'Company', plan: invoice.planName, periodStart: invoice.periodStart, periodEnd: invoice.periodEnd, amount: invoice.amount, currency: invoice.currency, issuedOn: invoice.issuedOn, dueOn: invoice.dueOn, status: invoice.status, paidOn: invoice.paidOn, paymentMethod: invoice.paymentMethod, paymentReference: invoice.paymentReference }, await getPaymentInstructions())
    await recordAudit(req, { workspaceId, action: 'billing.invoice_downloaded', entityType: 'platform_invoice', entityId: invoice.id, after: { number: invoice.invoiceNumber } })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoiceNumber}.pdf"`)
    res.send(pdf)
  } catch (error) { fail(res, error, 'Could not make the invoice') }
})
