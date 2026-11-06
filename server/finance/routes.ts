import { randomBytes, randomUUID } from 'node:crypto'
import { accrueCommissionForPayment } from '../commissions/engine'
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { Router } from 'express'
import { db } from '../db'
import { financeAccounts, financeBudgets, financeGoals, financeRecurringRules, financeTransactions } from '../db/schema'
import {
  employees,
  users,
  userProfiles,
  entityOwnerships,
  financeAccounts as companyFinanceAccounts,
  financeTransactions as companyFinanceTransactions,
  financeExpenses,
  financeInvoices,
  financePayments,
  invoicePaymentLinks,
  financeReconciliations,
  financeTasks,
  clients,
  projectDeliverables,
  projects,
  companyLoans,
  companyLoanPayments,
  personalLiabilities,
  personalDebtPayments,
  companyLoanEligibilityPolicies,
  companyLoanApplications,
  workspaces,
} from '../db/app-schema'
import { getAuthenticatedUserId, getMembership } from '../auth/middleware'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { ApprovalError } from '../approvals/engine'
import { allocateRepayment, createSchedule, registerLoanDeps, submitLoanApproval } from '../loans/service'
import { ensureBankAccount, ensureSystemAccount, postJournal } from '../ledger/service'
import { selectPolicy } from '../approvals/engine'
import { calculateStripeFees } from '../../src/utils/financialRulesEngine'
import { afterInvoicePayment, companyName, moneyText, owingOf, paymentLinkRecipients, clientUsersOfProject, queueClientTexts } from '../payments/links'
import { enqueue } from '../jobs/queue'
import { isDeliverableAddress } from '../jobs/email'
import { stripe, stripeIsConfigured } from '../stripe/client'
import { addMoney, getScope, getUserId, handleRouteError, money, positiveInteger, positiveMoney, requiredText } from './validation'
const router = Router()

