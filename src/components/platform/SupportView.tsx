import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, dayTime, platformCall } from './platformApi';
import { Badge, card, Empty, Heading, input, Loading, Notice, primaryButton, quietButton } from './ui';

interface Row { id: string; subject: string; category: string; status: 'open' | 'answered' | 'closed'; companyId: string; company: string; by: string; lastMessageAt: string; unread: boolean }
interface Thread { id: string; subject: string; category: string; status: Row['status']; companyId: string; company: string; by: string; byEmail: string | null; createdAt: string; messages: Array<{ id: string; fromPlatform: boolean; author: string; body: string; createdAt: string }> }
type Filter = 'open' | 'answered' | 'closed' | 'all';

/** Help requests from companies. Anyone on the platform team can answer. The company sees replies as "Refay Management support", never a staff name. */
export function SupportView({ onOpenCompany }: { onOpenCompany: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useLive(() => platformCall<{ counts: { waiting: number }; tickets: Row[] }>(`/support?status=${filter}`), [filter], 30_000);
  const one = useLive(() => (openId ? platformCall<Thread>(`/support/${openId}`) : Promise.resolve(null)), [openId], 20_000);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setFailure('');
    try { await work(); announceChange(); await Promise.all([list.reload(), one.reload()]); } catch (e) { setFailure(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };
  const FILTERS: Array<[Filter, string]> = [['open', 'Waiting for us'], ['answered', 'Answered'], ['closed', 'Closed'], ['all', 'All']];
  const thread = one.data;

  return (
    <div className="space-y-5">
      <Heading title="Support requests" note="Questions and problems that companies send you. Reply here; they see it in their notification bell and by email as Refay Management support." />
      {failure && <Notice kind="error">{failure}</Notice>}
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Request filter">
        {FILTERS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={filter === key} onClick={() => { setFilter(key); setOpenId(null); }} className={`rounded-full border px-3 py-1 text-xs ${filter === key ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#2d3449] text-[#dae2fd]'}`}>{label}{key === 'open' && list.data ? ` (${list.data.counts.waiting})` : ''}</button>)}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_1fr]">
        <div>
          {list.loading && !list.data ? <Loading what="the requests" /> : !list.data || list.data.tickets.length === 0 ? <Empty>No requests here.</Empty> : (
            <ul className={`${card} divide-y divide-[#2d3449] overflow-hidden`}>
              {list.data.tickets.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => { setOpenId(t.id); setReply(''); }} className={`block w-full px-4 py-3 text-left hover:bg-[#171f33] ${openId === t.id ? 'bg-[#171f33]' : ''}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 text-sm text-[#dae2fd]">{t.unread && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[#4edea3] align-middle" aria-label="New" />}<span className="font-medium text-white">{t.subject}</span></div>
                      <Badge status={t.status === 'open' ? 'pending' : t.status === 'answered' ? 'active' : 'cancelled'} />
                    </div>
                    <div className="mt-0.5 text-xs text-[#86948a]">{t.company} · {t.by} · {dayTime(t.lastMessageAt)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          {!openId ? <Empty>Choose a request to read it and reply.</Empty> : !thread ? <Loading what="the request" /> : (
            <section className={`${card} space-y-4 p-4`} aria-label="Request">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white">{thread.subject}</h2>
                  <div className="text-xs text-[#86948a]"><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(thread.companyId)}>{thread.company}</button> · {thread.by}{thread.byEmail ? ` (${thread.byEmail})` : ''} · {thread.category}</div>
                </div>
                <button type="button" className={quietButton} disabled={busy} onClick={() => void act(async () => { await platformCall(`/support/${thread.id}/${thread.status === 'closed' ? 'reopen' : 'close'}`, 'POST', {}); })}>{thread.status === 'closed' ? 'Reopen' : 'Close request'}</button>
              </div>
              <ol className="space-y-3">
                {thread.messages.map((m) => (
                  <li key={m.id} className={`rounded-lg border px-3 py-2 text-sm ${m.fromPlatform ? 'border-[#4edea3]/40 bg-[#4edea3]/5' : 'border-[#2d3449] bg-[#0b1326]'}`}>
                    <div className="mb-1 text-[11px] text-[#86948a]">{m.fromPlatform ? `${m.author} (you)` : m.author} · {dayTime(m.createdAt)}</div>
                    <div className="whitespace-pre-wrap text-[#dae2fd]">{m.body}</div>
                  </li>
                ))}
              </ol>
              <div className="space-y-2">
                <textarea aria-label="Your reply" className={`${input} min-h-24`} value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} placeholder="Write your reply" />
                <button type="button" className={primaryButton} disabled={busy || reply.trim().length === 0} onClick={() => void act(async () => { await platformCall(`/support/${thread.id}/reply`, 'POST', { body: reply }); setReply(''); })}>{busy ? 'Sending…' : 'Send reply'}</button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
