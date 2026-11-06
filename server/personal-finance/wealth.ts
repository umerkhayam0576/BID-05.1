import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { Router } from 'express'
import type { Request } from 'express'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import {
  approvalDecisions, approvalRequests, distributionLines, distributions, entityOwnerships, entityValuations, ownershipChangeRequests, personalAccounts, personalAssets, personalLiabilities,
  personalProperties, personalTransactions, personalWealthEvents, userProfiles, users, workspaces,
} from '../db/app-schema'
import { getAuthenticatedUserId } from '../auth/middleware'
import { profitAndLoss } from '../entity/dashboard'

/**
 * The Personal Wealth Hub's figures, from real records only: the person's own accounts, assets, property and debts, and their stake in each
 * company (what it is worth as its owners recorded, their share of its profit, what it has paid them). Nothing is invented and nothing is converted:
 * every total is in the person's main currency, and anything held in another currency is listed apart as "not counted" instead of being guessed at.
 *
 * Banks in the hub are a DEMO: a labelled sample bank whose accounts and transactions are stored like any others, so every figure shown is computed
 * exactly from them. A real bank connection can replace it later without changing a single calculation.
 */
export const wealthRoutes = Router()

const cents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100)
const money = (c: number) => (c / 100).toFixed(2)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEMO = 'demo_bank'
const TRANSFER = 'Transfer'
const DAY = 86_400_000

class WealthError extends Error { constructor(public status: number, message: string) { super(message) } }

const me = (req: Request) => getAuthenticatedUserId(req)
const today = () => new Date().toISOString().slice(0, 10)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function fail(res: import('express').Response, error: unknown, fallback: string) {
  if (error instanceof WealthError) return res.status(error.status).json({ error: error.message })
  console.error('[wealth]', fallback, error instanceof Error ? error.message : error)
  return res.status(500).json({ error: fallback })
}

export interface WealthLedgerEvent {
  id: string
  classification: 'Distribution Payout' | 'Capital Contribution' | 'Profit Allocation' | 'Loan Repayment'
  entityName: string
  entityId: string
  referenceId: string
  scopeDetails: string
  accountingDate: string
  cashEffect: number
  currency: string
  isAccruedNonCash?: boolean
}

/** Balances per account: the opening balance plus income less expenses recorded against it. */
async function accountBalances(userId: string) {
  const accounts = await db.select().from(personalAccounts).where(and(eq(personalAccounts.userId, userId), eq(personalAccounts.status, 'active'))) as Array<typeof personalAccounts.$inferSelect>
  const rows = accounts.length
    ? await db.select({ accountId: personalTransactions.accountId, type: personalTransactions.transactionType, total: sql<string>`coalesce(sum(${personalTransactions.amount}), 0)::text` })
      .from(personalTransactions).where(and(eq(personalTransactions.userId, userId), inArray(personalTransactions.accountId, accounts.map((a) => a.id)))).groupBy(personalTransactions.accountId, personalTransactions.transactionType) as Array<{ accountId: string; type: string; total: string }>
    : []
  return accounts.map((a) => {
    let balance = cents(a.openingBalance)
    for (const r of rows) if (r.accountId === a.id) balance += r.type === 'income' ? cents(r.total) : r.type === 'expense' ? -cents(r.total) : 0
    return { account: a, balance }
  })
}

