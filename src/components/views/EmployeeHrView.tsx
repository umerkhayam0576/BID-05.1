import React, { useState } from 'react';
import {
  Users,
  Building2,
  Calendar,
  DollarSign,
  Plus,
  Search,
  CheckCircle2,
  Mail,
  Phone,
  ShieldCheck,
  Award,
  Clock,
  X,
  UserCheck,
  Briefcase,
  ChevronRight
} from 'lucide-react';
import { EmployeeItem } from '../../types';
import type { NewPersonInput } from '../people/peopleApi';

interface EmployeeHrViewProps {
  employees: EmployeeItem[];
  /** Saves the person on the company's staff records; rejects with the server's message. */
  onAddEmployee: (person: NewPersonInput) => Promise<void>;
  onNavigateToPayroll: () => void;
  /** The company's own departments, for the picker. */
  departments?: { id: string; name: string }[];
  canManage?: boolean;
  canManagePay?: boolean;
  canViewPay?: boolean;
  /** False when no company workspace is open: nothing is loaded and the user is told so. */
  hasWorkspace?: boolean;
  loading?: boolean;
  error?: string;
}

/** Money in the person's own currency: $ for USD, otherwise the code. A dash when there is no figure. */
const pay = (amount: number, currency: string | null | undefined, known: boolean) =>
  !known ? '—' : `${!currency || currency === 'USD' ? '$' : `${currency} `}${Math.round(amount).toLocaleString()}`;

