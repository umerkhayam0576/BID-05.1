import { and, eq, inArray, lte, gte } from 'drizzle-orm'
import { db } from '../db'
import { hrLeavePolicies, hrLeaveRequests } from '../db/app-schema'

/**
 * Leave policies and balances. A policy gives a leave type an annual allowance in WORKING days (Monday to Friday); public holidays are
 * not modelled, so a request that spans one counts it. A type with no policy, or a policy with no allowance, is not tracked: requests of
 * that type are never blocked by a balance (this is how unpaid leave works, and how companies that have not set policies behave).
 *
 * available = allowance + carried-over days - approved days - pending days, per calendar year. A request that spans two years is counted
 * in each year by the working days that fall in it. Carry-over is the unused part of the previous year's own allowance, up to the policy
 * cap; it does not compound across years.
 */

export const LEAVE_TYPES = ['annual', 'sick', 'unpaid', 'other'] as const
export type LeaveType = typeof LEAVE_TYPES[number]

const DAY_MS = 86_400_000
const toUtc = (date: string) => new Date(`${date}T00:00:00Z`).getTime()
const yearOf = (date: string) => Number(date.slice(0, 4))

/** Working days (Mon-Fri) from start to end inclusive, counting only dates inside [from, to] when given. */
export function workingDays(start: string, end: string, from = '0000-01-01', to = '9999-12-31'): number {
  const first = toUtc(start > from ? start : from)
  const last = toUtc(end < to ? end : to)
  let count = 0
  for (let t = first; t <= last; t += DAY_MS) {
    const dow = new Date(t).getUTCDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

/** The calendar years a request touches, with the working days that fall in each. */
export function daysByYear(start: string, end: string): Array<{ year: number; days: number }> {
  const out: Array<{ year: number; days: number }> = []
  for (let year = yearOf(start); year <= yearOf(end); year++) {
    out.push({ year, days: workingDays(start, end, `${year}-01-01`, `${year}-12-31`) })
  }
  return out
}

const cents = (v: string | number) => Math.round(Number(v) * 100)
const fmt = (c: number) => (c / 100).toFixed(2)

export interface Balance {
  leaveType: LeaveType
  year: number
  tracked: boolean
  allowance: string | null
  carriedOver: string
  used: string
  pending: string
  available: string | null
}

async function policyFor(workspaceId: string, leaveType: string) {
  const [policy] = await db.select().from(hrLeavePolicies).where(and(eq(hrLeavePolicies.workspaceId, workspaceId), eq(hrLeavePolicies.leaveType, leaveType))).limit(1)
  return policy ?? null
}

async function daysUsed(workspaceId: string, employeeId: string, leaveType: string, year: number, excludeRequestId?: string) {
  const rows = await db.select().from(hrLeaveRequests).where(and(
    eq(hrLeaveRequests.workspaceId, workspaceId), eq(hrLeaveRequests.employeeId, employeeId), eq(hrLeaveRequests.leaveType, leaveType),
    inArray(hrLeaveRequests.status, ['approved', 'pending']), lte(hrLeaveRequests.startDate, `${year}-12-31`), gte(hrLeaveRequests.endDate, `${year}-01-01`),
  )) as Array<typeof hrLeaveRequests.$inferSelect>
  let approved = 0
  let pending = 0
  for (const r of rows) {
    if (r.id === excludeRequestId) continue
    const days = workingDays(r.startDate, r.endDate, `${year}-01-01`, `${year}-12-31`) * 100
    if (r.status === 'approved') approved += days
    else pending += days
  }
  return { approved, pending }
}

export async function balanceFor(workspaceId: string, employeeId: string, leaveType: LeaveType, year: number, excludeRequestId?: string): Promise<Balance> {
  const policy = await policyFor(workspaceId, leaveType)
  const used = await daysUsed(workspaceId, employeeId, leaveType, year, excludeRequestId)
  if (!policy || policy.annualAllowanceDays === null) {
    return { leaveType, year, tracked: false, allowance: null, carriedOver: '0.00', used: fmt(used.approved), pending: fmt(used.pending), available: null }
  }
  const allowance = cents(policy.annualAllowanceDays)
  let carried = 0
  if (cents(policy.carryOverMaxDays) > 0) {
    const previous = await daysUsed(workspaceId, employeeId, leaveType, year - 1, excludeRequestId)
    carried = Math.min(cents(policy.carryOverMaxDays), Math.max(0, allowance - previous.approved))
  }
  return { leaveType, year, tracked: true, allowance: fmt(allowance), carriedOver: fmt(carried), used: fmt(used.approved), pending: fmt(used.pending), available: fmt(allowance + carried - used.approved - used.pending) }
}

export class LeaveBalanceError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

/**
 * Throws when the request cannot be taken from the balance. For a new request every other pending request counts against the balance;
 * when approving, pass the request's own id so it is not counted twice, and only approved days count against it.
 */
export async function assertLeaveAvailable(input: { workspaceId: string; employeeId: string; leaveType: string; startDate: string; endDate: string; forApprovalOf?: string }) {
  if (!(LEAVE_TYPES as readonly string[]).includes(input.leaveType)) throw new LeaveBalanceError(400, 'Invalid leave type')
  const spans = daysByYear(input.startDate, input.endDate)
  const noWorkingDays = spans.every((s) => s.days === 0)
  for (const span of spans) {
    if (span.days === 0 && !noWorkingDays) continue
    const balance = await balanceFor(input.workspaceId, input.employeeId, input.leaveType as LeaveType, span.year, input.forApprovalOf)
    if (!balance.tracked) continue
    if (noWorkingDays) throw new LeaveBalanceError(400, 'The dates you chose contain no working days (Monday to Friday)')
    // When approving, other pending requests do not stand in the way: they have not been granted. Approved days and this request do.
    const left = input.forApprovalOf
      ? cents(balance.allowance!) + cents(balance.carriedOver) - cents(balance.used)
      : cents(balance.available!)
    if (span.days * 100 > left) {
      throw new LeaveBalanceError(409, `Not enough ${input.leaveType} leave in ${span.year}: ${span.days} working day${span.days === 1 ? '' : 's'} requested, ${fmt(Math.max(0, left))} available`)
    }
  }
}
