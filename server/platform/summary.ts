import { and, eq, gte, like, sql } from 'drizzle-orm'
import { db } from '../db'
import { jobs, platformFeed, platformSettings, users, workspaces } from '../db/app-schema'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import { platformStats } from './overview'
import type { PlatformIdentity } from './access'

/**
 * The platform's daily summary email: once a day, to every platform administrator, what happened in the last 24 hours and where
 * things stand. It is only sent when there is something to say, and it can be switched off in Settings.
 *
 * Queued as a platform email with no company attached (so a company's own holds can never stop it) and with one job per
 * administrator per day, so scanning every minute still sends it once.
 */

const SETTING = 'daily_summary'
const LAST_RUN = 'daily_summary_last_day'

export async function getDailySummary(): Promise<{ enabled: boolean; hourUtc: number }> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, SETTING)).limit(1)
  const configured = Number(process.env.PLATFORM_SUMMARY_HOUR_UTC)
  const hourUtc = Number.isInteger(configured) && configured >= 0 && configured <= 23 ? configured : 7
  return { enabled: (row?.value as { enabled?: boolean } | undefined)?.enabled !== false, hourUtc }
}

export async function setDailySummary(actor: PlatformIdentity, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new PlatformActionError(400, 'Say whether the daily summary is on or off')
  const before = await getDailySummary()
  await db.transaction(async (tx: any) => {
    const now = new Date()
    await tx.insert(platformSettings).values({ key: SETTING, value: { enabled }, updatedByUserId: actor.userId, updatedAt: now })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: { enabled }, updatedByUserId: actor.userId, updatedAt: now } })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.daily_summary_changed', targetType: 'setting', targetId: SETTING, details: { from: before.enabled, to: enabled } }, tx)
  })
  return { ...before, enabled }
}

export interface SummaryFigures {
  /** The true totals, and the first few names (the list is capped; the totals are not). */
  newCompanyCount: number
  newCompanies: string[]
  waitingCount: number
  waiting: string[]
  newPeople: number
  hired: number
  joined: number
  left: number
  payingCompanies: number
  pastDue: number
  quiet: number
  monthly: Array<{ currency: string; amount: string }>
}

/** Worth sending only if something happened or something needs a decision. */
export const hasNews = (f: SummaryFigures) => f.newCompanyCount > 0 || f.waitingCount > 0 || f.newPeople > 0 || f.hired > 0 || f.joined > 0 || f.left > 0 || f.pastDue > 0

export async function gatherFigures(now: Date): Promise<SummaryFigures> {
  const since = new Date(now.getTime() - 24 * 3_600_000)
  const created = await db.select({ name: workspaces.name }).from(workspaces).where(gte(workspaces.createdAt, since)).orderBy(workspaces.createdAt).limit(10)
  const pending = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.status, 'pending')).orderBy(workspaces.createdAt).limit(10)
  // The names are capped for the email's sake; the totals must not be.
  const [{ n: newCompanyCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaces).where(gte(workspaces.createdAt, since))
  const [{ n: waitingCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaces).where(eq(workspaces.status, 'pending'))
  const [{ n: newPeople }] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(gte(users.createdAt, since))
  const events = await db.select({ kind: platformFeed.kind, n: sql<number>`count(*)::int` }).from(platformFeed).where(gte(platformFeed.createdAt, since)).groupBy(platformFeed.kind)
  const count = (kind: string) => (events as Array<{ kind: string; n: number }>).find((e) => e.kind === kind)?.n ?? 0
  const stats = await platformStats()
  return {
    newCompanyCount, newCompanies: (created as Array<{ name: string }>).map((c) => c.name),
    waitingCount, waiting: (pending as Array<{ name: string }>).map((c) => c.name),
    newPeople, hired: count('employee_added'), joined: count('person_joined') + count('client_joined'), left: count('employee_left'),
    payingCompanies: stats.subscriptions.payingCompanies, pastDue: stats.subscriptions.counts.past_due, quiet: stats.companies.quiet,
    monthly: stats.subscriptions.revenue.map((r) => ({ currency: r.currency, amount: r.monthlyRecurring })),
  }
}

export function renderSummary(f: SummaryFigures, link?: string): { subject: string; text: string } {
  const list = (names: string[], total: number) => [...names.map((n) => `  - ${n}`), ...(total > names.length ? [`  ...and ${total - names.length} more`] : [])].join('\n')
  const lines: string[] = ['Here is what happened in the last 24 hours.', '']
  if (f.newCompanyCount) lines.push(`New companies (${f.newCompanyCount}):`, list(f.newCompanies, f.newCompanyCount), '')
  if (f.waitingCount) lines.push(`Waiting for your approval (${f.waitingCount}):`, list(f.waiting, f.waitingCount), '')
  if (f.newPeople || f.hired || f.joined || f.left) lines.push(`People: ${f.newPeople} new account${f.newPeople === 1 ? '' : 's'}, ${f.hired} hired, ${f.joined} joined a company, ${f.left} left.`, '')
  lines.push('Where things stand:')
  lines.push(`  - ${f.payingCompanies} paying compan${f.payingCompanies === 1 ? 'y' : 'ies'}${f.monthly.length ? ` (${f.monthly.map((m) => `${m.amount} ${m.currency} a month`).join(', ')})` : ''}`)
  if (f.pastDue) lines.push(`  - ${f.pastDue} subscription${f.pastDue === 1 ? ' is' : 's are'} overdue`)
  if (f.quiet) lines.push(`  - ${f.quiet} live compan${f.quiet === 1 ? 'y has' : 'ies have'} gone quiet (nothing done for a month)`)
  lines.push('', link ? `Open the platform console: ${link}` : '', 'You can turn this email off under Settings in the platform console.', '', 'Refay Management')
  const headline = f.newCompanyCount ? `${f.newCompanyCount} new compan${f.newCompanyCount === 1 ? 'y' : 'ies'}` : f.waitingCount ? `${f.waitingCount} waiting for approval` : 'daily summary'
  return { subject: `Platform summary: ${headline}`, text: lines.join('\n') }
}

/** Run by the scheduler every minute. Sends at most once a day, after the chosen hour, and only when there is news. Returns how many emails were queued. */
export async function scanPlatformSummary(now: Date): Promise<number> {
  const setting = await getDailySummary()
  if (!setting.enabled || now.getUTCHours() < setting.hourUtc) return 0
  const day = now.toISOString().slice(0, 10)
  const [last] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, LAST_RUN)).limit(1)
  if ((last?.value as { day?: string } | undefined)?.day === day) return 0

  // Looked at today whether or not there was news, so a quiet day is not re-checked every minute.
  await db.insert(platformSettings).values({ key: LAST_RUN, value: { day }, updatedAt: now }).onConflictDoUpdate({ target: platformSettings.key, set: { value: { day }, updatedAt: now } })

  const figures = await gatherFigures(now)
  if (!hasNews(figures)) return 0
  const admins = await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.platformRole, 'platform_admin'), eq(users.status, 'active')))
  const { enqueue } = await import('../jobs/queue')
  const { subject, text } = renderSummary(figures, process.env.APP_URL?.trim())
  let queued = 0
  for (const admin of admins as Array<{ id: string; email: string }>) {
    if (await enqueue({ kind: 'plain_email', dedupeKey: `platform-daily:${day}:${admin.id}`, payload: { to: admin.email, subject, text } })) queued++
  }
  return queued
}

/** For tests and diagnostics: the summary emails already queued for a day. */
export async function summaryJobsFor(day: string) {
  return db.select().from(jobs).where(like(jobs.dedupeKey, `platform-daily:${day}:%`))
}
