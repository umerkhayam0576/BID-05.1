export interface Person { id: string; name: string; department: string | null; title: string | null; status: string }
export interface Attendance { employeeId: string; attendanceDate: string; status: string; clockIn: string | null; clockOut: string | null }
export interface Leave { id: string; employeeId: string; employeeName: string; leaveType: string; startDate: string; endDate: string; reason: string | null; status: string }

export type Today = 'working' | 'late' | 'remote' | 'half_day' | 'on_leave' | 'absent' | 'not_in_yet'

/** Where each active person is today: approved leave wins, then what was recorded for today, otherwise they have not clocked in yet. */
export function todayStatus(people: Person[], attendance: Attendance[], leave: Leave[], day: string): Array<Person & { today: Today; clockIn: string | null }> {
  const onLeave = new Set(leave.filter((l) => l.status === 'approved' && l.startDate <= day && l.endDate >= day).map((l) => l.employeeId))
  const marks = new Map(attendance.filter((a) => a.attendanceDate === day).map((a) => [a.employeeId, a]))
  return people.filter((p) => p.status === 'active').map((p) => {
    const mark = marks.get(p.id)
    const today: Today = onLeave.has(p.id) ? 'on_leave' : mark ? (mark.status === 'present' ? 'working' : (mark.status as Today)) : 'not_in_yet'
    return { ...p, today, clockIn: mark?.clockIn ?? null }
  })
}

export type RecordKind = 'requisition' | 'candidate' | 'onboarding_task' | 'probation' | 'performance_review' | 'training' | 'certification' | 'employment_document' | 'equipment' | 'hr_case'

/** The kinds of HR record, in the order people think of them, with the statuses the server accepts for each (the first is where a new one starts). */
export const RECORD_KINDS: Array<{ kind: RecordKind; label: string; statuses: string[]; forEmployee: boolean }> = [
  { kind: 'requisition', label: 'Hiring', statuses: ['open', 'on_hold', 'filled', 'cancelled'], forEmployee: false },
  { kind: 'candidate', label: 'Candidates', statuses: ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected'], forEmployee: false },
  { kind: 'onboarding_task', label: 'Onboarding', statuses: ['pending', 'in_progress', 'completed', 'waived'], forEmployee: true },
  { kind: 'probation', label: 'Probation', statuses: ['scheduled', 'passed', 'extended', 'failed', 'completed'], forEmployee: true },
  { kind: 'performance_review', label: 'Reviews', statuses: ['draft', 'scheduled', 'completed'], forEmployee: true },
  { kind: 'training', label: 'Training', statuses: ['planned', 'in_progress', 'completed', 'cancelled'], forEmployee: true },
  { kind: 'certification', label: 'Certificates', statuses: ['active', 'expired', 'revoked'], forEmployee: true },
  { kind: 'equipment', label: 'Equipment', statuses: ['assigned', 'returned', 'lost'], forEmployee: true },
  { kind: 'employment_document', label: 'Documents', statuses: ['current', 'expired', 'archived'], forEmployee: true },
  { kind: 'hr_case', label: 'Cases', statuses: ['open', 'investigating', 'resolved', 'closed'], forEmployee: true },
]

export const todayLabel: Record<Today, string> = { working: 'In', late: 'Late', remote: 'Remote', half_day: 'Half day', on_leave: 'On leave', absent: 'Absent', not_in_yet: 'Not in yet' }