function generatePersonalFinanceId() {
  return `PF-${randomBytes(6).toString('hex').toUpperCase()}`
}
// ============================================================
// PERSONAL FINANCE
// ============================================================
router.get('/accounts', async (req, res) => {
  try {
    res.json(
      await db
        .select()
        .from(financeAccounts)
        .where(eq(financeAccounts.userId, getUserId(req))),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/accounts', async (req, res) => {
  try {
    const userId = getUserId(req)
    const name = requiredText(req.body.name, 'name')
    const openingBalance = money(req.body.openingBalance || 0, 'openingBalance')
    const [account] = await db
      .insert(financeAccounts)
      .values({
        userId,
        scope: getScope(req.body.scope),
        name,
        type: String(req.body.type || 'checking'),
        currency: String(req.body.currency || 'USD'),
        openingBalance,
        currentBalance: openingBalance,
      })
      .returning()
    res.status(201).json(account)
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.get('/transactions', async (req, res) => {
  try {
    res.json(
      await db
        .select()
        .from(financeTransactions)
        .where(eq(financeTransactions.userId, getUserId(req)))
        .orderBy(
          desc(financeTransactions.transactionDate),
          desc(financeTransactions.id),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/transactions', async (req, res) => {
  try {
    const userId = getUserId(req)
    const accountId = positiveInteger(req.body.accountId, 'accountId')
    const amount = money(req.body.amount, 'amount')
    const type = requiredText(req.body.type, 'type')
    const allowedTypes = [
      'income',
      'expense',
      'transfer',
      'deposit',
      'withdrawal',
      'adjustment',
    ]
    if (!allowedTypes.includes(type)) {
      throw new Error('Invalid transaction type')
    }
    const scope = getScope(req.body.scope)
    const description = requiredText(req.body.description, 'description')
    const transaction = await db.transaction(async (tx: any) => {
      const [account] = await tx
        .select()
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.id, accountId),
            eq(financeAccounts.userId, userId),
          ),
        )
        .limit(1)
      if (!account) {
        throw new Error('Account not found')
      }
      const transferAccountId =
        type === 'transfer'
          ? positiveInteger(req.body.transferAccountId, 'transferAccountId')
          : undefined
      if (transferAccountId === accountId) {
        throw new Error('Transfer accounts must be different')
      }
      const destination = transferAccountId
        ? (
            await tx
              .select()
              .from(financeAccounts)
              .where(
                and(
                  eq(financeAccounts.id, transferAccountId),
                  eq(financeAccounts.userId, userId),
                ),
              )
              .limit(1)
          )[0]
        : undefined
      if (transferAccountId && !destination) {
        throw new Error('Transfer destination account not found')
      }
      const [created] = await tx
        .insert(financeTransactions)
        .values({
          userId,
          accountId,
          scope,
          type,
          amount,
          description,
          transactionDate: req.body.transactionDate
            ? String(req.body.transactionDate)
            : undefined,
          category: req.body.category
            ? String(req.body.category)
            : null,
          counterparty: req.body.counterparty
            ? String(req.body.counterparty)
            : null,
          transferAccountId: transferAccountId ?? null,
        })
        .returning()
      const direction =
        type === 'income' || type === 'deposit'
          ? 1
          : type === 'expense' || type === 'withdrawal'
            ? -1
            : 0
      if (direction) {
        await tx
          .update(financeAccounts)
          .set({
            currentBalance: String(
              Number(account.currentBalance) + direction * Number(amount),
            ),
          })
          .where(
            and(
              eq(financeAccounts.id, accountId),
              eq(financeAccounts.userId, userId),
            ),
          )
      }
      if (destination && transferAccountId) {
        await tx
          .update(financeAccounts)
          .set({
            currentBalance: String(
              Number(account.currentBalance) - Number(amount),
            ),
          })
          .where(
            and(
              eq(financeAccounts.id, accountId),
              eq(financeAccounts.userId, userId),
            ),
          )
        await tx
          .update(financeAccounts)
          .set({
            currentBalance: String(
              Number(destination.currentBalance) + Number(amount),
            ),
          })
          .where(
            and(
              eq(financeAccounts.id, transferAccountId),
              eq(financeAccounts.userId, userId),
            ),
          )
      }
      return created
    })
    res.status(201).json(transaction)
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.delete('/transactions/:id', async (req, res) => {
  try {
    const userId = getUserId(req)
    const transactionId = positiveInteger(
      req.params.id,
      'transaction id',
    )
    await db.transaction(async (tx: any) => {
      const [transaction] = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.id, transactionId),
            eq(financeTransactions.userId, userId),
          ),
        )
        .limit(1)
      if (!transaction) {
        throw new Error('Transaction not found')
      }
      const direction =
        transaction.type === 'income' || transaction.type === 'deposit'
          ? -1
          : transaction.type === 'expense' ||
              transaction.type === 'withdrawal'
            ? 1
            : 0
      if (direction) {
        const [account] = await tx
          .select()
          .from(financeAccounts)
          .where(
            and(
              eq(financeAccounts.id, transaction.accountId),
              eq(financeAccounts.userId, userId),
            ),
          )
          .limit(1)
        if (account) {
          await tx
            .update(financeAccounts)
            .set({
              currentBalance: String(
                Number(account.currentBalance) +
                  direction * Number(transaction.amount),
              ),
            })
            .where(
              and(
                eq(financeAccounts.id, transaction.accountId),
                eq(financeAccounts.userId, userId),
              ),
            )
        }
      }
      await tx
        .delete(financeTransactions)
        .where(
          and(
            eq(financeTransactions.id, transactionId),
            eq(financeTransactions.userId, userId),
          ),
        )
    })
    res.status(204).send()
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.get('/budgets', async (req, res) => {
  try {
    res.json(
      await db
        .select()
        .from(financeBudgets)
        .where(eq(financeBudgets.userId, getUserId(req))),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.get('/goals', async (req, res) => {
  try {
    res.json(
      await db
        .select()
        .from(financeGoals)
        .where(eq(financeGoals.userId, getUserId(req))),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/goals', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>
    const name = requiredText(body.name, 'name')
    const targetAmount = money(body.targetAmount, 'targetAmount')
    const currentAmount = money(
      body.currentAmount || 0,
      'currentAmount',
    )
    const [goal] = await db
      .insert(financeGoals)
      .values({
        userId: getUserId(req),
        scope: getScope(body.scope),
        name,
        targetAmount,
        currentAmount,
        targetDate: body.targetDate
          ? String(body.targetDate)
          : null,
      })
      .returning()
    res.status(201).json(goal)
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.get('/recurring', async (req, res) => {
  try {
    res.json(
      await db
        .select()
        .from(financeRecurringRules)
        .where(
          and(
            eq(financeRecurringRules.userId, getUserId(req)),
            eq(financeRecurringRules.isActive, true),
          ),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// COMPANY FINANCE HELPERS
// ============================================================
function workspaceIdFromRequest(
  req: import('express').Request,
) {
  const value =
    typeof req.query.workspaceId === 'string'
      ? req.query.workspaceId.trim()
      : typeof req.body?.workspaceId === 'string'
        ? req.body.workspaceId.trim()
        : ''
  if (!value) {
    throw new Error('workspaceId is required')
  }
  return value
}
/**
 * Company Finance authorization.
 *
 * IMPORTANT:
 * Employee portalRole is stored on the employees table.
 * It is NOT read from membership.portalRole.
 *
 * Therefore:
 *   owner/admin/manager -> company finance access
 *   employee + employees.portalRole === finance -> finance access
 *   everything else -> denied
 */
async function requireCompanyFinanceAccess(
  req: import('express').Request,
  workspaceId: string,
) {
  const userId = getAuthenticatedUserId(req)
  const membership = await getMembership(
    userId,
    workspaceId,
  )
  if (!membership) {
    const error = new Error('Workspace access denied')
    ;(error as Error & { status?: number }).status = 403
    throw error
  }
  // Company-level management access
  if (
    ['owner', 'admin', 'manager'].includes(
      membership.role,
    )
  ) {
    return {
      userId,
      membership,
    }
  }
  // Employee Finance Portal access
  //
  // DO NOT check membership.portalRole here.
  // portalRole is stored in the employees table.
  if (membership.role === 'employee') {
    const [employee] = await db
      .select({
        id: employees.id,
        portalRole: employees.portalRole,
        status: employees.status,
      })
      .from(employees)
      .where(
        and(
          eq(employees.workspaceId, workspaceId),
          eq(employees.userId, userId),
          eq(employees.status, 'active'),
        ),
      )
      .limit(1)
    if (employee?.portalRole === 'finance') {
      return {
        userId,
        membership,
      }
    }
  }
  // Workspace RBAC: a custom or system role granted finance permissions (e.g. the Finance role)
  // may use company finance. Writes need finance.manage; reads accept finance.view too.
  try {
    const context = await resolveAuthorizationContext(req, workspaceId)
    const isRead = req.method === 'GET' || req.method === 'HEAD'
    if (context.permissions.includes('finance.manage') || (isRead && context.permissions.includes('finance.view'))) {
      return { userId, membership }
    }
  } catch {
    // fall through to the denial below
  }
  const error = new Error('Finance access denied')
  ;(error as Error & { status?: number }).status = 403
  throw error
}
// ============================================================
// COMPANY FINANCE DASHBOARD
// ============================================================
router.get('/company/dashboard', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(
      req,
      workspaceId,
    )
    const [
      accounts,
      invoices,
      expenses,
      payments,
    ] = await Promise.all([
      db
        .select()
        .from(companyFinanceAccounts)
        .where(
          and(
            eq(
              companyFinanceAccounts.workspaceId,
              workspaceId,
            ),
            eq(
              companyFinanceAccounts.status,
              'active',
            ),
          ),
        ),
      db
        .select()
        .from(financeInvoices)
        .where(
          eq(
            financeInvoices.workspaceId,
            workspaceId,
          ),
        ),
      db
        .select()
        .from(financeExpenses)
        .where(
          eq(
            financeExpenses.workspaceId,
            workspaceId,
          ),
        ),
      db
        .select()
        .from(financePayments)
        .where(
          eq(
            financePayments.workspaceId,
            workspaceId,
          ),
        ),
    ])
    const totalCash = accounts.reduce(
      (sum: number, row: any) =>
        sum + Number(row.currentBalance),
      0,
    )
    const totalReceivables = invoices.reduce(
      (sum: number, row: any) =>
        sum +
        Math.max(
          0,
          Number(row.totalAmount) -
            Number(row.paidAmount),
        ),
      0,
    )
    const totalExpenses = expenses
      .filter(
        // Employee claims count once approved; one still waiting, sent back, cancelled or rejected is not an expense of the company yet.
        (row: any) => !['rejected', 'pending_approval', 'needs_revision', 'cancelled'].includes(row.status),
      )
      .reduce(
        (sum: number, row: any) =>
          sum + Number(row.amount),
        0,
      )
    const totalPayments = payments
      .filter(
        (row: any) =>
          row.status === 'recorded' ||
          row.status === 'completed' ||
          row.status === 'posted',
      )
      .reduce(
        (sum: number, row: any) =>
          sum + Number(row.amount),
        0,
      )
    res.json({
      workspaceId,
      metrics: {
        totalCash: totalCash.toFixed(2),
        accountsCount: accounts.length,
        accountsReceivable:
          totalReceivables.toFixed(2),
        totalExpenses:
          totalExpenses.toFixed(2),
        totalPayments:
          totalPayments.toFixed(2),
        outstandingInvoices:
          invoices.filter(
            (row: any) =>
              Number(row.totalAmount) >
              Number(row.paidAmount),
          ).length,
      },
    })
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// COMPANY FINANCE ACCOUNTS
// ============================================================
router.get('/company/accounts', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(
      req,
      workspaceId,
    )
    res.json(
      await db
        .select()
        .from(companyFinanceAccounts)
        .where(
          eq(
            companyFinanceAccounts.workspaceId,
            workspaceId,
          ),
        )
        .orderBy(
          desc(
            companyFinanceAccounts.createdAt,
          ),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/company/accounts', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    const { userId } =
      await requireCompanyFinanceAccess(
        req,
        workspaceId,
      )
    const name = requiredText(
      req.body.name,
      'name',
    )
    const openingBalance = money(
      req.body.openingBalance || 0,
      'openingBalance',
    )
    const [account] = await db
      .insert(companyFinanceAccounts)
      .values({
        workspaceId,
        name,
        accountType: String(
          req.body.accountType || 'bank',
        ),
        currency: String(
          req.body.currency || 'USD',
        ),
        openingBalance,
        currentBalance: openingBalance,
        metadata: {
          createdByUserId: userId,
        },
      })
      .returning()
    res.status(201).json(account)
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// ============================================================
// COMPANY LOAN ELIGIBILITY + APPLICATIONS
// ============================================================
const DEFAULT_LOAN_POLICIES = {
  employee: { minimumTenureDays: 180, maximumLoanAmount: '3000', salaryMultiple: '3', maximumActiveLoans: 1, minimumGapDays: 90, allowProbation: false, requireActiveStatus: true, allowAdminOverride: true },
  partner: { minimumTenureDays: 90, maximumLoanAmount: '10000', salaryMultiple: null, maximumActiveLoans: 2, minimumGapDays: 60, allowProbation: true, requireActiveStatus: true, allowAdminOverride: true },
} as const
function normalizePersonType(value: unknown) {
  const type = String(value || '').trim().toLowerCase()
  if (type !== 'employee' && type !== 'partner') throw new Error('personType must be employee or partner')
  return type as 'employee' | 'partner'
}
async function getLoanPolicy(workspaceId: string, personType: 'employee' | 'partner') {
  const [policy] = await db.select().from(companyLoanEligibilityPolicies).where(and(eq(companyLoanEligibilityPolicies.workspaceId, workspaceId), eq(companyLoanEligibilityPolicies.personType, personType), eq(companyLoanEligibilityPolicies.status, 'active'))).limit(1)
  return policy || { workspaceId, personType, ...DEFAULT_LOAN_POLICIES[personType] }
}
async function getActiveLoanCount(workspaceId: string, applicantUserId: string) {
  const rows = await db.select({ id: companyLoans.id, currentBalance: companyLoans.currentBalance }).from(companyLoans).where(and(eq(companyLoans.workspaceId, workspaceId), eq(companyLoans.borrowerUserId, applicantUserId), eq(companyLoans.status, 'active')))
  return rows.filter((row: any) => Number(row.currentBalance) > 0.009).length
}
async function resolveLoanPerson(workspaceId: string, applicantUserId: string) {
  const [user] = await db.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status }).from(users).where(eq(users.id, applicantUserId)).limit(1)
  if (!user) throw new Error('Person not found')
  const [employee] = await db.select().from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.userId, applicantUserId), eq(employees.status, 'active'))).limit(1)
  if (employee) {
    const metadata = (employee.metadata || {}) as Record<string, unknown>
    const hireDateValue = metadata.hireDate || metadata.hire_date
    const monthlyIncome = Number(metadata.monthlyGross || metadata.monthly_gross || 0)
    const probationStatus = String(metadata.probationStatus || metadata.probation_status || '').trim().toLowerCase()
    return { user, personType: 'employee' as const, name: employee.name, email: employee.email || user.email, role: employee.title || employee.portalRole || 'Employee', status: employee.status, startDate: hireDateValue ? String(hireDateValue) : null, monthlyIncome, probationStatus, employeeId: employee.id }
  }
  const [partner] = await db.select().from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.userId, applicantUserId), eq(entityOwnerships.status, 'active'))).limit(1)
  if (partner) return { user, personType: 'partner' as const, name: user.displayName, email: user.email, role: partner.entityRole || 'Partner', status: partner.status, startDate: partner.createdAt ? new Date(partner.createdAt).toISOString().slice(0, 10) : null, monthlyIncome: 0, probationStatus: '', employeeId: null }
  throw new Error('Person is not an active employee or partner of this company')
}
function daysSince(dateValue: string | null) {
  if (!dateValue) return 0
  const start = new Date(dateValue + 'T00:00:00Z').getTime()
  if (!Number.isFinite(start)) return 0
  return Math.max(0, Math.floor((Date.now() - start) / 86400000))
}
async function evaluateLoanEligibility(workspaceId: string, applicantUserId: string, requestedAmount: number) {
  const person = await resolveLoanPerson(workspaceId, applicantUserId)
  const policy = await getLoanPolicy(workspaceId, person.personType)
  const activeLoanCount = await getActiveLoanCount(workspaceId, applicantUserId)
  const tenureDays = daysSince(person.startDate)
  const reasons: string[] = []

  if (policy.requireActiveStatus && person.status !== 'active') {
    reasons.push('Person is not active')
  }

  if (tenureDays < Number(policy.minimumTenureDays)) {
    reasons.push('Minimum tenure is ' + policy.minimumTenureDays + ' days')
  }

  if (
    person.personType === 'employee' &&
    person.probationStatus === 'probation' &&
    !policy.allowProbation
  ) {
    reasons.push('Employees on probation are not eligible for this loan')
  }

  if (activeLoanCount >= Number(policy.maximumActiveLoans)) {
    reasons.push('Maximum active loans allowed is ' + policy.maximumActiveLoans)
  }
  const [lastLoan] = await db
    .select({
      id: companyLoans.id,
      status: companyLoans.status,
      originationDate: companyLoans.originationDate,
    })
    .from(companyLoans)
    .where(
      and(
        eq(companyLoans.workspaceId, workspaceId),
        eq(companyLoans.borrowerUserId, applicantUserId),
      ),
    )
    .orderBy(desc(companyLoans.originationDate))
    .limit(1)

  if (
    lastLoan &&
    lastLoan.status !== 'active' &&
    Number(policy.minimumGapDays) > 0
  ) {
    const [lastPayment] = await db
      .select({
        paymentDate: companyLoanPayments.paymentDate,
      })
      .from(companyLoanPayments)
      .where(
        and(
          eq(companyLoanPayments.workspaceId, workspaceId),
          eq(companyLoanPayments.loanId, lastLoan.id),
        ),
      )
      .orderBy(desc(companyLoanPayments.paymentDate))
      .limit(1)

    if (lastPayment?.paymentDate) {
      const daysSinceLastPayment = daysSince(
        String(lastPayment.paymentDate),
      )

      if (daysSinceLastPayment < Number(policy.minimumGapDays)) {
        const remainingGapDays =
          Number(policy.minimumGapDays) - daysSinceLastPayment

        reasons.push(
          'Minimum gap between loans is ' +
            policy.minimumGapDays +
            ' days. ' +
            remainingGapDays +
            ' days remaining.',
        )
      }
    }
  }

  let maximumEligibleAmount = Number(policy.maximumLoanAmount)

  if (policy.salaryMultiple != null && person.monthlyIncome > 0) {
    maximumEligibleAmount = Math.min(
      maximumEligibleAmount,
      person.monthlyIncome * Number(policy.salaryMultiple),
    )
  } else if (
    policy.salaryMultiple != null &&
    person.personType === 'employee'
  ) {
    reasons.push(
      'Monthly income is not available for salary-multiple eligibility',
    )
  }

  if (
    requestedAmount > Number(policy.maximumLoanAmount)
  ) {
    reasons.push(
      'Requested amount exceeds the maximum loan amount of ' +
        Number(policy.maximumLoanAmount).toFixed(2),
    )
  }

  if (requestedAmount > maximumEligibleAmount) {
    reasons.push(
      'Requested amount exceeds the calculated eligible amount of ' +
        maximumEligibleAmount.toFixed(2),
    )
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    maximumEligibleAmount: maximumEligibleAmount.toFixed(2),
    activeLoanCount,
    tenureDays,
    policy,
    person,
  }
}
router.get('/company/loan-people', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req); await requireCompanyFinanceAccess(req, workspaceId)
    const [employeeRows, partnerRows] = await Promise.all([
      db.select().from(employees).where(and(eq(employees.workspaceId, workspaceId), eq(employees.status, 'active'))),
      db.select().from(entityOwnerships).where(and(eq(entityOwnerships.workspaceId, workspaceId), eq(entityOwnerships.status, 'active'))),
    ])
    const ids = Array.from(new Set([...employeeRows.map((r: any) => r.userId).filter(Boolean) as string[], ...partnerRows.map((r: any) => r.userId)]))
    const people = []
    for (const applicantUserId of ids) {
      try {
        const person = await resolveLoanPerson(workspaceId, applicantUserId)
        const [profile] = await db.select({ personalFinanceId: userProfiles.personalFinanceId }).from(userProfiles).where(eq(userProfiles.userId, applicantUserId)).limit(1)
        const eligibility = await evaluateLoanEligibility(workspaceId, applicantUserId, 0)
        people.push({ userId: applicantUserId, personalFinanceId: profile?.personalFinanceId || null, name: person.name, email: person.email, personType: person.personType, role: person.role, status: person.status, startDate: person.startDate, activeLoanCount: eligibility.activeLoanCount, maximumEligibleAmount: eligibility.maximumEligibleAmount, eligible: eligibility.reasons.length === 0, eligibilityReasons: eligibility.reasons })
      } catch { /* Ignore members who are not valid loan people. */ }
    }
    res.json(people)
  } catch (error) { handleRouteError(res, error) }
})
router.get('/company/loan-eligibility/policies', async (req, res) => {
  try { const workspaceId = workspaceIdFromRequest(req); await requireCompanyFinanceAccess(req, workspaceId); res.json(await Promise.all([getLoanPolicy(workspaceId, 'employee'), getLoanPolicy(workspaceId, 'partner')])) } catch (error) { handleRouteError(res, error) }
})
router.put('/company/loan-eligibility/policies/:personType', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req); const { userId } = await requireCompanyFinanceAccess(req, workspaceId); const personType = normalizePersonType(req.params.personType)
    const values = { workspaceId, personType, minimumTenureDays: Math.max(0, Number(req.body.minimumTenureDays ?? 0)), maximumLoanAmount: money(req.body.maximumLoanAmount ?? 0, 'maximumLoanAmount'), salaryMultiple: req.body.salaryMultiple == null || req.body.salaryMultiple === '' ? null : money(req.body.salaryMultiple, 'salaryMultiple'), maximumActiveLoans: Math.max(1, Number(req.body.maximumActiveLoans ?? 1)), minimumGapDays: Math.max(0, Number(req.body.minimumGapDays ?? 0)), allowProbation: Boolean(req.body.allowProbation), requireActiveStatus: req.body.requireActiveStatus !== false, allowAdminOverride: req.body.allowAdminOverride !== false, status: 'active', metadata: { updatedByUserId: userId } }
    const [policy] = await db.insert(companyLoanEligibilityPolicies).values(values).onConflictDoUpdate({ target: [companyLoanEligibilityPolicies.workspaceId, companyLoanEligibilityPolicies.personType], set: { ...values, updatedAt: new Date() } }).returning()
    await recordAudit(req, { workspaceId, action: 'loan_policy.updated', entityType: 'loan_policy', entityId: policy.id, after: values })
    res.json(policy)
  } catch (error) { handleRouteError(res, error) }
})
router.get('/company/loan-applications', async (req, res) => {
  try { const workspaceId = workspaceIdFromRequest(req); await requireCompanyFinanceAccess(req, workspaceId); res.json(await db.select().from(companyLoanApplications).where(eq(companyLoanApplications.workspaceId, workspaceId)).orderBy(desc(companyLoanApplications.createdAt))) } catch (error) { handleRouteError(res, error) }
})
router.post('/company/loan-applications', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req); const authenticatedUserId = getAuthenticatedUserId(req); const applicantUserId = String(req.body.applicantUserId || authenticatedUserId).trim()
    if (applicantUserId !== authenticatedUserId) throw new Error('You can only submit a loan application for your own Personal Finance ID')
    const requestedAmount = positiveMoney(req.body.requestedAmount, 'requestedAmount'); const purpose = requiredText(req.body.purpose, 'purpose')
    const requestedTermMonths = req.body.requestedTermMonths == null ? null : positiveInteger(req.body.requestedTermMonths, 'requestedTermMonths')
    const [workspaceRow] = await db.select({ currency: workspaces.currency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const companyCurrency = workspaceRow?.currency || 'USD'
    const loanCurrency = String(req.body.currency || companyCurrency).trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(loanCurrency)) throw new Error('currency must be a three-letter code such as USD or PKR')
    const eligibility = await evaluateLoanEligibility(workspaceId, applicantUserId, Number(requestedAmount))
    // Eligibility limits are written in the company currency; they are never compared with an amount in another currency.
    if (loanCurrency !== companyCurrency) {
      eligibility.eligible = false
      eligibility.reasons.push(`Eligibility limits are set in ${companyCurrency}; a loan in ${loanCurrency} needs an approved exception`)
    }
    const [profile] = await db.select({ personalFinanceId: userProfiles.personalFinanceId }).from(userProfiles).where(eq(userProfiles.userId, applicantUserId)).limit(1)
    let personalFinanceId = profile?.personalFinanceId || null

    if (!personalFinanceId) {
      personalFinanceId = generatePersonalFinanceId()
      await db
        .update(userProfiles)
        .set({ personalFinanceId })
        .where(eq(userProfiles.userId, applicantUserId))
    }
    // When the company has a loan approval policy, the application is also submitted to the approval engine (nothing is recorded if that is refused).
    const applicationId = randomUUID()
    let approvalRequestId: string | null = null
    if (await selectPolicy(workspaceId, 'loan', Number(requestedAmount), null, loanCurrency)) {
      approvalRequestId = (await submitLoanApproval({ workspaceId, applicationId, applicantUserId, amount: requestedAmount, currency: loanCurrency, purpose, reasons: eligibility.reasons, eligible: eligibility.eligible, actor: { userId: authenticatedUserId, req } })).id
    }
    const [application] = await db.insert(companyLoanApplications).values({ id: applicationId, currency: loanCurrency, metadata: approvalRequestId ? { approvalRequestId } : {}, workspaceId, applicantUserId, personalFinanceId, applicantName: eligibility.person.name, applicantRole: eligibility.person.role, requestedAmount, requestedTermMonths, purpose, repaymentMethod: req.body.repaymentMethod ? String(req.body.repaymentMethod) : null, status: 'pending', eligibilityStatus: eligibility.eligible ? 'eligible' : 'ineligible', eligibilitySnapshot: { checkedAt: new Date().toISOString(), reasons: eligibility.reasons, maximumEligibleAmount: eligibility.maximumEligibleAmount, activeLoanCount: eligibility.activeLoanCount, tenureDays: eligibility.tenureDays, personType: eligibility.person.personType } }).returning()
    res.status(201).json({ application, eligibility, approvalRequestId })
  } catch (error) { if (error instanceof ApprovalError) return void res.status(error.status).json({ error: error.message }); handleRouteError(res, error) }
})
async function createCompanyLoanFromApplication(
  tx: any,
  workspaceId: string,
  application: any,
  userId: string,
  disbursementAccountId: string,
) {
  const accountId = String(disbursementAccountId || '').trim()
  if (!accountId) {
    throw new Error('disbursementAccountId is required for approval')
  }

  const [account] = await tx
    .select()
    .from(companyFinanceAccounts)
    .where(
      and(
        eq(companyFinanceAccounts.id, accountId),
        eq(companyFinanceAccounts.workspaceId, workspaceId),
      ),
    )
    .limit(1)
        .for('update')

  if (!account) {
    throw new Error('Disbursement company finance account not found')
  }

  const principalAmount = Number(application.requestedAmount)
  const requestedTermMonths = Number(application.requestedTermMonths || 0)
  if (account.currency !== application.currency) {
    throw new Error(`The paying account holds ${account.currency}, but the loan is in ${application.currency}. Choose an account in ${application.currency}.`)
  }

  if (!Number.isInteger(requestedTermMonths) || requestedTermMonths <= 0) {
    throw new Error('A valid requestedTermMonths is required before loan approval')
  }

  const originationDate = new Date()

  const maturityDate = new Date(originationDate)
  maturityDate.setMonth(maturityDate.getMonth() + requestedTermMonths)

  const nextPaymentDue = new Date(originationDate)
  nextPaymentDue.setMonth(nextPaymentDue.getMonth() + 1)

  const monthlyPayment = principalAmount / requestedTermMonths

  const originationDateText = originationDate.toISOString().slice(0, 10)
  const maturityDateText = maturityDate.toISOString().slice(0, 10)
  const nextPaymentDueText = nextPaymentDue.toISOString().slice(0, 10)

  if (Number(account.currentBalance) < principalAmount) {
    throw new Error('Insufficient company account balance for this loan')
  }

  const loanNumber =
    `CL-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${application.id.slice(0, 8).toUpperCase()}`

  const existing = await tx
    .select({ id: companyLoans.id })
    .from(companyLoans)
    .where(
      and(
        eq(companyLoans.workspaceId, workspaceId),
        eq(companyLoans.loanNumber, loanNumber),
      ),
    )
    .limit(1)
        .for('update')

  if (existing.length) {
    throw new Error('A company loan already exists for this application')
  }

  const [loan] = await tx
    .insert(companyLoans)
    .values({
      workspaceId,
      loanNumber,
      borrowerUserId: application.applicantUserId,
      borrowerName: application.applicantName,
      borrowerEmail: null,
      borrowerRole: application.applicantRole,
      name: 'Company Loan',
      loanType:
        application.applicantRole === 'partner'
          ? 'Partner Advance'
          : 'Employee Loan',
      currency: application.currency,
      principalAmount: principalAmount.toFixed(2),
      currentBalance: principalAmount.toFixed(2),
      interestRate: '0',
      monthlyPayment: monthlyPayment.toFixed(2),
      originationDate: originationDateText,
      maturityDate: maturityDateText,
      nextPaymentDue: nextPaymentDueText,
      repaymentMethod: application.repaymentMethod,
      status: 'active',
      approvalStatus: 'approved',
      approvedByUserId: userId,
      approvedAt: new Date(),
      purpose: application.purpose,
      notes: application.decisionNotes,
      metadata: {
        disbursementAccountId: accountId,
        applicationId: application.id,
      },
    })
    .returning()

  const [liability] = await tx
    .insert(personalLiabilities)
    .values({
      userId: application.applicantUserId,
      name: 'Company Loan',
      liabilityType: 'Company Loan',
      currentBalance: principalAmount.toFixed(2),
      originalBalance: principalAmount.toFixed(2),
      interestRate: '0',
      paymentAmount: monthlyPayment.toFixed(2),
      paymentFrequency: 'monthly',
      nextPaymentDate: nextPaymentDueText,
      startDate: originationDateText,
      currency: application.currency,
      status: 'active',
      notes: `Linked to company loan ${loanNumber} (${loan.id})`,
      linkedCompanyLoanId: loan.id,
    })
    .returning()

  const [transaction] = await tx
    .insert(companyFinanceTransactions)
    .values({
      workspaceId,
      accountId,
      transactionType: 'adjustment',
      category: 'company_loan_disbursement',
      description:
        `Loan disbursement - ${loanNumber} - ${application.applicantName}`,
      amount: (-principalAmount).toFixed(2),
      transactionDate: new Date().toISOString().slice(0, 10),
      reference: loanNumber,
      createdByUserId: userId,
      status: 'posted',
      metadata: {
        loanId: loan.id,
        applicationId: application.id,
        borrowerUserId: application.applicantUserId,
        direction: 'company_to_borrower',
      },
    })
    .returning()

  {
    const bank = await ensureBankAccount(tx, workspaceId, account, userId)
    const receivable = await ensureSystemAccount(tx, workspaceId, 'loans_receivable', loan.currency)
    await postJournal(tx, { workspaceId, entryDate: originationDateText, memo: `Loan disbursement ${loanNumber} to ${application.applicantName}`, currency: loan.currency, sourceType: 'loan_disbursement', sourceId: loan.id, idempotencyKey: `loan-disbursement:${loan.id}`, createdByUserId: userId, lines: [{ accountId: receivable, debit: principalAmount.toFixed(2), dimension: { loanId: loan.id, loanNumber } }, { accountId: bank, credit: principalAmount.toFixed(2) }] })
  }
  await tx
    .update(companyFinanceAccounts)
    .set({
      currentBalance: (
        Number(account.currentBalance) - principalAmount
      ).toFixed(2),
    })
    .where(
      and(
        eq(companyFinanceAccounts.id, accountId),
        eq(companyFinanceAccounts.workspaceId, workspaceId),
      ),
    )

  const [updatedLoan] = await tx
    .update(companyLoans)
    .set({
      personalLiabilityId: liability.id,
      metadata: {
        disbursementAccountId: accountId,
        disbursementTransactionId: transaction.id,
        applicationId: application.id,
      },
    })
    .where(
      and(
        eq(companyLoans.id, loan.id),
        eq(companyLoans.workspaceId, workspaceId),
      ),
    )
    .returning()

  await createSchedule(tx, updatedLoan, updatedLoan.principalAmount, requestedTermMonths, originationDateText, 1)

  return {
    loan: updatedLoan,
    liability,
    transaction,
  }
}

router.patch('/company/loan-applications/:id/decision', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const decision = String(req.body.decision || '').trim().toLowerCase()

    if (!['approved', 'rejected', 'needs_information'].includes(decision)) {
      throw new Error(
        'decision must be approved, rejected, or needs_information',
      )
    }

    const [application] = await db
      .select()
      .from(companyLoanApplications)
      .where(
        and(
          eq(companyLoanApplications.id, req.params.id),
          eq(companyLoanApplications.workspaceId, workspaceId),
        ),
      )
      .limit(1)

    if (!application) {
      throw new Error('Loan application not found')
    }

    if (application.status !== 'pending') {
      throw new Error('Only pending applications can be decided')
    }

    if (application.applicantUserId === userId) {
      throw new Error('You cannot approve or reject your own loan application')
    }
    if ((application.metadata as { approvalRequestId?: string } | null)?.approvalRequestId) {
      throw new Error('This company decides loans through Approvals (it has a loan approval policy). Decide this application there.')
    }

    const eligibility = await evaluateLoanEligibility(
      workspaceId,
      application.applicantUserId,
      Number(application.requestedAmount),
    )

    const override = Boolean(req.body.overrideEligibility)
    const overrideReason = String(req.body.overrideReason || '').trim()

    if (
      decision === 'approved' &&
      !eligibility.eligible &&
      (!eligibility.policy.allowAdminOverride || !override || !overrideReason)
    ) {
      throw new Error(
        'Application is not eligible. An eligibility override is not allowed or a valid override reason is required.',
      )
    }

    if (decision === 'approved') {
      const disbursementAccountId = String(
        req.body.disbursementAccountId || '',
      ).trim()

      if (!disbursementAccountId) {
        throw new Error(
          'disbursementAccountId is required when approving a loan',
        )
      }

      const result = await db.transaction(async (tx: any) => {
        // Serialise concurrent decisions: only the first caller can still see the application as pending.
        const [claimed] = await tx
          .select({ status: companyLoanApplications.status })
          .from(companyLoanApplications)
          .where(and(eq(companyLoanApplications.id, application.id), eq(companyLoanApplications.workspaceId, workspaceId)))
          .limit(1)
          .for('update')
        if (!claimed || claimed.status !== 'pending') {
          throw new Error('Only pending applications can be decided')
        }
        const loanResult = await createCompanyLoanFromApplication(
          tx,
          workspaceId,
          application,
          userId,
          disbursementAccountId,
        )

        const [updatedApplication] = await tx
          .update(companyLoanApplications)
          .set({
            status: 'approved',
            eligibilityStatus: eligibility.eligible
              ? 'eligible'
              : 'ineligible',
            eligibilitySnapshot: {
              ...((application.eligibilitySnapshot || {}) as Record<
                string,
                unknown
              >),
              finalCheckAt: new Date().toISOString(),
              finalReasons: eligibility.reasons,
              overrideEligibility: override,
              overrideReason: override ? overrideReason : null,
              activeLoanCount: eligibility.activeLoanCount,
              maximumEligibleAmount: eligibility.maximumEligibleAmount,
            },
            decisionNotes: req.body.notes
              ? String(req.body.notes)
              : null,
            decidedByUserId: userId,
            decidedAt: new Date(),
            companyLoanId: loanResult.loan.id,
          })
          .where(
            and(
              eq(companyLoanApplications.id, application.id),
              eq(companyLoanApplications.workspaceId, workspaceId),
            ),
          )
          .returning()

        return {
          application: updatedApplication,
          loan: loanResult.loan,
          liability: loanResult.liability,
          transaction: loanResult.transaction,
          eligibility,
        }
      })

      await recordAudit(req, { workspaceId, action: 'loan_application.approved', entityType: 'loan_application', entityId: application.id, after: { loanId: result.loan.id, amount: application.requestedAmount, overrideEligibility: override, overrideReason: override ? overrideReason : null } })
      return res.json(result)
    }

    const [updated] = await db
      .update(companyLoanApplications)
      .set({
        status: decision,
        eligibilityStatus: eligibility.eligible
          ? 'eligible'
          : 'ineligible',
        eligibilitySnapshot: {
          ...((application.eligibilitySnapshot || {}) as Record<
            string,
            unknown
          >),
          finalCheckAt: new Date().toISOString(),
          finalReasons: eligibility.reasons,
          overrideEligibility: false,
          overrideReason: null,
          activeLoanCount: eligibility.activeLoanCount,
          maximumEligibleAmount: eligibility.maximumEligibleAmount,
        },
        decisionNotes: req.body.notes
          ? String(req.body.notes)
          : null,
        decidedByUserId: userId,
        decidedAt: new Date(),
      })
      .where(
        and(
          eq(companyLoanApplications.id, application.id),
          eq(companyLoanApplications.workspaceId, workspaceId),
        ),
      )
      .returning()

    await recordAudit(req, { workspaceId, action: `loan_application.${decision}`, entityType: 'loan_application', entityId: application.id, after: { decision } })
    return res.json({
      application: updated,
      eligibility,
    })
  } catch (error) {
    handleRouteError(res, error)
  }
})

// ============================================================
// COMPANY LOANS
// ============================================================
router.get('/company/loans', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const rows = await db.select().from(companyLoans).where(
      eq(companyLoans.workspaceId, workspaceId),
    ).orderBy(desc(companyLoans.createdAt))
    const applications = await db
      .select({
        id: companyLoanApplications.id,
        companyLoanId: companyLoanApplications.companyLoanId,
      })
      .from(companyLoanApplications)
      .where(eq(companyLoanApplications.workspaceId, workspaceId))

    const applicationByLoanId = new Map(
      applications
        .filter((application: any) => application.companyLoanId)
        .map((application: any) => [application.companyLoanId, application.id]),
    )

    res.json(
      rows.map((loan: any) => ({
        ...loan,
        applicationId: applicationByLoanId.get(loan.id),
      })),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/company/loans', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const borrowerUserId = String(req.body.borrowerUserId || '').trim()
    if (!borrowerUserId) throw new Error('borrowerUserId is required')
    const borrowerMembership = await getMembership(
      borrowerUserId,
      workspaceId,
    )
    if (!borrowerMembership) {
      throw new Error('Borrower is not a member of this company')
    }
    const loanNumber = requiredText(req.body.loanNumber, 'loanNumber')
    const name = requiredText(req.body.name || 'Company Loan', 'name')
    const loanType = requiredText(
      req.body.loanType || 'Partner Advance',
      'loanType',
    )
    const principalAmount = positiveMoney(
      req.body.principalAmount,
      'principalAmount',
    )
    const originationDate = req.body.originationDate
      ? String(req.body.originationDate)
      : new Date().toISOString().slice(0, 10)
    const maturityDate = req.body.maturityDate
      ? String(req.body.maturityDate)
      : null
    const nextPaymentDue = req.body.nextPaymentDue
      ? String(req.body.nextPaymentDue)
      : null
    const interestRate =
      req.body.interestRate == null
        ? '0'
        : money(req.body.interestRate, 'interestRate')
    const monthlyPayment =
      req.body.monthlyPayment == null
        ? '0'
        : money(req.body.monthlyPayment, 'monthlyPayment')
    const repaymentMethod = req.body.repaymentMethod
      ? String(req.body.repaymentMethod)
      : null
    const purpose = req.body.purpose
      ? String(req.body.purpose)
      : null
    const notes = req.body.notes
      ? String(req.body.notes)
      : null
    const borrowerName = String(
      req.body.borrowerName || borrowerUserId,
    )
    const borrowerEmail = req.body.borrowerEmail
      ? String(req.body.borrowerEmail)
      : null
    const borrowerRole = req.body.borrowerRole
      ? String(req.body.borrowerRole)
      : null
    const accountId = String(
      req.body.disbursementAccountId || '',
    ).trim()
    if (!accountId) {
      throw new Error('disbursementAccountId is required')
    }
    const result = await db.transaction(async (tx: any) => {
      const [existing] = await tx
        .select({ id: companyLoans.id })
        .from(companyLoans)
        .where(
          and(
            eq(companyLoans.workspaceId, workspaceId),
            eq(companyLoans.loanNumber, loanNumber),
          ),
        )
        .limit(1)
        .for('update')
      if (existing) {
        throw new Error(
          'A loan with this loanNumber already exists in this company',
        )
      }
      const [account] = await tx
        .select()
        .from(companyFinanceAccounts)
        .where(
          and(
            eq(companyFinanceAccounts.id, accountId),
            eq(companyFinanceAccounts.workspaceId, workspaceId),
          ),
        )
        .limit(1)
        .for('update')
      if (!account) {
        throw new Error(
          'Disbursement company finance account not found',
        )
      }
      if (
        Number(account.currentBalance) <
        Number(principalAmount)
      ) {
        throw new Error(
          'Insufficient company account balance for this loan',
        )
      }
      const [loan] = await tx
        .insert(companyLoans)
        .values({
          workspaceId,
          loanNumber,
          borrowerUserId,
          borrowerName,
          borrowerEmail,
          borrowerRole,
          name,
          loanType,
          currency: account.currency,
          principalAmount,
          currentBalance: principalAmount,
          interestRate,
          monthlyPayment,
          originationDate,
          maturityDate,
          nextPaymentDue,
          repaymentMethod,
          status: 'active',
          approvalStatus: 'approved',
          approvedByUserId: userId,
          approvedAt: new Date(),
          purpose,
          notes,
          metadata: {
            disbursementAccountId: accountId,
          },
        })
        .returning()
      const [liability] = await tx
        .insert(personalLiabilities)
        .values({
          userId: borrowerUserId,
          name,
          liabilityType: 'Company Loan',
          currentBalance: principalAmount,
          originalBalance: principalAmount,
          interestRate,
          paymentAmount: monthlyPayment,
          paymentFrequency: 'monthly',
          nextPaymentDate: nextPaymentDue,
          startDate: originationDate,
          currency: account.currency,
          status: 'active',
          notes: `Linked to company loan ${loanNumber} (${loan.id})`,
          linkedCompanyLoanId: loan.id,
        })
        .returning()
      const [transaction] = await tx
        .insert(companyFinanceTransactions)
        .values({
          workspaceId,
          accountId,
          transactionType: 'adjustment',
          category: 'company_loan_disbursement',
          description:
            `Loan disbursement - ${loanNumber} - ${borrowerName}`,
          amount: String(
            -Number(principalAmount).toFixed(2),
          ),
          transactionDate: originationDate,
          reference: loanNumber,
          createdByUserId: userId,
          status: 'posted',
          metadata: {
            loanId: loan.id,
            borrowerUserId,
            direction: 'company_to_borrower',
          },
        })
        .returning()


      {
        const bank = await ensureBankAccount(tx, workspaceId, account, userId)
        const receivable = await ensureSystemAccount(tx, workspaceId, 'loans_receivable', account.currency)
        await postJournal(tx, { workspaceId, entryDate: originationDate, memo: `Loan disbursement ${loanNumber} to ${borrowerName}`, currency: account.currency, sourceType: 'loan_disbursement', sourceId: loan.id, idempotencyKey: `loan-disbursement:${loan.id}`, createdByUserId: userId, lines: [{ accountId: receivable, debit: Number(principalAmount).toFixed(2), dimension: { loanId: loan.id, loanNumber } }, { accountId: bank, credit: Number(principalAmount).toFixed(2) }] })
      }
      await tx
        .update(companyFinanceAccounts)
        .set({
          currentBalance: String(
            (
              Number(account.currentBalance) -
              Number(principalAmount)
            ).toFixed(2),
          ),
        })
        .where(
          and(
            eq(companyFinanceAccounts.id, accountId),
            eq(companyFinanceAccounts.workspaceId, workspaceId),
          ),
        )
      const [updatedLoan] = await tx
        .update(companyLoans)
        .set({
          personalLiabilityId: liability.id,
          metadata: {
            disbursementAccountId: accountId,
            disbursementTransactionId: transaction.id,
          },
        })
        .where(
          and(
            eq(companyLoans.id, loan.id),
            eq(companyLoans.workspaceId, workspaceId),
          ),
        )
        .returning()
      return {
        loan: updatedLoan,
        liability,
        transaction,
      }
    })
    await recordAudit(req, { workspaceId, action: 'loan.disbursed', entityType: 'loan', entityId: result.loan.id, after: { loanNumber, borrowerUserId, principalAmount, accountId } })
    res.status(201).json(result)
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.get('/company/loans/:id/payments', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const rows = await db
      .select()
      .from(companyLoanPayments)
      .where(
        and(
          eq(companyLoanPayments.workspaceId, workspaceId),
          eq(companyLoanPayments.loanId, req.params.id),
        ),
      )
      .orderBy(
        desc(companyLoanPayments.paymentDate),
        desc(companyLoanPayments.createdAt),
      )
    res.json(rows)
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/company/loans/:id/payments', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } =
      await requireCompanyFinanceAccess(req, workspaceId)
    const paymentAmount = positiveMoney(req.body.amount, 'amount')
    const principalAmount =
      req.body.principalAmount == null
        ? Number(paymentAmount)
        : money(req.body.principalAmount, 'principalAmount')
    const interestAmount =
      req.body.interestAmount == null
        ? 0
        : money(req.body.interestAmount, 'interestAmount')
    if (
      Number(principalAmount) +
        Number(interestAmount) >
      Number(paymentAmount) + 0.01
    ) {
      throw new Error(
        'Principal plus interest cannot exceed payment amount',
      )
    }
    const paymentDate = req.body.paymentDate
      ? String(req.body.paymentDate)
      : new Date().toISOString().slice(0, 10)
    const accountId = String(
      req.body.accountId || '',
    ).trim()
    if (!accountId) {
      throw new Error('accountId is required')
    }
    const rawKey = req.get('Idempotency-Key') ?? req.body.idempotencyKey
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim().slice(0, 100) : null
    const result: any = await db.transaction(async (tx: any) => {
      const [loan] = await tx
        .select()
        .from(companyLoans)
        .where(
          and(
            eq(companyLoans.id, req.params.id),
            eq(companyLoans.workspaceId, workspaceId),
          ),
        )
        .limit(1)
        .for('update')
      if (!loan) {
        throw new Error('Company loan not found')
      }
      // The loan row is locked, so a repeated request waits here and then finds the first one.
      if (idempotencyKey) {
        const [previous] = await tx.select().from(companyLoanPayments).where(and(eq(companyLoanPayments.workspaceId, workspaceId), eq(companyLoanPayments.idempotencyKey, idempotencyKey))).limit(1)
        if (previous) {
          if (previous.loanId !== loan.id || Number(previous.amount) !== Number(paymentAmount)) throw new Error('This idempotency key was already used for a different repayment')
          return { replayed: true, payment: previous, loanBalance: loan.currentBalance, loanStatus: loan.status }
        }
      }
      if (!loan.personalLiabilityId) {
        throw new Error(
          'Company loan is not linked to a Personal Finance liability',
        )
      }
      if (loan.status !== 'active') {
        throw new Error('Loan is not open for repayment')
      }
      if (
        Number(principalAmount) >
        Number(loan.currentBalance)
      ) {
        throw new Error(
          'Principal payment cannot exceed the remaining loan balance',
        )
      }
      const [account] = await tx
        .select()
        .from(companyFinanceAccounts)
        .where(
          and(
            eq(companyFinanceAccounts.id, accountId),
            eq(companyFinanceAccounts.workspaceId, workspaceId),
          ),
        )
        .limit(1)
        .for('update')
      if (!account) {
        throw new Error('Company finance account not found')
      }
      if (account.currency !== loan.currency) {
        throw new Error(`This loan is in ${loan.currency}; repay into an account that holds ${loan.currency}, not ${account.currency}`)
      }
      const [liability] = await tx
        .select()
        .from(personalLiabilities)
        .where(
          and(
            eq(personalLiabilities.id, loan.personalLiabilityId),
            eq(
              personalLiabilities.userId,
              loan.borrowerUserId,
            ),
          ),
        )
        .limit(1)
        .for('update')
      if (!liability) {
        throw new Error(
          'Linked Personal Finance liability not found',
        )
      }
      if (
        Number(principalAmount) >
        Number(liability.currentBalance)
      ) {
        throw new Error(
          'Principal payment exceeds the linked Personal Finance balance',
        )
      }
      const balanceAfter = Math.max(
        0,
        Number(loan.currentBalance) -
          Number(principalAmount),
      )
      const liabilityBalanceAfter = Math.max(
        0,
        Number(liability.currentBalance) -
          Number(principalAmount),
      )
      const newStatus =
        balanceAfter <= 0.009
          ? 'paid_off'
          : 'active'
      const newLiabilityStatus =
        liabilityBalanceAfter <= 0.009
          ? 'inactive'
          : 'active'
      const [payment] = await tx
        .insert(companyLoanPayments)
        .values({
          workspaceId,
          loanId: loan.id,
          borrowerUserId: loan.borrowerUserId,
          paymentDate,
          amount: paymentAmount,
          principalAmount: String(
            Number(principalAmount).toFixed(2),
          ),
          interestAmount: String(
            Number(interestAmount).toFixed(2),
          ),
          balanceAfter: balanceAfter.toFixed(2),
          paymentMethod: req.body.paymentMethod
            ? String(req.body.paymentMethod)
            : null,
          reference: req.body.reference
            ? String(req.body.reference)
            : null,
          notes: req.body.notes
            ? String(req.body.notes)
            : null,
          recordedByUserId: userId,
          idempotencyKey,
        })
        .returning()
      const [transaction] = await tx
        .insert(companyFinanceTransactions)
        .values({
          workspaceId,
          accountId,
          transactionType: 'income',
          category: 'company_loan_repayment',
          description:
            `Loan repayment - ${loan.loanNumber} - ${loan.borrowerName}`,
          amount: paymentAmount,
          transactionDate: paymentDate,
          reference: loan.loanNumber,
          createdByUserId: userId,
          status: 'posted',
          metadata: {
            loanId: loan.id,
            loanPaymentId: payment.id,
            borrowerUserId: loan.borrowerUserId,
          },
        })
        .returning()
      {
        const bank = await ensureBankAccount(tx, workspaceId, account, userId)
        const receivable = await ensureSystemAccount(tx, workspaceId, 'loans_receivable', loan.currency)
        const credits: Array<{ accountId: string; credit: string; dimension?: Record<string, unknown> }> = []
        const paid = Math.round(Number(paymentAmount) * 100)
        const principalCents = Math.min(paid, Math.round(Number(principalAmount) * 100))
        const interestCents = Math.min(paid - principalCents, Math.round(Number(interestAmount) * 100))
        const restCents = paid - principalCents - interestCents
        const fmt = (c: number) => (c / 100).toFixed(2)
        if (principalCents > 0) credits.push({ accountId: receivable, credit: fmt(principalCents), dimension: { loanId: loan.id, loanNumber: loan.loanNumber } })
        if (interestCents > 0) credits.push({ accountId: await ensureSystemAccount(tx, workspaceId, 'interest_income', loan.currency), credit: fmt(interestCents), dimension: { loanId: loan.id } })
        if (restCents > 0) credits.push({ accountId: await ensureSystemAccount(tx, workspaceId, 'unallocated_receipts', loan.currency), credit: fmt(restCents), dimension: { loanId: loan.id, note: 'Received but not split into principal or interest' } })
        await postJournal(tx, { workspaceId, entryDate: paymentDate, memo: `Loan repayment ${loan.loanNumber} from ${loan.borrowerName}`, currency: loan.currency, sourceType: 'loan_repayment', sourceId: payment.id, idempotencyKey: `loan-repayment:${payment.id}`, createdByUserId: userId, lines: [{ accountId: bank, debit: Number(paymentAmount).toFixed(2) }, ...credits] })
      }
      await tx
        .update(companyFinanceAccounts)
        .set({
          currentBalance: String(
            (
              Number(account.currentBalance) +
              Number(paymentAmount)
            ).toFixed(2),
          ),
        })
        .where(
          and(
            eq(companyFinanceAccounts.id, accountId),
            eq(companyFinanceAccounts.workspaceId, workspaceId),
          ),
        )
      await tx
        .update(companyLoans)
        .set({
          currentBalance: balanceAfter.toFixed(2),
          status: newStatus,
        })
        .where(
          and(
            eq(companyLoans.id, loan.id),
            eq(companyLoans.workspaceId, workspaceId),
          ),
        )
      await tx
        .update(personalLiabilities)
        .set({
          currentBalance: liabilityBalanceAfter.toFixed(2),
          status: newLiabilityStatus,
        })
        .where(
          and(
            eq(personalLiabilities.id, liability.id),
            eq(
              personalLiabilities.userId,
              loan.borrowerUserId,
            ),
          ),
        )
      await allocateRepayment(tx, workspaceId, loan.id, paymentAmount)
      await tx.insert(personalDebtPayments).values({
        userId: loan.borrowerUserId,
        liabilityId: liability.id,
        paymentDate,
        amount: paymentAmount,
        principalAmount: String(
          Number(principalAmount).toFixed(2),
        ),
        interestAmount: String(
          Number(interestAmount).toFixed(2),
        ),
        balanceAfter: liabilityBalanceAfter.toFixed(2),
        notes: `Company loan payment ${payment.id}`,
      })
      return {
        payment,
        loanBalance: balanceAfter.toFixed(2),
        personalLiabilityBalance:
          liabilityBalanceAfter.toFixed(2),
        loanStatus: newStatus,
        personalLiabilityStatus:
          newLiabilityStatus,
        transaction,
      }
    })
    if (result.replayed) return void res.status(200).json(result)
    await recordAudit(req, { workspaceId, action: 'loan.repayment', entityType: 'loan_payment', entityId: result.payment.id, after: { loanId: req.params.id, amount: paymentAmount, principalAmount, interestAmount, loanStatus: result.loanStatus } })
    res.status(201).json(result)
  } catch (error) {
    handleRouteError(res, error)
  }
})
// COMPANY TRANSACTIONS
// ============================================================
router.post('/company/transactions', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } =
      await requireCompanyFinanceAccess(
        req,
        workspaceId,
      )
    const accountId = String(req.body.accountId || '').trim()
    if (!accountId) {
      throw new Error('accountId is required')
    }
    const transactionType = requiredText(req.body.transactionType, 'transactionType')
    if (!['income', 'adjustment'].includes(transactionType)) {
      throw new Error('Invalid company transaction type')
    }
    // Income is always positive. Adjustments may be positive or negative but never zero.
    const rawAmount = Number(req.body.amount)
    if (!Number.isFinite(rawAmount) || rawAmount === 0) throw new Error('amount must be a non-zero number')
    if (transactionType === 'income' && rawAmount < 0) throw new Error('income amount must be greater than zero')
    const amount = rawAmount.toFixed(2)
    const description = requiredText(req.body.description, 'description')
    const transactionDate =
      req.body.transactionDate
        ? String(req.body.transactionDate)
        : new Date().toISOString().slice(0, 10)
    const category =
      req.body.category
        ? String(req.body.category)
        : null
    const reference =
      req.body.reference
        ? String(req.body.reference)
        : null
    const projectId =
      req.body.projectId
        ? String(req.body.projectId)
        : null
    const clientId =
      req.body.clientId
        ? String(req.body.clientId)
        : null
    const result =
      await db.transaction(async (tx: any) => {
        const [account] =
          await tx
            .select()
            .from(companyFinanceAccounts)
            .where(
              and(
                eq(
                  companyFinanceAccounts.id,
                  accountId,
                ),
                eq(
                  companyFinanceAccounts.workspaceId,
                  workspaceId,
                ),
              ),
            )
            .limit(1)
            .for('update')
        if (!account) {
          throw new Error('Company finance account not found')
        }
        const [transaction] =
          await tx
            .insert(companyFinanceTransactions)
            .values({
              workspaceId,
              accountId,
              transactionType,
              category,
              description,
              amount,
              transactionDate,
              reference,
              projectId,
              clientId,
              createdByUserId: userId,
              status: 'posted',
              metadata: {
                ...(typeof req.body.counterparty === 'string' && req.body.counterparty.trim() ? { counterparty: req.body.counterparty.trim().slice(0, 160) } : {}),
                ...(typeof req.body.paymentMethod === 'string' && req.body.paymentMethod.trim() ? { paymentMethod: req.body.paymentMethod.trim().slice(0, 60) } : {}),
              },
            })
            .returning()
        const newBalance = addMoney(account.currentBalance, amount)
        if (Number(newBalance) < 0) {
          throw new Error('Insufficient company account balance for this adjustment')
        }
        {
          // Double entry: money in is credited to other income, money out is an adjustment expense.
          const bank = await ensureBankAccount(tx, workspaceId, account, userId)
          const cents = Math.round(Math.abs(Number(amount)) * 100)
          const value = (cents / 100).toFixed(2)
          const counter = await ensureSystemAccount(tx, workspaceId, Number(amount) > 0 ? 'other_income' : 'other_adjustments', account.currency)
          await postJournal(tx, { workspaceId, entryDate: transactionDate, memo: `${transactionType}: ${description}`, currency: account.currency, sourceType: 'manual_transaction', sourceId: transaction.id, idempotencyKey: `txn:${transaction.id}`, createdByUserId: userId, lines: Number(amount) > 0 ? [{ accountId: bank, debit: value }, { accountId: counter, credit: value, dimension: { category } }] : [{ accountId: counter, debit: value, dimension: { category } }, { accountId: bank, credit: value }] })
        }
        await tx
          .update(companyFinanceAccounts)
          .set({ currentBalance: newBalance })
          .where(
            and(
              eq(companyFinanceAccounts.id, accountId),
              eq(companyFinanceAccounts.workspaceId, workspaceId),
            ),
          )
        return transaction
      })
    await recordAudit(req, { workspaceId, action: 'ledger.entry', entityType: 'ledger_transaction', entityId: result.id, after: { transactionType, amount, accountId, category } })
    res.status(201).json(result)
  } catch (error) {
    handleRouteError(res, error)
  }
})
/** Every posted cash movement of the company, newest first: money in and out of its accounts (internal transfers between its own accounts left out). */
router.get('/company/cash-movements', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const rows = await db
      .select({
        id: companyFinanceTransactions.id, date: companyFinanceTransactions.transactionDate, type: companyFinanceTransactions.transactionType,
        category: companyFinanceTransactions.category, description: companyFinanceTransactions.description, amount: companyFinanceTransactions.amount,
        reference: companyFinanceTransactions.reference, metadata: companyFinanceTransactions.metadata, createdAt: companyFinanceTransactions.createdAt,
        account: companyFinanceAccounts.name, currency: companyFinanceAccounts.currency, clientName: clients.company, clientContact: clients.name,
      })
      .from(companyFinanceTransactions)
      .innerJoin(companyFinanceAccounts, eq(companyFinanceAccounts.id, companyFinanceTransactions.accountId))
      .leftJoin(clients, eq(clients.id, companyFinanceTransactions.clientId))
      .where(and(eq(companyFinanceTransactions.workspaceId, workspaceId), eq(companyFinanceTransactions.status, 'posted'), sql`${companyFinanceTransactions.transactionType} <> 'transfer'`))
      .orderBy(desc(companyFinanceTransactions.transactionDate), desc(companyFinanceTransactions.createdAt))
      .limit(2000)
    res.json({
      movements: rows.map((r: any) => ({
        id: r.id, date: r.date, type: r.type, category: r.category, description: r.description, amount: r.amount, currency: r.currency,
        account: r.account, reference: r.reference,
        counterparty: (r.metadata && typeof r.metadata.counterparty === 'string' && r.metadata.counterparty) || r.clientName || r.clientContact || null,
        paymentMethod: (r.metadata && typeof r.metadata.paymentMethod === 'string' && r.metadata.paymentMethod) || null,
      })),
    })
  } catch (error) {
    handleRouteError(res, error)
  }
})
// COMPANY EXPENSES
// ============================================================
router.get('/company/expenses', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(
      req,
      workspaceId,
    )
    res.json(
      await db
        .select()
        .from(financeExpenses)
        .where(
          eq(
            financeExpenses.workspaceId,
            workspaceId,
          ),
        )
        .orderBy(
          desc(financeExpenses.expenseDate),
          desc(financeExpenses.createdAt),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/company/expenses', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    const { userId } =
      await requireCompanyFinanceAccess(
        req,
        workspaceId,
      )
    const [expense] = await db
      .insert(financeExpenses)
      .values({
        workspaceId,
        employeeUserId: userId,
        projectId: req.body.projectId
          ? String(req.body.projectId)
          : null,
        category: requiredText(
          req.body.category,
          'category',
        ),
        description: requiredText(
          req.body.description,
          'description',
        ),
        amount: positiveMoney(
          req.body.amount,
          'amount',
        ),
        currency: String(
          req.body.currency || 'USD',
        ),
        expenseDate: String(
          req.body.expenseDate ||
            new Date()
              .toISOString()
              .slice(0, 10),
        ),
        receiptFilePath:
          req.body.receiptFilePath
            ? String(
                req.body.receiptFilePath,
              )
            : null,
        status: 'submitted',
        notes: req.body.notes
          ? String(req.body.notes)
          : null,
      })
      .returning()
    res.status(201).json(expense)
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// COMPANY INVOICES
// ============================================================
router.get('/company/invoices', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(
      req,
      workspaceId,
    )
    res.json(
      await db
        .select()
        .from(financeInvoices)
        .where(
          eq(
            financeInvoices.workspaceId,
            workspaceId,
          ),
        )
        .orderBy(
          desc(financeInvoices.issueDate),
          desc(financeInvoices.createdAt),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
router.post('/company/invoices', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const invoiceNumber = requiredText(req.body.invoiceNumber, 'invoiceNumber')
    const issueDate = requiredText(req.body.issueDate, 'issueDate')
    const dueDate = requiredText(req.body.dueDate, 'dueDate')
    const amount = money(req.body.amount, 'amount')
    const currency = requiredText(req.body.currency || 'USD', 'currency').toUpperCase()
    const client = requiredText(req.body.client, 'client')
    const project = requiredText(req.body.project, 'project')
    const terms = requiredText(req.body.terms || 'Net 30', 'terms')

    if (Number(amount) <= 0) throw new Error('amount must be greater than zero')
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('currency must be a three-letter ISO code')

    const isValidDate = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
      const parsed = new Date(`${value}T00:00:00.000Z`)
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    }
    if (!isValidDate(issueDate) || !isValidDate(dueDate)) {
      throw new Error('issueDate and dueDate must be valid YYYY-MM-DD dates')
    }

    // Optional link to a project (for example a deposit invoice raised before work starts). The project must belong to this company.
    let linkedProject: { id: string; clientId: string | null } | null = null
    if (req.body.projectId !== undefined && req.body.projectId !== null && req.body.projectId !== '') {
      const projectId = String(req.body.projectId)
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) throw new Error('projectId must be a valid id')
      const [found] = await db.select({ id: projects.id, clientId: projects.clientId }).from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1)
      if (!found) throw new Error('That project is not part of this company')
      linkedProject = found
    }

    // With no project, a client typed by name is tied to the company's client record when the name matches one exactly (company or contact name).
    let clientId = linkedProject?.clientId ?? null
    if (!clientId) {
      const matches = await db.select({ id: clients.id }).from(clients)
        .where(and(eq(clients.workspaceId, workspaceId), sql`(lower(${clients.company}) = lower(${client}) or lower(${clients.name}) = lower(${client}))`)).limit(2)
      if (matches.length === 1) clientId = matches[0].id
    }

    const [invoice] = await db
      .insert(financeInvoices)
      .values({
        workspaceId,
        projectId: linkedProject?.id ?? null,
        clientId,
        invoiceNumber,
        issueDate,
        dueDate,
        subtotal: amount,
        taxAmount: '0.00',
        totalAmount: amount,
        paidAmount: '0.00',
        currency,
        status: 'issued',
        notes: JSON.stringify({ client, project, terms }),
        createdByUserId: userId,
      })
      .returning()
    await recordAudit(req, { workspaceId, action: 'invoice.created', entityType: 'invoice', entityId: invoice.id, after: { invoiceNumber, amount, currency } })
    res.status(201).json(invoice)
  } catch (error) {
    handleRouteError(res, error)
  }
})

router.get('/company/invoiceable-deliverables', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const rows = await db.select({
      id: projectDeliverables.id,
      title: projectDeliverables.title,
      projectId: projects.id,
      projectName: projects.name,
      clientId: projects.clientId,
      budgetCurrency: sql<string | null>`${projects.metadata}->>'currency'`,
    }).from(projectDeliverables)
      .innerJoin(projects, and(
        eq(projects.id, projectDeliverables.projectId),
        eq(projects.workspaceId, projectDeliverables.workspaceId),
      ))
      .innerJoin(clients, and(
        eq(clients.id, projects.clientId),
        eq(clients.workspaceId, workspaceId),
        eq(clients.status, 'active'),
      ))
      .where(and(
        eq(projectDeliverables.workspaceId, workspaceId),
        eq(projectDeliverables.status, 'accepted'),
      ))
      .orderBy(desc(projectDeliverables.acceptedAt))
    const existing = rows.length
      ? await db.select({ sourceDeliverableId: financeInvoices.sourceDeliverableId })
        .from(financeInvoices)
        .where(and(
          eq(financeInvoices.workspaceId, workspaceId),
          inArray(financeInvoices.sourceDeliverableId, rows.map((row: { id: string }) => row.id)),
        ))
      : []
    const invoiced = new Set(existing.map((invoice: { sourceDeliverableId: string | null }) => invoice.sourceDeliverableId))
    return res.json({ deliverables: rows.filter((row: { id: string }) => !invoiced.has(row.id)).map((row: any) => ({
      id: row.id,
      title: row.title,
      projectId: row.projectId,
      projectName: row.projectName,
      clientId: row.clientId,
      currency: row.budgetCurrency && /^[A-Z]{3}$/.test(row.budgetCurrency) ? row.budgetCurrency : 'USD',
    })) })
  } catch (error) {
    handleRouteError(res, error)
  }
})

router.post('/company/invoices/from-deliverable', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const deliverableId = requiredText(req.body.deliverableId, 'deliverableId')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deliverableId)) {
      throw new Error('deliverableId must be a valid id')
    }
    const invoiceNumber = requiredText(req.body.invoiceNumber, 'invoiceNumber')
    const issueDate = requiredText(req.body.issueDate, 'issueDate')
    const dueDate = requiredText(req.body.dueDate, 'dueDate')
    const amount = money(req.body.amount, 'amount')
    const currency = requiredText(req.body.currency, 'currency').toUpperCase()
    if (Number(amount) <= 0) throw new Error('amount must be greater than zero')
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('currency must be a three-letter ISO code')
    const isValidDate = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
      const parsed = new Date(`${value}T00:00:00.000Z`)
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    }
    if (!isValidDate(issueDate) || !isValidDate(dueDate) || dueDate < issueDate) {
      throw new Error('issueDate and dueDate must be valid dates and dueDate cannot be before issueDate')
    }

    const [target] = await db.select({
      deliverableId: projectDeliverables.id,
      deliverableTitle: projectDeliverables.title,
      status: projectDeliverables.status,
      projectId: projects.id,
      projectName: projects.name,
      clientId: projects.clientId,
      clientStatus: clients.status,
      clientName: clients.name,
      currency: sql<string | null>`${projects.metadata}->>'currency'`,
    }).from(projectDeliverables)
      .innerJoin(projects, and(
        eq(projects.id, projectDeliverables.projectId),
        eq(projects.workspaceId, projectDeliverables.workspaceId),
      ))
      .leftJoin(clients, and(
        eq(clients.id, projects.clientId),
        eq(clients.workspaceId, workspaceId),
      ))
      .where(and(
        eq(projectDeliverables.id, deliverableId),
        eq(projectDeliverables.workspaceId, workspaceId),
      )).limit(1)
    if (!target || target.status !== 'accepted') throw new Error('Only an accepted deliverable can be invoiced')
    if (!target.clientId || !target.clientName || target.clientStatus !== 'active') {
      throw new Error('The project must have an active client record before invoicing')
    }
    if (target.currency && /^[A-Z]{3}$/.test(target.currency) && currency !== target.currency) {
      throw new Error(`Invoice currency must match the accepted quotation currency (${target.currency})`)
    }

    const [alreadyInvoiced] = await db.select({ id: financeInvoices.id }).from(financeInvoices).where(and(
      eq(financeInvoices.workspaceId, workspaceId),
      eq(financeInvoices.sourceDeliverableId, deliverableId),
    )).limit(1)
    if (alreadyInvoiced) throw new Error('This accepted deliverable already has an invoice')

    const [invoice] = await db.insert(financeInvoices).values({
      workspaceId,
      clientId: target.clientId,
      projectId: target.projectId,
      sourceDeliverableId: target.deliverableId,
      invoiceNumber,
      issueDate,
      dueDate,
      subtotal: amount,
      taxAmount: '0.00',
      totalAmount: amount,
      paidAmount: '0.00',
      currency,
      status: 'issued',
      notes: JSON.stringify({
        client: target.clientName,
        project: target.projectName,
        terms: 'Net 30',
        sourceDeliverableId: target.deliverableId,
        sourceDeliverableTitle: target.deliverableTitle,
      }),
      createdByUserId: userId,
    }).returning()
    await recordAudit(req, {
      workspaceId,
      action: 'invoice.created_from_accepted_deliverable',
      entityType: 'invoice',
      entityId: invoice.id,
      after: { invoiceNumber, deliverableId, projectId: target.projectId, amount, currency },
    })
    return res.status(201).json(invoice)
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// COMPANY PAYMENTS
// ============================================================
router.get('/company/payments', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(
      req,
      workspaceId,
    )
    res.json(
      await db
        .select()
        .from(financePayments)
        .where(
          eq(
            financePayments.workspaceId,
            workspaceId,
          ),
        )
        .orderBy(
          desc(financePayments.paymentDate),
          desc(financePayments.createdAt),
        ),
    )
  } catch (error) {
    handleRouteError(res, error)
  }
})
export interface InvoicePaymentInput {
  workspaceId: string
  userId: string
  invoiceNumber: string
  amount: string
  paymentMethod: 'credit_card' | 'ach_debit' | 'wire_transfer'
  requestedAccountId: string
  paymentDate: string
  /** The fee the payment provider actually charged. When omitted the Stripe-rate estimate is used, as before. */
  feeOverride?: number
  /** A part payment (a deposit, an instalment): any amount up to what is still owing. Without it the whole balance must be paid at once, as before. */
  partial?: boolean
  /** The payment gateway's id for this payment. The same one is never recorded twice. */
  externalRef?: string
}