export async function buildWealth(req: Request, userId: string) {
  const [profile] = await db.select({ currency: userProfiles.preferredCurrency }).from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1)
  const currency = (profile?.currency || 'USD').toUpperCase()
  const notCounted: Array<{ kind: string; name: string; currency: string; amount: string }> = []
  const counts = (c: string) => c === currency

  // Money in the bank.
  const balances = await accountBalances(userId)
  const accounts = balances.map(({ account, balance }) => ({
    id: account.id, name: account.name, accountType: account.accountType, currency: account.currency, balance: money(balance), demo: account.provider === DEMO, institutionName: account.institutionName ?? null,
  }))
  let cash = 0
  for (const { account, balance } of balances) { if (counts(account.currency)) cash += balance; else notCounted.push({ kind: 'account', name: account.name, currency: account.currency, amount: money(balance) }) }

  // Investments and other assets, property, debts.
  const assetRows = await db.select().from(personalAssets).where(and(eq(personalAssets.userId, userId), eq(personalAssets.status, 'active'))) as Array<typeof personalAssets.$inferSelect>
  const propertyRows = await db.select().from(personalProperties).where(and(eq(personalProperties.userId, userId), eq(personalProperties.status, 'active'))) as Array<typeof personalProperties.$inferSelect>
  const liabilityRows = await db.select().from(personalLiabilities).where(and(eq(personalLiabilities.userId, userId), eq(personalLiabilities.status, 'active'))) as Array<typeof personalLiabilities.$inferSelect>
  let investments = 0
  let otherAssets = 0
  for (const a of assetRows) {
    if (!counts(a.currency)) { notCounted.push({ kind: 'asset', name: a.name, currency: a.currency, amount: a.currentValue }); continue }
    if (a.assetType === 'investment') investments += cents(a.currentValue); else otherAssets += cents(a.currentValue)
  }
  let propertyValue = 0
  let mortgages = 0
  for (const p of propertyRows) {
    if (!counts(p.currency)) { notCounted.push({ kind: 'property', name: p.name, currency: p.currency, amount: p.currentValue }); continue }
    propertyValue += cents(p.currentValue); mortgages += cents(p.mortgageBalance)
  }
  let debts = 0
  for (const l of liabilityRows) { if (counts(l.currency)) debts += cents(l.currentBalance); else notCounted.push({ kind: 'liability', name: l.name, currency: l.currency, amount: l.currentBalance }) }

  // The person's stake in each company.
  const allStakes = await db.select({ workspaceId: entityOwnerships.workspaceId, ownershipPercent: entityOwnerships.ownershipPercent, profitSharePercent: entityOwnerships.profitSharePercent, entityRole: entityOwnerships.entityRole })
    .from(entityOwnerships).where(and(eq(entityOwnerships.userId, userId), eq(entityOwnerships.status, 'active'))) as Array<{ workspaceId: string; ownershipPercent: string; profitSharePercent: string; entityRole: string }>
  const candidateWorkspaceIds = allStakes.map((s) => s.workspaceId)
  const companyRows = candidateWorkspaceIds.length
    ? (await db.select().from(workspaces).where(and(inArray(workspaces.id, candidateWorkspaceIds), eq(workspaces.createdByUserId, userId))) as Array<typeof workspaces.$inferSelect>)
    : []
  const ownedWorkspaceIds = companyRows.map((company) => company.id)
  const stakes = allStakes.filter((stake) => ownedWorkspaceIds.includes(stake.workspaceId))
  const workspaceIds = stakes.map((s) => s.workspaceId)
  const wealthEvents = await db.select().from(personalWealthEvents).where(eq(personalWealthEvents.userId, userId)).orderBy(desc(personalWealthEvents.eventDate), desc(personalWealthEvents.createdAt)) as Array<typeof personalWealthEvents.$inferSelect>
  const year = new Date().getUTCFullYear()
  const ledger: WealthLedgerEvent[] = []
  const companies: Array<Record<string, unknown>> = []
  let companyInterests = 0
  let capitalInvested = 0
  let profitAttributed = 0
  let paidOut = 0
  let pendingOut = 0

  for (const stake of stakes) {
    const company = companyRows.find((c) => c.id === stake.workspaceId)
    if (!company) continue
    const [valuation] = await db.select().from(entityValuations).where(eq(entityValuations.workspaceId, company.id)).orderBy(desc(entityValuations.asOf), desc(entityValuations.createdAt)).limit(1)
    const ownership = Number(stake.ownershipPercent)
    const equity = valuation ? Math.round(cents(valuation.amount) * ownership / 100) : 0
    // Profit is only shown to people who may see the company's money (the same rule as the company's own dashboard).
    let canSeeMoney = false
    try { const ctx = await resolveAuthorizationContext(req, company.id); canSeeMoney = ctx.permissions.includes('finance.view') || ctx.permissions.includes('finance.manage') || ctx.membershipRole === 'owner' || ctx.membershipRole === 'admin' } catch { canSeeMoney = false }
    let attributed: number | null = null
    if (canSeeMoney) {
      const pl = await profitAndLoss(company.id, year)
      const own = pl.find((p: { currency: string }) => p.currency === company.currency)
      attributed = Math.round(cents(own?.netIncome ?? '0') * Number(stake.profitSharePercent) / 100)
    }
    // What the company has paid out to this person, and what is declared but not yet paid.
    const dists = await db.select().from(distributions).where(eq(distributions.workspaceId, company.id)) as Array<typeof distributions.$inferSelect>
    const lines = dists.length ? await db.select().from(distributionLines).where(and(inArray(distributionLines.distributionId, dists.map((d) => d.id)), eq(distributionLines.partnerUserId, userId))) as Array<typeof distributionLines.$inferSelect> : []
    let paid = 0
    let pending = 0
    for (const line of lines) {
      const dist = dists.find((d) => d.id === line.distributionId)!
      if (['rejected', 'cancelled'].includes(dist.status)) continue
      if (line.status === 'paid') {
        paid += cents(line.amount)
        ledger.push({
          id: `dist-${line.id}`, classification: 'Distribution Payout', entityName: company.name, entityId: company.id, referenceId: `#DIST-${dist.id.slice(0, 8).toUpperCase()}`,
          scopeDetails: dist.reason, accountingDate: (line.paidAt ?? dist.paidAt ?? dist.createdAt).toISOString().slice(0, 10), cashEffect: cents(line.amount) / 100, currency: dist.currency,
        })
      } else pending += cents(line.amount)
    }
    const contributed = wealthEvents.filter((e) => e.workspaceId === company.id && e.kind === 'capital_contribution' && e.currency === company.currency).reduce((t, e) => t + cents(e.amount), 0)
    if (attributed !== null && attributed !== 0) {
      ledger.push({
        id: `alloc-${company.id}-${year}`, classification: 'Profit Allocation', entityName: company.name, entityId: company.id, referenceId: `#ALLOC-${year}`,
        scopeDetails: `Your ${stake.profitSharePercent}% share of ${company.name}'s net income so far in ${year} (a book entry, not cash)`, accountingDate: today(), cashEffect: attributed / 100, currency: company.currency, isAccruedNonCash: true,
      })
    }
    if (counts(company.currency)) { paidOut += paid; pendingOut += pending; capitalInvested += contributed; if (attributed !== null) profitAttributed += attributed; companyInterests += equity } else {
      if (equity) notCounted.push({ kind: 'company', name: company.name, currency: company.currency, amount: money(equity) })
    }
    companies.push({
      workspaceId: company.id, name: company.name, currency: company.currency, role: stake.entityRole, ownershipPercent: stake.ownershipPercent, profitSharePercent: stake.profitSharePercent,
      valuation: valuation ? { amount: valuation.amount, currency: valuation.currency, asOf: valuation.asOf } : null, equityValue: money(equity),
      profitAttributed: attributed === null ? null : money(attributed), distributionsPaid: money(paid), distributionsPending: money(pending), capitalContributed: money(contributed),
    })
  }

  // Money the person put into a company or got back as a repayment (recorded by them, and posted to the account it moved through).
  const names = new Map(companyRows.map((c) => [c.id, c.name]))
  for (const e of wealthEvents) {
    const entityName = (e.workspaceId && names.get(e.workspaceId)) || 'Company'
    ledger.push({
      id: `evt-${e.id}`, classification: e.kind === 'capital_contribution' ? 'Capital Contribution' : 'Loan Repayment', entityName, entityId: e.workspaceId ?? '', referenceId: e.reference || `#${e.kind === 'capital_contribution' ? 'CAP' : 'LOAN'}-${e.id.slice(0, 6).toUpperCase()}`,
      scopeDetails: e.notes || (e.kind === 'capital_contribution' ? 'Money you put into the company' : 'Money the company repaid you'), accountingDate: e.eventDate, cashEffect: (e.kind === 'capital_contribution' ? -1 : 1) * cents(e.amount) / 100, currency: e.currency,
    })
  }
  ledger.sort((a, b) => b.accountingDate.localeCompare(a.accountingDate) || a.id.localeCompare(b.id))

  // Money in and out over the last 30 days (moves between your own accounts are not income or spending).
  const since = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10)
  const flow = accounts.length ? await db.select({ type: personalTransactions.transactionType, category: sql<string>`coalesce(nullif(${personalTransactions.category}, ''), 'Uncategorised')`, currency: personalAccounts.currency, total: sql<string>`sum(${personalTransactions.amount})::text` })
    .from(personalTransactions).innerJoin(personalAccounts, eq(personalAccounts.id, personalTransactions.accountId))
    .where(and(eq(personalTransactions.userId, userId), eq(personalAccounts.status, 'active'), sql`${personalTransactions.transactionDate} >= ${since}`, sql`coalesce(${personalTransactions.category}, '') <> ${TRANSFER}`))
    .groupBy(personalTransactions.transactionType, sql`coalesce(nullif(${personalTransactions.category}, ''), 'Uncategorised')`, personalAccounts.currency) as Array<{ type: string; category: string; currency: string; total: string }> : []
  const inflowRows = flow.filter((f) => f.type === 'income' && f.currency === currency).map((f) => ({ category: f.category, amount: f.total })).sort((a, b) => cents(b.amount) - cents(a.amount))
  const outflowRows = flow.filter((f) => f.type === 'expense' && f.currency === currency).map((f) => ({ category: f.category, amount: f.total })).sort((a, b) => cents(b.amount) - cents(a.amount))
  const sumRows = (rows: Array<{ amount: string }>) => rows.reduce((t, r) => t + cents(r.amount), 0)

  // Ownership changes waiting on a decision, for companies the person owns part of.
  const changeRows = workspaceIds.length ? await db.select().from(ownershipChangeRequests).where(and(inArray(ownershipChangeRequests.workspaceId, workspaceIds), inArray(ownershipChangeRequests.status, ['draft', 'pending', 'needs_revision']))).orderBy(desc(ownershipChangeRequests.createdAt)).limit(20) as Array<typeof ownershipChangeRequests.$inferSelect> : []
  const governance: Array<Record<string, unknown>> = []
  for (const change of changeRows) {
    const company = companyRows.find((c) => c.id === change.workspaceId)
    const proposed = (change.proposedOwnership as Array<{ userId: string; ownershipPercent: string }>) ?? []
    const currentOwners = await db.select({ userId: entityOwnerships.userId, percent: entityOwnerships.ownershipPercent }).from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, change.workspaceId), eq(entityOwnerships.status, 'active')))
    const peopleIds = Array.from(new Set([...proposed.map((p) => p.userId), ...currentOwners.map((o: { userId: string }) => o.userId)])).filter((id) => UUID.test(id))
    const people = peopleIds.length ? await db.select({ id: users.id, name: users.displayName, email: users.email }).from(users).where(inArray(users.id, peopleIds)) as Array<{ id: string; name: string | null; email: string | null }> : []
    const label = (id: string) => (id === userId ? 'You' : people.find((p) => p.id === id)?.name || people.find((p) => p.id === id)?.email || 'Owner')
    const prior = currentOwners.map((o: { userId: string; percent: string }) => ({ name: label(o.userId), percent: Number(o.percent) }))
    const next = proposed.map((p) => ({ name: label(p.userId), percent: Number(p.ownershipPercent) }))
    let approvers: string[] = []
    let waitingOn = 0
    let approvalState: string | null = null
    if (change.approvalRequestId) {
      const [request] = await db.select({ state: approvalRequests.state }).from(approvalRequests).where(eq(approvalRequests.id, change.approvalRequestId)).limit(1)
      approvalState = request?.state ?? null
      const decisions = await db.select({ actor: approvalDecisions.actorUserId, decision: approvalDecisions.decision }).from(approvalDecisions).where(eq(approvalDecisions.requestId, change.approvalRequestId)) as Array<{ actor: string; decision: string }>
      approvers = decisions.filter((d) => d.decision === 'approve').map((d) => label(d.actor))
      waitingOn = Math.max(0, currentOwners.length - approvers.length)
    }
    governance.push({
      id: change.id, workspaceId: change.workspaceId, entityName: company?.name ?? 'Company', status: change.status, approvalState,
      title: 'Ownership change request', proposedChange: next.map((n) => `${n.name} ${n.percent}%`).join(', '), effectiveDate: change.effectiveDate, summary: change.reason ?? '',
      priorOwnership: prior, proposedOwnership: next, votingStatus: { approvers, totalNeeded: approvers.length + waitingOn },
    })
  }

  const personalNet = cash + investments + otherAssets + propertyValue - mortgages - debts
  return {
    asOf: new Date().toISOString(), currency,
    counts: {
      accountCount: balances.length,
      assetCount: assetRows.filter((a) => counts(a.currency)).length + propertyRows.filter((p) => counts(p.currency)).length,
      liabilityCount: liabilityRows.filter((l) => counts(l.currency)).length + propertyRows.filter((p) => counts(p.currency) && cents(p.mortgageBalance) > 0).length,
    },
    totals: {
      cash: money(cash), investments: money(investments), otherAssets: money(otherAssets), propertyValue: money(propertyValue), propertyEquity: money(propertyValue - mortgages), mortgages: money(mortgages), debts: money(debts),
      liabilities: money(debts + mortgages), personalNetWorth: money(personalNet), companyInterests: money(companyInterests), netWorth: money(personalNet + companyInterests),
      capitalInvested: money(capitalInvested), profitAttributed: money(profitAttributed), distributionsReceived: money(paidOut), unpaidDeclaredDistributions: money(pendingOut),
      inflow30Days: money(sumRows(inflowRows)), outflow30Days: money(sumRows(outflowRows)),
    },
    notCounted,
    accounts,
    investments: assetRows.filter((a) => a.assetType === 'investment').map((a) => ({ id: a.id, name: a.name, value: a.currentValue, currency: a.currency })),
    properties: propertyRows.map((p) => ({ id: p.id, name: p.name, location: p.location, value: p.currentValue, mortgage: p.mortgageBalance, equity: money(cents(p.currentValue) - cents(p.mortgageBalance)), currency: p.currency })),
    companies,
    inflowByCategory: inflowRows,
    outflowByCategory: outflowRows,
    ledger: ledger.slice(0, 200),
    governance,
    demoBank: { connected: balances.some((b) => b.account.provider === DEMO) },
  }
}

