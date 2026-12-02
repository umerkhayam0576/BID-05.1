import { and, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  deliveries, financeInvoices, permissions, projectAccess, projectDeliverables, projectSettings, projects, rolePermissions, salesLeads, salesQuotes, schedulerRuns, timeEntries, userRoles,
} from '../db/app-schema'
import { deadlineStatus, DEFAULT_WORK_SETTINGS, localNow } from '../projects/deadline'
import type { WorkSettings } from '../projects/deadline'
import { enqueue } from './queue'
import { processDeadlines } from '../approvals/engine'
import { applyDueOwnershipChanges } from '../approvals/ownership'
import { runDueMandates } from '../charity/service'
import { expireSupportGrants } from '../support/service'
import { companyLoanInstallments, companyLoans, reminders, reminderTargets, reserveFunds } from '../db/app-schema'
import { reserveStatus } from '../reserve/service'
import { activeLinks, firstDeliveries, moneyText, noticeToClients, owingOf } from '../payments/links'
import { linksDueForSync, syncLink } from '../bankLinks/service'
import type { NotifyPayload } from './handlers'
import { resolver } from '../security/automations'
import { scanLedgerDrift, scanProbing, scanRepeatedDenials } from '../security/watch'

/**
 * Recurring scans. Each scan looks for things that need attention and queues notification jobs with a deterministic
 * dedupe key, so running a scan again (or on two servers) never notifies anyone twice.
 *
 * To avoid flooding people when the scheduler is first switched on for an existing company, a scan only looks back
 * a limited window (follow-ups 7 days, quotes 14 days, deadlines 14 days).
 *
 * Clients are never notified by these scans: the company has not defined a client-notification policy yet.
 */

const DAY = 86_400_000
const BATCH = 500

async function notify(workspaceId: string, dedupeKey: string, payload: NotifyPayload): Promise<number> {
  if (!payload.recipientUserIds.length) return 0
  return (await enqueue({ workspaceId, kind: 'notify', dedupeKey, payload: payload as unknown as Record<string, unknown> })) ? 1 : 0
}

/** Everyone in the company whose role holds the permission. (Lives in communications/activity.ts; re-exported here for the scans.) */
export { usersWithPermission } from '../communications/activity'
import { usersWithPermission } from '../communications/activity'

function managerLookup() {
  const cache = new Map<string, string[]>()
  return async (workspaceId: string) => {
    if (!cache.has(workspaceId)) cache.set(workspaceId, await usersWithPermission(workspaceId, 'sales.leads.assign'))
    return cache.get(workspaceId)!
  }
}

export async function scanFollowUps(now: Date): Promise<number> {
  const leads = await db.select().from(salesLeads).where(and(
    isNull(salesLeads.mergedIntoLeadId), sql`${salesLeads.nextFollowUpAt} is not null`,
    lte(salesLeads.nextFollowUpAt, now), gte(salesLeads.nextFollowUpAt, new Date(now.getTime() - 7 * DAY)),
    sql`${salesLeads.stage} not in ('won', 'lost')`,
  )).orderBy(salesLeads.nextFollowUpAt).limit(BATCH)
  const managers = managerLookup()
  const escalation = resolver('follow_up_escalation')
  let queued = 0
  for (const lead of leads as Array<typeof salesLeads.$inferSelect>) {
    const due = lead.nextFollowUpAt!
    // The key includes the follow-up time, so rescheduling a follow-up earns a fresh reminder and a retry earns none.
    queued += await notify(lead.workspaceId, `followup:${lead.id}:${due.getTime()}`, {
      recipientUserIds: [lead.ownerUserId], type: 'follow_up', title: 'Follow-up due',
      body: `${lead.companyName} (${lead.clientName}) is due for a follow-up.`, entityType: 'sales_lead', entityId: lead.id, email: true,
    })
    const esc = await escalation(lead.workspaceId)
    if (esc.enabled && now.getTime() - due.getTime() >= esc.params.afterHours * 3_600_000) {
      const team = (await managers(lead.workspaceId)).filter((id) => id !== lead.ownerUserId)
      queued += await notify(lead.workspaceId, `followup-escalation:${lead.id}:${due.getTime()}`, {
        recipientUserIds: team, type: 'follow_up', title: 'Follow-up overdue',
        body: `${lead.companyName}: the follow-up has been overdue for more than a day and still has not happened.`, entityType: 'sales_lead', entityId: lead.id,
      })
    }
  }
  return queued
}

