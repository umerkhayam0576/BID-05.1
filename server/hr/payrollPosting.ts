import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { financeAccounts, financeTransactions, hrAdvances, hrPayrollDeductions, hrPayrollRuns } from '../db/app-schema'
import { cents, ensureBankAccount, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'

/**
 * Paying a payroll run records ONE entry in the company ledger: the salaries expense is debited for the run's gross total; the chosen bank
 * account is credited for the NET pay, and any salary-advance repayments taken from pay are credited to Employee advances receivable. It happens in the same transaction that marks the run paid, so a run is paid exactly when its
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
    const deductions = await tx.select().from(hrPayrollDeductions).where(eq(hrPayrollDeductions.payrollRunId, run.id)) as Array<typeof hrPayrollDeductions.$inferSelect>
    const deducted = deductions.reduce((sum, d) => sum + cents(d.amount), 0n)
    const net = cents(run.totalGross) - deducted
    if (net < 0n) throw new PayrollPostingError(409, 'The deductions are larger than the gross pay, so this run cannot be paid. Cancel it and make a new draft.')
    if (cents(account.currentBalance) < net) {
      throw new PayrollPostingError(409, `Insufficient funds: the account has ${account.currentBalance} ${account.currency} and ${fromCents(net)} is needed. The run stays approved.`)
    }
    const month = String(run.periodMonth).slice(0, 7)
    const today = new Date().toISOString().slice(0, 10)
    const netText = fromCents(net)
    let transactionId: string | null = null
    if (net > 0n) {
      const [txn] = await tx.insert(financeTransactions).values({
        workspaceId: run.workspaceId, accountId: account.id, transactionType: 'adjustment', category: 'payroll', description: `Payroll ${month} (${run.currency})`,
        amount: fromCents(-net), transactionDate: today, reference: `PAYROLL-${run.id.slice(0, 8)}`, createdByUserId: input.userId, status: 'posted',
        metadata: { source: 'payroll-run', payrollRunId: run.id, periodMonth: month, gross: run.totalGross, advanceRepayments: fromCents(deducted) },
      }).returning({ id: financeTransactions.id })
      transactionId = txn.id
    }
    // Double entry. Done before the balance changes so a first-time ledger opens in step with the bank.
    const bank = await ensureBankAccount(tx, run.workspaceId, account, input.userId)
    const expense = await ensureSystemAccount(tx, run.workspaceId, 'payroll_expense', run.currency)
    const lines: Array<{ accountId: string; debit?: string; credit?: string; dimension?: Record<string, unknown> }> = [
      { accountId: expense, debit: run.totalGross, dimension: { category: 'payroll', payrollRunId: run.id, periodMonth: month, transactionId } },
    ]
    if (net > 0n) lines.push({ accountId: bank, credit: netText })
    if (deducted > 0n) lines.push({ accountId: await ensureSystemAccount(tx, run.workspaceId, 'employee_advances', run.currency), credit: fromCents(deducted), dimension: { category: 'advance_repayment', payrollRunId: run.id } })
    await postJournal(tx, {
      workspaceId: run.workspaceId, entryDate: today, memo: `Payroll ${month} (${run.currency})`, currency: run.currency, sourceType: 'payroll_run', sourceId: run.id,
      idempotencyKey: `payroll-run:${run.id}`, createdByUserId: input.userId, lines,
    })
    if (net > 0n) await tx.update(financeAccounts).set({ currentBalance: fromCents(cents(account.currentBalance) - net) }).where(eq(financeAccounts.id, account.id))
    // Repayments count now, because only now has the money actually been taken from pay. An advance paid off is closed.
    for (const deduction of deductions) {
      const [advance] = await tx.select().from(hrAdvances).where(eq(hrAdvances.id, deduction.advanceId)).for('update').limit(1)
      const repaid = cents(advance.repaidAmount) + cents(deduction.amount)
      if (repaid > cents(advance.amount)) throw new PayrollPostingError(409, 'A repayment would exceed the advance. Cancel this run and make a new draft.')
      await tx.update(hrAdvances).set({ repaidAmount: fromCents(repaid), status: repaid === cents(advance.amount) ? 'repaid' : advance.status, updatedAt: new Date() }).where(eq(hrAdvances.id, advance.id))
    }
    const now = new Date()
    await tx.update(hrPayrollRuns).set({ status: 'paid', paidByUserId: input.userId, paidAt: now }).where(eq(hrPayrollRuns.id, run.id))
    return { run, accountId: account.id, paidAt: now }
  })
}
