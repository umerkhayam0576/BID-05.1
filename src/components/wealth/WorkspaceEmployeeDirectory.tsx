import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Users } from 'lucide-react';

interface WorkspaceEmployee {
  id: string;
  employeeNumber: string | null;
  name: string;
  department: string | null;
  portalRole: string | null;
  title: string | null;
  email: string | null;
  status: string;
}

interface Department {
  id: string;
  name: string;
  status: string;
}

interface CompensationRecord {
  id: string;
  effectiveMonth: string;
  grossAmount: string;
  currency: string;
  payFrequency: string;
  notes: string | null;
  createdAt: string;
}

interface WorkspaceEmployeeDirectoryProps {
  workspaceId: string;
}

function getResponseError(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
  return typeof payload.error === 'string' ? payload.error : null;
}

function hasEmployeeList(payload: unknown): payload is {
  employees: WorkspaceEmployee[];
  canManage?: boolean;
  canViewCompensation?: boolean;
  canManageCompensation?: boolean;
} {
  return typeof payload === 'object' &&
    payload !== null &&
    'employees' in payload &&
    Array.isArray(payload.employees);
}

function hasCompensationList(payload: unknown): payload is { compensation: CompensationRecord[] } {
  return typeof payload === 'object' &&
    payload !== null &&
    'compensation' in payload &&
    Array.isArray(payload.compensation);
}

