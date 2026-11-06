import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import {
  agreements, approvalRequests, contracts, distributionLines, distributions, entityOwnerships, entityValuations, financeAccounts, financeInvoices, journalEntries, journalLines,
  ledgerAccounts, legalDocuments, ownershipChangeRequests, projects, users, workspaces,
} from '../db/app-schema'

/**
 * The company's own dashboard, from real records only: who owns it, what it earned and spent, what it is worth (as recorded by its owners), what has
 * been paid out, what work is in hand and what is waiting for a decision. Mounted at /api/entities with the other company routes.
 *
 * What a person sees depends on their role: every employee sees the company profile and their own share, finance people see the money, and owners and
 * administrators see everyone's share and the legal side. A client contact sees none of it.
 */
export const entityDashboardRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class DashError extends Error { constructor(public status: number, message: string) { super(message) } }

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof DashError) return res.status(error.status).json({ error: error.message })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  console.error('[entity-dashboard]', fallback, message)
  return res.status(500).json({ error: fallback })
}

async function who(req: Request) {
  const workspaceId = String(req.params.workspaceId ?? '')
  if (!UUID.test(workspaceId)) throw new DashError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (ctx.membershipRole === 'client') throw new DashError(403, 'Permission denied: this area is for the company\'s own people')
  const isOwner = ctx.membershipRole === 'owner' || ctx.membershipRole === 'admin'
  const canFinance = ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage')
  const canGovern = isOwner || ctx.permissions.includes('governance.manage')
  return { workspaceId, ctx, isOwner, canFinance, canGovern }
}

const cents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100)
const money = (c: number) => (c / 100).toFixed(2)
const MONTHS = (year: number) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)

/** Income and expenses from the double-entry ledger for one year, per currency: by month and by account. Reversals and corrections net out. */
export async function profitAndLoss(workspaceId: string, year: number) {
  const from = `${year}-01-01`
  const to = `${year}-12-31`
  const rows = await db.select({
    currency: ledgerAccounts.currency, type: ledgerAccounts.accountType, code: ledgerAccounts.code, name: ledgerAccounts.name,
    month: sql<string>`to_char(${journalEntries.entryDate}, 'YYYY-MM')`,
    debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)::text`, credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)::text`,
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(and(eq(journalLines.workspaceId, workspaceId), inArray(ledgerAccounts.accountType, ['income', 'expense']), gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)))
    .groupBy(ledgerAccounts.currency, ledgerAccounts.accountType, ledgerAccounts.code, ledgerAccounts.name, sql`to_char(${journalEntries.entryDate}, 'YYYY-MM')`)
  const months = MONTHS(year)
  const byCurrency = new Map<string, { income: number; expenses: number; monthly: Map<string, { income: number; expenses: number }>; accounts: Map<string, { code: string; name: string; type: string; amount: number }> }>()
  for (const r of rows as Array<{ currency: string; type: string; code: string; name: string; month: string; debit: string; credit: string }>) {
    const c = byCurrency.get(r.currency) ?? { income: 0, expenses: 0, monthly: new Map(months.map((m) => [m, { income: 0, expenses: 0 }])), accounts: new Map() }
    const amount = r.type === 'income' ? cents(r.credit) - cents(r.debit) : cents(r.debit) - cents(r.credit)
    const m = c.monthly.get(r.month)
    if (r.type === 'income') { c.income += amount; if (m) m.income += amount } else { c.expenses += amount; if (m) m.expenses += amount }
    const a = c.accounts.get(r.code) ?? { code: r.code, name: r.name, type: r.type, amount: 0 }
    a.amount += amount
    c.accounts.set(r.code, a)
    byCurrency.set(r.currency, c)
  }
  return Array.from(byCurrency, ([currency, c]) => ({
    currency, income: money(c.income), expenses: money(c.expenses), netIncome: money(c.income - c.expenses),
    months: months.map((month) => { const m = c.monthly.get(month)!; return { month, income: money(m.income), expenses: money(m.expenses), net: money(m.income - m.expenses) } }),
    accounts: Array.from(c.accounts.values()).filter((a) => a.amount !== 0).sort((a, b) => a.code.localeCompare(b.code)).map((a) => ({ ...a, amount: money(a.amount) })),
  }))
}