export const EmployeeHrView: React.FC<EmployeeHrViewProps> = ({
  employees,
  onAddEmployee,
  onNavigateToPayroll,
  departments = [],
  canManage = true,
  canManagePay = true,
  canViewPay = true,
  hasWorkspace = true,
  loading = false,
  error = '',
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState<string>('all');
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeItem | null>(null);
  const [isOnboardModalOpen, setIsOnboardModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  // Form State for Onboarding
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [annualSalary, setAnnualSalary] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [email, setEmail] = useState('');

  // Calculations. Pay is shown per currency, never added across currencies: the figures use the most common one.
  const totalEmployees = employees.length;
  const payCurrencies = employees.filter((e) => e.live?.payKnown).map((e) => e.live?.currency ?? 'USD');
  const mainCurrency = [...new Set(payCurrencies)].sort((a, b) => payCurrencies.filter((c) => c === b).length - payCurrencies.filter((c) => c === a).length)[0] ?? 'USD';
  const paid = employees.filter((e) => e.live?.payKnown && (e.live?.currency ?? 'USD') === mainCurrency);
  const totalPayrollBurden = paid.reduce((sum, e) => sum + e.annualSalary, 0);
  const avgSalary = paid.length > 0 ? totalPayrollBurden / paid.length : 0;
  const activeCount = employees.filter((e) => e.status === 'Active').length;
  const withLogin = employees.filter((e) => e.live?.hasLogin).length;
  const symbol = mainCurrency === 'USD' ? '$' : `${mainCurrency} `;

  const departmentNames = [...new Set([...departments.map((d) => d.name), ...employees.map((e) => e.department).filter((d) => d && d !== '—')])].sort();

  const filteredEmployees = employees.filter((e) => {
    const matchesSearch =
      e.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      e.role.toLowerCase().includes(searchTerm.toLowerCase()) ||
      e.id.toLowerCase().includes(searchTerm.toLowerCase()) ||
      e.email.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesDept = departmentFilter === 'all' || e.department === departmentFilter;
    return matchesSearch && matchesDept;
  });

  const handleOnboardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !name.trim()) return;
    const salaryNum = parseFloat(annualSalary);
    if (annualSalary && (isNaN(salaryNum) || salaryNum <= 0)) { setProblem('The salary must be more than zero, or left empty.'); return; }
    setSaving(true);
    setProblem('');
    try {
      await onAddEmployee({
        name: name.trim(), title: role.trim() || undefined, department: departmentId || undefined, email: email.trim() || undefined,
        // Payroll runs take monthly pay, so the yearly figure is kept as its monthly amount.
        ...(annualSalary ? { grossAmount: Math.round((salaryNum / 12) * 100) / 100, currency: currency.trim().toUpperCase(), payFrequency: 'monthly' } : {}),
      });
      setIsOnboardModalOpen(false);
      // Reset
      setName('');
      setRole('');
      setAnnualSalary('');
      setEmail('');
    } catch (saveError) {
      setProblem(saveError instanceof Error ? saveError.message : 'The employee could not be saved');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>HUMAN RESOURCES</span>
            <span>/</span>
            <span>EMPLOYEE MANAGEMENT & DIRECTORY</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Workforce & Employee Management
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Full-time staff records, compensation structures, department headcounts, and HR compliance
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={onNavigateToPayroll}
            className="h-9 px-3.5 bg-[#131b2e] hover:bg-[#171f33] border border-[#4edea3]/40 text-[#4edea3] rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
          >
            <DollarSign className="w-3.5 h-3.5" />
            <span>Open Salary & Payroll Runs</span>
          </button>
          {canManage && hasWorkspace && (
            <button
              onClick={() => { setProblem(''); setIsOnboardModalOpen(true); }}
              className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Onboard New Employee</span>
            </button>
          )}
        </div>
      </div>

      {!hasWorkspace && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its staff.</div>}
      {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error}</div>}
      {hasWorkspace && loading && <div className="text-xs text-[#86948a]">Loading staff…</div>}

      {/* 4 Workforce KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Total Staff Headcount
          </div>
          <div className="text-2xl font-bold font-mono text-white">
            {totalEmployees} Employees
          </div>
          <div className="text-[11px] text-[#4edea3] mt-2 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{activeCount} Active • {totalEmployees - activeCount} not active</span>
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Annualized Payroll Burden
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">
            {!canViewPay || paid.length === 0 ? '—' : `${symbol}${(totalPayrollBurden / 1000000).toFixed(2)}M / yr`}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {!canViewPay ? 'Pay is hidden from your role' : paid.length === 0 ? 'No pay recorded yet' : `${symbol}${(totalPayrollBurden / 12).toLocaleString(undefined, { maximumFractionDigits: 0 })} / month gross`}
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Average Base Compensation
          </div>
          <div className="text-2xl font-bold font-mono text-white">
            {!canViewPay || paid.length === 0 ? '—' : `${symbol}${Math.round(avgSalary).toLocaleString()}`}
          </div>
          <div className="text-[11px] text-[#adc6ff] mt-2">
            {paid.length} of {totalEmployees} with pay recorded{payCurrencies.some((c) => c !== mainCurrency) ? ` (${mainCurrency} only)` : ''}
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Team Access
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">
            {totalEmployees === 0 ? '—' : `${withLogin} / ${totalEmployees}`}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            People who have signed in to the company workspace
          </div>
        </div>
      </div>

      {/* Main Staff Directory Table & Filter Bar */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        {/* Filter Controls */}
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search by name, role, ID, email..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto font-mono text-xs">
            <span className="text-[#86948a] text-[11px] hidden sm:inline">Department:</span>
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="px-2.5 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-[#dae2fd] focus:outline-none focus:border-[#4edea3]"
            >
              <option value="all">All Departments</option>
              {departmentNames.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
        </div>

        {/* Employee Grid / Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] font-mono border-b border-[#222a3d]">
              <tr>
                <th className="py-2.5 px-4">Employee Name / ID</th>
                <th className="py-2.5 px-4">Role & Department</th>
                <th className="py-2.5 px-4">Contact Details</th>
                <th className="py-2.5 px-4">Annual Base / Mo. Gross</th>
                <th className="py-2.5 px-4">Leave / Sign-in</th>
                <th className="py-2.5 px-4 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d]">
              {filteredEmployees.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#86948a]">
                    No employees found matching your filter.
                  </td>
                </tr>
              ) : (
                filteredEmployees.map((emp) => (
                  <tr
                    key={emp.id}
                    className="hover:bg-[#171f33]/60 transition-colors cursor-pointer"
                    onClick={() => setSelectedEmployee(emp)}
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-[#1e293b] border border-[#334155] flex items-center justify-center font-mono font-bold text-xs text-[#4edea3]">
                          {emp.initials}
                        </div>
                        <div>
                          <div className="font-semibold text-white hover:text-[#4edea3] transition-colors">
                            {emp.name}
                          </div>
                          <div className="font-mono text-[10px] text-[#86948a]">{emp.id}</div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="text-[#dae2fd] font-medium">{emp.role}</div>
                      <div className="text-[11px] text-[#86948a]">{emp.department}</div>
                    </td>

                    <td className="py-3 px-4 font-mono text-[11px]">
                      <div className="text-[#dae2fd] flex items-center gap-1.5">
                        <Mail className="w-3 h-3 text-[#86948a]" />
                        <span>{emp.email}</span>
                      </div>
                      <div className="text-[#86948a] flex items-center gap-1.5 mt-0.5">
                        <Phone className="w-3 h-3 text-[#86948a]" />
                        <span>{emp.phone}</span>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono">
                      <div className="font-bold text-white">
                        {canViewPay ? `${pay(emp.annualSalary, emp.live?.currency, !!emp.live?.payKnown)} / yr` : '—'}
                      </div>
                      <div className="text-[11px] text-[#4edea3]">
                        {canViewPay ? `${pay(emp.monthlyGross, emp.live?.currency, !!emp.live?.payKnown)} / mo` : 'Hidden'}
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono text-[11px] text-[#dae2fd]">
                      <div>{emp.live?.leaveDaysAvailable == null ? 'Leave not tracked' : `${emp.live.leaveDaysAvailable} days leave left`}</div>
                      <div className="text-[10px] text-[#86948a]">{emp.live?.hasLogin ? 'Has signed in' : 'No sign-in yet'}</div>
                    </td>

                    <td className="py-3 px-4 text-center">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3]" />
                        {emp.status}
                      </span>
                    </td>

                    <td className="py-3 px-4 text-right">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEmployee(emp);
                        }}
                        className="p-1.5 text-[#86948a] hover:text-[#4edea3] rounded hover:bg-[#222a3d] transition-colors"
                        title="View Full HR Profile"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Employee Profile Inspection Modal */}
      {selectedEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="p-5 border-b border-[#222a3d] flex items-center justify-between bg-[#171f33]/50">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-full bg-[#4edea3]/15 border border-[#4edea3]/40 flex items-center justify-center font-mono font-bold text-base text-[#4edea3]">
                  {selectedEmployee.initials}
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    {selectedEmployee.name}
                    <span className="text-[10px] font-mono font-normal px-2 py-0.5 rounded bg-[#4edea3]/15 text-[#4edea3] border border-[#4edea3]/30">
                      {selectedEmployee.status}
                    </span>
                  </h3>
                  <p className="text-xs text-[#86948a]">{selectedEmployee.role} • {selectedEmployee.department}</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedEmployee(null)}
                className="p-1.5 rounded-md hover:bg-[#222a3d] text-[#86948a] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Profile Content */}
            <div className="p-6 space-y-5 text-xs">
              {/* Compensation Breakdown Grid */}
              <div>
                <h4 className="text-[11px] font-mono uppercase text-[#86948a] tracking-wider mb-2 font-semibold">
                  Salary
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded">
                    <div className="text-[10px] text-[#86948a]">Annual Base</div>
                    <div className="font-mono font-bold text-white text-sm">
                      {canViewPay ? pay(selectedEmployee.annualSalary, selectedEmployee.live?.currency, !!selectedEmployee.live?.payKnown) : '—'}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded">
                    <div className="text-[10px] text-[#86948a]">Monthly Gross</div>
                    <div className="font-mono font-bold text-[#4edea3] text-sm">
                      {canViewPay ? pay(selectedEmployee.monthlyGross, selectedEmployee.live?.currency, !!selectedEmployee.live?.payKnown) : '—'}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded">
                    <div className="text-[10px] text-[#86948a]">Pay Currency</div>
                    <div className="font-mono font-bold text-white text-sm">
                      {canViewPay ? selectedEmployee.live?.currency ?? '—' : '—'}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded">
                    <div className="text-[10px] text-[#86948a]">Leave Left</div>
                    <div className="font-mono font-bold text-white text-sm">
                      {selectedEmployee.live?.leaveDaysAvailable == null ? '—' : `${selectedEmployee.live.leaveDaysAvailable} days`}
                    </div>
                  </div>
                </div>
              </div>

              {/* HR & Employment Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 bg-[#0b1326] border border-[#222a3d] rounded space-y-2">
                  <div className="text-[11px] font-mono uppercase text-[#86948a] font-semibold">
                    Workforce Information
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#86948a]">Employee ID:</span>
                    <span className="font-mono text-white">{selectedEmployee.id}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#86948a]">Email:</span>
                    <span className="text-white truncate">{selectedEmployee.email}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#86948a]">Added On:</span>
                    <span className="font-mono text-white">{selectedEmployee.hireDate}</span>
                  </div>
                </div>

                <div className="p-3.5 bg-[#0b1326] border border-[#222a3d] rounded space-y-2">
                  <div className="text-[11px] font-mono uppercase text-[#86948a] font-semibold">
                    Leave & Access
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#86948a]">Annual Leave:</span>
                    <span className="font-mono text-[#4edea3] font-semibold">{selectedEmployee.live?.leaveDaysAvailable == null ? 'Not tracked' : `${selectedEmployee.live.leaveDaysAvailable} Days Available`}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#86948a]">Workspace Sign-in:</span>
                    <span className="text-white">{selectedEmployee.live?.hasLogin ? 'Has signed in' : 'Not yet — invite them from Team'}</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="p-4 border-t border-[#222a3d] bg-[#0b1326] flex items-center justify-between">
              <span className="text-[11px] text-[#86948a]">
                From your company's staff records
              </span>
              <button
                onClick={() => setSelectedEmployee(null)}
                className="px-4 py-1.5 bg-[#171f33] hover:bg-[#222a3d] text-white rounded font-medium transition-colors"
              >
                Close Record
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Onboard Employee Modal */}
      {isOnboardModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-lg shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-[#4edea3]/10 text-[#4edea3]">
                  <UserCheck className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Onboard New Team Member</h3>
                  <p className="text-[11px] text-[#86948a]">Add workforce record, salary, and payroll enrollment</p>
                </div>
              </div>
              <button
                onClick={() => setIsOnboardModalOpen(false)}
                className="p-1 rounded hover:bg-[#171f33] text-[#86948a] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleOnboardSubmit} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Full Legal Name*</label>
                  <input
                    type="text"
                    required
                    placeholder="Their full name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Job Title / Designation*</label>
                  <input
                    type="text"
                    required
                    placeholder="Their job title"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Department</label>
                  <select
                    value={departmentId}
                    onChange={(e) => setDepartmentId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]"
                  >
                    <option value="">No department</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Corporate Email</label>
                  <input
                    type="email"
                    placeholder="name@yourcompany.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]"
                  />
                </div>
              </div>

              {canManagePay && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-mono text-[#86948a] mb-1">Annual Base Salary</label>
                    <input
                      type="number"
                      step="1000"
                      placeholder="e.g. 135000"
                      value={annualSalary}
                      onChange={(e) => setAnnualSalary(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white font-mono focus:outline-none focus:border-[#4edea3]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono text-[#86948a] mb-1">Salary Currency</label>
                    <input
                      type="text"
                      maxLength={3}
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white font-mono focus:outline-none focus:border-[#4edea3]"
                    />
                  </div>
                </div>
              )}

              {problem && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-300">{problem}</div>}

              <div className="pt-3 border-t border-[#222a3d] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsOnboardModalOpen(false)}
                  className="px-3 py-1.5 rounded text-[#86948a] hover:text-white transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold shadow-sm transition-all disabled:opacity-60"
                >
                  {saving ? 'Saving…' : 'Enroll Employee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
