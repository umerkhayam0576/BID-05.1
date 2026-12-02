import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';

interface Export { id: string; status: 'working' | 'ready' | 'failed' | 'expired'; bytes: number | null; createdAt: string; expiresAt: string | null; downloadedAt: string | null; error: string | null }
interface State {
  companyName: string; canAct: boolean; graceDays: number; keepDays: number; exports: Export[];
  deletion: { id: string; requestedAt: string; scheduledFor: string; onHold: boolean; reason: string | null } | null;
}

const field = 'w-full rounded-md border border-[#334155] bg-[#0b1326] px-3 py-2 text-sm text-white placeholder:text-[#64748b] focus:border-[#4edea3] focus:outline-none';
const primary = 'rounded-md bg-[#4edea3] px-3 py-2 text-sm font-semibold text-[#003824] hover:brightness-110 disabled:opacity-50';
const quiet = 'rounded-md border border-[#334155] px-3 py-2 text-sm text-[#dae2fd] hover:bg-[#171f33] disabled:opacity-50';
const danger = 'rounded-md border border-[#93000a] bg-[#93000a]/30 px-3 py-2 text-sm font-semibold text-[#ffb4ab] hover:bg-[#93000a]/50 disabled:opacity-50';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

async function call<T>(workspaceId: string, path: string, method: 'GET' | 'POST' = 'GET', body?: object): Promise<T> {
  const url = `/api/data-rights${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`;
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify({ workspaceId, ...body }) : undefined });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error((payload && payload.error) || `Request failed (${response.status})`);
  return payload as T;
}