wealthRoutes.get('/wealth', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store')
    return res.json(await buildWealth(req, me(req)))
  } catch (error) { return fail(res, error, 'Could not load your wealth figures') }
})

/* ------------------------------------------------------------------ recorded events */

const EVENT_KINDS = ['capital_contribution', 'loan_repayment'] as const

/**
 * Money you put into a company you own part of, or a repayment the company made to you. It is posted to the account the money moved through,
 * so the account's balance and everything built from it stay exact. Distributions are not recorded here: they come from the company's own books.
 */
wealthRoutes.post('/wealth/events', async (req, res) => {
  try {
    const userId = me(req)
    const kind = EVENT_KINDS.find((k) => k === req.body?.kind)
    if (!kind) throw new WealthError(400, 'kind must be capital_contribution or loan_repayment')
    const workspaceId = String(req.body?.workspaceId ?? '')
    if (!UUID.test(workspaceId)) throw new WealthError(400, 'Choose the company')
    const [stake] = await db.select({ id: entityOwnerships.id }).from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.userId, userId), eq(entityOwnerships.status, 'active'))).limit(1)
    if (!stake) throw new WealthError(403, 'You can only record this for a company you own part of')
    const amountText = String(req.body?.amount ?? '')
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(amountText) || Number(amountText) <= 0) throw new WealthError(400, 'amount must be above zero with at most two decimals')
    const eventDate = String(req.body?.eventDate ?? today())
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || new Date(`${eventDate}T00:00:00Z`).toISOString().slice(0, 10) !== eventDate) throw new WealthError(400, 'eventDate must be a valid YYYY-MM-DD date')
    if (eventDate > today()) throw new WealthError(400, 'The date cannot be in the future')
    const accountId = String(req.body?.accountId ?? '')
    const [account] = UUID.test(accountId) ? await db.select().from(personalAccounts).where(and(eq(personalAccounts.id, accountId), eq(personalAccounts.userId, userId), eq(personalAccounts.status, 'active'))).limit(1) : []
    if (!account) throw new WealthError(400, 'Choose the personal account the money moved through')
    const [company] = await db.select({ name: workspaces.name, currency: workspaces.currency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    if (!company) throw new WealthError(404, 'Company not found')
    if (account.currency !== company.currency) throw new WealthError(400, `Choose a personal account in ${company.currency}`)
    const reference = text(req.body?.reference, 60)
    const notes = text(req.body?.notes, 500)
    const id = randomUUID()
    const inflow = kind === 'loan_repayment'
    const event = await db.transaction(async (tx: any) => {
      if (!inflow) {
        // A contribution cannot take more out of an account than it holds.
        const [{ balance }] = (await accountBalances(userId)).filter(({ account: a }) => a.id === account.id)
        if (balance < cents(amountText)) throw new WealthError(409, `That account holds ${money(balance)} ${account.currency}, less than the ${amountText} you are putting in`)
      }
      const [row] = await tx.insert(personalWealthEvents).values({ id, userId, workspaceId, kind, amount: amountText, currency: account.currency, eventDate, accountId: account.id, reference: reference || null, notes: notes || null }).returning()
      await tx.insert(personalTransactions).values({
        userId, accountId: account.id, transactionType: inflow ? 'income' : 'expense', category: inflow ? 'Company loan repayment' : 'Company capital contribution',
        description: `${inflow ? 'Repayment from' : 'Capital put into'} ${company?.name ?? 'company'}`, amount: amountText, transactionDate: eventDate, notes: notes || null, sourceType: 'wealth_event', sourceId: id,
      })
      return row
    })
    return res.status(201).json(event)
  } catch (error) { return fail(res, error, 'Could not record it') }
})