/**
 * Reminders people set for themselves or colleagues: when one falls due, each person who has not marked it done is told once (in the app and by
 * email if email is on). Only the last 7 days are looked at, so switching this on never floods anyone with old reminders.
 */
export async function scanReminders(now: Date): Promise<number> {
  const due = await db.select({ id: reminders.id, workspaceId: reminders.workspaceId, title: reminders.title, note: reminders.description, dueAt: reminders.dueAt, userId: reminderTargets.userId })
    .from(reminderTargets).innerJoin(reminders, eq(reminders.id, reminderTargets.reminderId))
    .where(and(isNull(reminderTargets.doneAt), ne(reminders.status, 'completed'), lte(reminders.dueAt, now), gte(reminders.dueAt, new Date(now.getTime() - 7 * DAY))))
    .orderBy(reminders.dueAt).limit(BATCH)
  let queued = 0
  for (const row of due) {
    queued += await notify(row.workspaceId, `reminder-due:${row.id}:${row.userId}:${row.dueAt.getTime()}`, {
      recipientUserIds: [row.userId], type: 'reminder', title: 'Reminder due', body: row.note ? `${row.title}: ${row.note}` : row.title, entityType: 'reminder', entityId: row.id, email: true,
    })
  }
  return queued
}

/**
 * The emergency fund: when it has fallen below its minimum (critical) or below its target (low), the people who manage finance are told once a month
 * for each level, with the figures. A fund with no spending recorded yet has nothing to measure against and says nothing.
 */
export async function scanReserve(now: Date): Promise<number> {
  const funds = await db.select({ workspaceId: reserveFunds.workspaceId }).from(reserveFunds).limit(BATCH)
  let queued = 0
  for (const { workspaceId } of funds) {
    const status = await reserveStatus(workspaceId)
    if (!status || !('monthlyCost' in status) || (status.band !== 'critical' && status.band !== 'low') || !status.account) continue
    const finance = await usersWithPermission(workspaceId, 'finance.manage')
    const month = now.toISOString().slice(0, 7)
    queued += await notify(workspaceId, `reserve-${status.band}:${workspaceId}:${month}`, {
      recipientUserIds: finance, type: 'ledger',
      title: status.band === 'critical' ? 'The emergency fund is below its minimum' : 'The emergency fund is below its target',
      body: `${status.account.name} holds ${status.account.currentBalance} ${status.account.currency}, about ${status.coverageMonths ?? 0} months of running cost. The ${status.band === 'critical' ? 'minimum' : 'target'} is ${status.band === 'critical' ? status.minimumAmount : status.targetAmount}.`,
      entityType: 'reserve_fund', entityId: status.fund.id,
    })
  }
  return queued
}

/**
 * Live bank connections: new transactions are fetched every few hours. A bank that needs the person to sign in again tells the people who manage finance
 * (once a day), so a quietly broken connection is never mistaken for a quiet bank.
 */
export async function scanBankLinks(now: Date): Promise<number> {
  let added = 0
  for (const link of await linksDueForSync(now)) {
    try {
      added += (await syncLink(link)).added
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'ITEM_LOGIN_REQUIRED') {
        const finance = await usersWithPermission(link.workspaceId, 'finance.manage')
        await notify(link.workspaceId, `bank-reconnect:${link.id}:${now.toISOString().slice(0, 10)}`, {
          recipientUserIds: finance, type: 'ledger', title: 'A bank connection needs you to sign in again',
          body: `${link.institutionName ?? 'A bank'} stopped sending payments until the connection is renewed.`, entityType: 'bank_link', entityId: link.id,
        })
      }
    }
  }
  return added
}

