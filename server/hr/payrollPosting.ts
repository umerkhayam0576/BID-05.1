import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { financeAccounts, financeTransactions, hrPayrollRuns } from '../db/app-schema'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'

/**
 * Paying a payroll run records ONE outflow in the company ledger: the salaries expense is debited and the chosen bank account is
 * credited, for the run's gross total. It happens in the same transaction that marks the run paid, so a run is paid exactly when its
 * ledger entry exists, and never twice (the run row is locked, the journal has an idempotency key per run). The system never moves real
 * money; "paid" means "recorded". There is no tax or net-pay calculation, so the amount posted is the gross total.
 */

export class PayrollPostingError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function payPayrollRun(input: { workspaceId: string; runId: string; accountId: unknown; userId: string }) {
  if (typeof input.accountId !== 'string' || !UUID.test(input.accountId.trim())) throw new PayrollPostingError(400, 'Choose the account the payroll is paid from')
  const accountId = input.accountId.trim()
  return db.transaction(async (tx: any) => {
    const [run] = await tx.select().from(hrPayrollRuns).where(and(eq(hrPayrollRuns.id, input.runId), eq(hrPayrollRuns.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!run) throw new PayrollPostingError(404, 'Payroll run not found')
    if (run.status !== 'approved') throw new PayrollPostingError(409, `A ${run.status} payroll run cannot be changed to paid`)
    const [account] = await tx.select().from(financeAccounts).where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!account || account.status !== 'active') throw new PayrollPostingError(400, 'That account was not found or is not active')
    if (account.currency !== run.currency) throw new PayrollPostingError(400, `That account holds ${account.currency}, but the payroll is in ${run.currency}`)
    if (cents(account.currentBalance) < cents(run.totalGross)) {
      throw new PayrollPostingError(409, `Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${run.totalGross} is needed. The run stays approved.`)
    }
    const month = String(run.periodMonth).slice(0, 7)
    const [txn] = await tx.insert(financeTransactions).values({
      workspaceId: run.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'payroll', description: `Payroll ${month} (${run.currency})`,
      amount: fromCents(-cents(run.totalGross)), transactionDate: new Date().toISOString().slice(0, 10), reference: `PAYROLL-${run.id.slice(0, 8)}`, createdByUserId: input.userId, status: 'posted',
      metadata: { source: 'payroll-run', payrollRunId: run.id, periodMonth: month },
    }).returning({ id: financeTransactions.id })
    // Double entry. Done before the balance changes so a first-time ledger opens in step with the bank.
    const bank = await ensureBankAccount(tx, run.workspaceId, account, input.userId)
    const expense = await ensureSystemAccount(tx, run.workspaceId, 'payroll_expense', run.currency)
    await postJournal(tx, {
      workspaceId: run.workspaceId, entryDate: new Date().toISOString().slice(0, 10), memo: `Payroll ${month} (${run.currency})`, currency: run.currency, sourceType: 'payroll_run', sourceId: run.id,
      idempotencyKey: `payroll-run:${run.id}`, createdByUserId: input.userId,
      lines: [{ accountId: expense, debit: run.totalGross, dimension: { category: 'payroll', payrollRunId: run.id, periodMonth: month, transactionId: txn.id } }, { accountId: bank, credit: run.totalGross }],
    })
    await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - cents(run.totalGross)) }).where(eq(financeAccounts.id, account.id))
    const now = new Date()
    await tx.update(hrPayrollRuns).set({ status: 'paid', paidByUserId: input.userId, paidAt: now }).where(eq(hrPayrollRuns.id, run.id))
    return { run, accountId: account.id, paidAt: now }
  })
}