wealthRoutes.delete('/wealth/events/:id', async (req, res) => {
  try {
    const userId = me(req)
    const id = String(req.params.id)
    if (!UUID.test(id)) throw new WealthError(404, 'Not found')
    const removed = await db.transaction(async (tx: any) => {
      const [event] = await tx.delete(personalWealthEvents).where(and(eq(personalWealthEvents.id, id), eq(personalWealthEvents.userId, userId))).returning({ id: personalWealthEvents.id })
      if (event) await tx.delete(personalTransactions).where(and(eq(personalTransactions.userId, userId), eq(personalTransactions.sourceType, 'wealth_event'), eq(personalTransactions.sourceId, id)))
      return event
    })
    if (!removed) throw new WealthError(404, 'Not found')
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not remove it') }
})

/* ------------------------------------------------------------------ the demo bank */

type DemoTx = { account: 'checking' | 'savings'; type: 'income' | 'expense'; category: string; description: string; amount: string; day: number }

// One month of a typical household, repeated for the last three months and this one so far. Amounts are fixed, so every figure built on them can be checked by hand.
const MONTH: DemoTx[] = [
  { account: 'checking', type: 'income', category: 'Salary', description: 'Payroll deposit', amount: '4200.00', day: 1 },
  { account: 'checking', type: 'expense', category: 'Rent', description: 'Monthly rent', amount: '1500.00', day: 3 },
  { account: 'checking', type: 'expense', category: 'Groceries', description: 'Supermarket', amount: '120.00', day: 7 },
  { account: 'checking', type: 'expense', category: 'Utilities', description: 'Electricity and internet', amount: '180.00', day: 10 },
  { account: 'checking', type: 'expense', category: 'Groceries', description: 'Supermarket', amount: '95.00', day: 14 },
  { account: 'checking', type: 'expense', category: TRANSFER, description: 'Move to savings', amount: '500.00', day: 15 },
  { account: 'savings', type: 'income', category: TRANSFER, description: 'From checking', amount: '500.00', day: 15 },
  { account: 'checking', type: 'expense', category: 'Groceries', description: 'Supermarket', amount: '140.00', day: 21 },
  { account: 'savings', type: 'income', category: 'Interest', description: 'Savings interest', amount: '38.00', day: 27 },
]

wealthRoutes.post('/demo-bank', async (req, res) => {
  try {
    const userId = me(req)
    const [existing] = await db.select({ id: personalAccounts.id }).from(personalAccounts).where(and(eq(personalAccounts.userId, userId), eq(personalAccounts.provider, DEMO), eq(personalAccounts.status, 'active'))).limit(1)
    if (existing) throw new WealthError(409, 'The demo bank is already connected')
    const [profile] = await db.select({ currency: userProfiles.preferredCurrency }).from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1)
    const currency = (profile?.currency || 'USD').toUpperCase()
    const now = new Date()
    const out = await db.transaction(async (tx: any) => {
      const [checking] = await tx.insert(personalAccounts).values({ userId, name: 'Demo Checking', accountType: 'checking', currency, openingBalance: '2500.00', provider: DEMO, institutionName: 'Demo Bank (sample data)' }).returning()
      const [savings] = await tx.insert(personalAccounts).values({ userId, name: 'Demo High-Yield Savings', accountType: 'savings', currency, openingBalance: '10000.00', provider: DEMO, institutionName: 'Demo Bank (sample data)' }).returning()
      const rows: Array<typeof personalTransactions.$inferInsert> = []
      for (let back = 3; back >= 0; back--) {
        const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
        for (const t of MONTH) {
          const date = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), t.day))
          if (date.toISOString().slice(0, 10) > today()) continue
          rows.push({ userId, accountId: (t.account === 'checking' ? checking : savings).id, transactionType: t.type, category: t.category, description: t.description, amount: t.amount, transactionDate: date.toISOString().slice(0, 10), notes: 'Demo bank sample data', sourceType: DEMO, sourceId: randomUUID() })
        }
      }
      await tx.insert(personalTransactions).values(rows)
      return { accounts: 2, transactions: rows.length }
    })
    return res.status(201).json({ ...out, note: 'These are sample accounts and transactions. Every figure in the hub is calculated exactly from them.' })
  } catch (error) { return fail(res, error, 'Could not connect the demo bank') }
})

wealthRoutes.delete('/demo-bank', async (req, res) => {
  try {
    const userId = me(req)
    const demoAccounts = await db.select({ id: personalAccounts.id }).from(personalAccounts).where(and(eq(personalAccounts.userId, userId), eq(personalAccounts.provider, DEMO)))
    if (!demoAccounts.length) throw new WealthError(404, 'The demo bank is not connected')
    const ids = demoAccounts.map((a: { id: string }) => a.id)
    // Anything the person recorded against a demo account (a capital contribution, say) goes with it, so no record is left pointing at an account that is gone.
    await db.transaction(async (tx: any) => {
      const events = await tx.select({ id: personalWealthEvents.id }).from(personalWealthEvents).where(and(eq(personalWealthEvents.userId, userId), inArray(personalWealthEvents.accountId, ids)))
      if (events.length) await tx.delete(personalWealthEvents).where(inArray(personalWealthEvents.id, events.map((e: { id: string }) => e.id)))
      await tx.delete(personalTransactions).where(and(eq(personalTransactions.userId, userId), inArray(personalTransactions.accountId, ids)))
      await tx.delete(personalAccounts).where(and(eq(personalAccounts.userId, userId), inArray(personalAccounts.id, ids)))
    })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not disconnect the demo bank') }
})