/** Records the full payment of one invoice, posts it to the ledger and accrues commission. Runs inside the caller's transaction. */
export async function recordInvoicePaymentTx(tx: any, p: InvoicePaymentInput) {
  const { workspaceId, userId, invoiceNumber, amount, paymentMethod, requestedAccountId, paymentDate } = p
  const [invoice] = await tx
    .select()
    .from(financeInvoices)
    .where(
      and(
        eq(financeInvoices.workspaceId, workspaceId),
        eq(financeInvoices.invoiceNumber, invoiceNumber),
      ),
    )
    .limit(1)
    .for('update')

  if (!invoice) throw new Error('Invoice not found')
  if (invoice.status === 'paid' || (Number(invoice.paidAmount) > 0 && !p.partial)) {
    throw new Error('This invoice already has a recorded payment')
  }
  const owingCents = Math.round((Number(invoice.totalAmount) - Number(invoice.paidAmount)) * 100)
  const paidCents = Math.round(Number(amount) * 100)
  if (p.partial) {
    if (paidCents <= 0 || paidCents > owingCents) throw new Error(`Payment amount must be above zero and at most the ${(owingCents / 100).toFixed(2)} still owing`)
  } else if (Number(amount) !== Number(invoice.totalAmount)) {
    throw new Error('Payment amount must match the full outstanding invoice balance')
  }
  const fullyPaid = paidCents === owingCents

  const fees = calculateStripeFees({
    invoiceAmount: Number(amount),
    paymentMethod,
  })
  // A real fee reported by the payment provider wins over the Stripe-rate estimate.
  const feeValue = p.feeOverride === undefined ? Number(fees.stripeFeeDeduction) : p.feeOverride
  const [payment] = await tx
    .insert(financePayments)
    .values({
      workspaceId,
      invoiceId: invoice.id,
      amount,
      currency: invoice.currency,
      paymentDate,
      paymentMethod,
      reference: invoice.invoiceNumber,
      status: 'recorded',
      recordedByUserId: userId,
      externalRef: p.externalRef ?? null,
      notes: JSON.stringify({
        stripeFee: p.feeOverride === undefined ? fees.stripeFeeDeduction : feeValue.toFixed(2),
        feeSource: p.feeOverride === undefined ? 'estimate' : 'provider',
        netSettlement: fees.netCashDeposited,
      }),
    })
    .returning()

  const [updatedInvoice] = await tx
    .update(financeInvoices)
    .set({
      paidAmount: ((Math.round(Number(invoice.paidAmount) * 100) + paidCents) / 100).toFixed(2),
      status: fullyPaid ? 'paid' : 'partial',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(financeInvoices.id, invoice.id),
        eq(financeInvoices.workspaceId, workspaceId),
      ),
    )
    .returning()

  // Post the money received to the company ledger so the bank/cash balance reflects it.
  // Explicit accountId wins; otherwise a company with exactly one account in the invoice currency uses it.
  let targetAccount: any = null
  if (requestedAccountId) {
    const [account] = await tx
      .select()
      .from(companyFinanceAccounts)
      .where(and(eq(companyFinanceAccounts.id, requestedAccountId), eq(companyFinanceAccounts.workspaceId, workspaceId)))
      .limit(1)
      .for('update')
    if (!account) throw new Error('Company finance account not found')
    if (account.currency !== invoice.currency) throw new Error(`Account currency ${account.currency} does not match the invoice currency ${invoice.currency}`)
    targetAccount = account
  } else {
    const candidates = await tx
      .select()
      .from(companyFinanceAccounts)
      .where(and(eq(companyFinanceAccounts.workspaceId, workspaceId), eq(companyFinanceAccounts.currency, invoice.currency)))
      .limit(2)
      .for('update')
    if (candidates.length === 1) targetAccount = candidates[0]
  }

  let ledger: Record<string, unknown> = {
    posted: false,
    reason: 'No single company account in the invoice currency; pass accountId to post this payment to the ledger',
  }
  if (targetAccount) {
    const fee = feeValue || 0
    await tx.insert(companyFinanceTransactions).values({
      workspaceId,
      accountId: targetAccount.id,
      transactionType: 'income',
      category: 'invoice_payment',
      description: `Invoice payment - ${invoice.invoiceNumber}`,
      amount,
      transactionDate: paymentDate,
      reference: invoice.invoiceNumber,
      createdByUserId: userId,
      status: 'posted',
      metadata: { invoiceId: invoice.id, paymentId: payment.id, paymentMethod },
    })
    {
      // Double entry: revenue is credited; the bank receives the amount less the processing fee, which is an expense.
      const bank = await ensureBankAccount(tx, workspaceId, targetAccount, userId)
      const revenue = await ensureSystemAccount(tx, workspaceId, 'revenue', targetAccount.currency)
      const gross = Math.round(Number(amount) * 100)
      const feeCents = Math.min(gross, Math.round(fee * 100))
      const f2 = (c: number) => (c / 100).toFixed(2)
      const lines: Array<{ accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }> = [{ accountId: bank, debit: f2(gross - feeCents) }, { accountId: revenue, credit: f2(gross), dimension: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, clientId: invoice.clientId, projectId: invoice.projectId } }]
      if (feeCents > 0) lines.push({ accountId: await ensureSystemAccount(tx, workspaceId, 'processing_fees', targetAccount.currency), debit: f2(feeCents), dimension: { invoiceId: invoice.id } })
      if (gross - feeCents === 0) lines.shift()
      await postJournal(tx, { workspaceId, entryDate: paymentDate, memo: `Invoice payment ${invoice.invoiceNumber}`, currency: targetAccount.currency, sourceType: 'invoice_payment', sourceId: payment.id, idempotencyKey: `invoice-payment:${payment.id}`, createdByUserId: userId, lines })
    }
    let balanceAfter = addMoney(targetAccount.currentBalance, amount)
    if (fee > 0) {
      await tx.insert(companyFinanceTransactions).values({
        workspaceId,
        accountId: targetAccount.id,
        transactionType: 'adjustment',
        category: 'payment_processing_fee',
        description: `Processing fee - ${invoice.invoiceNumber}`,
        amount: (-fee).toFixed(2),
        transactionDate: paymentDate,
        reference: invoice.invoiceNumber,
        createdByUserId: userId,
        status: 'posted',
        metadata: { invoiceId: invoice.id, paymentId: payment.id, paymentMethod },
      })
      balanceAfter = addMoney(balanceAfter, (-fee).toFixed(2))
    }
    await tx
      .update(companyFinanceAccounts)
      .set({ currentBalance: balanceAfter })
      .where(and(eq(companyFinanceAccounts.id, targetAccount.id), eq(companyFinanceAccounts.workspaceId, workspaceId)))
    ledger = { posted: true, accountId: targetAccount.id, fee: fee.toFixed(2), netDeposited: addMoney(amount, (-fee).toFixed(2)), balanceAfter }
  }

  // Accrue the commission owed on this collected payment. It runs in a savepoint: if the commission side
  // fails, the payment and ledger posting above still commit, and the payment appears in
  // GET /api/commissions/unaccrued so a manager can accrue it later (accrual is idempotent).
  let commission: { created: number; skipped: string | null } = { created: 0, skipped: null }
  try {
    const accrual = await tx.transaction(async (savepoint: any) => accrueCommissionForPayment(savepoint, workspaceId, payment.id))
    commission = { created: accrual.created.length, skipped: accrual.skipped ?? null }
  } catch (accrualError) {
    console.error('[commissions] accrual failed for payment', payment.id, accrualError instanceof Error ? accrualError.message : accrualError)
    commission = { created: 0, skipped: 'accrual_failed' }
  }
  return { invoice: updatedInvoice, payment, ledger, commission }
}

