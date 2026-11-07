import { useMemo, useState } from 'react';
import { day, money, useCompanies, type CompanyStatus } from './platformApi';
import { Badge, Empty, Heading, input, Loading, Notice, TableWrap, td, th } from './ui';

const FILTERS: Array<{ key: '' | CompanyStatus; label: string }> = [
  { key: '', label: 'All' }, { key: 'pending', label: 'Waiting' }, { key: 'active', label: 'Live' }, { key: 'suspended', label: 'Suspended' }, { key: 'rejected', label: 'Rejected' },
];

/** Every registered company, with who owns it, how big it is and what plan it is on. Click one to open it. */
export function CompaniesView({ onOpenCompany }: { onOpenCompany: (id: string) => void }) {
  const [status, setStatus] = useState<'' | CompanyStatus>('');
  const [search, setSearch] = useState('');
  const [onlyQuiet, setOnlyQuiet] = useState(false);
  const { data, error, loading } = useCompanies(status);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = (data?.companies ?? []).filter((c) => !onlyQuiet || c.quiet);
    return term ? all.filter((c) => [c.name, c.owner?.name, c.owner?.email, c.country].some((v) => v?.toLowerCase().includes(term))) : all;
  }, [data, search, onlyQuiet]);
  const quietCount = (data?.companies ?? []).filter((c) => c.quiet).length;

  return (
    <div>
      <Heading title="Companies" note="Every company registered on the platform. Open one to see its people, usage, what it pays and the platform's history with it." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => {
          const count = f.key ? data?.counts[f.key] : data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : undefined;
          const on = status === f.key;
          return (
            <button key={f.label} type="button" aria-pressed={on} onClick={() => setStatus(f.key)}
              className={`rounded-full border px-3 py-1 text-xs ${on ? 'border-[#4edea3] bg-[#4edea3]/15 text-[#4edea3]' : 'border-[#2d3449] text-[#dae2fd] hover:bg-[#171f33]'}`}>
              {f.label}{count !== undefined ? ` (${count})` : ''}
            </button>
          );
        })}
        <button type="button" aria-pressed={onlyQuiet} onClick={() => setOnlyQuiet(!onlyQuiet)}
          className={`rounded-full border px-3 py-1 text-xs ${onlyQuiet ? 'border-[#ffb95f] bg-[#ffb95f]/15 text-[#ffb95f]' : 'border-[#2d3449] text-[#dae2fd] hover:bg-[#171f33]'}`}>Quiet ({quietCount})</button>
        <input className={`${input} max-w-xs sm:ml-auto`} placeholder="Search name, owner, email or country" aria-label="Search companies" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {loading && !data ? <Loading what="companies" /> : rows.length === 0 ? <Empty>{search ? 'No company matches that search.' : 'No companies here yet.'}</Empty> : (
        <TableWrap>
          <thead><tr><th className={th}>Company</th><th className={th}>Owner</th><th className={th}>Status</th><th className={th}>Plan</th><th className={th}>People</th><th className={th}>Last active</th><th className={th}>Registered</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className="border-t border-[#2d3449] hover:bg-[#171f33]">
                <td className={td}>
                  <button type="button" onClick={() => onOpenCompany(c.id)} className="text-left font-medium text-white underline-offset-2 hover:underline">{c.name}</button>
                  <div className="text-xs text-[#86948a]">{c.country ?? '—'} · {c.currency}</div>
                </td>
                <td className={td}>{c.owner ? <>{c.owner.name}<div className="text-xs text-[#86948a]">{c.owner.email}</div></> : '—'}</td>
                <td className={td}><Badge status={c.status} /></td>
                <td className={td}>{c.subscription
                  ? <>{c.subscription.planName} <Badge status={c.subscription.status} /><div className="text-xs text-[#86948a]">{money(c.subscription.priceAmount, c.subscription.currency)} / {c.subscription.billingInterval}</div></>
                  : <span className="text-[#86948a]">No plan</span>}</td>
                <td className={td}>{c.members}</td>
                <td className={td}>{day(c.lastActiveAt)}{c.quiet && <div className="text-xs text-[#ffb95f]">Quiet</div>}</td>
                <td className={td}>{day(c.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </div>
  );
}
