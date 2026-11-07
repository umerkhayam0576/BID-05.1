import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { permissions, rolePermissions, userRoles } from '../db/app-schema'
import { notifyUsers } from './routes'

/**
 * "When something happens, the right people hear about it."
 *
 * Everything that changes the company's records already writes to the audit trail. This turns the notable ones (an invoice, a payment, a loan,
 * a new team member, a signed contract...) into notices for the people whose role lets them see that kind of thing, and never for the person who
 * did it. Each person's own on/off choices are applied when the notice is delivered, so a person who turned "Money & finance" off simply does not
 * get these. Money details stay with people who hold finance rights.
 */
export async function usersWithPermission(workspaceId: string, code: string): Promise<string[]> {
  const rows = await db.selectDistinct({ userId: userRoles.userId }).from(userRoles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(and(eq(userRoles.workspaceId, workspaceId), eq(userRoles.status, 'active'), eq(permissions.code, code)))
  return rows.map((row: { userId: string }) => row.userId)
}

/** Everyone who holds at least one of the permissions, except the person named (usually whoever just did the thing). */
export async function holdersOf(workspaceId: string, codes: string[], exceptUserId?: string | null): Promise<string[]> {
  const ids = new Set<string>()
  for (const code of codes) for (const id of await usersWithPermission(workspaceId, code)) ids.add(id)
  if (exceptUserId) ids.delete(exceptUserId)
  return [...ids]
}

export async function notifyHolders(workspaceId: string, codes: string[], exceptUserId: string | null | undefined, notice: { type: string; title: string; body: string; entityType?: string; entityId?: string }) {
  const recipients = await holdersOf(workspaceId, codes, exceptUserId)
  if (recipients.length) await notifyUsers(workspaceId, recipients, notice)
}

interface Event { workspaceId: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null; after: Record<string, any> }
interface Rule { type: string; codes: string[]; title: (e: Event) => string; body?: (e: Event) => string; when?: (e: Event) => boolean }

const money = (v: unknown, currency?: unknown) => (v === undefined || v === null || v === '' ? '' : `${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`)
const FINANCE = ['finance.manage']
const HR = ['hr.employees.manage', 'people.manage']

const RULES: Record<string, Rule> = {
  'invoice.created': { type: 'ledger', codes: FINANCE, title: (e) => `Invoice ${e.after.invoiceNumber ?? ''} was created`.replace('  ', ' '), body: (e) => money(e.after.amount, e.after.currency) },
  'invoice.created_from_accepted_deliverable': { type: 'ledger', codes: FINANCE, title: (e) => `Invoice ${e.after.invoiceNumber ?? ''} was created from an accepted deliverable`.replace('  ', ' '), body: (e) => money(e.after.amount, e.after.currency) },
  'invoice.payment_recorded': { type: 'payment', codes: FINANCE, title: (e) => `A payment was recorded on invoice ${e.after.invoiceNumber ?? ''}`.trim(), body: (e) => money(e.after.amount) },
  'loan.disbursed': { type: 'loan', codes: FINANCE, title: () => 'A loan was paid out', body: (e) => `${e.after.loanNumber ?? ''} ${money(e.after.principalAmount)}`.trim() },
  'loan.disbursed_after_approval': { type: 'loan', codes: FINANCE, title: () => 'An approved loan was paid out', body: (e) => `${e.after.loanNumber ?? ''}`.trim() },
  'loan.repayment': { type: 'loan', codes: FINANCE, title: () => 'A loan repayment was recorded', body: (e) => money(e.after.amount) },
  'ledger.manual_entry_posted': { type: 'ledger', codes: FINANCE, title: () => 'A manual journal entry was posted', body: (e) => `${e.after.entryNumber ?? ''} ${money(e.after.total, e.after.currency)}`.trim() },
  'payroll.paid': { type: 'ledger', codes: FINANCE, title: () => 'A payroll run was marked as paid' },
  'distribution.recorded': { type: 'distribution', codes: FINANCE, title: () => 'A partner distribution was recorded', body: (e) => money(e.after.total, e.after.currency) },
  'reserve.deposit': { type: 'ledger', codes: FINANCE, title: () => 'Money was added to the emergency fund', body: (e) => money(e.after.amount, e.after.currency) },
  'reserve.drawdown': { type: 'ledger', codes: FINANCE, title: () => 'Money was taken from the emergency fund', body: (e) => money(e.after.amount, e.after.currency) },
  'invitation.accepted': { type: 'hr', codes: HR, title: (e) => `${e.after.name || 'Someone'} joined the team`, body: (e) => `New ${e.after.role ?? 'member'}`, when: (e) => e.after.role !== 'client' },
  'employee.offboarded': { type: 'hr', codes: HR, title: () => 'A team member was offboarded', body: (e) => (e.after.lastWorkingDay ? `Last working day ${e.after.lastWorkingDay}` : '') },
  'offboarding.started': { type: 'hr', codes: HR, title: () => 'Offboarding was started for a team member', body: (e) => (e.after.lastWorkingDay ? `Last working day ${e.after.lastWorkingDay}` : '') },
  'project.created': { type: 'job', codes: ['projects.manage'], title: (e) => `A project was created: ${e.after.name ?? ''}`.trim() },
  'contract.signed': { type: 'sales', codes: ['clients.manage'], title: () => 'A contract was signed' },
  'contract.active': { type: 'sales', codes: ['clients.manage'], title: () => 'A contract became active' },
}

/** Called after an audit event is saved. Never throws: a failed notice must not undo or hide what actually happened. */
export async function onAuditEvent(event: Event): Promise<void> {
  // People who run the platform hear about a few of these too (a person joining, being hired or leaving); it never affects anything below.
  void import('../platform/feed').then(({ FEED_ACTIONS, feedFromAudit }) => (FEED_ACTIONS.has(event.action) ? feedFromAudit(event) : undefined)).catch(() => undefined)
  const rule = RULES[event.action]
  if (!rule) return
  const e = { ...event, after: event.after ?? {} }
  try {
    if (rule.when && !rule.when(e)) return
    await notifyHolders(e.workspaceId, rule.codes, e.actorUserId, { type: rule.type, title: rule.title(e).slice(0, 200), body: rule.body?.(e) ?? '', entityType: e.entityType, entityId: e.entityId ?? undefined })
  } catch (error) {
    console.error('[activity] could not notify', e.action, error instanceof Error ? error.message : error)
  }
}
