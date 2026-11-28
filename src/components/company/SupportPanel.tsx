import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';

interface Req { id: string; subject: string; category: string; status: 'open' | 'answered' | 'closed'; by: string; mine: boolean; lastMessageAt: string; newReply: boolean }
interface Detail { id: string; subject: string; category: string; status: Req['status']; by: string; createdAt: string; messages: Array<{ id: string; fromPlatform: boolean; author: string; body: string; createdAt: string }> }

const field = 'w-full rounded-md border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-white placeholder:text-[#64748b] focus:border-[#4edea3] focus:outline-none';
const primary = 'rounded-md bg-[#4edea3] px-3 py-2 text-sm font-semibold text-[#003824] hover:brightness-110 disabled:opacity-50';
const quiet = 'rounded-md border border-[#334155] px-3 py-2 text-sm text-[#dae2fd] hover:bg-[#171f33] disabled:opacity-50';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const STATUS: Record<Req['status'], string> = { open: 'Waiting for support', answered: 'Support replied', closed: 'Closed' };

async function call<T>(workspaceId: string, path: string, method: 'GET' | 'POST' = 'GET', body?: object): Promise<T> {
  const url = `/api/support-requests${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`;
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify({ workspaceId, ...body }) : undefined });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error((payload && payload.error) || `Request failed (${response.status})`);
  return payload as T;
}

/** Ask Refay Management for help, and read the replies. Everyone in the company sees their own requests; owners and admins see all of the company's. */
export function SupportPanel({ workspaceId }: { workspaceId: string }) {
  const list = useLive(() => call<{ requests: Req[]; seesAll: boolean }>(workspaceId, ''), [workspaceId], 60_000);
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useLive(() => (openId ? call<Detail>(workspaceId, `/${openId}`) : Promise.resolve(null)), [workspaceId, openId], 30_000);
  const [form, setForm] = useState({ subject: '', category: 'question', body: '' });
  const [writing, setWriting] = useState(false);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError(''); setNote('');
    try { await work(); await Promise.all([list.reload(), detail.reload()]); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };
  const requests = list.data?.requests ?? [];
  const d = detail.data;

  return (
    <section className="space-y-5 rounded-xl border border-[#222a3d] bg-[#0f172a] p-5" aria-label="Help and support">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#dae2fd]">Help &amp; support</h2>
          <p className="mt-1 text-sm text-[#86948a]">Ask Refay Management a question or report a problem. You get the reply here, in your notification bell and by email.</p>
        </div>
        {!writing && <button type="button" className={primary} onClick={() => { setWriting(true); setOpenId(null); setNote(''); }}>New request</button>}
      </div>
      {error && <p role="alert" className="rounded-md border border-[#93000a] bg-[#93000a]/20 px-3 py-2 text-sm text-[#ffb4ab]">{error}</p>}
      {note && <p role="status" className="rounded-md border border-[#4edea3]/40 bg-[#4edea3]/10 px-3 py-2 text-sm text-[#4edea3]">{note}</p>}

      {writing && (
        <form className="space-y-3 rounded-lg border border-[#334155] p-4" onSubmit={(e) => {
          e.preventDefault();
          void act(async () => { const r = await call<{ id: string }>(workspaceId, '', 'POST', form); setForm({ subject: '', category: 'question', body: '' }); setWriting(false); setOpenId(r.id); setNote('Sent. We will reply here.'); });
        }}>
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <label className="block text-xs text-[#86948a]">Subject<input className={field} value={form.subject} maxLength={150} onChange={(e) => setForm({ ...form, subject: e.target.value })} aria-label="Subject" placeholder="What do you need help with?" /></label>
            <label className="block text-xs text-[#86948a]">Kind
              <select className={field} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} aria-label="Kind of request"><option value="question">A question</option><option value="problem">Something is not working</option><option value="billing">Billing or my plan</option><option value="other">Something else</option></select>
            </label>
          </div>
          <label className="block text-xs text-[#86948a]">Tell us more<textarea className={`${field} min-h-28`} value={form.body} maxLength={2000} onChange={(e) => setForm({ ...form, body: e.target.value })} aria-label="Message" placeholder="What happened, and what did you expect? Do not include passwords." /></label>
          <div className="flex gap-2"><button type="submit" className={primary} disabled={busy || form.subject.trim().length < 3 || !form.body.trim()}>{busy ? 'Sending…' : 'Send request'}</button><button type="button" className={quiet} onClick={() => setWriting(false)}>Cancel</button></div>
        </form>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_1fr]">
        <div>
          {list.loading && !list.data ? <p className="text-sm text-[#86948a]">Loading…</p> : requests.length === 0 ? <p className="rounded-lg border border-dashed border-[#334155] p-4 text-sm text-[#86948a]">No requests yet.</p> : (
            <ul className="divide-y divide-[#222a3d] overflow-hidden rounded-lg border border-[#222a3d]">
              {requests.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => { setOpenId(r.id); setWriting(false); setReply(''); setNote(''); }} className={`block w-full px-3 py-2 text-left hover:bg-[#171f33] ${openId === r.id ? 'bg-[#171f33]' : ''}`}>
                    <div className="text-sm text-white">{r.newReply && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[#4edea3] align-middle" aria-label="New reply" />}{r.subject}</div>
                    <div className="text-xs text-[#86948a]">{STATUS[r.status]}{list.data?.seesAll && !r.mine ? ` · ${r.by}` : ''} · {when(r.lastMessageAt)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          {!openId ? null : !d ? <p className="text-sm text-[#86948a]">Loading…</p> : (
            <div className="space-y-3 rounded-lg border border-[#222a3d] p-4" aria-label="Request">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><h3 className="text-base font-semibold text-white">{d.subject}</h3><div className="text-xs text-[#86948a]">{STATUS[d.status]} · asked by {d.by}</div></div>
                <button type="button" className={quiet} disabled={busy} onClick={() => void act(async () => { await call(workspaceId, `/${d.id}/${d.status === 'closed' ? 'reopen' : 'close'}`, 'POST', {}); })}>{d.status === 'closed' ? 'Reopen' : 'Close request'}</button>
              </div>
              <ol className="space-y-2">
                {d.messages.map((m) => (
                  <li key={m.id} className={`rounded-md border px-3 py-2 text-sm ${m.fromPlatform ? 'border-[#4edea3]/40 bg-[#4edea3]/5' : 'border-[#222a3d] bg-[#0b1326]'}`}>
                    <div className="mb-1 text-[11px] text-[#86948a]">{m.author} · {when(m.createdAt)}</div>
                    <div className="whitespace-pre-wrap text-[#dae2fd]">{m.body}</div>
                  </li>
                ))}
              </ol>
              <div className="space-y-2">
                <textarea className={`${field} min-h-20`} value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} aria-label="Your reply" placeholder={d.status === 'closed' ? 'Replying reopens this request' : 'Write a reply'} />
                <button type="button" className={primary} disabled={busy || !reply.trim()} onClick={() => void act(async () => { await call(workspaceId, `/${d.id}/reply`, 'POST', { body: reply }); setReply(''); })}>{busy ? 'Sending…' : 'Send reply'}</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