router.post('/company/invoices/:invoiceNumber/payments', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const amount = money(req.body.amount, 'amount')
    if (Number(amount) <= 0) throw new Error('amount must be greater than zero')

    const paymentMethod = requiredText(req.body.paymentMethod, 'paymentMethod')
    if (
      paymentMethod !== 'credit_card'
      && paymentMethod !== 'ach_debit'
      && paymentMethod !== 'wire_transfer'
    ) {
      throw new Error('Invalid payment method')
    }

    const requestedAccountId = String(req.body.accountId || '').trim()
    const paymentDate = req.body.paymentDate
      ? requiredText(req.body.paymentDate, 'paymentDate')
      : new Date().toISOString().slice(0, 10)
    const parsedPaymentDate = new Date(`${paymentDate}T00:00:00.000Z`)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
      || Number.isNaN(parsedPaymentDate.getTime())
      || parsedPaymentDate.toISOString().slice(0, 10) !== paymentDate
    ) {
      throw new Error('paymentDate must be a valid YYYY-MM-DD date')
    }

    const result = await db.transaction(async (tx: any) => recordInvoicePaymentTx(tx, {
      workspaceId, userId, invoiceNumber: req.params.invoiceNumber, amount, paymentMethod, requestedAccountId, paymentDate, partial: req.body.partial === true,
    }))
    await afterInvoicePayment(workspaceId, result.invoice, result.payment).catch((error) => console.error('[payments] follow-up failed', error instanceof Error ? error.message : error))

    await recordAudit(req, { workspaceId, action: 'invoice.payment_recorded', entityType: 'invoice_payment', entityId: result.payment.id, after: { invoiceNumber: req.params.invoiceNumber, amount, paymentMethod, ledger: result.ledger } })
    res.status(201).json(result)
  } catch (error) {
    handleRouteError(res, error)
  }
})
// ============================================================
// PAYMENT LINKS: a link the client pays through (Stripe made here, or any other gateway's link pasted in)
// ============================================================
const WHOLE_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'HUF', 'BHD', 'KWD', 'JOD', 'OMR', 'TND', 'LYD', 'IQD'])

