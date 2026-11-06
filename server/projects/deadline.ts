/**
 * Deadline status for a project, using the company's own calendar: time zone, working days and holidays.
 * Pure functions (no database) so every rule can be unit tested.
 *
 * A due date is a calendar date in the company's time zone and means "by the end of that day".
 */

export interface WorkSettings {
  /** 0 = Sunday ... 6 = Saturday */
  workingDays: number[]
  /** YYYY-MM-DD dates that are not working days */
  holidays: string[]
  timezone: string
}

export const DEFAULT_WORK_SETTINGS: WorkSettings = { workingDays: [1, 2, 3, 4, 5], holidays: [], timezone: 'UTC' }

export type DeadlineState = 'none' | 'closed' | 'awaiting_client' | 'on_track' | 'due_soon' | 'due_today' | 'overdue'

export interface DeadlineStatus {
  state: DeadlineState
  dueDate: string | null
  /** Working days after today up to and including the due date (0 when due today or overdue). */
  remainingWorkingDays: number | null
  calendarDaysRemaining: number | null
  /** Whole hours left until the end of the due day, only when that is within two days. */
  hoursRemaining: number | null
  overdueCalendarDays: number | null
  overdueWorkingDays: number | null
  text: string
}

export function isValidTimezone(timezone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); return true } catch { return false }
}

/** Today's date (YYYY-MM-DD) and clock time in the given zone. */
export function localNow(now: Date, timezone: string): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0'
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')), minute: Number(get('minute')) }
}

const dayNumber = (date: string) => Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000)
const dateOf = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10)
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

export const isWorkingDay = (date: string, settings: WorkSettings) => settings.workingDays.includes(weekday(date)) && !settings.holidays.includes(date)

/** Working days in the half-open range (from, to]: strictly after `from`, up to and including `to`. */
export function workingDaysBetween(from: string, to: string, settings: WorkSettings): number {
  let count = 0
  for (let day = dayNumber(from) + 1; day <= dayNumber(to); day++) if (isWorkingDay(dateOf(day), settings)) count++
  return count
}

/** The date that is `days` working days after `from` (the day itself does not count). Never loops more than a few years: a calendar with no working days returns `from` plus the days. */
export function addWorkingDays(from: string, days: number, settings: WorkSettings): string {
  if (settings.workingDays.length === 0) return dateOf(dayNumber(from) + days)
  let day = dayNumber(from)
  let left = Math.max(0, Math.floor(days))
  for (let guard = 0; left > 0 && guard < 5000; guard++) {
    day += 1
    if (isWorkingDay(dateOf(day), settings)) left--
  }
  return dateOf(day)
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function deadlineStatus(input: { dueDate: string | null; projectStatus: string; awaitingClient: boolean; now: Date; settings: WorkSettings }): DeadlineStatus {
  const empty = { remainingWorkingDays: null, calendarDaysRemaining: null, hoursRemaining: null, overdueCalendarDays: null, overdueWorkingDays: null }
  const { dueDate, settings } = input
  if (input.projectStatus === 'completed' || input.projectStatus === 'cancelled') {
    return { state: 'closed', dueDate, ...empty, text: input.projectStatus === 'completed' ? 'Completed' : 'Cancelled' }
  }
  if (!dueDate) return { state: 'none', dueDate: null, ...empty, text: 'No deadline set' }
  // Waiting on the client is not the team's lateness: the countdown is replaced by a clear status.
  if (input.awaitingClient) return { state: 'awaiting_client', dueDate, ...empty, text: 'Awaiting client review' }

  const local = localNow(input.now, settings.timezone)
  const calendar = dayNumber(dueDate) - dayNumber(local.date)
  if (calendar < 0) {
    const overdueDays = -calendar
    const workingOverdue = workingDaysBetween(dueDate, local.date, settings)
    return { state: 'overdue', dueDate, ...empty, overdueCalendarDays: overdueDays, overdueWorkingDays: workingOverdue, text: `Overdue by ${plural(overdueDays, 'day')}` }
  }
  const hoursLeftToday = 24 - local.hour - local.minute / 60
  const hoursRemaining = calendar <= 1 ? Math.floor(calendar * 24 + hoursLeftToday) : null
  if (calendar === 0) {
    return { state: 'due_today', dueDate, ...empty, remainingWorkingDays: 0, calendarDaysRemaining: 0, hoursRemaining, text: `Due today, ${plural(Math.max(0, hoursRemaining ?? 0), 'hour')} remaining` }
  }
  const working = workingDaysBetween(local.date, dueDate, settings)
  const base = { dueDate, ...empty, remainingWorkingDays: working, calendarDaysRemaining: calendar, hoursRemaining }
  const state: DeadlineState = working <= 2 ? 'due_soon' : 'on_track'
  const text = calendar === 1 && hoursRemaining !== null
    ? `${plural(hoursRemaining, 'hour')} remaining (due tomorrow)`
    : `${plural(working, 'working day')} remaining (${plural(calendar, 'calendar day')})`
  return { state, ...base, text }
}
