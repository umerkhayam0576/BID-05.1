import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import { Building2, Eye, Plus, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { CompanyEntity } from '../../types/wealth';

interface GroupSummary { id: string; name: string; role: 'group_owner' | 'group_admin' | 'group_viewer' }
type Money = Record<string, string>;
interface CompanyOverview {
  workspaceId: string; name: string; baseCurrency: string; headcount: number; pendingLeave: number;
  cash: Money; income30d: Money; expenses30d: Money;
  receivables: { outstanding: Money; overdue: Money; overdueCount: number };
  loansOutstanding: { amounts: Money; count: number };
  payroll?: { openRuns: number; paidThisMonth: Money };
}
interface Overview {
  group: { id: string; name: string }; asOf: string; yourRole: string; companies: CompanyOverview[];
  totals: { companies: number; headcount: number; pendingLeave: number; overdueInvoices: number; cash: Money; receivablesOutstanding: Money; receivablesOverdue: Money; income30d: Money; expenses30d: Money };
  notes: string[];
}
interface GroupDetail { group: { id: string; name: string }; yourRole: string; members: Array<{ userId: string; role: string; name: string; email?: string }>; companies: Array<{ linkId: string; workspaceId: string; status: string; name: string }> }
interface CompanyLink { linkId: string; status: string; groupId: string; groupName: string }

async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api/groups${path}`, {
    method: init?.method ?? 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`);
  return payload as T;
}

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]';
const roleLabel: Record<string, string> = { group_owner: 'Group owner', group_admin: 'Group admin', group_viewer: 'Viewer' };

