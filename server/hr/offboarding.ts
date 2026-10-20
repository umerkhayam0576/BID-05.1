import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { employees, hrAdvances, hrLeaveRequests, hrOffboardings, hrPayrollItems, hrPayrollRuns, memberships } from '../db/app-schema'
import { ApprovalError } from '../approvals/engine'
import { cents, ensureSystemAccount, fromCents, postJournal } from '../ledger/service'
import { balanceFor } from './leaveBalances'

/**
 * Offboarding and final settlement. Nothing here moves money. HR starts it with a last working day and a reason; the checklist lists
 * what still stands in the way; when nothing does, completing it marks the employee as terminated and switches off their access to
 * the company (their membership becomes inactive). Order matters: payroll only includes ACTIVE employees, so the final payroll run must be
 * paid BEFORE completing. Not modelled: pro-rating the last month's pay, paying out unused leave (no rule exists; the balance is shown for
 * information), returning equipment (HR-11).
 */

const today = () => new Date().toISOString().slice(0, 10)
const outstandingOf = (a: { amount: string; repaidAmount: string; writtenOffAmount: string }) => cents(a.amount) - cents(a.repaidAmount) - cents(a.writtenOffAmount)

export async function checklistFor(off: typeof hrOffboardings.$inferSelect) {
  const blockers: string[] = []
  const pendingLeave = (await db.select({ id: hrLeaveRequests.id }).from(hrLeaveRequests).where(and(eq(hrLeaveRequests.workspaceId, off.workspaceId), eq(hrLeaveRequests.employeeId, off.employeeId), eq(hrLeaveRequests.status, 'pending')))) as Array<{ id: string }>
  if (pendingLeave.length) blockers.push(`${pendingLeave.length} leave request${pendingLeave.length === 1 ? ' is' : 's are'} still waiting for a decision`)

  const openRuns = await db.select({ period: hrPayrollRuns.periodMonth, currency: hrPayrollRuns.currency, status: hrPayrollRuns.status }).from(hrPayrollItems)
    .innerJoin(hrPayrollRuns, and(eq(hrPayrollRuns.id, hrPayrollItems.payrollRunId), eq(hrPayrollRuns.workspaceId, hrPayrollItems.workspaceId)))
    .where(and(eq(hrPayrollItems.workspaceId, off.workspaceId), eq(hrPayrollItems.employeeId, off.employeeId), inArray(hrPayrollRuns.status, ['draft', 'approved'])))
  for (const run of openRuns as Array<{ period: string; currency: string; status: string }>) blockers.push(`The ${String(run.period).slice(0, 7)} ${run.currency} payroll run is ${run.status} and includes this person: pay or cancel it first`)

  const advances = await db.select().from(hrAdvances).where(and(eq(hrAdvances.workspaceId, off.workspaceId), eq(hrAdvances.employeeId, off.employeeId), inArray(hrAdvances.status, ['pending_approval', 'approved', 'disbursed']))) as Array<typeof hrAdvances.$inferSelect>
  let advance: { id: string; status: string; outstanding: string; currency: string } | null = null
  for (const a of advances) {
    const outstanding = fromCents(outstandingOf(a))
    advance = { id: a.id, status: a.status, outstanding, currency: a.currency }
    if (a.status === 'pending_approval') blockers.push('A salary advance request is still waiting for approval: cancel it or have it decided')
    else if (a.status === 'approved') blockers.push('A salary advance was approved but has not been paid out: finance must disburse it, then it must be settled')
    else if (off.advanceTreatment === 'write_off') blockers.push(`Finance has not yet written off the ${outstanding} ${a.currency} advance balance`)
    else if (off.advanceTreatment === 'settle_in_final_pay') blockers.push(`${outstanding} ${a.currency} of salary advance is still owed: make and pay the final payroll draft, which takes it from pay`)
    else blockers.push(`${outstanding} ${a.currency} of salary advance is still owed: choose to settle it from final pay or have finance write it off`)
  }
  if (off.lastWorkingDay > today()) blockers.push(`The last working day (${off.lastWorkingDay}) has not arrived yet`)

  // Information only: there is no rule for paying out unused leave, so this is never a blocker and nothing is paid.
  const year = Number(off.lastWorkingDay.slice(0, 4))
  const annual = await balanceFor(off.workspaceId, off.employeeId, 'annual', year)
  return { blockers, advance, unusedAnnualLeaveDays: annual.tracked ? annual.available : null, ready: blockers.length === 0 }
}

