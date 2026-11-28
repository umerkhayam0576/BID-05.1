import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, platformCall } from './platformApi';
import { card, Empty, Heading, Loading, Notice, quietButton, Stat, TableWrap, td, th } from './ui';

type State = 'none' | 'ok' | 'near' | 'full' | 'over';
interface Row {
  id: string; name: string; status: string; plan: string | null;
  seats: { used: number; waiting: number; limit: number | null; state: State };
  clients: number;
  storage: { usedBytes: number; fileCount: number; limitBytes: number; fromPlan: boolean; state: State };
  worst: State;
}
interface Usage { enforced: boolean; defaultStorageBytes: number; companies: Row[] }

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
const TONE: Record<State, string> = { none: 'bg-[#2d3449]', ok: 'bg-[#4edea3]', near: 'bg-[#ffb95f]', full: 'bg-[#ffb95f]', over: 'bg-[#ffb4ab]' };
const WORD: Record<State, string> = { none: 'No limit', ok: 'Fine', near: 'Nearing the limit', full: 'At the limit', over: 'Over the limit' };

function Bar({ used, limit, state }: { used: number; limit: number | null; state: State }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-[#2d3449]" role="img" aria-label={`${pct}% used, ${WORD[state]}`}><div className={`h-full ${TONE[state]}`} style={{ width: `${pct}%` }} /></div>;
}

/** What each company uses (people and stored files) against its plan. Shown always; applied only when the platform turns limits on. */
export function UsageView({ canChange, onOpenCompany }: { canChange: boolean; onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useLive(() => platformCall<Usage>('/usage'), [], 60_000);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const toggle = async () => {
    if (!data) return;
    const turningOn = !data.enforced;
    if (turningOn && !window.confirm('Turn limits on? Companies at their plan\'s seat limit will not be able to invite more employees, and file storage will follow each plan\'s limit.')) return;
    setBusy(true); setFailure('');
    try { await platformCall('/settings/enforce-limits', 'PUT', { enabled: turningOn }); announceChange(); await reload(); } catch (e) { setFailure(e instanceof Error ? e.message : 'Could not change it'); } finally { setBusy(false); }
  };

  if (loading && !data) return <Loading what="the usage" />;
  if (!data) return <Notice kind="error">{error || 'Could not load the usage'}</Notice>;
  const full = data.companies.filter((c) => c.worst === 'full' || c.worst === 'over').length;
  const near = data.companies.filter((c) => c.worst === 'near').length;
  return (
    <div className="space-y-5">
      <Heading title="Usage and limits" note="People and stored files for each company, against what its plan allows. Counts and sizes only; nothing inside a company is read. Limits are shown and warned about by default; turn enforcement on to apply them."
        actions={canChange ? <button type="button" className={quietButton} disabled={busy} onClick={() => void toggle()}>{data.enforced ? 'Turn limits off' : 'Turn limits on'}</button> : undefined} />
      {failure && <Notice kind="error">{failure}</Notice>}
      <Notice kind={data.enforced ? 'good' : 'info'}>{data.enforced ? 'Limits are ON: a company at its seat limit cannot invite another employee, and its files are held to its plan\'s storage limit.' : 'Limits are OFF: they are only shown here. Nobody is blocked.'}</Notice>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Companies" value={data.companies.length} />
        <Stat label="At or over a limit" value={full} tone={full ? 'bad' : 'good'} />
        <Stat label="Nearing a limit" value={near} tone={near ? 'warn' : 'good'} sub={`Default file space ${size(data.defaultStorageBytes)}`} />
      </div>
      {data.companies.length === 0 ? <Empty>No companies yet.</Empty> : (
        <TableWrap>
          <thead><tr><th className={th}>Company</th><th className={th}>Plan</th><th className={th}>Employees</th><th className={th}>Clients</th><th className={th}>Stored files</th></tr></thead>
          <tbody className="divide-y divide-[#2d3449]">
            {data.companies.map((c) => (
              <tr key={c.id}>
                <td className={td}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(c.id)}>{c.name}</button>{c.status !== 'active' && <span className="ml-2 text-[10px] uppercase text-[#86948a]">{c.status}</span>}</td>
                <td className={`${td} text-xs`}>{c.plan ?? <span className="text-[#86948a]">No plan</span>}</td>
                <td className={td}>
                  {c.seats.used}{c.seats.limit ? ` of ${c.seats.limit}` : ''}{c.seats.waiting ? <span className="text-xs text-[#86948a]"> (+{c.seats.waiting} invited)</span> : null}
                  {c.seats.limit ? <Bar used={c.seats.used} limit={c.seats.limit} state={c.seats.state} /> : null}
                  {c.seats.state !== 'ok' && c.seats.state !== 'none' && <div className="text-[11px] text-[#ffb95f]">{WORD[c.seats.state]}</div>}
                </td>
                <td className={td}>{c.clients}</td>
                <td className={td}>
                  {size(c.storage.usedBytes)} of {size(c.storage.limitBytes)}<span className="text-xs text-[#86948a]">{c.storage.fromPlan ? '' : ' (default)'} · {c.storage.fileCount} file{c.storage.fileCount === 1 ? '' : 's'}</span>
                  <Bar used={c.storage.usedBytes} limit={c.storage.limitBytes} state={c.storage.state} />
                  {c.storage.state !== 'ok' && <div className="text-[11px] text-[#ffb95f]">{WORD[c.storage.state]}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <p className={`${card} px-4 py-3 text-xs text-[#86948a]`}>Set a plan's seats and file space under Plans &amp; revenue, then put a company on that plan from its page.</p>
    </div>
  );
}