/** What the company has, owes and is owed right now, per currency, from the ledger and the invoices. */
async function position(workspaceId: string) {
  const accounts = await db.select({ currency: financeAccounts.currency, balance: financeAccounts.currentBalance }).from(financeAccounts)
    .where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
  const open = await db.select({ currency: financeInvoices.currency, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, dueDate: financeInvoices.dueDate }).from(financeInvoices)
    .where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled', 'paid')`))
  const ledger = await db.select({
    currency: ledgerAccounts.currency, type: ledgerAccounts.accountType,
    debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)::text`, credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)::text`,
  }).from(ledgerAccounts).leftJoin(journalLines, eq(journalLines.accountId, ledgerAccounts.id))
    .where(and(eq(ledgerAccounts.workspaceId, workspaceId), inArray(ledgerAccounts.accountType, ['asset', 'liability', 'equity']))).groupBy(ledgerAccounts.currency, ledgerAccounts.accountType)
  const today = new Date().toISOString().slice(0, 10)
  const currencies = [...new Set([...accounts.map((a: { currency: string }) => a.currency), ...open.map((i: { currency: string }) => i.currency), ...ledger.map((l: { currency: string }) => l.currency)])]
  return currencies.map((currency) => {
    const cash = accounts.filter((a: { currency: string }) => a.currency === currency).reduce((t: number, a: { balance: string }) => t + cents(a.balance), 0)
    const inv = open.filter((i: { currency: string }) => i.currency === currency)
    const owed = inv.reduce((t: number, i: { total: string; paid: string }) => t + Math.max(0, cents(i.total) - cents(i.paid)), 0)
    const overdue = inv.filter((i: { dueDate: string | null }) => i.dueDate && i.dueDate < today).reduce((t: number, i: { total: string; paid: string }) => t + Math.max(0, cents(i.total) - cents(i.paid)), 0)
    const side = (type: string, normalDebit: boolean) => {
      const row = ledger.find((l: { currency: string; type: string }) => l.currency === currency && l.type === type) as { debit: string; credit: string } | undefined
      return row ? (normalDebit ? cents(row.debit) - cents(row.credit) : cents(row.credit) - cents(row.debit)) : 0
    }
    return { currency, cash: money(cash), clientsOwe: money(owed), clientsOweOverdue: money(overdue), assets: money(side('asset', true)), liabilities: money(side('liability', false)), equity: money(side('equity', false)) }
  })
}

