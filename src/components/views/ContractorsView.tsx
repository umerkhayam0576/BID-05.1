import React, { useMemo, useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import {
  Briefcase,
  DollarSign,
  FileCheck2,
  Clock,
  CheckCircle2,
  AlertCircle,
  Search,
  Download,
  Plus
} from 'lucide-react';

interface ContractorItem {
  id: string;
  name: string;
  discipline: string;
  hourlyRate: number;
  currency: string;
  w9Status: 'Verified' | 'Pending Renewal' | 'Missing';
  activeProject: string;
  hoursThisMonth: number;
  totalBilled: number;
  invoiceStatus: 'Approved' | 'Review Required' | 'Paid' | 'Rejected' | 'No invoices';
  status: 'active' | 'ended';
  taxFormStatus: 'missing' | 'received' | 'expired';
}

interface ServerContractor {
  id: string; name: string; discipline: string; activeProject: string | null; hourlyRate: string; currency: string;
  taxFormStatus: 'missing' | 'received' | 'expired'; status: 'active' | 'ended';
}

interface ServerInvoice {
  id: string; contractorId: string; invoiceNumber: string | null; description: string; hours: string; amount: string; currency: string;
  invoiceDate: string; status: 'submitted' | 'approved' | 'paid' | 'rejected';
}

interface ContractorData { canManage: boolean; contractors: ServerContractor[]; invoices: ServerInvoice[] }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/workspace/contractors${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

const SYMBOL: Record<string, string> = { USD: '$' };
const money = (value: number, currency: string) => `${SYMBOL[currency] ?? `${currency} `}${value.toLocaleString()}`;
const input = 'w-full rounded border border-[#222a3d] bg-[#0b1326] px-3 py-1.5 text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]';
const smallButton = 'rounded border border-[#2d3449] bg-[#171f33] px-2.5 py-1 text-[11px] text-[#dae2fd] hover:bg-[#222a3d] disabled:opacity-50';
const today = () => new Date().toISOString().slice(0, 10);
const INVOICE_LABEL = { submitted: 'Review Required', approved: 'Approved', paid: 'Paid', rejected: 'Rejected' } as const;

function totalsByCurrency(rows: { amount: number; currency: string }[]): string {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount);
  return [...totals.entries()].map(([currency, total]) => money(total, currency)).join(' · ') || money(0, 'USD');
}

export const ContractorsView: React.FC<{ workspaceId?: string | null }> = ({ workspaceId }) => {
  const live = useLive<ContractorData | null>(() => (workspaceId ? call<ContractorData>(workspaceId, '') : Promise.resolve(null)), [workspaceId]);
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [invoiceFor, setInvoiceFor] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', discipline: '', activeProject: '', hourlyRate: '', currency: 'USD', taxFormStatus: 'missing' });
  const [invoiceForm, setInvoiceForm] = useState({ invoiceNumber: '', description: '', hours: '', amount: '', invoiceDate: today() });

  const data = live.data;
  const canManage = data?.canManage ?? false;
  const monthStart = today().slice(0, 8);
  const invoices = data?.invoices ?? [];

  const contractors = useMemo<ContractorItem[]>(() => (data?.contractors ?? []).map((c) => {
    const mine = invoices.filter((i) => i.contractorId === c.id);
    const counted = mine.filter((i) => i.status === 'approved' || i.status === 'paid');
    return {
      id: c.id,
      name: c.name,
      discipline: c.discipline,
      hourlyRate: Number(c.hourlyRate),
      currency: c.currency,
      w9Status: c.taxFormStatus === 'received' ? 'Verified' : c.taxFormStatus === 'expired' ? 'Pending Renewal' : 'Missing',
      activeProject: c.activeProject ?? '—',
      hoursThisMonth: mine.filter((i) => i.invoiceDate.startsWith(monthStart)).reduce((sum, i) => sum + Number(i.hours), 0),
      totalBilled: counted.reduce((sum, i) => sum + Number(i.amount), 0),
      invoiceStatus: mine[0] ? INVOICE_LABEL[mine[0].status] : 'No invoices',
      status: c.status,
      taxFormStatus: c.taxFormStatus,
    };
  }), [data, invoices, monthStart]);

  const active = contractors.filter((c) => c.status === 'active');
  const certified = active.filter((c) => c.taxFormStatus === 'received').length;
  const thisMonth = invoices.filter((i) => i.invoiceDate.startsWith(monthStart) && (i.status === 'approved' || i.status === 'paid'));
  const totalHours = contractors.reduce((sum, c) => sum + c.hoursThisMonth, 0);
  const averageRate = active.length ? active.reduce((sum, c) => sum + c.hourlyRate, 0) / active.length : 0;
  const names = new Map(contractors.map((c) => [c.id, c.name]));

  const filtered = contractors.filter(
    (c) =>
      c.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.discipline.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.activeProject.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); await live.reload(); } catch (e) { setError(e instanceof Error ? e.message : 'The action failed'); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>PEOPLE & PARTNERS</span>
            <span>/</span>
            <span>1099 CONTRACTOR MANAGEMENT</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Contractors & 1099 Consultants
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Specialized engineering subcontractors, W-9 certifications, and hourly consulting invoices
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => {
              const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(contractors, null, 2));
              const downloadAnchor = document.createElement('a');
              downloadAnchor.setAttribute("href", dataStr);
              downloadAnchor.setAttribute("download", "bid_exact_1099_contractors.json");
              document.body.appendChild(downloadAnchor);
              downloadAnchor.click();
              downloadAnchor.remove();
            }}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#86948a]" />
            <span>Export 1099 Ledger</span>
          </button>
          {canManage && (
            <button
              onClick={() => setAdding((v) => !v)}
              className="h-9 px-3.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Contractor</span>
            </button>
          )}
        </div>
      </div>

      {live.error && <div role="alert" className="rounded border border-[#e0b44a]/30 bg-[#e0b44a]/10 p-3 text-xs text-[#e0b44a]">{live.error}</div>}
      {error && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{error}</div>}
      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to manage its contractors.</div>}

      {adding && canManage && workspaceId && (
        <form
          aria-label="Add contractor"
          className="grid gap-3 rounded-lg border border-[#222a3d] bg-[#131b2e] p-4 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              await call(workspaceId, '', 'POST', { name: form.name, discipline: form.discipline, activeProject: form.activeProject, hourlyRate: Number(form.hourlyRate || 0), currency: form.currency, taxFormStatus: form.taxFormStatus });
              setForm({ name: '', discipline: '', activeProject: '', hourlyRate: '', currency: 'USD', taxFormStatus: 'missing' });
              setAdding(false);
            });
          }}
        >
          <input className={input} aria-label="Contractor name" placeholder="Consultant / firm" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <input className={input} aria-label="Specialty" placeholder="Specialty discipline" value={form.discipline} onChange={(e) => setForm({ ...form, discipline: e.target.value })} />
          <input className={input} aria-label="Active project" placeholder="Active project" value={form.activeProject} onChange={(e) => setForm({ ...form, activeProject: e.target.value })} />
          <input className={input} aria-label="Hourly rate" type="number" min="0" step="0.01" placeholder="Contract rate per hour" value={form.hourlyRate} onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })} />
          <input className={input} aria-label="Currency" maxLength={3} placeholder="Currency" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
          <select className={input} aria-label="Tax form" value={form.taxFormStatus} onChange={(e) => setForm({ ...form, taxFormStatus: e.target.value })}>
            <option value="missing">W-9 / tax form missing</option>
            <option value="received">W-9 / tax form on file</option>
            <option value="expired">W-9 / tax form needs renewal</option>
          </select>
          <div className="sm:col-span-3 flex gap-2">
            <button className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#003824] disabled:opacity-50" disabled={busy || !form.name.trim()}>Save contractor</button>
            <button type="button" className={smallButton} onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Active 1099 Consultants
          </div>
          <div className="text-2xl font-bold font-mono text-white">
            {active.length} Active
          </div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            {active.length ? Math.round((certified / active.length) * 100) : 0}% W-9 Certified on file
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Total Invoiced (This Cycle)
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">
            {totalsByCurrency(thisMonth.map((i) => ({ amount: Number(i.amount), currency: i.currency })))}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            Average Rate: {money(Math.round(averageRate * 100) / 100, active[0]?.currency ?? 'USD')}/hr
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Total Consulting Hours
          </div>
          <div className="text-2xl font-bold font-mono text-white">
            {totalHours} Hours
          </div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            Billed against direct project codes
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            IRS 1099-NEC Tracking
          </div>
          <div className="text-2xl font-bold font-mono text-[#adc6ff]">
            {certified === active.length ? 'Compliant' : 'Action needed'}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {active.length - certified > 0 ? `${active.length - certified} without a valid tax form` : 'Tax forms on file for everyone active'}
          </div>
        </div>
      </div>

      {/* Roster Table */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search contractor or discipline..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Consultant / Firm</th>
                <th className="p-3">Specialty Discipline</th>
                <th className="p-3">Contract Rate</th>
                <th className="p-3">Active Project</th>
                <th className="p-3 text-right">Hours Logged</th>
                <th className="p-3 text-right">Billed Amount</th>
                <th className="p-3 text-center">Invoice Status</th>
                {canManage && <th className="p-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {filtered.map((item) => (
                <tr key={item.id} className="hover:bg-[#171f33]/70 transition-colors">
                  <td className="p-3 font-sans">
                    <div className="font-semibold text-white">{item.name}</div>
                    <div className="text-[11px] font-mono text-[#4edea3]">{item.w9Status}</div>
                  </td>
                  <td className="p-3 text-[#bbcabf] font-sans">{item.discipline}</td>
                  <td className="p-3 font-semibold text-white">{money(item.hourlyRate, item.currency)}/hr</td>
                  <td className="p-3 text-[#dae2fd] font-sans text-xs">{item.activeProject}</td>
                  <td className="p-3 text-right">{item.hoursThisMonth} hrs</td>
                  <td className="p-3 text-right font-bold text-[#4edea3]">
                    {money(item.totalBilled, item.currency)}
                  </td>
                  <td className="p-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] ${
                        item.invoiceStatus === 'Paid'
                          ? 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20'
                          : item.invoiceStatus === 'Approved'
                          ? 'bg-[#3b82f6]/10 text-[#adc6ff] border border-[#3b82f6]/20'
                          : 'bg-[#e0b44a]/10 text-[#e0b44a] border border-[#e0b44a]/20'
                      }`}
                    >
                      {item.invoiceStatus}
                    </span>
                  </td>
                  {canManage && workspaceId && (
                    <td className="p-3 text-right whitespace-nowrap">
                      {item.status === 'active' && <button className={smallButton} onClick={() => setInvoiceFor(invoiceFor === item.id ? null : item.id)}>Add invoice</button>}{' '}
                      {item.taxFormStatus !== 'received' && <button className={smallButton} disabled={busy} onClick={() => void act(() => call(workspaceId, `/${item.id}`, 'PATCH', { taxFormStatus: 'received' }))}>Tax form received</button>}{' '}
                      <button className={smallButton} disabled={busy} onClick={() => void act(() => call(workspaceId, `/${item.id}`, 'PATCH', { status: item.status === 'active' ? 'ended' : 'active' }))}>{item.status === 'active' ? 'End contract' : 'Reactivate'}</button>
                    </td>
                  )}
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr><td className="p-4 text-[#86948a] font-sans" colSpan={canManage ? 8 : 7}>{live.loading && !data ? 'Loading contractors…' : contractors.length ? 'No contractor matches that search.' : 'No contractors yet.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {invoiceFor && canManage && workspaceId && (
        <form
          aria-label={`Add invoice for ${names.get(invoiceFor) ?? 'contractor'}`}
          className="grid gap-2 rounded-lg border border-[#222a3d] bg-[#131b2e] p-4 sm:grid-cols-5"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              await call(workspaceId, `/${invoiceFor}/invoices`, 'POST', {
                invoiceNumber: invoiceForm.invoiceNumber, description: invoiceForm.description, invoiceDate: invoiceForm.invoiceDate,
                ...(invoiceForm.hours ? { hours: Number(invoiceForm.hours) } : {}), ...(invoiceForm.amount ? { amount: Number(invoiceForm.amount) } : {}),
              });
              setInvoiceForm({ invoiceNumber: '', description: '', hours: '', amount: '', invoiceDate: today() });
              setInvoiceFor(null);
            });
          }}
        >
          <div className="sm:col-span-5 text-xs font-mono uppercase text-[#86948a]">New invoice from {names.get(invoiceFor)}</div>
          <input className={input} aria-label="Invoice number" placeholder="Invoice no." value={invoiceForm.invoiceNumber} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceNumber: e.target.value })} />
          <input className={input} aria-label="Invoice date" type="date" value={invoiceForm.invoiceDate} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceDate: e.target.value })} required />
          <input className={input} aria-label="Hours" type="number" min="0" step="0.25" placeholder="Hours" value={invoiceForm.hours} onChange={(e) => setInvoiceForm({ ...invoiceForm, hours: e.target.value })} />
          <input className={input} aria-label="Amount" type="number" min="0" step="0.01" placeholder="Amount (blank = hours × rate)" value={invoiceForm.amount} onChange={(e) => setInvoiceForm({ ...invoiceForm, amount: e.target.value })} />
          <button className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#003824] disabled:opacity-50" disabled={busy || (!invoiceForm.amount && !invoiceForm.hours)}>Save invoice</button>
          <input className={`${input} sm:col-span-5`} aria-label="Description" placeholder="What the invoice is for" value={invoiceForm.description} onChange={(e) => setInvoiceForm({ ...invoiceForm, description: e.target.value })} />
        </form>
      )}

      {invoices.length > 0 && (
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
          <div className="p-4 border-b border-[#222a3d] text-xs font-mono uppercase text-[#86948a] font-semibold">Contractor invoices</div>
          <table className="w-full text-left font-mono text-xs">
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td className="p-3 font-sans text-white">{names.get(i.contractorId) ?? ''}</td>
                  <td className="p-3 text-[#86948a]">{i.invoiceDate}</td>
                  <td className="p-3 font-sans">{i.invoiceNumber ? `#${i.invoiceNumber} ` : ''}{i.description}</td>
                  <td className="p-3 text-right">{Number(i.hours) ? `${i.hours} hrs` : ''}</td>
                  <td className="p-3 text-right font-bold text-[#4edea3]">{money(Number(i.amount), i.currency)}</td>
                  <td className="p-3 text-center">{INVOICE_LABEL[i.status]}</td>
                  {canManage && workspaceId && (
                    <td className="p-3 text-right whitespace-nowrap">
                      {i.status === 'submitted' && (<>
                        <button className={smallButton} disabled={busy} onClick={() => void act(() => call(workspaceId, `/invoices/${i.id}`, 'PATCH', { status: 'approved' }))}>Approve</button>{' '}
                        <button className={smallButton} disabled={busy} onClick={() => void act(() => call(workspaceId, `/invoices/${i.id}`, 'PATCH', { status: 'rejected' }))}>Reject</button>
                      </>)}
                      {i.status === 'approved' && <button className={smallButton} disabled={busy} onClick={() => void act(() => call(workspaceId, `/invoices/${i.id}`, 'PATCH', { status: 'paid' }))}>Mark as paid</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-3 text-[11px] text-[#86948a]">Marking an invoice as paid records that you paid it. It does not move money.</p>
        </div>
      )}
    </div>
  );
};