export async function scanQuotes(now: Date): Promise<number> {
  const rows = await db.select({ quote: salesQuotes, ownerUserId: salesLeads.ownerUserId, company: salesLeads.companyName }).from(salesQuotes)
    .innerJoin(salesLeads, and(eq(salesLeads.id, salesQuotes.leadId), eq(salesLeads.workspaceId, salesQuotes.workspaceId)))
    .where(and(
      eq(salesQuotes.status, 'sent'),
      lte(salesQuotes.sentAt, new Date(now.getTime() - DAY)), // the shortest a company may choose; each company's own setting is applied below
      gte(salesQuotes.sentAt, new Date(now.getTime() - 14 * DAY)),
    )).limit(BATCH)
  const setting = resolver('quote_follow_up')
  let queued = 0
  for (const row of rows as Array<{ quote: typeof salesQuotes.$inferSelect; ownerUserId: string; company: string }>) {
    const cfg = await setting(row.quote.workspaceId)
    if (!cfg.enabled || now.getTime() - row.quote.sentAt!.getTime() < cfg.params.afterDays * DAY) continue
    queued += await notify(row.quote.workspaceId, `quote-followup:${row.quote.id}`, {
      recipientUserIds: [row.ownerUserId], type: 'follow_up', title: 'Quotation has had no answer',
      body: `${row.company}: quotation ${row.quote.quoteNumber} was sent ${cfg.params.afterDays}+ days ago and the client has not replied.`,
      entityType: 'sales_quote', entityId: row.quote.id, email: true,
    })
  }
  return queued
}

export async function scanDeadlines(now: Date): Promise<number> {
  const earliest = new Date(now.getTime() - 14 * DAY).toISOString().slice(0, 10)
  const rows = await db.select().from(projects).where(and(
    inArray(projects.status, ['planning', 'active', 'on_hold']), sql`${projects.dueDate} is not null`, gte(projects.dueDate, earliest),
  )).limit(BATCH)
  if (!rows.length) return 0
  const list = rows as Array<typeof projects.$inferSelect>
  const workspaceIds = Array.from(new Set(list.map((p) => p.workspaceId)))
  const settingsRows = await db.select().from(projectSettings).where(inArray(projectSettings.workspaceId, workspaceIds))
  const settingsFor = (workspaceId: string): WorkSettings => {
    const row = settingsRows.find((s: { workspaceId: string }) => s.workspaceId === workspaceId)
    return row ? { workingDays: row.workingDays as number[], holidays: row.holidays as string[], timezone: row.timezone } : DEFAULT_WORK_SETTINGS
  }
  const waiting = await db.select({ projectId: projectDeliverables.projectId }).from(projectDeliverables)
    .where(and(inArray(projectDeliverables.projectId, list.map((p) => p.id)), eq(projectDeliverables.status, 'submitted')))
  const awaiting = new Set(waiting.map((w: { projectId: string }) => w.projectId))
  const access = await db.select({ projectId: projectAccess.projectId, userId: projectAccess.userId, role: projectAccess.accessRole }).from(projectAccess)
    .where(and(inArray(projectAccess.projectId, list.map((p) => p.id)), ne(projectAccess.accessRole, 'client')))

  let queued = 0
  for (const project of list) {
    const settings = settingsFor(project.workspaceId)
    const status = deadlineStatus({ dueDate: project.dueDate, projectStatus: project.status, awaitingClient: awaiting.has(project.id), now, settings })
    const people = access.filter((a: { projectId: string }) => a.projectId === project.id)
    const everyone = people.map((a: { userId: string }) => a.userId)
    const managers = people.filter((a: { role: string }) => a.role === 'manager').map((a: { userId: string }) => a.userId)
    const today = localNow(now, settings.timezone).date
    if (status.state === 'due_soon' || status.state === 'due_today') {
      queued += await notify(project.workspaceId, `deadline:${project.id}:${status.state}:${today}`, {
        recipientUserIds: everyone, type: 'deadline', title: status.state === 'due_today' ? 'Project due today' : 'Project deadline approaching',
        body: `${project.name}: ${status.text}.`, entityType: 'project', entityId: project.id, email: status.state === 'due_today',
      })
    } else if (status.state === 'overdue') {
      queued += await notify(project.workspaceId, `deadline-overdue:${project.id}:${project.dueDate}`, {
        recipientUserIds: managers.length ? managers : everyone, type: 'deadline', title: 'Project is overdue',
        body: `${project.name}: ${status.text}.`, entityType: 'project', entityId: project.id, email: true,
      })
    }
  }
  return queued
}

