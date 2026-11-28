import React, { useState } from 'react';
import { Landmark, RefreshCw } from 'lucide-react';
import { useLive } from '../employee/live/liveApi';

interface BankLink { id: string; institutionName: string | null; status: string; lastSyncAt: string | null; lastError: string | null; lastAdded: number | null }
interface BankLinksData { configured: boolean; canManage: boolean; links: BankLink[] }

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

/** The company's real bank connections: connect a bank on its own sign-in page, fetch the latest payments, or remove a connection. */
export const LiveBankLinks: React.FC<{ workspaceId: string | null }> = ({ workspaceId }) => {
  const live = useLive<BankLinksData | null>(() => (workspaceId ? call<BankLinksData>(`/api/bank-links?workspaceId=${encodeURIComponent(workspaceId)}`) : Promise.resolve(null)), [workspaceId], 60_000);
  const d = live.data;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  // A connection that was started on the bank's page and is waiting for the person to say they finished.
  const [waitingFor, setWaitingFor] = useState<string | null>(null);

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key); setError(''); setMessage('');
    try { await work(); await live.reload(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(''); }
  };

  const connect = () => run('connect', async () => {
    // Opened first, in the click itself, so the browser does not block it as a pop-up.
    const page = window.open('', '_blank');
    try {
      const start = await call<{ linkId: string; hostedLinkUrl: string }>('/api/bank-links/link-token', 'POST', { workspaceId, redirect: `${window.location.origin}/` });
      if (page) page.location.href = start.hostedLinkUrl; else window.open(start.hostedLinkUrl, '_blank');
      setWaitingFor(start.linkId);
      setMessage('Sign in to your bank on the page that opened, then come back and press "I have finished connecting".');
    } catch (e) { page?.close(); throw e; }
  });

  const finish = () => run('finish', async () => {
    const done = await call<{ connected: boolean; synced: { added: number } | null }>(`/api/bank-links/${waitingFor}/complete`, 'POST', { workspaceId });
    if (done.connected) { setWaitingFor(null); setMessage(`Bank connected${done.synced ? `. ${done.synced.added} payment${done.synced.added === 1 ? '' : 's'} fetched.` : '.'}`); } else setMessage('The bank was not connected yet. Finish signing in on the bank\'s page, then try again.');
  });

  return (
    <div id="real-bank-connections" className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2"><Landmark className="w-4 h-4 text-[#4edea3]" />Bank Connections</h2>
          <p className="text-[11px] text-[#86948a]">Real connections. You choose your bank and sign in on the bank&apos;s own page, and Refay Management never sees your bank password. New transactions arrive as evidence under Payments &amp; Bank Feeds; nothing is posted to the books until finance matches it.</p>
        </div>
        {d?.canManage && d.configured && (
          <button type="button" disabled={!!busy} onClick={() => void connect()} className="h-9 px-4 shrink-0 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded-md text-xs font-semibold disabled:opacity-60">{busy === 'connect' ? 'Opening…' : 'Connect a bank'}</button>
        )}
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#0b1326] p-3 text-xs text-[#86948a]">Open a company workspace to connect its banks.</div>}
      {(error || live.error) && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error || live.error}</div>}
      {message && <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-2 text-xs text-[#4edea3]">{message}</div>}
      {d && !d.configured && <div className="rounded-lg border border-[#f0b44d]/30 bg-[#f0b44d]/10 px-4 py-2 text-xs text-[#f0d79b]">Bank connections have not been set up on this server yet. Ask your administrator.</div>}
      {d && d.configured && !d.canManage && <p className="text-[11px] text-[#86948a]">Only people allowed to manage integrations can connect or remove a bank.</p>}
      {waitingFor && (
        <button type="button" disabled={!!busy} onClick={() => void finish()} className="h-8 px-3 bg-[#adc6ff]/15 border border-[#adc6ff]/30 text-[#adc6ff] rounded text-xs font-semibold disabled:opacity-60">{busy === 'finish' ? 'Checking…' : 'I have finished connecting'}</button>
      )}

      {d && d.links.length === 0 && <p className="rounded-lg border border-dashed border-[#222a3d] p-4 text-center text-xs text-[#86948a]">No bank is connected yet.</p>}
      <div className="space-y-2">
        {(d?.links ?? []).map((l) => (
          <div key={l.id} className="p-3 bg-[#0b1326] border border-[#222a3d] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-xs"><span className="font-semibold text-white">{l.institutionName ?? 'Bank'}</span>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${l.status === 'active' ? 'bg-[#4edea3]/10 text-[#4edea3] border-[#4edea3]/20' : 'bg-[#f0b44d]/10 text-[#f0d79b] border-[#f0b44d]/30'}`}>{l.status === 'active' ? 'connected' : 'sign in again'}</span></div>
              <div className="text-[11px] text-[#86948a] mt-0.5">{l.lastSyncAt ? `Last fetched ${new Date(l.lastSyncAt).toLocaleString()}${l.lastAdded !== null ? ` • ${l.lastAdded} new` : ''}` : 'Not fetched yet'}</div>
              {l.status !== 'active' && <div className="text-[11px] text-[#f0d79b] mt-0.5">{l.lastError ?? 'This bank needs you to sign in again.'} Remove it and connect again.</div>}
            </div>
            <div className="flex gap-2">
              {l.status === 'active' && (
                <button type="button" disabled={!!busy} onClick={() => void run(`s${l.id}`, async () => { const r = await call<{ added: number }>(`/api/bank-links/${l.id}/sync`, 'POST', { workspaceId }); setMessage(`${r.added} new payment${r.added === 1 ? '' : 's'}.`); })} className="h-8 px-3 bg-[#171f33] border border-[#2d3449] text-[#dae2fd] rounded text-xs flex items-center gap-1.5 disabled:opacity-60"><RefreshCw className="w-3 h-3" />{busy === `s${l.id}` ? 'Fetching…' : 'Fetch latest payments'}</button>
              )}
              {d?.canManage && (
                <button type="button" disabled={!!busy} onClick={() => { if (window.confirm(`Remove ${l.institutionName ?? 'this bank'}? Payments already fetched stay on record.`)) void run(`d${l.id}`, async () => { await call(`/api/bank-links/${l.id}/disconnect`, 'POST', { workspaceId }); setMessage('Bank removed.'); }); }} className="h-8 px-3 bg-[#171f33] border border-[#ff7886]/40 text-[#ffb4ab] rounded text-xs disabled:opacity-60">Remove</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