function MoneyList({ value, mask }: { value: Money | undefined; mask: boolean }) {
  const entries = Object.entries(value ?? {});
  if (entries.length === 0) return <span className="text-[#667085]">—</span>;
  return <>{entries.map(([currency, amount]) => <span key={currency} className="block font-mono">{mask ? '••••••' : Number(amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} <span className="text-[10px] text-[#86948a]">{currency}</span></span>)}</>;
}

export function GroupCommandCenter({ companies, privacyMode }: { companies: CompanyEntity[]; privacyMode: boolean }) {
  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [links, setLinks] = useState<Record<string, CompanyLink[]>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newName, setNewName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState('group_viewer');

  const ownCompanies = companies.filter((company) => !!company.workspaceId);

  const loadGroups = useCallback(async () => {
    try {
      const { groups: list } = await api<{ groups: GroupSummary[] }>('');
      setGroups(list);
      setSelectedId((current) => (list.some((g) => g.id === current) ? current : list[0]?.id ?? ''));
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load groups'); setGroups([]); }
  }, []);

  const loadSelected = useCallback(async () => {
    if (!selectedId) { setOverview(null); setDetail(null); return; }
    try {
      const [o, d] = await Promise.all([api<Overview>(`/${selectedId}/overview`), api<GroupDetail>(`/${selectedId}`)]);
      setOverview(o); setDetail(d); setError('');
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load the overview'); }
  }, [selectedId]);

  const loadLinks = useCallback(async () => {
    const result: Record<string, CompanyLink[]> = {};
    await Promise.all(ownCompanies.map(async (company) => {
      try { result[company.workspaceId!] = (await api<{ links: CompanyLink[] }>(`/company-links?workspaceId=${encodeURIComponent(company.workspaceId!)}`)).links; } catch { /* only owners can see this */ }
    }));
    setLinks(result);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companies]);

  useEffect(() => { void loadGroups(); void loadLinks(); }, [loadGroups, loadLinks]);
  useEffect(() => { void loadSelected(); }, [loadSelected]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    try { await action(); setNotice(done); setError(''); await Promise.all([loadGroups(), loadSelected(), loadLinks()]); }
    catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'Action failed'); setNotice(''); }
  };

  const isOwner = detail?.yourRole === 'group_owner';
  const canLink = detail?.yourRole === 'group_owner' || detail?.yourRole === 'group_admin';
  const linkedIds = new Set((detail?.companies ?? []).filter((c) => c.status !== 'revoked').map((c) => c.workspaceId));

  return (
    <div className="flex w-full flex-col space-y-6 px-6 py-6 pb-24 text-[#dae2fd]">
      <div className="rounded-xl border border-[#222a3d] bg-[#060e20] p-6">
        <p className="text-[10px] font-mono uppercase tracking-widest text-[#10b981]">Group command center</p>
        <h1 className="mt-1 text-2xl font-semibold text-white">{overview?.group.name ?? 'Your companies, together'}</h1>
        <p className="mt-1 max-w-3xl text-sm text-[#86948a]">See how your companies are doing side by side. A company appears here only after its own owner agrees, every view is recorded in that company's audit trail, and each company keeps its own books: amounts are never converted or added across currencies.</p>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-[#10b981]/30 bg-[#10b981]/10 p-3 text-sm text-[#10b981]">{notice}</p>}

      {groups && groups.length === 0 && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api('', { method: 'POST', body: { name: newName } }).then(() => setNewName('')), 'Group created. Now add your companies below.'); }} className="rounded-xl border border-[#222a3d] bg-[#0f172a] p-6">
          <h2 className="text-lg font-semibold text-white">Create your first group</h2>
          <p className="mt-1 text-xs text-[#86948a]">A group is your holding company or management group. You become its owner.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} placeholder="Group name" aria-label="Group name" className={`${field} min-w-64`} />
            <button type="submit" disabled={!newName.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#10b981] px-4 py-2 text-xs font-bold text-[#003824] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />Create group</button>
          </div>
        </form>
      )}

      {groups && groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          {groups.length > 1 && <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} aria-label="Group" className={field}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>}
          <span className="rounded-full bg-[#171f33] px-3 py-1 text-[11px] text-[#bbcabf]">Your role: {roleLabel[detail?.yourRole ?? ''] ?? '…'}</span>
          <button type="button" onClick={() => void loadSelected()} className="inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-[#bbcabf]"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
          {overview && <span className="text-[11px] text-[#667085]">As of {new Date(overview.asOf).toLocaleString()}</span>}
        </div>
      )}

      {overview && (
        <>
          <section aria-label="Group totals" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              ['Cash on hand', <MoneyList value={overview.totals.cash} mask={privacyMode} />],
              ['Receivables outstanding', <MoneyList value={overview.totals.receivablesOutstanding} mask={privacyMode} />],
              ['Overdue receivables', <><MoneyList value={overview.totals.receivablesOverdue} mask={privacyMode} /><span className="mt-1 block text-[10px] text-[#f0b44d]">{overview.totals.overdueInvoices} overdue invoice{overview.totals.overdueInvoices === 1 ? '' : 's'}</span></>],
              ['People', <><span className="text-xl font-semibold text-white">{overview.totals.headcount}</span><span className="mt-1 block text-[10px] text-[#86948a]">{overview.totals.pendingLeave} leave request{overview.totals.pendingLeave === 1 ? '' : 's'} waiting</span></>],
            ].map(([label, value], index) => (
              <div key={index} className="rounded-xl border border-[#222a3d] bg-[#0f172a] p-4"><p className="text-[10px] uppercase tracking-wider text-[#86948a]">{label as string}</p><div className="mt-2 text-lg font-semibold text-white">{value as ReactNode}</div></div>
            ))}
          </section>

          <section aria-label="Companies" className="overflow-hidden rounded-xl border border-[#222a3d] bg-[#0f172a]">
            <header className="flex items-center gap-2 border-b border-[#222a3d] p-4"><Building2 className="h-4 w-4 text-[#10b981]" /><h2 className="font-semibold text-white">Companies ({overview.companies.length})</h2></header>
            {overview.companies.length === 0 ? <p className="p-5 text-sm text-[#86948a]">No company has agreed to appear here yet. Link a company you own, or ask another company's owner to approve your request.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wider text-[#86948a]"><tr><th className="p-3">Company</th><th className="p-3">Cash</th><th className="p-3">Receivables</th><th className="p-3">Overdue</th><th className="p-3">Income (30d)</th><th className="p-3">Expenses (30d)</th><th className="p-3">People</th>{overview.yourRole !== 'group_viewer' && <th className="p-3">Payroll</th>}<th className="p-3">Loans</th></tr></thead>
                  <tbody className="divide-y divide-[#222a3d]">{overview.companies.map((c) => (
                    <tr key={c.workspaceId} className="align-top text-[#cbd5e1]">
                      <td className="p-3 font-semibold text-white">{c.name}<span className="block text-[10px] font-normal text-[#667085]">{c.baseCurrency}</span></td>
                      <td className="p-3"><MoneyList value={c.cash} mask={privacyMode} /></td>
                      <td className="p-3"><MoneyList value={c.receivables.outstanding} mask={privacyMode} /></td>
                      <td className="p-3"><MoneyList value={c.receivables.overdue} mask={privacyMode} />{c.receivables.overdueCount > 0 && <span className="block text-[10px] text-[#f0b44d]">{c.receivables.overdueCount} invoice{c.receivables.overdueCount === 1 ? '' : 's'}</span>}</td>
                      <td className="p-3"><MoneyList value={c.income30d} mask={privacyMode} /></td>
                      <td className="p-3"><MoneyList value={c.expenses30d} mask={privacyMode} /></td>
                      <td className="p-3">{c.headcount}{c.pendingLeave > 0 && <span className="block text-[10px] text-[#f0b44d]">{c.pendingLeave} leave pending</span>}</td>
                      {overview.yourRole !== 'group_viewer' && <td className="p-3">{c.payroll ? <>{c.payroll.openRuns} open run{c.payroll.openRuns === 1 ? '' : 's'}<MoneyList value={c.payroll.paidThisMonth} mask={privacyMode} /></> : '—'}</td>}
                      <td className="p-3"><MoneyList value={c.loansOutstanding.amounts} mask={privacyMode} />{c.loansOutstanding.count > 0 && <span className="block text-[10px] text-[#86948a]">{c.loansOutstanding.count} active</span>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <ul className="space-y-1 border-t border-[#222a3d] p-4 text-[11px] text-[#86948a]">{overview.notes.map((note) => <li key={note}>• {note}</li>)}</ul>
          </section>
        </>
      )}

      {detail && canLink && (
        <section className="rounded-xl border border-[#222a3d] bg-[#0f172a] p-5">
          <h2 className="flex items-center gap-2 font-semibold text-white"><Eye className="h-4 w-4 text-[#10b981]" />Companies in this group</h2>
          <p className="mt-1 text-xs text-[#86948a]">Linking a company you own takes effect at once. For a company you do not own, its owner receives a request and decides.</p>
          <ul className="mt-3 space-y-2">
            {detail.companies.map((c) => (
              <li key={c.linkId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs">
                <span className="text-white">{c.name}</span>
                <span className="flex items-center gap-2"><span className={c.status === 'active' ? 'text-[#10b981]' : c.status === 'pending' ? 'text-[#f0b44d]' : 'text-[#667085]'}>{c.status === 'pending' ? 'Waiting for the company owner' : c.status}</span>
                  {isOwner && c.status !== 'revoked' && <button type="button" onClick={() => { if (window.confirm(`Remove ${c.name} from this group?`)) void run(() => api(`/links/${c.linkId}/revoke`, { method: 'POST' }), `${c.name} removed from the group.`); }} className="text-[#667085] hover:text-red-300" aria-label={`Remove ${c.name}`}><Trash2 className="h-3.5 w-3.5" /></button>}
                </span>
              </li>
            ))}
            {detail.companies.length === 0 && <li className="text-xs text-[#667085]">No companies linked yet.</li>}
          </ul>
          {ownCompanies.filter((c) => !linkedIds.has(c.workspaceId!)).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {ownCompanies.filter((c) => !linkedIds.has(c.workspaceId!)).map((company) => (
                <button key={company.workspaceId} type="button" onClick={() => void run(() => api(`/${selectedId}/companies`, { method: 'POST', body: { workspaceId: company.workspaceId } }), `${company.name} linked (or requested, if you do not own it).`)} className="inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-[#bbcabf] hover:border-[#10b981]"><Plus className="h-3.5 w-3.5" />Link {company.name}</button>
              ))}
            </div>
          )}
        </section>
      )}

      {detail && isOwner && (
        <section className="rounded-xl border border-[#222a3d] bg-[#0f172a] p-5">
          <h2 className="flex items-center gap-2 font-semibold text-white"><Users className="h-4 w-4 text-[#10b981]" />Who can see this group</h2>
          <ul className="mt-3 space-y-2">{detail.members.map((m) => (
            <li key={m.userId} className="flex items-center justify-between gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs"><span className="text-white">{m.name}{m.email && <span className="ml-2 text-[#667085]">{m.email}</span>}</span><span className="flex items-center gap-2"><span className="text-[#86948a]">{roleLabel[m.role]}</span><button type="button" aria-label={`Remove ${m.name}`} onClick={() => { if (window.confirm(`Remove ${m.name} from this group?`)) void run(() => api(`/${selectedId}/members/${m.userId}`, { method: 'DELETE' }), `${m.name} removed.`); }} className="text-[#667085] hover:text-red-300"><Trash2 className="h-3.5 w-3.5" /></button></span></li>
          ))}</ul>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api(`/${selectedId}/members`, { method: 'POST', body: { email: memberEmail, role: memberRole } }).then(() => setMemberEmail('')), 'Member added.'); }} className="mt-4 flex flex-wrap gap-2">
            <input value={memberEmail} onChange={(e) => setMemberEmail(e.target.value)} type="email" placeholder="Email of an existing user" aria-label="Member email" className={`${field} min-w-64`} />
            <select value={memberRole} onChange={(e) => setMemberRole(e.target.value)} aria-label="Group role" className={field}><option value="group_viewer">Viewer (no payroll)</option><option value="group_admin">Admin (sees payroll totals, can request links)</option><option value="group_owner">Owner</option></select>
            <button type="submit" disabled={!memberEmail.trim()} className="rounded-lg bg-[#10b981] px-4 py-2 text-xs font-bold text-[#003824] disabled:opacity-50">Add</button>
          </form>
        </section>
      )}

      {Object.values(links).some((list) => list.length > 0) && (
        <section className="rounded-xl border border-[#222a3d] bg-[#0f172a] p-5">
          <h2 className="flex items-center gap-2 font-semibold text-white"><ShieldCheck className="h-4 w-4 text-[#10b981]" />Groups that can see the companies you own</h2>
          <p className="mt-1 text-xs text-[#86948a]">You can approve a request or withdraw access at any time. Withdrawing takes effect immediately.</p>
          <ul className="mt-3 space-y-2">{ownCompanies.flatMap((company) => (links[company.workspaceId!] ?? []).map((link) => (
            <li key={link.linkId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs">
              <span className="text-white">{link.groupName} <span className="text-[#667085]">→ {company.name}</span></span>
              <span className="flex items-center gap-2"><span className={link.status === 'active' ? 'text-[#10b981]' : link.status === 'pending' ? 'text-[#f0b44d]' : 'text-[#667085]'}>{link.status}</span>
                {link.status === 'pending' && <button type="button" onClick={() => void run(() => api(`/links/${link.linkId}/approve`, { method: 'POST' }), 'Access approved.')} className="rounded bg-[#10b981] px-2 py-1 font-bold text-[#003824]">Approve</button>}
                {link.status !== 'revoked' && <button type="button" onClick={() => { if (window.confirm(`Withdraw ${link.groupName}'s access to ${company.name}?`)) void run(() => api(`/links/${link.linkId}/revoke`, { method: 'POST' }), 'Access withdrawn.'); }} className="rounded border border-[#2b3851] px-2 py-1 text-[#bbcabf]">{link.status === 'pending' ? 'Decline' : 'Withdraw'}</button>}
              </span>
            </li>
          )))}</ul>
        </section>
      )}
    </div>
  );
}