entityDashboardRoutes.get('/:workspaceId/dashboard', async (req, res) => {
  try {
    const { workspaceId, ctx, isOwner, canFinance, canGovern } = await who(req)
    const year = Number(req.query.year) >= 2000 && Number(req.query.year) <= 2100 ? Math.trunc(Number(req.query.year)) : new Date().getUTCFullYear()
    const [company] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    if (!company) throw new DashError(404, 'Company not found')

    // Ownership: everyone sees their own stake; owners and administrators see everyone's.
    const owners = await db.select({ userId: entityOwnerships.userId, name: users.displayName, email: users.email, ownershipPercent: entityOwnerships.ownershipPercent, profitSharePercent: entityOwnerships.profitSharePercent, role: entityOwnerships.entityRole })
      .from(entityOwnerships).innerJoin(users, sql`${users.id}::text = ${entityOwnerships.userId}`)
      .where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.status, 'active')))
    const mine = owners.find((o: { userId: string }) => o.userId === ctx.userId) ?? null
    const ownedTotal = owners.reduce((t: number, o: { ownershipPercent: string }) => t + Number(o.ownershipPercent), 0)

    const [latest] = await db.select().from(entityValuations).where(eq(entityValuations.workspaceId, workspaceId)).orderBy(desc(entityValuations.asOf), desc(entityValuations.createdAt)).limit(1)
    const myPercent = Number(mine?.ownershipPercent ?? 0)
    const myProfitPercent = Number(mine?.profitSharePercent ?? 0)

    const out: Record<string, unknown> = {
      year,
      company: {
        id: company.id, name: company.name, legalStructure: company.legalStructure, industryType: company.industryType, industryLabel: company.industryLabel, country: company.country,
        currency: company.currency, status: company.status, createdAt: company.createdAt, taxId: isOwner || canFinance ? company.taxId : null,
      },
      you: { userId: ctx.userId, role: ctx.membershipRole, ownershipPercent: mine ? String(mine.ownershipPercent) : '0', profitSharePercent: mine ? String(mine.profitSharePercent) : '0', entityRole: mine?.role ?? null },
      can: { seeMoney: canFinance, seeOwners: isOwner, govern: canGovern, editDetails: isOwner },
      valuation: latest ? { amount: latest.amount, currency: latest.currency, asOf: latest.asOf, method: latest.method, note: latest.note, yourEquityValue: money(Math.round(cents(latest.amount) * myPercent / 100)) } : null,
      owners: isOwner
        ? { rows: owners.map((o: { userId: string; name: string | null; email: string | null; ownershipPercent: string; profitSharePercent: string; role: string }) => ({ userId: o.userId, name: o.name, email: o.email, ownershipPercent: o.ownershipPercent, profitSharePercent: o.profitSharePercent, role: o.role })), ownedPercent: String(ownedTotal), unallocatedPercent: String(Math.max(0, 100 - ownedTotal)) }
        : null,
    }

    if (canFinance) {
      const pl = await profitAndLoss(workspaceId, year)
      out.profitAndLoss = pl
      out.position = await position(workspaceId)
      // Your attributed profit is your profit-share percentage of the year's net income, per currency; nothing is converted.
      out.yourProfit = pl.map((p) => ({ currency: p.currency, netIncome: p.netIncome, attributed: money(Math.round(cents(p.netIncome) * myProfitPercent / 100)) }))
    }

    // Distributions: totals by status for those who may see all, plus what the signed-in person has received or is owed.
    const dists = await db.select().from(distributions).where(eq(distributions.workspaceId, workspaceId)) as Array<typeof distributions.$inferSelect>
    const lines = dists.length ? await db.select().from(distributionLines).where(inArray(distributionLines.distributionId, dists.map((d) => d.id))) as Array<typeof distributionLines.$inferSelect> : []
    const myLines = lines.filter((l) => l.partnerUserId === ctx.userId)
    const sumBy = (rows: Array<{ currency: string; status: string; amount: number }>) => {
      const m = new Map<string, { paid: number; pending: number }>()
      for (const r of rows) { const t = m.get(r.currency) ?? { paid: 0, pending: 0 }; if (r.status === 'paid') t.paid += r.amount; else if (['pending', 'approved'].includes(r.status)) t.pending += r.amount; m.set(r.currency, t) }
      return Array.from(m, ([currency, t]) => ({ currency, paid: money(t.paid), pending: money(t.pending) }))
    }
    out.distributions = {
      yours: sumBy(myLines.map((l) => ({ currency: dists.find((d) => d.id === l.distributionId)?.currency ?? company.currency, status: dists.find((d) => d.id === l.distributionId)?.status === 'rejected' || dists.find((d) => d.id === l.distributionId)?.status === 'cancelled' ? 'void' : l.status, amount: cents(l.amount) }))),
      company: canFinance || canGovern ? sumBy(dists.map((d) => ({ currency: d.currency, status: d.status === 'approved' && d.paidAt ? 'paid' : d.status, amount: cents(d.totalAmount) }))) : null,
      count: canFinance || canGovern ? dists.length : myLines.length,
    }

    // Work in hand.
    const projectRows = await db.select({ status: projects.status, n: sql<number>`count(*)::int` }).from(projects).where(eq(projects.workspaceId, workspaceId)).groupBy(projects.status)
    const contractRows = await db.select({ status: contracts.status, currency: contracts.currency, n: sql<number>`count(*)::int`, value: sql<string>`coalesce(sum(${contracts.value}), 0)::text` }).from(contracts).where(eq(contracts.workspaceId, workspaceId)).groupBy(contracts.status, contracts.currency)
    out.work = {
      projects: Object.fromEntries(projectRows.map((r: { status: string; n: number }) => [r.status, r.n])),
      contracts: contractRows.map((r: { status: string; currency: string; n: number; value: string }) => ({ status: r.status, currency: r.currency, count: r.n, value: r.value })),
    }

    // Decisions and documents: for people who take part in governance.
    if (canGovern) {
      const waiting = await db.select({ n: sql<number>`count(*)::int` }).from(approvalRequests).where(and(eq(approvalRequests.workspaceId, workspaceId), eq(approvalRequests.state, 'pending')))
      const changes = await db.select({ n: sql<number>`count(*)::int` }).from(ownershipChangeRequests).where(and(eq(ownershipChangeRequests.workspaceId, workspaceId), inArray(ownershipChangeRequests.status, ['draft', 'pending', 'pending_approval'])))
      const agreementRows = await db.select({ status: agreements.status, n: sql<number>`count(*)::int` }).from(agreements).where(eq(agreements.workspaceId, workspaceId)).groupBy(agreements.status)
      const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10)
      const today = new Date().toISOString().slice(0, 10)
      const docs = await db.select({ total: sql<number>`count(*)::int`, expiring: sql<number>`count(*) filter (where ${legalDocuments.expirationDate} between ${today} and ${soon})::int`, expired: sql<number>`count(*) filter (where ${legalDocuments.expirationDate} < ${today})::int` }).from(legalDocuments).where(eq(legalDocuments.workspaceId, workspaceId))
      out.governance = {
        approvalsWaiting: waiting[0]?.n ?? 0, ownershipChangesOpen: changes[0]?.n ?? 0,
        agreements: Object.fromEntries(agreementRows.map((r: { status: string; n: number }) => [r.status, r.n])),
        documents: { total: docs[0]?.total ?? 0, expiringSoon: docs[0]?.expiring ?? 0, expired: docs[0]?.expired ?? 0 },
      }
    }
    res.setHeader('Cache-Control', 'no-store')
    return res.json(out)
  } catch (error) { return fail(res, error, 'Could not load the company dashboard') }
})

