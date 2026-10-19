import { describe, expect, it } from 'vitest'
import { deadlineStatus, DEFAULT_WORK_SETTINGS, isValidTimezone, isWorkingDay, localNow, workingDaysBetween } from './deadline'
import type { WorkSettings } from './deadline'

const at = (iso: string) => new Date(iso)
const base = { projectStatus: 'active', awaitingClient: false, settings: DEFAULT_WORK_SETTINGS }

describe('working-day arithmetic', () => {
  it('skips weekends and holidays', () => {
    // 2026-03-02 is a Monday.
    expect(workingDaysBetween('2026-03-02', '2026-03-06', DEFAULT_WORK_SETTINGS)).toBe(4)
    expect(workingDaysBetween('2026-03-06', '2026-03-09', DEFAULT_WORK_SETTINGS)).toBe(1) // Fri -> Mon
    const withHoliday: WorkSettings = { ...DEFAULT_WORK_SETTINGS, holidays: ['2026-03-04'] }
    expect(workingDaysBetween('2026-03-02', '2026-03-06', withHoliday)).toBe(3)
    expect(isWorkingDay('2026-03-04', withHoliday)).toBe(false)
    expect(isWorkingDay('2026-03-07', DEFAULT_WORK_SETTINGS)).toBe(false) // Saturday
  })
  it('honours a company whose week is Sunday to Thursday', () => {
    const gulf: WorkSettings = { workingDays: [0, 1, 2, 3, 4], holidays: [], timezone: 'UTC' }
    expect(isWorkingDay('2026-03-06', gulf)).toBe(false) // Friday
    expect(isWorkingDay('2026-03-08', gulf)).toBe(true) // Sunday
  })
})

describe('deadline status', () => {
  it('has no countdown when there is no deadline', () => {
    const s = deadlineStatus({ ...base, dueDate: null, now: at('2026-03-02T10:00:00Z') })
    expect(s.state).toBe('none')
    expect(s.text).toBe('No deadline set')
    expect(s.remainingWorkingDays).toBeNull()
  })
  it('counts working days remaining', () => {
    const s = deadlineStatus({ ...base, dueDate: '2026-03-13', now: at('2026-03-02T10:00:00Z') })
    expect(s).toMatchObject({ state: 'on_track', remainingWorkingDays: 9, calendarDaysRemaining: 11 })
    expect(s.text).toBe('9 working days remaining (11 calendar days)')
  })
  it('is "due soon" within two working days', () => {
    expect(deadlineStatus({ ...base, dueDate: '2026-03-04', now: at('2026-03-02T10:00:00Z') }).state).toBe('due_soon')
  })
  it('shows hours remaining on the due day and the day before', () => {
    const today = deadlineStatus({ ...base, dueDate: '2026-03-02', now: at('2026-03-02T18:00:00Z') })
    expect(today).toMatchObject({ state: 'due_today', hoursRemaining: 6 })
    expect(today.text).toBe('Due today, 6 hours remaining')
    const tomorrow = deadlineStatus({ ...base, dueDate: '2026-03-03', now: at('2026-03-02T18:00:00Z') })
    expect(tomorrow.hoursRemaining).toBe(30)
    expect(tomorrow.text).toBe('30 hours remaining (due tomorrow)')
  })
  it('reports overdue by calendar and working days', () => {
    const s = deadlineStatus({ ...base, dueDate: '2026-03-06', now: at('2026-03-09T09:00:00Z') })
    expect(s).toMatchObject({ state: 'overdue', overdueCalendarDays: 3, overdueWorkingDays: 1 })
    expect(s.text).toBe('Overdue by 3 days')
    expect(deadlineStatus({ ...base, dueDate: '2026-03-08', now: at('2026-03-09T09:00:00Z') }).text).toBe('Overdue by 1 day')
  })
  it('uses the company time zone for what "today" means', () => {
    const tokyo: WorkSettings = { ...DEFAULT_WORK_SETTINGS, timezone: 'Asia/Tokyo' }
    // 20:00 UTC on the 2nd is 05:00 on the 3rd in Tokyo, so a deadline of the 2nd is already overdue there.
    expect(deadlineStatus({ ...base, settings: tokyo, dueDate: '2026-03-02', now: at('2026-03-02T20:00:00Z') }).state).toBe('overdue')
    expect(deadlineStatus({ ...base, dueDate: '2026-03-02', now: at('2026-03-02T20:00:00Z') }).state).toBe('due_today')
    expect(localNow(at('2026-03-02T20:00:00Z'), 'Asia/Tokyo')).toMatchObject({ date: '2026-03-03', hour: 5 })
  })
  it('does not call a project late while it waits for the client, nor after it closes', () => {
    expect(deadlineStatus({ ...base, dueDate: '2026-03-01', awaitingClient: true, now: at('2026-03-09T09:00:00Z') })).toMatchObject({ state: 'awaiting_client', text: 'Awaiting client review' })
    expect(deadlineStatus({ ...base, dueDate: '2026-03-01', projectStatus: 'completed', now: at('2026-03-09T09:00:00Z') }).state).toBe('closed')
    expect(deadlineStatus({ ...base, dueDate: null, projectStatus: 'cancelled', now: at('2026-03-09T09:00:00Z') }).text).toBe('Cancelled')
  })
  it('validates time zones', () => {
    expect(isValidTimezone('Europe/London')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
  })
})
