import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, dayTime, platformCall } from './platformApi';
import { Badge, card, Empty, Heading, input, Loading, Notice, primaryButton, quietButton, Stat, TableWrap, td, th } from './ui';

interface Row {
  id: string; companyId: string; company: string; requestedBy: string; requestedAt: string; scheduledFor: string; status: 'pending' | 'cancelled' | 'executed' | 'failed';
  reason: string | null; onHold: boolean; holdReason: string | null; executedAt: string | null; openInvoices: number; removed: { total: number; filesRemoved: boolean } | null; error: string | null;
}
interface Data { graceDays: number; exports: Record<string, number>; deletions: Row[] }

/**
 * Companies that have asked to be deleted, and the copies of data companies have asked for. A deletion cannot be started or hurried from here: the owner
 * asks, a waiting period runs, and it then runs by itself. You can only hold it (a legal matter, an unpaid-bill dispute) or release the hold.
 */
export function DataRequestsView({ canHold, onOpenCompany }: { canHold: boolean; onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useLive(() => platformCall<Data>('/deletions'), [], 60_000);
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState('');
  const [holding, setHolding] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const act = async (key: string, work: () => Promise<void>) => {
    setBusy(key); setFailure('');
    try { await work(); announceChange(); await reload(); } catch (e) { setFailure(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(''); }
  };
  if (loading && !data) return <Loading what="the data requests" />;
  if (!data) return <Notice kind="error">{error || 'Could not load the data requests'}</Notice>;
  const waiting = data.deletions.filter((d) => d.status === 'pending');
  const rest = data.deletions.filter((d) => d.status !== 'pending');

  return (
    <div className="space-y-6">
      <Heading title="Data requests" note={`Companies that have asked to be deleted. Each waits ${data.graceDays} days, during which the company keeps working and its owner can cancel, and then it is erased by itself. You can hold a deletion (for a legal matter or a bill in dispute) or release the hold; you cannot start or hurry one.`} />
      {failure && <Notice kind="error">{failure}</Notice>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Waiting to be deleted" value={waiting.length} tone={waiting.length ? 'warn' : 'good'} sub={`${waiting.filter((w) => w.onHold).length} on hold`} />
        <Stat label="Data copies ready" value={data.exports.ready ?? 0} sub={`${data.exports.working ?? 0} being made · ${data.exports.expired ?? 0} expired`} />
        <Stat label="Deleted so far" value={rest.filter((d) => d.status === 'executed').length} />
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">Waiting</h2>
        {waiting.length === 0 ? <Empty>No company is waiting to be deleted.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>Company</th><th className={th}>Asked by</th><th className={th}>Runs on</th><th className={th}>Owes</th><th className={th}>State</th><th className={th} /></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {waiting.map((d) => (
                <tr key={d.id}>
                  <td className={td}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(d.companyId)}>{d.company}</button>{d.reason && <div className="text-xs text-[#86948a]">&ldquo;{d.reason}&rdquo;</div>}</td>
                  <td className={`${td} text-xs`}>{d.requestedBy}<div className="text-[#86948a]">{dayTime(d.requestedAt)}</div></td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{dayTime(d.scheduledFor)}</td>
                  <td className={`${td} text-xs`}>{d.openInvoices ? <span className="text-[#ffb95f]">{d.openInvoices} unpaid invoice{d.openInvoices === 1 ? '' : 's'}</span> : 'Nothing'}</td>
                  <td className={td}>{d.onHold ? <><Badge status="suspended" /><div className="mt-0.5 text-[11px] text-[#86948a]">{d.holdReason}</div></> : <Badge status="pending" />}</td>
                  <td className={td}>
                    {canHold && (d.onHold
                      ? <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => void act(d.id, async () => { await platformCall(`/deletions/${d.id}/release`, 'POST', {}); })}>Release hold</button>
                      : holding === d.id
                        ? <div className="w-56 space-y-2"><input aria-label="Why hold it" className={input} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Why is it being held?" /><div className="flex gap-2"><button type="button" className={primaryButton} disabled={Boolean(busy) || reason.trim().length < 3} onClick={() => void act(d.id, async () => { await platformCall(`/deletions/${d.id}/hold`, 'POST', { reason }); setHolding(null); setReason(''); })}>Hold</button><button type="button" className={quietButton} onClick={() => setHolding(null)}>Cancel</button></div></div>
                        : <button type="button" className={quietButton} onClick={() => { setHolding(d.id); setReason(''); }}>Hold</button>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>

      {rest.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-white">History</h2>
          <ul className={`${card} divide-y divide-[#2d3449]`}>
            {rest.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div><span className="text-white">{d.company}</span> <span className="text-xs text-[#86948a]">asked by {d.requestedBy} · {dayTime(d.requestedAt)}</span></div>
                <div className="text-xs">{d.status === 'executed' ? <span className="text-[#4edea3]">Deleted {d.executedAt ? dayTime(d.executedAt) : ''}{d.removed ? ` · ${d.removed.total} records${d.removed.filesRemoved ? ' and the stored files' : ''}` : ''}</span> : d.status === 'cancelled' ? <span className="text-[#86948a]">Cancelled by the owner</span> : <span className="text-[#ffb4ab]">Failed: {d.error}. Nothing was removed.</span>}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