export async function scanForgottenTimers(now: Date): Promise<number> {
  const rows = await db.select().from(timeEntries).where(and(
    eq(timeEntries.status, 'running'), lte(timeEntries.lastResumedAt, new Date(now.getTime() - 3_600_000)), // the shortest a company may choose
  )).limit(BATCH)
  const setting = resolver('forgotten_timer')
  let queued = 0
  for (const entry of rows as Array<typeof timeEntries.$inferSelect>) {
    const cfg = await setting(entry.workspaceId)
    if (!cfg.enabled || !entry.lastResumedAt || now.getTime() - entry.lastResumedAt.getTime() < cfg.params.afterHours * 3_600_000) continue
    queued += await notify(entry.workspaceId, `timer:${entry.id}`, {
      recipientUserIds: [entry.userId], type: 'time', title: 'Your timer is still running',
      body: `A timer has been running for more than ${cfg.params.afterHours} hours. If you forgot to stop it, stop it and ask your manager to correct the time.`,
      entityType: 'time_entry', entityId: entry.id,
    })
  }
  return queued
}

/**
 * A delivery the client has not answered after the company's acceptance period. Managers are told once; the client is only
 * reminded if the company switched that on. NOTHING is ever accepted automatically: acceptance stays the client's own decision.
 */
export async function scanAcceptancePending(now: Date): Promise<number> {
  const rules = await db.select().from(projectSettings).where(sql`${projectSettings.acceptanceReminderDays} is not null`)
  let queued = 0
  for (const rule of rules as Array<typeof projectSettings.$inferSelect>) {
    const days = rule.acceptanceReminderDays!
    const waiting = await db.select({ deliverable: projectDeliverables, projectName: projects.name }).from(projectDeliverables)
      .innerJoin(projects, eq(projects.id, projectDeliverables.projectId))
      .where(and(
        eq(projectDeliverables.workspaceId, rule.workspaceId), eq(projectDeliverables.status, 'submitted'),
        lte(projectDeliverables.submittedAt, new Date(now.getTime() - days * DAY)), gte(projectDeliverables.submittedAt, new Date(now.getTime() - 90 * DAY)),
      )).limit(BATCH)
    for (const { deliverable, projectName } of waiting as Array<{ deliverable: typeof projectDeliverables.$inferSelect; projectName: string }>) {
      const stamp = deliverable.submittedAt!.getTime()
      const people = await db.select({ userId: projectAccess.userId, role: projectAccess.accessRole }).from(projectAccess).where(eq(projectAccess.projectId, deliverable.projectId))
      const managers = people.filter((p: { role: string }) => p.role === 'manager').map((p: { userId: string }) => p.userId)
      queued += await notify(rule.workspaceId, `acceptance-overdue:${deliverable.id}:${stamp}`, {
        recipientUserIds: managers.length ? managers : people.filter((p: { role: string }) => p.role !== 'client').map((p: { userId: string }) => p.userId),
        type: 'delivery', title: 'Client has not responded to a delivery',
        body: `${projectName}: "${deliverable.title}" was delivered ${days}+ days ago and has not been accepted or sent back for revision.`, entityType: 'project_deliverable', entityId: deliverable.id, email: true,
      })
      if (rule.remindClients) {
        const [delivery] = await db.select({ id: deliveries.id }).from(deliveries).where(and(eq(deliveries.deliverableId, deliverable.id))).orderBy(desc(deliveries.publishedAt)).limit(1)
        for (const userId of people.filter((p: { role: string }) => p.role === 'client').map((p: { userId: string }) => p.userId)) {
          const base = { recipientUserIds: [userId], projectId: deliverable.projectId }
          if (await enqueue({ workspaceId: rule.workspaceId, kind: 'client_notify', dedupeKey: `acceptance-remind-app:${deliverable.id}:${stamp}:${userId}`, payload: { ...base, inApp: true, type: 'delivery', title: 'A delivery is waiting for your response', body: `${projectName}: "${deliverable.title}" is waiting for you to accept it or ask for a revision.`, entityType: 'project_deliverable', entityId: deliverable.id } })) queued++
          if (await enqueue({ workspaceId: rule.workspaceId, kind: 'client_notify', dedupeKey: `acceptance-remind-mail:${deliverable.id}:${stamp}:${userId}`, payload: { ...base, email: true, deliveryId: delivery?.id, eventType: 'reminder_sent', emailSubject: 'A delivery is waiting for your response', emailText: `${projectName}: "${deliverable.title}" was delivered and is waiting for you to accept it or ask for a revision.` } })) queued++
        }
      }
    }
  }
  return queued
}