export async function writeOffAdvance(input: { workspaceId: string; offboardingId: string; reason: string; actorUserId: string }) {
  const reason = input.reason.trim().slice(0, 2000)
  if (!reason) throw new ApprovalError(400, 'Say why the balance is being written off')
  const outcome = await db.transaction(async (tx: any) => {
    const [off] = await tx.select().from(hrOffboardings).where(and(eq(hrOffboardings.id, input.offboardingId), eq(hrOffboardings.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!off) throw new ApprovalError(404, 'Not found')
    if (off.status !== 'initiated') throw new ApprovalError(409, `An offboarding that is ${off.status} cannot change`)
    const [advance] = await tx.select().from(hrAdvances).where(and(eq(hrAdvances.employeeId, off.employeeId), eq(hrAdvances.status, 'disbursed'))).for('update').limit(1)
    if (!advance) throw new ApprovalError(409, 'There is no outstanding salary advance to write off')
    const owed = outstandingOf(advance)
    if (owed <= 0n) throw new ApprovalError(409, 'There is no outstanding salary advance to write off')
    // Money already planned for deduction in an open payroll run would be taken twice, so the run must be paid or cancelled first.
    const planned = await tx.select({ id: hrPayrollItems.id }).from(hrPayrollItems).innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayrollItems.payrollRunId))
      .where(and(eq(hrPayrollItems.employeeId, off.employeeId), inArray(hrPayrollRuns.status, ['draft', 'approved']), eq(hrPayrollRuns.workspaceId, off.workspaceId)))
    if (planned.length) throw new ApprovalError(409, 'A payroll run that includes this person is still open and may deduct from the advance: pay or cancel it first')
    const writeOffs = await ensureSystemAccount(tx, off.workspaceId, 'advance_write_offs', advance.currency)
    const receivable = await ensureSystemAccount(tx, off.workspaceId, 'employee_advances', advance.currency)
    await postJournal(tx, {
      workspaceId: off.workspaceId, entryDate: today(), memo: `Salary advance written off on leaving: ${reason.slice(0, 100)}`, currency: advance.currency, sourceType: 'advance_write_off', sourceId: advance.id,
      idempotencyKey: `advance-write-off:${advance.id}`, createdByUserId: input.actorUserId,
      lines: [{ accountId: writeOffs, debit: fromCents(owed), dimension: { category: 'advance_write_off', advanceId: advance.id, offboardingId: off.id } }, { accountId: receivable, credit: fromCents(owed) }],
    })
    await tx.update(hrAdvances).set({ writtenOffAmount: fromCents(cents(advance.writtenOffAmount) + owed), status: 'written_off', updatedAt: new Date() }).where(eq(hrAdvances.id, advance.id))
    await tx.update(hrOffboardings).set({ advanceTreatment: 'write_off', writeOffReason: reason, updatedAt: new Date() }).where(eq(hrOffboardings.id, off.id))
    return { off, advance, owed }
  })
  await recordSystemAudit({ workspaceId: input.workspaceId, action: 'advance.written_off', entityType: 'employee_advance', entityId: outcome.advance.id, after: { amount: fromCents(outcome.owed), currency: outcome.advance.currency, offboardingId: outcome.off.id }, reason, source: 'human' })
  return { writtenOff: fromCents(outcome.owed), currency: outcome.advance.currency as string }
}

export async function completeOffboarding(input: { workspaceId: string; offboardingId: string; actorUserId: string }) {
  const outcome = await db.transaction(async (tx: any) => {
    const [off] = await tx.select().from(hrOffboardings).where(and(eq(hrOffboardings.id, input.offboardingId), eq(hrOffboardings.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!off) throw new ApprovalError(404, 'Not found')
    if (off.status !== 'initiated') throw new ApprovalError(409, `An offboarding that is ${off.status} cannot be completed`)
    const [employee] = await tx.select().from(employees).where(and(eq(employees.id, off.employeeId), eq(employees.workspaceId, off.workspaceId))).for('update').limit(1)
    if (!employee) throw new ApprovalError(404, 'Employee record not found')
    const check = await checklistFor(off)
    if (!check.ready) throw new ApprovalError(409, `This offboarding cannot be completed yet: ${check.blockers.join('; ')}`)
    await tx.update(employees).set({ status: 'terminated', updatedAt: new Date() }).where(eq(employees.id, employee.id))
    let accessEnded = false
    if (employee.userId) {
      const ended = await tx.update(memberships).set({ status: 'inactive' }).where(and(eq(memberships.workspaceId, off.workspaceId), eq(memberships.userId, employee.userId), eq(memberships.status, 'active'))).returning({ id: memberships.id })
      accessEnded = ended.length > 0
    }
    await tx.update(hrOffboardings).set({ status: 'completed', completedByUserId: input.actorUserId, completedAt: new Date(), updatedAt: new Date() }).where(eq(hrOffboardings.id, off.id))
    return { off, employee, accessEnded }
  })
  await recordSystemAudit({ workspaceId: input.workspaceId, action: 'employee.offboarded', entityType: 'employee', entityId: outcome.employee.id, after: { lastWorkingDay: outcome.off.lastWorkingDay, accessEnded: outcome.accessEnded, advanceTreatment: outcome.off.advanceTreatment }, reason: outcome.off.reason, source: 'human' })
  return { accessEnded: outcome.accessEnded }
}
