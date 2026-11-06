import type { Attendance, Leave, Person } from '../core/people'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { useLoad } from './useLoad'

export interface PeopleData { people: Person[]; attendance: Attendance[]; leave: Leave[]; canViewAttendance: boolean; canManageLeave: boolean }

/** The company's staff with this month's attendance and leave. Attendance and leave need their own permissions: without them the staff list still loads. */
export function usePeople(enabled = true) {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const month = new Date().toISOString().slice(0, 7)
  return useLoad(async (): Promise<PeopleData | null> => {
    if (!id || !enabled) return null
    const staff = await api.get<{ employees: Person[] }>('/api/workspace/employees', { workspaceId: id })
    const optional = async <T,>(path: string): Promise<T | null> => { try { return await api.get<T>(path, { workspaceId: id, month }) } catch { return null } }
    const att = await optional<{ attendance: Attendance[] }>('/api/workspace/hr/attendance')
    const lv = await optional<{ leaveRequests: Leave[]; canManage: boolean }>('/api/workspace/hr/leave-requests')
    return { people: staff.employees, attendance: att?.attendance ?? [], leave: lv?.leaveRequests ?? [], canViewAttendance: !!att, canManageLeave: !!lv?.canManage }
  }, [id, enabled], ['people', 'approvals'])
}
