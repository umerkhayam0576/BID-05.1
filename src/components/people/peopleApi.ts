import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';
import type { EmployeeItem } from '../../types';

interface ServerPerson {
  id: string; employeeNumber: string | null; name: string; title: string | null; departmentId: string | null; departmentName: string | null;
  email: string | null; status: string; hasLogin: boolean; hireDate: string;
  pay: { currency: string; payFrequency: string; gross: number; monthlyGross: number | null; annualGross: number | null; effectiveMonth: string } | null;
  leaveDaysAvailable: number | null;
}
interface DirectoryData {
  employees: ServerPerson[];
  departments: { id: string; name: string }[];
  canManage: boolean;
  canViewCompensation: boolean;
  canManageCompensation: boolean;
}

export interface NewPersonInput {
  name: string;
  title?: string;
  department?: string;
  email?: string;
  employeeNumber?: string;
  grossAmount?: number;
  currency?: string;
  payFrequency?: string;
}

const STATUS: Record<string, EmployeeItem['status']> = { active: 'Active', on_leave: 'On Leave', probation: 'Probation' };

const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0][0]}${words[words.length - 1][0]}` : name.trim().slice(0, 2)).toUpperCase() || '—';
};

/** One server person in the shape the staff screens already use. Tax lines, take-home pay, ratings and the like are not held, so they stay at zero and `live.payKnown` says whether pay exists at all. */
export const toEmployee = (p: ServerPerson): EmployeeItem => ({
  id: p.employeeNumber || `EMP-${p.id.slice(0, 6).toUpperCase()}`,
  name: p.name,
  initials: initialsOf(p.name),
  role: p.title || '—',
  department: p.departmentName || '—',
  type: '—',
  annualSalary: p.pay?.annualGross ?? 0,
  monthlyGross: p.pay?.monthlyGross ?? 0,
  deductions: { federalTax: 0, stateTax: 0, ficaMedicare: 0, retirement401k: 0, healthInsurance: 0 },
  netPay: 0,
  hireDate: p.hireDate,
  email: p.email || '—',
  phone: '—',
  status: STATUS[p.status] ?? 'Active',
  directDeposit: '—',
  ptoDaysRemaining: p.leaveDaysAvailable ?? 0,
  performanceRating: 0,
  manager: '—',
  live: { departmentId: p.departmentId, currency: p.pay?.currency ?? null, payKnown: !!p.pay, hasLogin: p.hasLogin, employeeNumber: p.employeeNumber, leaveDaysAvailable: p.leaveDaysAvailable },
});

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/workspace${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real staff list, in the shape the HR screens already use. Without a workspace nothing is loaded. */
export function useStaffDirectory(workspaceId: string | null | undefined) {
  const live = useLive<DirectoryData | null>(() => (workspaceId ? call<DirectoryData>(workspaceId, '/employees/directory') : Promise.resolve(null)), [workspaceId], 30_000);
  const employees = useMemo(() => (live.data?.employees ?? []).map(toEmployee), [live.data]);
  const addPerson = useCallback(async (input: NewPersonInput) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call(workspaceId, '/employees', 'POST', { ...input });
    await live.reload();
  }, [workspaceId, live]);
  return {
    employees,
    departments: live.data?.departments ?? [],
    canManage: live.data?.canManage ?? false,
    canViewCompensation: live.data?.canViewCompensation ?? false,
    canManageCompensation: live.data?.canManageCompensation ?? false,
    loading: live.loading && !live.data,
    error: live.error,
    reload: live.reload,
    addPerson,
  };
}