/**
 * Loan installments: the borrower is reminded a few days before one is due, and the borrower and finance managers are told once when one
 * is overdue. Each installment is notified once per stage (job dedupe keys), however often this runs.
 */
export async function scanLoanInstallments(now: Date): Promise<number> {
  const today = now.toISOString().slice(0, 10)
  const widest = new Date(now.getTime() + 30 * DAY).toISOString().slice(0, 10) // the longest a company may choose
  const rows = await db.select({ inst: companyLoanInstallments, loan: companyLoans }).from(companyLoanInstallments)
    .innerJoin(companyLoans, eq(companyLoans.id, companyLoanInstallments.loanId))
    .where(and(inArray(companyLoanInstallments.status, ['scheduled', 'partial']), eq(companyLoans.status, 'active'), lte(companyLoanInstallments.dueDate, widest))).limit(BATCH * 2)
  const managers = new Map<string, string[]>()
  const setting = resolver('loan_due_soon')
  let queued = 0
  for (const { inst, loan } of rows as Array<{ inst: typeof companyLoanInstallments.$inferSelect; loan: typeof companyLoans.$inferSelect }>) {
    const owed = (Number(inst.totalDue) - Number(inst.paidAmount)).toFixed(2)
    if (inst.dueDate >= today) {
      const cfg = await setting(inst.workspaceId)
      if (!cfg.enabled || inst.dueDate > new Date(now.getTime() + cfg.params.daysBefore * DAY).toISOString().slice(0, 10)) continue
      queued += await notify(inst.workspaceId, `loan-due-soon:${inst.id}`, { recipientUserIds: [loan.borrowerUserId], type: 'loan', title: 'A loan installment is due soon', body: `${loan.loanNumber}: ${owed} is due on ${inst.dueDate}.`, entityType: 'company_loan', entityId: loan.id })
    } else {
      if (!managers.has(inst.workspaceId)) managers.set(inst.workspaceId, await usersWithPermission(inst.workspaceId, 'finance.manage'))
      queued += await notify(inst.workspaceId, `loan-overdue:${inst.id}`, { recipientUserIds: [loan.borrowerUserId, ...managers.get(inst.workspaceId)!], type: 'loan', title: 'A loan installment is overdue', body: `${loan.loanNumber} (${loan.borrowerName}): ${owed} was due on ${inst.dueDate}.`, entityType: 'company_loan', entityId: loan.id })
    }
  }
  return queued
}

const SCANS: Array<[string, (now: Date) => Promise<number>]> = [
  ['follow-ups', scanFollowUps], ['reminders', scanReminders], ['reserve-fund', scanReserve], ['bank-links', scanBankLinks], ['quotes', scanQuotes], ['deadlines', scanDeadlines], ['forgotten-timers', scanForgottenTimers], ['acceptance', scanAcceptancePending], ['payment-reminders', scanPaymentReminders],
  ['support-access', async (now) => expireSupportGrants(now)],
  ['loan-installments', async (now) => scanLoanInstallments(now)],
  ['charity-mandates', async (now) => runDueMandates(now)],
  ['ownership-effective', async (now) => applyDueOwnershipChanges(now)],
  ['monthly-statements', async (now) => (await import('../statements/service')).scanMonthlyStatements(now)],
  ['personal-statements', async (now) => (await import('../statements/personal')).scanPersonalStatements(now)],
  ['platform-billing', async (now) => { const r = await (await import('../platform/billing')).runAutoBilling(now); return r.invoiced + r.pastDue }],
  ['data-rights', async (now) => { const m = await import('../dataRights/deletion'); const e = await import('../dataRights/export'); return (await m.processDataRights(now)) + (await e.purgeExports(now)) }],
  ['backups', async (now) => (await import('../backups/backup')).scanBackups(now)],
  ['platform-summary', async (now) => (await import('../platform/summary')).scanPlatformSummary(now)],
  ['repeated-denials', scanRepeatedDenials], ['probing', scanProbing], ['ledger-drift', scanLedgerDrift],
  ['approvals', async (now) => { const r = await processDeadlines(now); return r.reminded + r.escalated + r.expired + r.continued }],
]