/** The company's rights over its own data: take a complete copy, or have the company and everything in it erased. Only the owner can act. */
export function YourDataPanel({ workspaceId }: { workspaceId: string }) {
  const live = useLive(() => call<State>(workspaceId, ''), [workspaceId], 5_000);
  const [password, setPassword] = useState('');
  const [askingCopy, setAskingCopy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const act = async (work: () => Promise<string | void>) => {
    setBusy(true); setError(''); setNote('');
    try { const message = await work(); if (message) setNote(message); setPassword(''); await live.reload(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };

  const d = live.data;
  if (live.loading && !d) return <p className="text-sm text-[#86948a]">Loading…</p>;
  if (!d) return <p role="alert" className="text-sm text-[#ffb4ab]">{live.error || 'Could not load this page.'}</p>;
  const working = d.exports.some((e) => e.status === 'working');

  return (
    <section className="space-y-6 rounded-xl border border-[#222a3d] bg-[#0f172a] p-5" aria-label="Your data">
      <div>
        <h2 className="text-lg font-bold text-[#dae2fd]">Your data</h2>
        <p className="mt-1 text-sm text-[#86948a]">Your company&apos;s records belong to you. You can take a complete copy at any time, and you can have the company and everything in it erased.</p>
      </div>
      {error && <p role="alert" className="rounded-md border border-[#93000a] bg-[#93000a]/20 px-3 py-2 text-sm text-[#ffb4ab]">{error}</p>}
      {note && <p role="status" className="rounded-md border border-[#4edea3]/40 bg-[#4edea3]/10 px-3 py-2 text-sm text-[#4edea3]">{note}</p>}
      {!d.canAct && <p className="rounded-md border border-[#334155] px-3 py-2 text-sm text-[#86948a]">Only the owner of the company can take a copy or delete it. {d.deletion ? 'A deletion is scheduled: see below.' : ''}</p>}

      {d.deletion && (
        <div role="alert" className="space-y-2 rounded-lg border border-[#93000a] bg-[#93000a]/15 p-4">
          <div className="text-sm font-semibold text-[#ffb4ab]">{d.companyName} will be permanently deleted on {day(d.deletion.scheduledFor)}</div>
          <p className="text-sm text-[#dae2fd]">Until then everything works as normal. {d.deletion.onHold ? 'The deletion is on hold for now; it will not run until the hold is lifted.' : 'Take a copy of your data first if you want one.'}</p>
          {d.canAct && (cancelling ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-[#86948a]">Your password<input type="password" autoComplete="current-password" className={`${field} mt-1 w-56`} value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Your password to cancel" /></label>
              <button type="button" className={primary} disabled={busy || !password} onClick={() => void act(async () => { await call(workspaceId, '/deletion/cancel', 'POST', { password }); setCancelling(false); return 'The deletion was cancelled. Nothing was removed.'; })}>Keep my company</button>
              <button type="button" className={quiet} onClick={() => setCancelling(false)}>Back</button>
            </div>
          ) : <button type="button" className={primary} onClick={() => setCancelling(true)}>Cancel the deletion</button>)}
        </div>
      )}

      {d.canAct && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Take a copy of your data</h3>
              <p className="text-sm text-[#86948a]">One ZIP with every record as a spreadsheet file and every stored file. Passwords, sign-in tokens and connection secrets are not included. It is kept for {d.keepDays} days for you to download.</p>
            </div>
            {!askingCopy && <button type="button" className={quiet} disabled={working || busy} onClick={() => setAskingCopy(true)}>{working ? 'A copy is being made…' : 'Make a copy'}</button>}
          </div>
          {askingCopy && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-[#86948a]">Your password<input type="password" autoComplete="current-password" className={`${field} mt-1 w-56`} value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Your password to make a copy" /></label>
              <button type="button" className={primary} disabled={busy || !password} onClick={() => void act(async () => { await call(workspaceId, '/exports', 'POST', { password }); setAskingCopy(false); return 'Making your copy. It appears below when it is ready: it can take a few minutes.'; })}>Start</button>
              <button type="button" className={quiet} onClick={() => { setAskingCopy(false); setPassword(''); }}>Cancel</button>
            </div>
          )}
          {d.exports.length > 0 && (
            <ul className="divide-y divide-[#222a3d] overflow-hidden rounded-lg border border-[#222a3d]">
              {d.exports.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="text-[#dae2fd]">{when(e.createdAt)} <span className="ml-2 text-xs text-[#86948a]">{e.status === 'ready' ? `${e.bytes !== null ? size(e.bytes) : ''} · available until ${e.expiresAt ? day(e.expiresAt) : ''}` : e.status === 'working' ? 'being made…' : e.status === 'expired' ? 'expired and removed' : e.error ?? 'failed'}</span></div>
                  {e.status === 'ready' && <a className="text-[#4edea3] underline-offset-2 hover:underline" href={`/api/data-rights/exports/${e.id}/download?workspaceId=${encodeURIComponent(workspaceId)}`} download>Download</a>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {d.canAct && !d.deletion && (
        <div className="space-y-3 rounded-lg border border-[#93000a]/60 p-4">
          <h3 className="text-sm font-semibold text-[#ffb4ab]">Delete this company</h3>
          <p className="text-sm text-[#dae2fd]">This permanently erases {d.companyName} and everything in it: projects, clients, finance records, HR records, files and messages. There is a waiting period of {d.graceDays} days. During it everything keeps working and you can cancel. After it, nothing can be recovered.</p>
          <p className="text-xs text-[#86948a]">What stays: invoices Refay Management has sent your company (they are our accounting records), and a note that the deletion happened. People&apos;s sign-in accounts stay because a person may belong to other companies. Backups made earlier are removed as they age out.</p>
          {!deleting ? <button type="button" className={danger} onClick={() => setDeleting(true)}>Delete this company…</button> : (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ scheduledFor: string }>(workspaceId, '/deletion', 'POST', { password, confirmName, reason }); setDeleting(false); setConfirmName(''); setReason(''); return `Scheduled. ${d.companyName} will be deleted on ${day(r.scheduledFor)} unless you cancel.`; }); }}>
              <label className="block text-xs text-[#86948a]">Type the company name to confirm: <strong className="text-[#dae2fd]">{d.companyName}</strong>
                <input className={`${field} mt-1`} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} aria-label="Company name" autoComplete="off" /></label>
              <label className="block text-xs text-[#86948a]">Why are you leaving? (optional)
                <input className={`${field} mt-1`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Reason" /></label>
              <label className="block text-xs text-[#86948a]">Your password
                <input type="password" autoComplete="current-password" className={`${field} mt-1 w-64`} value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Your password to delete" /></label>
              <div className="flex gap-2"><button type="submit" className={danger} disabled={busy || !password || confirmName.trim().toLowerCase() !== d.companyName.trim().toLowerCase()}>Schedule the deletion</button><button type="button" className={quiet} onClick={() => { setDeleting(false); setPassword(''); }}>Cancel</button></div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
