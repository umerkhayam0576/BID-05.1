import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, eq, gte, inArray, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { companyLoans, financeAccounts, financeInvoices, financeTransactions, paymentRequests } from '../db/app-schema'
import { cents, fromCents } from '../ledger/service'
import { reserveStatus } from '../reserve/service'

/**
 * One page of where the company's money stands, per currency (currencies are never added together): cash, what came in and went out in each of
 * the last three months, what clients owe, what the company has agreed to pay, loans, and the emergency fund. Mounted at /api/finance-overview.
 */
export const financeOverviewRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res: Response, error: unknown) {
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: 'Could not load the finance overview' })
}

financeOverviewRoutes.get('/', async (req: Request, res: Response) => {
  try {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : ''
    if (!UUID.test(workspaceId)) return res.status(workspaceId ? 403 : 400).json({ error: workspaceId ? 'Active workspace membership required' : 'workspaceId is required' })
    const ctx = await resolveAuthorizationContext(req, workspaceId)
    if (ctx.membershipRole === 'client' || !['finance.view', 'finance.manage'].some((p) => ctx.permissions.includes(p))) return res.status(403).json({ error: 'Permission denied: finance.view' })

    const now = new Date()
    const today = now.toISOString().slice(0, 10)
    const firstOfMonth = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 10)
    const since = firstOfMonth(2)

    const accounts = await db.select({ currency: financeAccounts.currency, balance: financeAccounts.currentBalance }).from(financeAccounts)
      .where(and(eq(financeAccounts.workspaceId, workspaceId), eq(financeAccounts.status, 'active')))
    const flows = await db.select({
      currency: financeAccounts.currency, month: sql<string>`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`,
      moneyIn: sql<string>`coalesce(sum(case when ${financeTransactions.amount} > 0 then ${financeTransactions.amount} else 0 end), 0)::text`,
      moneyOut: sql<string>`coalesce(sum(case when ${financeTransactions.amount} < 0 then -${financeTransactions.amount} else 0 end), 0)::text`,
    }).from(financeTransactions).innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
      .where(and(eq(financeTransactions.workspaceId, workspaceId), eq(financeTransactions.status, 'posted'), ne(financeTransactions.transactionType, 'transfer'), gte(financeTransactions.transactionDate, since)))
      .groupBy(financeAccounts.currency, sql`to_char(${financeTransactions.transactionDate}, 'YYYY-MM')`)
    const invoices = await db.select({ currency: financeInvoices.currency, total: financeInvoices.totalAmount, paid: financeInvoices.paidAmount, dueDate: financeInvoices.dueDate, status: financeInvoices.status }).from(financeInvoices)
      .where(and(eq(financeInvoices.workspaceId, workspaceId), sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled', 'paid')`))
    const payables = await db.select({ currency: paymentRequests.currency, amount: paymentRequests.amount, status: paymentRequests.status }).from(paymentRequests)
      .where(and(eq(paymentRequests.workspaceId, workspaceId), inArray(paymentRequests.status, ['pending', 'approved'])))
    const loans = await db.select({ currency: companyLoans.currency, balance: companyLoans.currentBalance }).from(companyLoans)
      .where(and(eq(companyLoans.workspaceId, workspaceId), eq(companyLoans.status, 'active')))

    const currencies = [...new Set([...accounts.map((a: { currency: string }) => a.currency), ...flows.map((f: { currency: string }) => f.currency), ...invoices.map((i: { currency: string }) => i.currency), ...payables.map((p: { currency: string }) => p.currency), ...loans.map((l: { currency: string }) => l.currency)])].sort()
    const monthKeys = [2, 1, 0].map((b) => firstOfMonth(b).slice(0, 7))
    const sum = (rows: Array<{ [k: string]: string }>, key: string) => rows.reduce((t, r) => t + cents(r[key]), 0n)

    const perCurrency = currencies.map((currency) => {
      const cash = sum(accounts.filter((a: { currency: string }) => a.currency === currency), 'balance')
      const months = monthKeys.map((month) => {
        const row = flows.find((f: { currency: string; month: string }) => f.currency === currency && f.month === month)
        return { month, moneyIn: row?.moneyIn ?? '0', moneyOut: row?.moneyOut ?? '0' }
      })
      const open = invoices.filter((i: { currency: string }) => i.currency === currency)
      const owed = open.reduce((t: bigint, i: { total: string; paid: string }) => t + (cents(i.total) - cents(i.paid)), 0n)
      const overdue = open.filter((i: { dueDate: string | null }) => i.dueDate && i.dueDate < today).reduce((t: bigint, i: { total: string; paid: string }) => t + (cents(i.total) - cents(i.paid)), 0n)
      const toPay = sum(payables.filter((p: { currency: string }) => p.currency === currency), 'amount')
      const loanBalance = sum(loans.filter((l: { currency: string }) => l.currency === currency), 'balance')
      const outTotal = months.reduce((t, m) => t + cents(m.moneyOut), 0n)
      // Average spending over the three months shown; the month in progress counts as a full month, so this errs on the cautious side.
      const monthlyOut = outTotal / 3n
      return {
        currency, cash: fromCents(cash), months, clientsOwe: fromCents(owed > 0n ? owed : 0n), clientsOweOverdue: fromCents(overdue > 0n ? overdue : 0n), agreedToPay: fromCents(toPay), loansOutstanding: fromCents(loanBalance),
        averageMonthlyOut: fromCents(monthlyOut), runwayMonths: monthlyOut > 0n ? Math.round((Number(cash) / Number(monthlyOut)) * 10) / 10 : null,
      }
    })
    const reserve = await reserveStatus(workspaceId)
    return res.json({
      currencies: perCurrency,
      reserve: reserve && reserve.account ? { band: reserve.band, balance: reserve.account.currentBalance, currency: reserve.account.currency, name: reserve.account.name, coverageMonths: 'coverageMonths' in reserve ? reserve.coverageMonths : null } : null,
    })
  } catch (error) { return fail(res, error) }
})
