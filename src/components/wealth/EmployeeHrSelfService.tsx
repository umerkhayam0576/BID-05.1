import { FormEvent, useCallback, useEffect, useState } from 'react'
import { CalendarDays, Clock3, RefreshCw, Send } from 'lucide-react'

interface EmployeeSummary {
  name: string
  employeeNumber: string | null
  title: string | null
  department: string | null
}

interface AttendanceRecord {
  id: string
  attendanceDate: string
  status: string
  clockIn: string | null
  clockOut: string | null
  notes: string | null
}

interface LeaveRequest {
  id: string
  leaveType: string
  startDate: string
  endDate: string
  reason: string | null
  status: string
  createdAt: string
}

interface LeaveBalance {
  leaveType: string
  tracked: boolean
  allowance: string | null
  carriedOver: string
  used: string
  pending: string
  available: string | null
}
interface LeaveTypeOption { key: string; label: string; active: boolean }

interface Payslip {
  id: string
  period: string
  currency: string
  grossAmount: string
  deductionAmount: string
  netAmount: string
  payFrequency: string
  paidAt: string | null
  employeeName: string
  employeeNumber: string | null
  note: string
}

interface SelfServiceData {
  employee: EmployeeSummary
  attendance: AttendanceRecord[]
  leaveRequests: LeaveRequest[]
  canRequestLeave: boolean
  canClock?: boolean
}

interface EmployeeHrSelfServiceProps {
  workspaceId: string
  readOnlyPreview: boolean
}

function currentMonthKey() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

function formatDate(value: string) {
  return new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString()
}

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'
}

