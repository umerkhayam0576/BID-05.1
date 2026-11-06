import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Clock3, RefreshCw } from 'lucide-react';
import { LeavePoliciesPanel } from './LeavePoliciesPanel';

interface EmployeeOption {
  id: string;
  name: string;
  employeeNumber: string | null;
  status: string;
}

interface AttendanceEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNumber: string | null;
  attendanceDate: string;
  status: string;
  clockIn: string | null;
  clockOut: string | null;
  notes: string | null;
}

interface LeaveEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNumber: string | null;
  leaveType: string;
  startDate: string;
  endDate: string;
  reason: string | null;
  status: string;
  reviewNote: string | null;
}
interface LeaveTypeOption { key: string; label: string; active: boolean }

function getResponseError(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
  return typeof payload.error === 'string' ? payload.error : null;
}

function isRecord(payload: unknown): payload is Record<string, unknown> {
  return typeof payload === 'object' && payload !== null;
}

function hasArray(payload: unknown, key: string): payload is Record<string, unknown> {
  return isRecord(payload) && key in payload && Array.isArray(payload[key]);
}

function localDateString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export const WorkspaceHrTimeManagement: React.FC<{ workspaceId: string }> = ({ workspaceId }) => {
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [attendance, setAttendance] = useState<AttendanceEntry[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveEntry[]>([]);
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypeOption[]>([]);
  const [month, setMonth] = useState(() => localDateString(new Date()).slice(0, 7));
  const [employeeId, setEmployeeId] = useState('');
  const [attendanceDate, setAttendanceDate] = useState(() => localDateString(new Date()));
  const [attendanceStatus, setAttendanceStatus] = useState('present');
  const [clockIn, setClockIn] = useState('');
  const [clockOut, setClockOut] = useState('');
  const [attendanceNotes, setAttendanceNotes] = useState('');
  const [leaveType, setLeaveType] = useState('annual');
  const [leaveStartDate, setLeaveStartDate] = useState('');
  const [leaveEndDate, setLeaveEndDate] = useState('');
  const [leaveReason, setLeaveReason] = useState('');
  const [canViewAttendance, setCanViewAttendance] = useState(false);
  const [canManageAttendance, setCanManageAttendance] = useState(false);
  const [canViewLeave, setCanViewLeave] = useState(false);
  const [canManageLeave, setCanManageLeave] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeEmployees = useMemo(() => employees.filter((employee) => employee.status === 'active'), [employees]);

  const loadData = async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const employeesResponse = await fetch(
        `/api/workspace/employees?workspaceId=${encodeURIComponent(workspaceId)}`,
        { credentials: 'include', headers: { Accept: 'application/json' } },
      );
      const employeesPayload: unknown = await employeesResponse.json();
      if (!employeesResponse.ok) throw new Error(getResponseError(employeesPayload) || 'Unable to load employee records.');
      if (!hasArray(employeesPayload, 'employees')) throw new Error('The employee list response was invalid.');
      setEmployees(employeesPayload.employees as EmployeeOption[]);

      const requests: Promise<void>[] = [(async () => {
        const response = await fetch(
          `/api/workspace/hr/attendance?workspaceId=${encodeURIComponent(workspaceId)}&month=${encodeURIComponent(month)}`,
          { credentials: 'include', headers: { Accept: 'application/json' } },
        );
        const payload: unknown = await response.json();
        if (!response.ok) {
          if (response.status === 403) {
            setCanViewAttendance(false);
            setCanManageAttendance(false);
            setAttendance([]);
            return;
          }
          throw new Error(getResponseError(payload) || 'Unable to load attendance.');
        }
        if (!hasArray(payload, 'attendance')) throw new Error('The attendance response was invalid.');
        setAttendance(payload.attendance as AttendanceEntry[]);
        setCanViewAttendance(true);
        setCanManageAttendance('canManage' in payload && payload.canManage === true);
      })()];

      requests.push((async () => {
        const response = await fetch(
          `/api/workspace/hr/leave-requests?workspaceId=${encodeURIComponent(workspaceId)}&month=${encodeURIComponent(month)}`,
          { credentials: 'include', headers: { Accept: 'application/json' } },
        );
        const payload: unknown = await response.json();
        if (!response.ok) {
          if (response.status === 403) {
            setCanViewLeave(false);
            setCanManageLeave(false);
            setLeaveRequests([]);
            return;
          }
          throw new Error(getResponseError(payload) || 'Unable to load leave requests.');
        }
        if (!hasArray(payload, 'leaveRequests')) throw new Error('The leave request response was invalid.');
        setLeaveRequests(payload.leaveRequests as LeaveEntry[]);
        setCanViewLeave(true);
        setCanManageLeave('canManage' in payload && payload.canManage === true);
      })());
      requests.push((async () => {
        const response = await fetch(`/api/workspace/hr/leave/types?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } });
        const payload: unknown = await response.json();
        if (!response.ok) {
          if (response.status === 403) { setLeaveTypes([]); return; }
          throw new Error(getResponseError(payload) || 'Unable to load leave types.');
        }
        if (!hasArray(payload, 'types')) throw new Error('The leave type response was invalid.');
        setLeaveTypes((payload.types as LeaveTypeOption[]).filter((type) => type.active));
      })());
      await Promise.all(requests);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load HR records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [workspaceId, month]);

  useEffect(() => {
    if (!employeeId && activeEmployees.length > 0) setEmployeeId(activeEmployees[0].id);
  }, [activeEmployees, employeeId]);

  useEffect(() => {
    if (leaveTypes.length > 0 && !leaveTypes.some((type) => type.key === leaveType)) setLeaveType(leaveTypes[0].key);
  }, [leaveTypes, leaveType]);

  const submitAttendance = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!employeeId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/workspace/hr/attendance', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          workspaceId,
          employeeId,
          attendanceDate,
          status: attendanceStatus,
          clockIn: clockIn ? new Date(`${attendanceDate}T${clockIn}`).toISOString() : null,
          clockOut: clockOut ? new Date(`${attendanceDate}T${clockOut}`).toISOString() : null,
          notes: attendanceNotes,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to record attendance.');
      setNotice('Attendance recorded.');
      setAttendanceNotes('');
      setClockIn('');
      setClockOut('');
      await loadData();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to record attendance.');
    } finally {
      setSaving(false);
    }
  };

  const submitLeaveRequest = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!employeeId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/workspace/hr/leave-requests', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          workspaceId,
          employeeId,
          leaveType,
          startDate: leaveStartDate,
          endDate: leaveEndDate,
          reason: leaveReason,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to create leave request.');
      setNotice('Leave request created.');
      setLeaveReason('');
      setLeaveStartDate('');
      setLeaveEndDate('');
      await loadData();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to create leave request.');
    } finally {
      setSaving(false);
    }
  };

  const updateLeaveStatus = async (request: LeaveEntry, status: 'approved' | 'declined') => {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/workspace/hr/leave-requests/${encodeURIComponent(request.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ workspaceId, status }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to update leave request.');
      setNotice(`Leave request ${status}.`);
      await loadData();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Unable to update leave request.');
    }
  };

  if (!workspaceId) return null;

  return (
    <>
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-5">
        <div>
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-[#4edea3]" />
            <h2 className="text-lg font-bold text-[#dae2fd]">Leave & Attendance</h2>
          </div>
          <p className="mt-1 text-xs text-[#86948a]">Workspace records for the selected month.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="hr-record-month">Month</label>
          <input id="hr-record-month" type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="rounded-md border border-[#334155] bg-[#131b2e] px-3 py-2 text-xs text-[#dae2fd]" />
          <button type="button" onClick={() => void loadData()} disabled={loading} aria-label="Refresh HR records" className="rounded-md border border-[#334155] p-2 text-[#cbd5e1] disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {error && <p role="alert" className="m-5 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="m-5 rounded-md border border-[#4edea3]/30 bg-[#4edea3]/10 p-3 text-sm text-[#4edea3]">{notice}</p>}
      {!loading && !canViewAttendance && !canViewLeave && !canManageAttendance && !canManageLeave && (
        <p className="m-5 rounded-md border border-[#334155] bg-[#131b2e] p-3 text-sm text-[#94a3b8]">Your role does not have permission to view or manage leave and attendance records.</p>
      )}

      <div className="grid gap-5 p-5 xl:grid-cols-2">
        {canManageAttendance && (
          <form onSubmit={submitAttendance} className="space-y-3 rounded-lg border border-[#222a3d] bg-[#131b2e] p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#dae2fd]"><Clock3 className="h-4 w-4 text-[#4edea3]" />Record attendance</h3>
            <label className="block text-xs text-[#94a3b8]">Employee
              <select required value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                {activeEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
              </select>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-[#94a3b8]">Date<input required type="date" value={attendanceDate} onChange={(event) => setAttendanceDate(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
              <label className="text-xs text-[#94a3b8]">Status
                <select value={attendanceStatus} onChange={(event) => setAttendanceStatus(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                  <option value="present">Present</option><option value="absent">Absent</option><option value="late">Late</option><option value="half_day">Half day</option><option value="remote">Remote</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-[#94a3b8]">Clock in (optional)<input type="time" value={clockIn} onChange={(event) => setClockIn(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
              <label className="text-xs text-[#94a3b8]">Clock out (optional)<input type="time" min={clockIn || undefined} value={clockOut} onChange={(event) => setClockOut(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
            </div>
            <label className="block text-xs text-[#94a3b8]">Notes (optional)<input maxLength={2000} value={attendanceNotes} onChange={(event) => setAttendanceNotes(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
            <button disabled={saving || activeEmployees.length === 0} className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824] disabled:opacity-50">{saving ? 'Saving…' : 'Save attendance'}</button>
          </form>
        )}

        {canManageLeave && (
          <form onSubmit={submitLeaveRequest} className="space-y-3 rounded-lg border border-[#222a3d] bg-[#131b2e] p-4">
            <h3 className="text-sm font-semibold text-[#dae2fd]">Create leave request</h3>
            <label className="block text-xs text-[#94a3b8]">Employee
              <select required value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                {activeEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
              </select>
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-xs text-[#94a3b8]">Type<select value={leaveType} onChange={(event) => setLeaveType(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">{leaveTypes.map((type) => <option key={type.key} value={type.key}>{type.label}</option>)}</select></label>
              <label className="text-xs text-[#94a3b8]">From<input required type="date" value={leaveStartDate} onChange={(event) => setLeaveStartDate(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
              <label className="text-xs text-[#94a3b8]">To<input required type="date" min={leaveStartDate || undefined} value={leaveEndDate} onChange={(event) => setLeaveEndDate(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
            </div>
            <label className="block text-xs text-[#94a3b8]">Reason (optional)<input maxLength={2000} value={leaveReason} onChange={(event) => setLeaveReason(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" /></label>
            <button disabled={saving || activeEmployees.length === 0} className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824] disabled:opacity-50">{saving ? 'Saving…' : 'Create request'}</button>
          </form>
        )}
      </div>

      <div className="grid gap-5 p-5 pt-0 xl:grid-cols-2">
        {canViewAttendance && (
          <section className="overflow-hidden rounded-lg border border-[#222a3d]">
            <h3 className="border-b border-[#222a3d] p-4 text-sm font-semibold text-[#dae2fd]">Attendance · {month}</h3>
            {loading ? <p className="p-4 text-xs text-[#94a3b8]">Loading attendance…</p> : attendance.length === 0 ? <p className="p-4 text-xs text-[#94a3b8]">No attendance records for this month.</p> : (
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-left text-xs"><thead className="sticky top-0 bg-[#131b2e] text-[#94a3b8]"><tr><th className="p-3">Date</th><th className="p-3">Employee</th><th className="p-3">Status</th><th className="p-3">In / out</th><th className="p-3">Notes</th></tr></thead>
                  <tbody className="divide-y divide-[#222a3d]">{attendance.map((record) => <tr key={record.id} className="text-[#cbd5e1]"><td className="p-3">{record.attendanceDate}</td><td className="p-3">{record.employeeName}</td><td className="p-3 capitalize">{record.status.replaceAll('_', ' ')}</td><td className="p-3 whitespace-nowrap">{record.clockIn ? new Date(record.clockIn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'} / {record.clockOut ? new Date(record.clockOut).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</td><td className="p-3">{record.notes || '—'}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {canViewLeave && (
          <section className="overflow-hidden rounded-lg border border-[#222a3d]">
            <h3 className="border-b border-[#222a3d] p-4 text-sm font-semibold text-[#dae2fd]">Leave · {month}</h3>
            {loading ? <p className="p-4 text-xs text-[#94a3b8]">Loading leave requests…</p> : leaveRequests.length === 0 ? <p className="p-4 text-xs text-[#94a3b8]">No leave records overlap this month.</p> : (
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-left text-xs"><thead className="sticky top-0 bg-[#131b2e] text-[#94a3b8]"><tr><th className="p-3">Employee</th><th className="p-3">Dates</th><th className="p-3">Type / status</th>{canManageLeave && <th className="p-3">Review</th>}</tr></thead>
                  <tbody className="divide-y divide-[#222a3d]">{leaveRequests.map((request) => <tr key={request.id} className="text-[#cbd5e1]"><td className="p-3">{request.employeeName}<div className="mt-1 text-[10px] text-[#94a3b8]">{request.reason || ''}</div></td><td className="p-3 whitespace-nowrap">{request.startDate} – {request.endDate}</td><td className="p-3 capitalize">{request.leaveType}<div className="mt-1">{request.status}</div></td>{canManageLeave && <td className="p-3">{request.status === 'pending' ? <div className="flex gap-2"><button type="button" onClick={() => void updateLeaveStatus(request, 'approved')} className="text-[#4edea3] hover:underline">Approve</button><button type="button" onClick={() => void updateLeaveStatus(request, 'declined')} className="text-[#ff9aa5] hover:underline">Decline</button></div> : request.reviewNote || '—'}</td>}</tr>)}</tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </section>
    {canViewLeave && <LeavePoliciesPanel workspaceId={workspaceId} />}
    </>
  );
};