const LEGAL_STRUCTURES = ['llc', 'corporation', 'partnership', 'sole_proprietorship', 'other']
const INDUSTRIES = ['services', 'construction_management', 'agriculture', 'logistics', 'manufacturing', 'other']
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** Owners and administrators correct the company's details. The currency cannot change once the company has money records, because history would lose its meaning. */
entityDashboardRoutes.patch('/:workspaceId', async (req, res) => {
  try {
    const { workspaceId, isOwner } = await who(req)
    if (!isOwner) throw new DashError(403, 'Permission denied: only owners and administrators can change company details')
    const [before] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    if (!before) throw new DashError(404, 'Company not found')
    const body = req.body ?? {}
    const changes: Record<string, unknown> = {}
    if (body.name !== undefined) { const v = text(body.name, 120); if (!v) throw new DashError(400, 'A company needs a name'); changes.name = v }
    if (body.legalStructure !== undefined) { if (!LEGAL_STRUCTURES.includes(body.legalStructure)) throw new DashError(400, 'Unknown legal structure'); changes.legalStructure = body.legalStructure }
    if (body.industryType !== undefined) { if (!INDUSTRIES.includes(body.industryType)) throw new DashError(400, 'Unknown industry'); changes.industryType = body.industryType }
    if (body.industryLabel !== undefined) changes.industryLabel = text(body.industryLabel, 80) || null
    if (body.country !== undefined) changes.country = text(body.country, 80) || null
    if (body.taxId !== undefined) changes.taxId = text(body.taxId, 60) || null
    if (body.currency !== undefined) {
      const c = String(body.currency).toUpperCase()
      if (!/^[A-Z]{3}$/.test(c)) throw new DashError(400, 'Currency must be a three-letter code such as USD')
      if (c !== before.currency) {
        const [has] = await db.select({ n: sql<number>`count(*)::int` }).from(financeAccounts).where(eq(financeAccounts.workspaceId, workspaceId))
        if ((has?.n ?? 0) > 0) throw new DashError(409, 'The currency cannot be changed once the company has money accounts')
        changes.currency = c
      }
    }
    const effective = { industryType: (changes.industryType as string | undefined) ?? before.industryType, industryLabel: 'industryLabel' in changes ? changes.industryLabel : before.industryLabel }
    if (effective.industryType === 'other' && !effective.industryLabel) throw new DashError(400, 'Say what line of business the company is in')
    if (!Object.keys(changes).length) throw new DashError(400, 'Nothing to change')
    await db.update(workspaces).set({ ...changes, updatedAt: new Date() }).where(eq(workspaces.id, workspaceId))
    await recordAudit(req, { workspaceId, action: 'company.updated', entityType: 'company', entityId: workspaceId, before: Object.fromEntries(Object.keys(changes).map((k) => [k, (before as Record<string, unknown>)[k]])), after: changes })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not update the company') }
})

entityDashboardRoutes.get('/:workspaceId/valuations', async (req, res) => {
  try {
    const { workspaceId, canFinance, canGovern } = await who(req)
    if (!canFinance && !canGovern) throw new DashError(403, 'Permission denied: valuations are for finance and governance')
    const rows = await db.select({ id: entityValuations.id, amount: entityValuations.amount, currency: entityValuations.currency, asOf: entityValuations.asOf, method: entityValuations.method, note: entityValuations.note, by: users.displayName, createdAt: entityValuations.createdAt })
      .from(entityValuations).leftJoin(users, sql`${users.id}::text = ${entityValuations.recordedByUserId}`).where(eq(entityValuations.workspaceId, workspaceId)).orderBy(desc(entityValuations.asOf), desc(entityValuations.createdAt)).limit(100)
    return res.json({ valuations: rows })
  } catch (error) { return fail(res, error, 'Could not load valuations') }
})

/** Recording a valuation is a statement by an owner or administrator. It is never edited afterwards: a newer one replaces it as "current" and the history stays. */
entityDashboardRoutes.post('/:workspaceId/valuations', async (req, res) => {
  try {
    const { workspaceId, ctx, isOwner } = await who(req)
    if (!isOwner) throw new DashError(403, 'Permission denied: only owners and administrators can record a valuation')
    const amount = String(req.body?.amount ?? '').trim()
    if (!/^\d{1,16}(\.\d{1,2})?$/.test(amount)) throw new DashError(400, 'Enter the amount as a number such as 2500000 or 2500000.50')
    const currency = String(req.body?.currency ?? '').toUpperCase()
    if (!/^[A-Z]{3}$/.test(currency)) throw new DashError(400, 'Currency must be a three-letter code such as USD')
    const asOf = String(req.body?.asOf ?? new Date().toISOString().slice(0, 10))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf)) || new Date(asOf).toISOString().slice(0, 10) !== asOf) throw new DashError(400, 'The date must look like 2026-12-31')
    if (asOf > new Date().toISOString().slice(0, 10)) throw new DashError(400, 'A valuation cannot be dated in the future')
    const method = String(req.body?.method ?? 'owner_estimate')
    if (!['owner_estimate', 'independent_appraisal', 'investment_round', 'formula', 'book_value'].includes(method)) throw new DashError(400, 'Unknown valuation method')
    const [created] = await db.insert(entityValuations).values({ workspaceId, amount, currency, asOf, method, note: text(req.body?.note, 500) || null, recordedByUserId: ctx.userId }).returning()
    await recordAudit(req, { workspaceId, action: 'company.valuation_recorded', entityType: 'company', entityId: workspaceId, after: { amount, currency, asOf, method } })
    return res.status(201).json({ id: created.id })
  } catch (error) { return fail(res, error, 'Could not record the valuation') }
})