export const WorkspaceEmployeeDirectory: React.FC<WorkspaceEmployeeDirectoryProps> = ({ workspaceId }) => {
  const [employees, setEmployees] = useState<WorkspaceEmployee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<WorkspaceEmployee | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmployeeNumber, setEditEmployeeNumber] = useState('');
  const [editDepartment, setEditDepartment] = useState('');
  const [editPortalRole, setEditPortalRole] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [canViewCompensation, setCanViewCompensation] = useState(false);
  const [canManageCompensation, setCanManageCompensation] = useState(false);
  const [compensationEmployee, setCompensationEmployee] = useState<WorkspaceEmployee | null>(null);
  const [compensationRecords, setCompensationRecords] = useState<CompensationRecord[]>([]);
  const [compensationLoading, setCompensationLoading] = useState(false);
  const [compensationSaving, setCompensationSaving] = useState(false);
  const [effectiveMonth, setEffectiveMonth] = useState(new Date().toISOString().slice(0, 7));
  const [grossAmount, setGrossAmount] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [payFrequency, setPayFrequency] = useState('monthly');
  const [compensationNotes, setCompensationNotes] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadEmployees = async () => {
    if (!workspaceId) {
      setEmployees([]);
      setError('Select a company workspace to view its employee directory.');
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const response = await fetch(`/api/workspace/employees?workspaceId=${encodeURIComponent(workspaceId)}`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to load the employee directory.');
      if (!hasEmployeeList(payload)) throw new Error('The employee directory response was invalid.');
      setEmployees(payload.employees);
      setCanManage(payload.canManage === true);
      setCanViewCompensation(payload.canViewCompensation === true);
      setCanManageCompensation(payload.canManageCompensation === true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load the employee directory.');
    } finally {
      setLoading(false);
    }
  };

  const loadDepartments = async () => {
    if (!workspaceId) {
      setDepartments([]);
      return;
    }

    try {
      const response = await fetch(`/api/workspace/departments?workspaceId=${encodeURIComponent(workspaceId)}`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to load departments.');
      if (typeof payload !== 'object' || payload === null || !('departments' in payload) || !Array.isArray(payload.departments)) {
        throw new Error('The department response was invalid.');
      }
      setDepartments(payload.departments);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load departments.');
    }
  };

  useEffect(() => {
    void loadEmployees();
    void loadDepartments();
  }, [workspaceId]);

  const filteredEmployees = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return employees;
    return employees.filter((employee) => [
      employee.name,
      employee.employeeNumber || '',
      employee.department || '',
      employee.title || '',
      employee.email || '',
      employee.portalRole || '',
      employee.status,
    ].some((value) => value.toLowerCase().includes(query)));
  }, [employees, search]);
  const departmentNames = useMemo(
    () => new Map(departments.map((department) => [department.id, department.name])),
    [departments],
  );

  const startEditing = (employee: WorkspaceEmployee) => {
    setEditingEmployee(employee);
    setEditName(employee.name);
    setEditEmployeeNumber(employee.employeeNumber || '');
    setEditDepartment(employee.department || '');
    setEditPortalRole(employee.portalRole || 'services');
    setEditTitle(employee.title || '');
    setError(null);
  };

  const saveEmployee = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingEmployee || !workspaceId) return;

    try {
      setSaving(true);
      setError(null);
      const response = await fetch(`/api/workspace/employees/${encodeURIComponent(editingEmployee.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          workspaceId,
          name: editName,
          employeeNumber: editEmployeeNumber,
          department: editDepartment,
          portalRole: editPortalRole,
          title: editTitle,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to update employee record.');
      await loadEmployees();
      setEditingEmployee(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to update employee record.');
    } finally {
      setSaving(false);
    }
  };

  const openCompensation = async (employee: WorkspaceEmployee) => {
    setCompensationEmployee(employee);
    setCompensationRecords([]);
    setGrossAmount('');
    setCompensationNotes('');
    setError(null);
    if (!canViewCompensation) return;

    try {
      setCompensationLoading(true);
      const response = await fetch(
        `/api/workspace/employees/${encodeURIComponent(employee.id)}/compensation?workspaceId=${encodeURIComponent(workspaceId)}`,
        { credentials: 'include', headers: { Accept: 'application/json' } },
      );
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to load compensation history.');
      if (!hasCompensationList(payload)) throw new Error('The compensation history response was invalid.');
      setCompensationRecords(payload.compensation);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load compensation history.');
    } finally {
      setCompensationLoading(false);
    }
  };

  const saveCompensation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!compensationEmployee || !workspaceId) return;

    try {
      setCompensationSaving(true);
      setError(null);
      const response = await fetch(
        `/api/workspace/employees/${encodeURIComponent(compensationEmployee.id)}/compensation`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            workspaceId,
            effectiveMonth,
            grossAmount,
            currency,
            payFrequency,
            notes: compensationNotes,
          }),
        },
      );
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to record compensation.');
      setGrossAmount('');
      setCompensationNotes('');
      if (canViewCompensation) await openCompensation(compensationEmployee);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to record compensation.');
    } finally {
      setCompensationSaving(false);
    }
  };

  return (
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-5">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#4edea3]" />
            <h2 className="text-lg font-bold text-[#dae2fd]">Employee Directory</h2>
          </div>
          <p className="mt-1 text-xs text-[#86948a]">Workspace employee records. Compensation and bank details are not included.</p>
        </div>
        <button
          type="button"
          onClick={() => void loadEmployees()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-md border border-[#334155] px-3 py-2 text-xs font-mono text-[#cbd5e1] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="grid gap-3 border-b border-[#222a3d] p-5 sm:grid-cols-2">
        <div className="rounded-lg bg-[#131b2e] p-3">
          <p className="text-[10px] uppercase tracking-wider text-[#86948a]">Employee records</p>
          <p className="mt-1 text-xl font-semibold text-[#dae2fd]">{employees.length}</p>
        </div>
        <div className="rounded-lg bg-[#131b2e] p-3">
          <p className="text-[10px] uppercase tracking-wider text-[#86948a]">Active employees</p>
          <p className="mt-1 text-xl font-semibold text-[#dae2fd]">{employees.filter((employee) => employee.status.toLowerCase() === 'active').length}</p>
        </div>
      </div>

      {error && <p role="alert" className="m-5 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}

      {editingEmployee && (
        <form onSubmit={saveEmployee} className="m-5 grid gap-4 rounded-lg border border-[#334155] bg-[#131b2e] p-4 sm:grid-cols-2">
          <div className="sm:col-span-2 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-[#dae2fd]">Edit {editingEmployee.name}</h3>
            <button type="button" onClick={() => setEditingEmployee(null)} className="text-xs text-[#94a3b8] hover:text-white">Cancel</button>
          </div>
          <label className="text-xs text-[#94a3b8]">
            Full name
            <input required maxLength={200} value={editName} onChange={(event) => setEditName(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
          </label>
          <label className="text-xs text-[#94a3b8]">
            Employee ID
            <input maxLength={100} value={editEmployeeNumber} onChange={(event) => setEditEmployeeNumber(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
          </label>
          <label className="text-xs text-[#94a3b8]">
            Department
            <select value={editDepartment} onChange={(event) => setEditDepartment(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
              <option value="">No department</option>
              {departments.filter((department) => department.status === 'active').map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-[#94a3b8]">
            Designation
            <input maxLength={200} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
          </label>
          <label className="text-xs text-[#94a3b8]">
            Employee portal
            <select value={editPortalRole} onChange={(event) => setEditPortalRole(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
              <option value="finance">Finance</option>
              <option value="hr">HR</option>
              <option value="sales">Sales</option>
              <option value="services">Services</option>
              <option value="manager">Manager</option>
            </select>
          </label>
          <div className="sm:col-span-2 flex justify-end">
            <button type="submit" disabled={saving} className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824] disabled:opacity-50">
              {saving ? 'Saving…' : 'Save employee'}
            </button>
          </div>
        </form>
      )}

      {compensationEmployee && (
        <section className="m-5 rounded-lg border border-[#334155] bg-[#131b2e] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#dae2fd]">Compensation history · {compensationEmployee.name}</h3>
              <p className="mt-1 text-xs text-[#94a3b8]">Month-by-month gross compensation. No tax or net-pay estimates are calculated here.</p>
            </div>
            <button type="button" onClick={() => setCompensationEmployee(null)} className="text-xs text-[#94a3b8] hover:text-white">Close</button>
          </div>

          {canManageCompensation && (
            <form onSubmit={saveCompensation} className="mt-4 grid gap-3 border-b border-[#334155] pb-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="text-xs text-[#94a3b8]">
                Effective month
                <input type="month" required value={effectiveMonth} onChange={(event) => setEffectiveMonth(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
              </label>
              <label className="text-xs text-[#94a3b8]">
                Gross amount
                <input type="number" min="0.01" step="0.01" required value={grossAmount} onChange={(event) => setGrossAmount(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
              </label>
              <label className="text-xs text-[#94a3b8]">
                Currency
                <input required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm uppercase text-[#dae2fd]" />
              </label>
              <label className="text-xs text-[#94a3b8]">
                Pay frequency
                <select value={payFrequency} onChange={(event) => setPayFrequency(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                  <option value="hourly">Hourly</option>
                  <option value="weekly">Weekly</option>
                  <option value="biweekly">Biweekly</option>
                  <option value="semimonthly">Semimonthly</option>
                  <option value="monthly">Monthly</option>
                  <option value="annual">Annual</option>
                </select>
              </label>
              <label className="text-xs text-[#94a3b8] sm:col-span-2">
                Notes (optional)
                <input maxLength={2000} value={compensationNotes} onChange={(event) => setCompensationNotes(event.target.value)} className="mt-1 w-full rounded border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
              </label>
              <div className="sm:col-span-2 lg:col-span-3 flex justify-end">
                <button type="submit" disabled={compensationSaving} className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824] disabled:opacity-50">
                  {compensationSaving ? 'Saving…' : 'Record compensation'}
                </button>
              </div>
            </form>
          )}

          {!canViewCompensation ? (
            <p className="mt-4 text-xs text-[#94a3b8]">Your role can record compensation but does not have permission to view compensation history.</p>
          ) : compensationLoading ? (
            <p className="mt-4 text-xs text-[#94a3b8]">Loading compensation history…</p>
          ) : compensationRecords.length === 0 ? (
            <p className="mt-4 text-xs text-[#94a3b8]">No compensation records have been entered for this employee.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left">
                <thead className="text-[10px] uppercase tracking-wider text-[#86948a]">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Effective month</th>
                    <th className="py-2 pr-4 font-medium">Gross amount</th>
                    <th className="py-2 pr-4 font-medium">Frequency</th>
                    <th className="py-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#334155]">
                  {compensationRecords.map((record) => (
                    <tr key={record.id} className="text-xs text-[#cbd5e1]">
                      <td className="py-3 pr-4">{record.effectiveMonth.slice(0, 7)}</td>
                      <td className="py-3 pr-4">{record.currency} {Number(record.grossAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td className="py-3 pr-4 capitalize">{record.payFrequency}</td>
                      <td className="py-3">{record.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <div className="p-5">
        <label className="relative block max-w-lg">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86948a]" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, email, department, or employee ID"
            className="w-full rounded-md border border-[#334155] bg-[#131b2e] py-2 pl-9 pr-3 text-sm text-[#dae2fd] placeholder:text-[#64748b]"
            aria-label="Search employees"
          />
        </label>
      </div>

      {loading ? (
        <p className="px-5 pb-5 text-sm text-[#86948a]">Loading employee records...</p>
      ) : !error && employees.length === 0 ? (
        <div className="px-5 pb-6 text-center">
          <p className="text-sm font-semibold text-[#dae2fd]">No employee records yet</p>
          <p className="mt-1 text-xs text-[#86948a]">Employee profiles will appear here after an invitation is accepted.</p>
        </div>
      ) : !error && filteredEmployees.length === 0 ? (
        <p className="px-5 pb-6 text-sm text-[#86948a]">No employees match this search.</p>
      ) : !error ? (
        <div className="overflow-x-auto border-t border-[#222a3d]">
          <table className="w-full min-w-[760px] text-left">
            <thead className="bg-[#131b2e] text-[10px] uppercase tracking-wider text-[#86948a]">
              <tr>
                <th className="px-5 py-3 font-medium">Employee</th>
                <th className="px-5 py-3 font-medium">Department</th>
                <th className="px-5 py-3 font-medium">Designation</th>
                <th className="px-5 py-3 font-medium">Portal</th>
                <th className="px-5 py-3 font-medium">Status</th>
                {canManage && <th className="px-5 py-3 font-medium">Actions</th>}
                {(canViewCompensation || canManageCompensation) && <th className="px-5 py-3 font-medium">Pay</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d]">
              {filteredEmployees.map((employee) => (
                <tr key={employee.id} className="text-xs text-[#cbd5e1]">
                  <td className="px-5 py-3">
                    <p className="font-medium text-[#dae2fd]">{employee.name}</p>
                    <p className="mt-1 text-[10px] text-[#86948a]">{employee.email || employee.employeeNumber || 'No work email provided'}</p>
                  </td>
                  <td className="px-5 py-3">{employee.department ? departmentNames.get(employee.department) || employee.department : '—'}</td>
                  <td className="px-5 py-3">{employee.title || '—'}</td>
                  <td className="px-5 py-3 capitalize">{employee.portalRole || 'services'}</td>
                  <td className="px-5 py-3"><span className="rounded-full border border-[#334155] px-2 py-1 capitalize">{employee.status.replaceAll('_', ' ')}</span></td>
                  {canManage && (
                    <td className="px-5 py-3">
                      <button type="button" onClick={() => startEditing(employee)} className="text-xs font-semibold text-[#4edea3] hover:underline">Edit</button>
                    </td>
                  )}
                  {(canViewCompensation || canManageCompensation) && (
                    <td className="px-5 py-3">
                      <button type="button" onClick={() => void openCompensation(employee)} className="text-xs font-semibold text-[#adc6ff] hover:underline">Compensation</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
};
