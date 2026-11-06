import { useCallback } from 'react';
import { useLive } from '../employee/live/liveApi';

export interface PayrollItem { id: string; employeeName: string; employeeNumber: string | null; grossAmount: string; deductionAmount: string; currency: string }
export interface PayrollRun { id: string; periodMonth: string; currency: string; status: 'draft' | 'approved' | 'paid' | 'cancelled'; totalGross: string; approvedAt: string | null; paidAt: string | null; items: PayrollItem[] }
export interface PayrollAccount { id: string; name: string; currency: string; status: string }
export interface PayrollMonth { runs: PayrollRun[]; currencies: string[]; canManage: boolean; accounts: PayrollAccount[] }
export interface PayrollHistoryRun { id: string; period: string; currency: string; status: string; totalGross: string; employees: number; paidAt: string | null }
export interface PayrollHistory { year: number; runs: PayrollHistoryRun[] }

async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** One month of the company's real payroll: a run per currency, the people in it, and the accounts it can be paid from. Without a workspace nothing is loaded. */
export function usePayrollMonth(workspaceId: string | null | undefined, month: string) {
  const live = useLive<PayrollMonth | null>(async () => {
    if (!workspaceId) return null;
    const q = `workspaceId=${encodeURIComponent(workspaceId)}`;
    const res = await call<{ runs: PayrollRun[]; availableCurrencies: string[]; canManage: boolean }>(`/api/workspace/hr/payroll-runs?${q}&month=${month}`);
    // Without finance access the accounts cannot be listed, and the server then refuses to pay.
    const accounts = await call<PayrollAccount[]>(`/api/finance/company/accounts?${q}`).catch(() => [] as PayrollAccount[]);
    return { runs: res.runs, currencies: res.availableCurrencies, canManage: res.canManage, accounts: Array.isArray(accounts) ? accounts.filter((a) => a.status === 'active') : [] };
  }, [workspaceId, month], 30_000);

  const createDraft = useCallback(async (currency: string) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call('/api/workspace/hr/payroll-runs', 'POST', { workspaceId, month, currency });
    await live.reload();
  }, [workspaceId, month, live]);

  const change = useCallback(async (runId: string, status: 'approved' | 'paid' | 'cancelled', accountId?: string) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call(`/api/workspace/hr/payroll-runs/${runId}`, 'PATCH', { workspaceId, status, ...(status === 'paid' ? { accountId } : {}) });
    await live.reload();
  }, [workspaceId, live]);

  return { data: live.data, loading: live.loading && !live.data, error: live.error, reload: live.reload, createDraft, change };
}

/** Every payroll run of a year, newest first. */
export function usePayrollHistory(workspaceId: string | null | undefined, year: number) {
  const live = useLive<PayrollHistory | null>(
    () => (workspaceId ? call<PayrollHistory>(`/api/workspace/hr/payroll-history?workspaceId=${encodeURIComponent(workspaceId)}&year=${year}`) : Promise.resolve(null)),
    [workspaceId, year],
    60_000,
  );
  return { data: live.data, loading: live.loading && !live.data, error: live.error };
}