async function openInvoice(workspaceId: string, invoiceNumber: string) {
  const [invoice] = await db.select().from(financeInvoices).where(and(eq(financeInvoices.workspaceId, workspaceId), eq(financeInvoices.invoiceNumber, invoiceNumber))).limit(1)
  if (!invoice) throw new Error('Invoice not found')
  return invoice
}

router.get('/company/invoices/:invoiceNumber/payment-links', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const invoice = await openInvoice(workspaceId, req.params.invoiceNumber)
    const links = await db.select().from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.workspaceId, workspaceId), eq(invoicePaymentLinks.invoiceId, invoice.id))).orderBy(desc(invoicePaymentLinks.createdAt))
    res.json({ invoiceNumber: invoice.invoiceNumber, currency: invoice.currency, total: invoice.totalAmount, paid: invoice.paidAmount, owing: (owingOf(invoice) / 100).toFixed(2), stripeAvailable: stripeIsConfigured(), links })
  } catch (error) { handleRouteError(res, error) }
})

router.post('/company/invoices/:invoiceNumber/payment-links', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    const { userId } = await requireCompanyFinanceAccess(req, workspaceId)
    const invoice = await openInvoice(workspaceId, req.params.invoiceNumber)
    if (['draft', 'void', 'cancelled', 'paid'].includes(invoice.status)) throw new Error(`A ${invoice.status} invoice cannot be paid through a link`)
    const owingCents = owingOf(invoice)
    const provider = req.body.provider === 'stripe' ? 'stripe' : req.body.provider === 'other' ? 'other' : null
    if (!provider) throw new Error('provider must be stripe or other')
    const label = typeof req.body.label === 'string' ? req.body.label.trim().slice(0, 120) || null : null
    let amount: string | null = null
    if (req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '') {
      amount = money(req.body.amount, 'amount')
      const asked = Math.round(Number(amount) * 100)
      if (asked <= 0 || asked > owingCents) throw new Error(`amount must be above zero and at most the ${(owingCents / 100).toFixed(2)} still owing`)
    }
    const id = randomUUID()
    let url = ''
    let externalRef: string | null = null
    if (provider === 'other') {
      let parsed: URL
      try { parsed = new URL(String(req.body.url ?? '').trim()) } catch { throw new Error('Paste the full payment link (https://...)') }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.href.length > 2000) throw new Error('The payment link must be an https address without a username or password')
      url = parsed.href
    } else {
      if (!stripeIsConfigured()) throw new Error('Stripe is not set up on this server. Paste a link from your payment gateway instead')
      if (WHOLE_CURRENCIES.has(invoice.currency)) throw new Error(`Stripe links made here support two-decimal currencies; paste a link from your gateway for ${invoice.currency}`)
      const unit = amount ? Math.round(Number(amount) * 100) : owingCents
      const meta = { linkId: id, workspaceId, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber }
      const created = await stripe.paymentLinks.create({
        line_items: [{ price_data: { currency: invoice.currency.toLowerCase(), product_data: { name: label ?? `Invoice ${invoice.invoiceNumber}` }, unit_amount: unit }, quantity: 1 }],
        metadata: meta,
        payment_intent_data: { metadata: { ...meta, referenceId: invoice.invoiceNumber }, description: `Invoice ${invoice.invoiceNumber}` },
      })
      url = created.url
      externalRef = created.id
      amount = (unit / 100).toFixed(2)
    }
    const [link] = await db.insert(invoicePaymentLinks).values({ id, workspaceId, invoiceId: invoice.id, provider, url, label, amount, currency: invoice.currency, externalRef, createdByUserId: userId }).returning()
    await recordAudit(req, { workspaceId, action: 'invoice.payment_link_created', entityType: 'invoice', entityId: invoice.id, after: { invoiceNumber: invoice.invoiceNumber, provider, amount } })
    res.status(201).json(link)
  } catch (error) { handleRouteError(res, error) }
})