/**
 * After a project has been delivered, a client who still owes money is reminded to pay, as often as the company chose (days). It
 * goes on until the invoice is paid; a client who has paid in full is never reminded. Each invoice is reminded once per period
 * (job dedupe keys), however often this runs. The reminder carries the payment link when the invoice has one.
 */
export async function scanPaymentReminders(now: Date): Promise<number> {
  const rules = await db.select().from(projectSettings).where(sql`${projectSettings.paymentReminderDays} is not null`)
  let queued = 0
  for (const rule of rules as Array<typeof projectSettings.$inferSelect>) {
    const every = rule.paymentReminderDays!
    const invoices = await db.select().from(financeInvoices).where(and(
      eq(financeInvoices.workspaceId, rule.workspaceId), sql`${financeInvoices.projectId} is not null`, sql`${financeInvoices.status} not in ('draft', 'void', 'cancelled', 'paid')`,
      sql`${financeInvoices.totalAmount} > ${financeInvoices.paidAmount}`,
    )).limit(BATCH) as Array<typeof financeInvoices.$inferSelect>
    if (!invoices.length) continue
    const delivered = await firstDeliveries(rule.workspaceId, Array.from(new Set(invoices.map((i) => i.projectId!))))
    for (const invoice of invoices) {
      const first = delivered.get(invoice.projectId!)
      if (!first) continue
      const period = Math.floor((now.getTime() - first.getTime()) / (every * DAY))
      if (period < 1) continue
      const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, invoice.projectId!)).limit(1)
      const [link] = await activeLinks(rule.workspaceId, invoice.id)
      const owing = moneyText((owingOf(invoice) / 100).toFixed(2), invoice.currency)
      const body = `${project?.name ?? 'Your project'} was delivered. ${owing} is still to be paid on invoice ${invoice.invoiceNumber}.`
      queued += await noticeToClients(rule.workspaceId, invoice.projectId!, {
        title: 'Payment reminder', body, emailSubject: `Reminder: ${owing} to pay on invoice ${invoice.invoiceNumber}`,
        emailText: `${body}${link ? `

Pay here: ${link.url}` : ''}`, emailFooter: 'Your invoices and payments are in your project portal',
        text: `${body}${link ? ` Pay here: ${link.url}` : ''}`.slice(0, 320), dedupeKey: `payment-reminder:${invoice.id}:${period}`, entityType: 'invoice', entityId: invoice.id,
      }) > 0 ? 1 : 0
    }
  }
  return queued
}

export async function recordRun(name: string, startedAt: number, result: Record<string, unknown>, error: string | null) {
  const values = { lastRunAt: new Date(), lastDurationMs: Date.now() - startedAt, lastResult: result, lastError: error }
  await db.insert(schedulerRuns).values({ name, ...values }).onConflictDoUpdate({ target: schedulerRuns.name, set: values })
}

/** Runs every scan; one failing scan never stops the others, and each failure is recorded where administrators can see it. */
export async function runScans(now: Date = new Date()): Promise<Record<string, number | string>> {
  const out: Record<string, number | string> = {}
  for (const [name, scan] of SCANS) {
    const started = Date.now()
    try {
      const queued = await scan(now)
      out[name] = queued
      await recordRun(`scan:${name}`, started, { queued }, null)
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'scan failed'
      out[name] = `error: ${message}`
      console.error(`[scheduler] scan "${name}" failed:`, message)
      await recordRun(`scan:${name}`, started, {}, message).catch(() => undefined)
    }
  }
  return out
}
