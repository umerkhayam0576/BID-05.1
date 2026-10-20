import React, { useEffect, useState } from 'react';
import { FileClock, RefreshCw } from 'lucide-react';

interface PayrollItem {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNumber: string | null;
  grossAmount: string;
  currency: string;
  payFrequency: string;
  deductionAmount?: string;
}

interface PayrollRun {
  id: string;
  periodMonth: string;
  currency: string;
  status: string;
  totalGross: string;
  approvedAt?: string | null;
  paidAt?: string | null;
  createdAt: string;
  items: PayrollItem[];
}

function isPayrollItem(value: unknown): value is PayrollItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' &&
    typeof item.employeeId === 'string' &&
    typeof item.employeeName === 'string' &&
    (typeof item.employeeNumber === 'string' || item.employeeNumber === null) &&
    typeof item.grossAmount === 'string' &&
    typeof item.currency === 'string' &&
    typeof item.payFrequency === 'string';
}

function isPayrollRun(value: unknown): value is PayrollRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as Record<string, unknown>;
  return typeof run.id === 'string' &&
    typeof run.periodMonth === 'string' &&
    typeof run.currency === 'string' &&
    ['draft', 'approved', 'paid', 'cancelled'].includes(run.status as string) &&
    typeof run.totalGross === 'string' &&
    typeof run.createdAt === 'string' &&
    Array.isArray(run.items) &&
    run.items.every(isPayrollItem);
}

function getResponseError(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
  return typeof payload.error === 'string' ? payload.error : null;
}

function isRecord(payload: unknown): payload is Record<string, unknown> {
  return typeof payload === 'object' && payload !== null;
}

function localMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export const WorkspacePayrollDrafts: React.FC<{ workspaceId: string }> = ({ workspaceId }) => {
  const [month, setMonth] = useState(localMonth);
  const [currency, setCurrency] = useState('');
  const [availableCurrencies, setAvailableCurrencies] = useState<string[]>([]);
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actingRunId, setActingRunId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string; currency: string; currentBalance: string; status: string }>>([]);
  const [payFrom, setPayFrom] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!workspaceId) return;
    // Best effort: a person who cannot see finance accounts simply cannot pick one, and the server refuses to pay without one.
    void fetch(`/api/finance/company/accounts?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : []))
      .then((payload: unknown) => setAccounts(Array.isArray(payload) ? payload.filter((a) => a && typeof a.id === 'string' && a.status === 'active') : []))
      .catch(() => setAccounts([]));
  }, [workspaceId, runs]);

  const loadRuns = async () => {
    if (!workspaceId) return;
    try {
      setLoading(true);
      setError(null);
      const response = await fetch(
        `/api/workspace/hr/payroll-runs?workspaceId=${encodeURIComponent(workspaceId)}&month=${encodeURIComponent(month)}`,
        { credentials: 'include', headers: { Accept: 'application/json' } },
      );
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to load payroll drafts.');
      if (
        !isRecord(payload) ||
        !Array.isArray(payload.runs) ||
        !payload.runs.every(isPayrollRun) ||
        !Array.isArray(payload.availableCurrencies) ||
        !payload.availableCurrencies.every((item) => typeof item === 'string')
      ) {
        throw new Error('The payroll response was invalid.');
      }
      setRuns(payload.runs);
      const currencies = payload.availableCurrencies.filter((item): item is string => typeof item === 'string');
      setAvailableCurrencies(currencies);
      setCanManage(payload.canManage === true);
      setCurrency((current) => currencies.includes(current) ? current : currencies[0] || '');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load payroll drafts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRuns();
  }, [workspaceId, month]);

  const createDraft = async () => {
    if (!workspaceId || !currency) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/workspace/hr/payroll-runs', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ workspaceId, month, currency }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to create payroll draft.');
      setNotice(`Draft payroll created for ${month} (${currency}).`);
      window.dispatchEvent(new Event('payroll-changed'));
      await loadRuns();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Unable to create payroll draft.');
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (run: PayrollRun, status: 'approved' | 'paid' | 'cancelled') => {
    const label = `${run.currency} payroll for ${run.periodMonth.slice(0, 7)}`;
    const prompts = {
      approved: `Approve the ${label}?`,
      paid: `Mark the ${label} as paid and record the payment in the company ledger? This cannot be undone.`,
      cancelled: `Cancel the ${label}? This cannot be undone.`,
    };
    if (!window.confirm(prompts[status])) return;
    setActingRunId(run.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/workspace/hr/payroll-runs/${encodeURIComponent(run.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ workspaceId, status, ...(status === 'paid' ? { accountId: payFrom[run.id] } : {}) }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(getResponseError(payload) || 'Unable to update payroll run.');
      setNotice(`Payroll ${status === 'approved' ? 'approved' : status === 'paid' ? 'marked as paid' : 'cancelled'}.`);
      window.dispatchEvent(new Event('payroll-changed'));
      await loadRuns();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Unable to update payroll run.');
    } finally {
      setActingRunId(null);
    }
  };

  const statusStyles: Record<string, string> = {
    draft: 'bg-[#334155] text-[#cbd5e1]',
    approved: 'bg-[#7db2ff]/15 text-[#7db2ff]',
    paid: 'bg-[#4edea3]/15 text-[#4edea3]',
    cancelled: 'bg-red-500/15 text-red-300',
  };

  if (!workspaceId) return null;

  return (
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-5">
        <div>
          <div className="flex items-center gap-2">
            <FileClock className="h-4 w-4 text-[#4edea3]" />
            <h2 className="text-lg font-bold text-[#dae2fd]">Payroll</h2>
          </div>
          <p className="mt-1 text-xs text-[#86948a]">Gross-pay runs from recorded compensation. Approve, then mark as paid from a company account: the payment is recorded in the company ledger (no real money moves). No tax or net-pay calculation.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="payroll-month">Payroll month</label>
          <input id="payroll-month" type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="rounded-md border border-[#334155] bg-[#131b2e] px-3 py-2 text-xs text-[#dae2fd]" />
          <button type="button" onClick={() => void loadRuns()} disabled={loading} aria-label="Refresh payroll drafts" className="rounded-md border border-[#334155] p-2 text-[#cbd5e1] disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {error && <p role="alert" className="m-5 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="m-5 rounded-md border border-[#4edea3]/30 bg-[#4edea3]/10 p-3 text-sm text-[#4edea3]">{notice}</p>}

      {canManage && (
        <div className="flex flex-wrap items-end gap-3 border-b border-[#222a3d] p-5">
          <label className="text-xs text-[#94a3b8]">
            Currency for this draft
            <select value={currency} onChange={(event) => setCurrency(event.target.value)} disabled={availableCurrencies.length === 0} className="mt-1 block min-w-32 rounded border border-[#334155] bg-[#131b2e] px-3 py-2 text-sm text-[#dae2fd] disabled:opacity-50">
              {availableCurrencies.length === 0 ? <option value="">No compensation currency</option> : availableCurrencies.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void createDraft()} disabled={saving || loading || !currency} className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824] disabled:opacity-50">
            {saving ? 'Creating…' : 'Create draft from monthly compensation'}
          </button>
        </div>
      )}

      {loading ? <p className="p-5 text-sm text-[#94a3b8]">Loading payroll drafts…</p> : runs.length === 0 ? (
        <p className="p-5 text-sm text-[#94a3b8]">No payroll drafts for {month}. A draft can be created when employee compensation has been recorded for that month.</p>
      ) : (
        <div className="space-y-4 p-5">
          {runs.map((run) => (
            <article key={run.id} className="overflow-hidden rounded-lg border border-[#222a3d]">
              <header className="flex flex-wrap items-center justify-between gap-3 bg-[#131b2e] p-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#dae2fd]">{run.periodMonth.slice(0, 7)} · {run.currency}</h3>
                  <p className="mt-1 flex items-center gap-2 text-[10px] text-[#94a3b8]"><span className={`rounded-full px-2 py-0.5 font-semibold uppercase tracking-wider ${statusStyles[run.status] || statusStyles.draft}`}>{run.status}</span>{run.items.length} employee{run.items.length === 1 ? '' : 's'}{run.paidAt ? ` · paid ${new Date(run.paidAt).toLocaleDateString()}` : run.approvedAt ? ` · approved ${new Date(run.approvedAt).toLocaleDateString()}` : ''}</p>
                </div>
                {canManage && (run.status === 'draft' || run.status === 'approved') && (
                  <div className="flex gap-2">
                    {run.status === 'approved' && (
                      <select aria-label="Pay from account" value={payFrom[run.id] ?? ''} onChange={(event) => setPayFrom({ ...payFrom, [run.id]: event.target.value })} className="rounded-md border border-[#334155] bg-[#0b1220] px-2 py-1.5 text-xs text-[#dae2fd]">
                        <option value="">Pay from account…</option>
                        {accounts.filter((a) => a.currency === run.currency).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currentBalance})</option>)}
                      </select>
                    )}
                    <button type="button" disabled={actingRunId === run.id || (run.status === 'approved' && !payFrom[run.id])} onClick={() => void changeStatus(run, run.status === 'draft' ? 'approved' : 'paid')} className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#003824] disabled:opacity-50">{run.status === 'draft' ? 'Approve' : 'Mark as paid'}</button>
                    <button type="button" disabled={actingRunId === run.id} onClick={() => void changeStatus(run, 'cancelled')} className="rounded-md border border-[#334155] px-3 py-1.5 text-xs text-[#cbd5e1] disabled:opacity-50">Cancel</button>
                  </div>
                )}
                <div className="text-right">
                  <p className="text-[10px] uppercase tracking-wider text-[#94a3b8]">Total gross</p>
                  <p className="text-lg font-semibold text-[#dae2fd]">{run.currency} {Number(run.totalGross).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                </div>
              </header>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[580px] text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wider text-[#94a3b8]"><tr><th className="p-3">Employee</th><th className="p-3">Frequency</th><th className="p-3">Gross</th><th className="p-3">Advance repayment</th><th className="p-3">Net</th></tr></thead>
                  <tbody className="divide-y divide-[#222a3d]">{run.items.map((item) => (
                    <tr key={item.id} className="text-[#cbd5e1]">
                      <td className="p-3">{item.employeeName}<span className="ml-2 text-[10px] text-[#94a3b8]">{item.employeeNumber || ''}</span></td>
                      <td className="p-3 capitalize">{item.payFrequency}</td>
                      <td className="p-3">{item.currency} {Number(item.grossAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td className="p-3">{Number(item.deductionAmount ?? 0) > 0 ? `${item.currency} ${Number(item.deductionAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                      <td className="p-3">{item.currency} {(Number(item.grossAmount) - Number(item.deductionAmount ?? 0)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
};