export function EmployeeHrSelfService({ workspaceId, readOnlyPreview }: EmployeeHrSelfServiceProps) {
  const [month, setMonth] = useState(currentMonthKey)
  const [data, setData] = useState<SelfServiceData | null>(null)
  const [loading, setLoading] = useState(!readOnlyPreview)
  const [submitting, setSubmitting] = useState(false)
  const [clocking, setClocking] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [leaveType, setLeaveType] = useState('annual')
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypeOption[]>([])
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('')
  const [balances, setBalances] = useState<LeaveBalance[]>([])
  const [payslips, setPayslips] = useState<Payslip[]>([])
  const [openSlip, setOpenSlip] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    if (readOnlyPreview) return
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ workspaceId, month })
      const response = await fetch(`/api/workspace/hr/me?${query}`, { credentials: 'include' })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || `Failed to load HR records (${response.status})`)
      setData(result as SelfServiceData)
      const typesResponse = await fetch(`/api/workspace/hr/leave/types?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' })
      const typesResult = await typesResponse.json().catch(() => null)
      if (typesResponse.ok && Array.isArray(typesResult?.types)) setLeaveTypes(typesResult.types as LeaveTypeOption[])
      else if ((result as SelfServiceData).canRequestLeave) throw new Error(typesResult?.error || 'Could not load company leave types.')
      else setLeaveTypes([])
      // Balances are optional: a person who may not view leave, or has no policy, simply sees none.
      const balanceResponse = await fetch(`/api/workspace/hr/leave/balances/me?workspaceId=${encodeURIComponent(workspaceId)}&year=${month.slice(0, 4)}`, { credentials: 'include' })
      const balanceResult = await balanceResponse.json().catch(() => null)
      const slipResponse = await fetch(`/api/workspace/hr/me/payslips?workspaceId=${encodeURIComponent(workspaceId)}&year=${month.slice(0, 4)}`, { credentials: 'include' })
      const slipResult = await slipResponse.json().catch(() => null)
      setPayslips(slipResponse.ok && Array.isArray(slipResult?.payslips) ? (slipResult.payslips as Payslip[]) : [])
      setBalances(balanceResponse.ok && Array.isArray(balanceResult?.balances) ? (balanceResult.balances as LeaveBalance[]).filter((b) => b.tracked) : [])
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load your HR records')
    } finally {
      setLoading(false)
    }
  }, [month, readOnlyPreview, workspaceId])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useEffect(() => {
    const active = leaveTypes.filter((type) => type.active)
    if (active.length > 0 && !active.some((type) => type.key === leaveType)) setLeaveType(active[0].key)
  }, [leaveTypes, leaveType])

  const leaveLabel = (key: string) => leaveTypes.find((type) => type.key === key)?.label ?? key.replaceAll('_', ' ')

  async function clock(action: 'in' | 'out') {
    setError('')
    setSuccess('')
    setClocking(true)
    try {
      const response = await fetch('/api/workspace/hr/me/clock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, action }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || `Failed to clock ${action} (${response.status})`)
      setSuccess(action === 'in' ? 'Clocked in. Have a good day.' : 'Clocked out. See you next time.')
      await loadData()
    } catch (clockError) {
      setError(clockError instanceof Error ? clockError.message : `Failed to clock ${action}`)
    } finally {
      setClocking(false)
    }
  }

  const todayKey = new Date().toISOString().slice(0, 10)
  const todayRecord = data?.attendance.find((record) => record.attendanceDate.slice(0, 10) === todayKey)

  async function submitLeaveRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setSuccess('')
    setSubmitting(true)
    try {
      const response = await fetch('/api/workspace/hr/me/leave-requests', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, leaveType, startDate, endDate, reason }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || `Failed to submit leave request (${response.status})`)
      setSuccess('Leave request submitted for review.')
      setStartDate('')
      setEndDate('')
      setReason('')
      await loadData()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Failed to submit leave request')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-indigo-600">Employee self-service</p>
            <h1 className="mt-1 text-2xl font-semibold text-slate-900">
              {data?.employee.name ?? 'My HR'}
            </h1>
            {data?.employee && (
              <p className="mt-1 text-sm text-slate-500">
                {[data.employee.title, data.employee.department, data.employee.employeeNumber]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          {!readOnlyPreview && (
            <div className="flex items-center gap-2">
              <label htmlFor="self-service-month" className="text-sm text-slate-600">Month</label>
              <input
                id="self-service-month"
                type="month"
                value={month}
                onChange={(event) => setMonth(event.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => void loadData()}
                disabled={loading}
                className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                aria-label="Refresh HR records"
              >
                <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
              </button>
            </div>
          )}
        </header>

        {readOnlyPreview && (
          <p className="rounded-lg border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-800">
            This is a role preview. Personal attendance and leave records are not loaded, and requests cannot be submitted.
          </p>
        )}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>}
        {success && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">{success}</p>}
        {loading && <p className="text-sm text-slate-500">Loading your HR records…</p>}

        {!readOnlyPreview && !loading && data && (
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="mb-4 flex items-center gap-2">
                <Clock3 size={18} className="text-indigo-600" />
                <h2 className="font-semibold text-slate-900">My attendance</h2>
              </div>
              {data.canClock && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-indigo-50 p-3">
                  <p className="text-sm text-indigo-900">
                    Today: {todayRecord?.clockIn ? `in ${formatTime(todayRecord.clockIn)}` : 'not clocked in'}
                    {todayRecord?.clockOut ? ` · out ${formatTime(todayRecord.clockOut)}` : ''}
                  </p>
                  {!todayRecord?.clockIn ? (
                    <button type="button" disabled={clocking} onClick={() => void clock('in')} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Clock in</button>
                  ) : !todayRecord.clockOut ? (
                    <button type="button" disabled={clocking} onClick={() => void clock('out')} className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Clock out</button>
                  ) : null}
                </div>
              )}
              {data.attendance.length === 0 ? (
                <p className="text-sm text-slate-500">No attendance records for this month.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs uppercase text-slate-500">
                      <tr><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">In</th><th className="py-2">Out</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.attendance.map((record) => (
                        <tr key={record.id}>
                          <td className="py-3 pr-3">{formatDate(record.attendanceDate)}</td>
                          <td className="py-3 pr-3 capitalize">{record.status.replaceAll('_', ' ')}</td>
                          <td className="py-3 pr-3">{formatTime(record.clockIn)}</td>
                          <td className="py-3">{formatTime(record.clockOut)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {balances.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-5" aria-label="My leave balances">
                <div className="mb-4 flex items-center gap-2">
                  <CalendarDays size={18} className="text-indigo-600" />
                  <h2 className="font-semibold text-slate-900">My leave balances · {month.slice(0, 4)}</h2>
                </div>
                <ul className="space-y-3">
                  {balances.map((balance) => (
                    <li key={balance.leaveType} className="rounded-lg border border-slate-100 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-800">{leaveLabel(balance.leaveType)} leave</span>
                        <span className="text-sm font-semibold text-slate-900">{balance.available} days available</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Allowance {balance.allowance}{Number(balance.carriedOver) > 0 ? ` + ${balance.carriedOver} carried over` : ''} · used {balance.used} · waiting for approval {balance.pending}
                      </p>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-slate-500">Working days, Monday to Friday. Requests that would exceed your balance are refused.</p>
              </section>
            )}

            {payslips.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-5" aria-label="My payslips">
                <div className="mb-4 flex items-center gap-2">
                  <CalendarDays size={18} className="text-indigo-600" />
                  <h2 className="font-semibold text-slate-900">My payslips · {month.slice(0, 4)}</h2>
                </div>
                <ul className="space-y-3">
                  {payslips.map((slip) => (
                    <li key={slip.id} className="rounded-lg border border-slate-100 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-800">{slip.period} · net {slip.currency} {Number(slip.netAmount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                        <button type="button" className="rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700" onClick={() => setOpenSlip(openSlip === slip.id ? null : slip.id)}>{openSlip === slip.id ? 'Hide statement' : 'View statement'}</button>
                      </div>
                      {openSlip === slip.id && (
                        <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700" aria-label="Payslip statement">
                          <p><strong>{slip.employeeName}</strong>{slip.employeeNumber ? ` · ${slip.employeeNumber}` : ''}</p>
                          <p className="mt-1">Pay period: {slip.period} ({slip.payFrequency})</p>
                          <p>Paid: {slip.paidAt ? new Date(slip.paidAt).toLocaleDateString() : '—'}</p>
                          <p className="mt-2">Gross pay: {slip.currency} {Number(slip.grossAmount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                          {Number(slip.deductionAmount) > 0 && <p>Salary advance repayment: &minus;{slip.currency} {Number(slip.deductionAmount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>}
                          <p className="mt-1 text-base font-semibold text-slate-900">Net pay: {slip.currency} {Number(slip.netAmount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                          <p className="mt-2 text-xs text-slate-500">{slip.note}</p>
                          <button type="button" className="mt-3 rounded border border-slate-300 px-2.5 py-1 text-xs" onClick={() => window.print()}>Print</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="mb-4 flex items-center gap-2">
                <CalendarDays size={18} className="text-indigo-600" />
                <h2 className="font-semibold text-slate-900">My leave requests</h2>
              </div>
              {data.leaveRequests.length === 0 ? (
                <p className="text-sm text-slate-500">No leave requests overlap this month.</p>
              ) : (
                <ul className="space-y-3">
                  {data.leaveRequests.map((request) => (
                    <li key={request.id} className="rounded-lg border border-slate-100 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-800">{leaveLabel(request.leaveType)} leave</span>
                        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs capitalize text-slate-600">{request.status}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-500">{formatDate(request.startDate)} – {formatDate(request.endDate)}</p>
                      {request.reason && <p className="mt-2 text-sm text-slate-600">{request.reason}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {data.canRequestLeave && (
              <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
                <div className="mb-4 flex items-center gap-2">
                  <Send size={18} className="text-indigo-600" />
                  <h2 className="font-semibold text-slate-900">Request leave</h2>
                </div>
                <form onSubmit={submitLeaveRequest} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                  <label className="text-sm text-slate-600">
                    Type
                    <select value={leaveType} onChange={(event) => setLeaveType(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                      {leaveTypes.filter((type) => type.active).map((type) => <option key={type.key} value={type.key}>{type.label}</option>)}
                    </select>
                  </label>
                  <label className="text-sm text-slate-600">
                    Start date
                    <input required type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                  </label>
                  <label className="text-sm text-slate-600">
                    End date
                    <input required type="date" min={startDate || undefined} value={endDate} onChange={(event) => setEndDate(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                  </label>
                  <label className="text-sm text-slate-600 sm:col-span-2">
                    Reason (optional)
                    <input maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                  </label>
                  <div className="sm:col-span-2 lg:col-span-5">
                    <button disabled={submitting} type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
                      {submitting ? 'Submitting…' : 'Submit request'}
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