router.post('/company/payment-links/:id/cancel', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const [link] = await db.update(invoicePaymentLinks).set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(invoicePaymentLinks.id, req.params.id), eq(invoicePaymentLinks.workspaceId, workspaceId), eq(invoicePaymentLinks.status, 'active'))).returning()
    if (!link) throw new Error('Active payment link not found')
    if (link.provider === 'stripe' && link.externalRef && stripeIsConfigured()) await stripe.paymentLinks.update(link.externalRef, { active: false }).catch((error: unknown) => console.error('[stripe] could not switch off a payment link', error instanceof Error ? error.message : error))
    await recordAudit(req, { workspaceId, action: 'invoice.payment_link_cancelled', entityType: 'invoice', entityId: link.invoiceId, after: { linkId: link.id } })
    res.json(link)
  } catch (error) { handleRouteError(res, error) }
})

/** Sends the link to the client by email (and by text when the company has texts on). Several can go out; each send is its own message. */
router.post('/company/payment-links/:id/send', async (req, res) => {
  try {
    const workspaceId = workspaceIdFromRequest(req)
    await requireCompanyFinanceAccess(req, workspaceId)
    const [link] = await db.select().from(invoicePaymentLinks).where(and(eq(invoicePaymentLinks.id, req.params.id), eq(invoicePaymentLinks.workspaceId, workspaceId))).limit(1)
    if (!link || link.status !== 'active') throw new Error('Active payment link not found')
    const [invoice] = await db.select().from(financeInvoices).where(and(eq(financeInvoices.id, link.invoiceId), eq(financeInvoices.workspaceId, workspaceId))).limit(1)
    if (!invoice) throw new Error('Invoice not found')
    const given: unknown[] = Array.isArray(req.body.to) ? req.body.to : []
    const recipients = given.length ? Array.from(new Set(given.map((v) => String(v).trim().toLowerCase()))) : await paymentLinkRecipients(workspaceId, invoice)
    if (!recipients.length) throw new Error("There is nobody to send it to. Add the client's email address or a client contact on the project")
    if (recipients.length > 10 || !recipients.every(isDeliverableAddress)) throw new Error('Enter up to 10 valid email addresses')
    const note = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 1000) : ''
    const company = await companyName(workspaceId)
    const owingText = moneyText((owingOf(invoice) / 100).toFixed(2), invoice.currency)
    const asked = link.amount ? moneyText(link.amount, invoice.currency) : owingText
    const text = [
      `${company} has sent you a payment link for invoice ${invoice.invoiceNumber}.`, '',
      `Amount to pay: ${asked}`, `Still owing on the invoice: ${owingText}`,
      ...(note ? ['', note] : []), '',
      `Pay here: ${link.url}`, '',
      'You can pay with any method the page offers. We receive the payment automatically and will confirm it to you.',
      'We never ask for your password or card details by email.',
    ].join('\n')
    const batch = randomUUID()
    for (const to of recipients) await enqueue({ workspaceId, kind: 'plain_email', dedupeKey: `paylink-mail:${link.id}:${batch}:${to}`, payload: { to, subject: `${company}: payment link for invoice ${invoice.invoiceNumber}`, text } })
    const texts = invoice.projectId ? await queueClientTexts(workspaceId, await clientUsersOfProject(invoice.projectId), `${company}: pay invoice ${invoice.invoiceNumber} (${asked}) here: ${link.url}`.slice(0, 320), `paylink-sms:${link.id}:${batch}`) : 0
    await db.update(invoicePaymentLinks).set({ sentAt: new Date(), updatedAt: new Date() }).where(eq(invoicePaymentLinks.id, link.id))
    await recordAudit(req, { workspaceId, action: 'invoice.payment_link_sent', entityType: 'invoice', entityId: invoice.id, after: { linkId: link.id, recipients: recipients.length, texts } })
    res.json({ queued: recipients.length, texts })
  } catch (error) { handleRouteError(res, error) }
})

// ============================================================
// COMPANY RECONCILIATIONS
// ============================================================
router.get(
  '/company/reconciliations',
  async (req, res) => {
    try {
      const workspaceId =
        workspaceIdFromRequest(req)
      await requireCompanyFinanceAccess(
        req,
        workspaceId,
      )
      res.json(
        await db
          .select()
          .from(financeReconciliations)
          .where(
            eq(
              financeReconciliations.workspaceId,
              workspaceId,
            ),
          )
          .orderBy(
            desc(
              financeReconciliations.periodEnd,
            ),
            desc(
              financeReconciliations.createdAt,
            ),
          ),
      )
    } catch (error) {
      handleRouteError(res, error)
    }
  },
)
// ============================================================
// COMPANY FINANCE TASKS
// ============================================================
router.get('/company/tasks', async (req, res) => {
  try {
    const workspaceId =
      workspaceIdFromRequest(req)
    const { userId } =
      await requireCompanyFinanceAccess(
        req,
        workspaceId,
      )
    const rows = await db
      .select()
      .from(financeTasks)
      .where(
        and(
          eq(
            financeTasks.workspaceId,
            workspaceId,
          ),
          or(
            eq(
              financeTasks.assignedToUserId,
              userId,
            ),
            eq(
              financeTasks.assignedToUserId,
              '',
            ),
          ),
        ),
      )
      .orderBy(
        desc(financeTasks.createdAt),
      )
    res.json(rows)
  } catch (error) {
    handleRouteError(res, error)
  }
})
export { router as financeRoutes }

// The loan approval executor (server/loans) needs the disbursement and eligibility logic defined above.
registerLoanDeps({ createLoan: createCompanyLoanFromApplication, evaluate: evaluateLoanEligibility as any })
