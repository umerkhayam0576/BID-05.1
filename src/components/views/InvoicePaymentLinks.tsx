import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Send, X } from 'lucide-react';

/**
 * Payment links for one invoice. Finance makes a Stripe page here, or pastes the link of any other gateway; the client pays by whatever
 * means that page offers, and the payment lands on the invoice by itself when the gateway reports it.
 */
interface PaymentLink {
  id: string;
  provider: 'stripe' | 'other';
  url: string;
  label: string | null;
  amount: string | null;
  currency: string;
  status: 'active' | 'paid' | 'cancelled';
  sentAt: string | null;
}
interface LinkSummary { invoiceNumber: string; currency: string; total: string; paid: string; owing: string; stripeAvailable: boolean; links: PaymentLink[] }

const field = 'bg-[#080d18] border border-[#2b3851] rounded px-2 py-1.5 text-xs text-white placeholder:text-[#86948a]';
const button = 'px-2.5 py-1.5 rounded border border-[#2b3851] text-xs text-white hover:bg-[#222a3d] disabled:opacity-50';

async function call<T>(workspaceId: string, path: string, method: 'GET' | 'POST' = 'GET', body?: object): Promise<T> {
  const response = await fetch(`/api/finance${path}${method === 'GET' ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, {
    method, credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify({ workspaceId, ...body }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((payload as { error?: string }).error || `Request failed (${response.status})`);
  return payload as T;
}

export function InvoicePaymentLinks({ workspaceId, invoiceNumber, onClose }: { workspaceId: string; invoiceNumber: string; onClose: () => void }) {
  const [summary, setSummary] = useState<LinkSummary | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ provider: 'other' as 'stripe' | 'other', url: '', label: '', amount: '' });
  const base = `/company/invoices/${encodeURIComponent(invoiceNumber)}/payment-links`;

  const load = useCallback(async () => {
    try { setSummary(await call<LinkSummary>(workspaceId, base)); setError(''); } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the payment links.'); }
  }, [workspaceId, base]);
  useEffect(() => { void load(); }, [load]);

  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(''); setMessage('');
    try { setMessage(await work()); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.'); } finally { setBusy(false); }
  };

  const create = (event: React.FormEvent) => {
    event.preventDefault();
    void act(async () => {
      await call(workspaceId, base, 'POST', { provider: form.provider, url: form.provider === 'other' ? form.url : undefined, label: form.label || undefined, amount: form.amount || undefined });
      setForm({ ...form, url: '', label: '', amount: '' });
      return 'Payment link added. Send it to the client when you are ready.';
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-label={`Payment links for invoice ${invoiceNumber}`}>
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#2b3851] bg-[#0b1220] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2"><Link2 className="w-4 h-4" /> Payment links · {invoiceNumber}</h3>
            {summary && <p className="text-[11px] text-[#86948a] mt-1">Total {summary.total} {summary.currency} · paid {summary.paid} · <span className="text-white">{summary.owing} {summary.currency} left</span></p>}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="text-[#86948a] hover:text-white"><X className="w-4 h-4" /></button>
        </div>
        <p className="text-[11px] text-[#86948a]">The client opens the payment link directly—no portal navigation. Stripe offers the payment methods enabled for your account and available to the client, including Apple Pay where supported. When Stripe confirms payment, it is recorded here automatically and the team and client are notified.</p>
        {error && <p role="alert" className="text-xs text-[#ffb4ab]">{error}</p>}
        {message && <p role="status" className="text-xs text-[#4edea3]">{message}</p>}

        {summary && summary.links.length === 0 && <p className="text-xs text-[#86948a]">No payment links yet.</p>}
        <ul className="space-y-2">
          {summary?.links.map((link) => (
            <li key={link.id} className="rounded-lg bg-[#080d18] p-3 text-xs text-[#bbcabf] space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><span className="font-semibold text-white">{link.label || (link.provider === 'stripe' ? 'Stripe page' : 'Gateway link')}</span>{link.amount ? ` · ${link.amount} ${link.currency}` : ' · whatever is owing'} · <span className={link.status === 'active' ? 'text-[#adc6ff]' : link.status === 'paid' ? 'text-[#4edea3]' : 'text-[#f0b44d]'}>{link.status}</span>{link.sentAt ? ` · sent ${link.sentAt.slice(0, 10)}` : ''}</span>
                {link.status === 'active' && (
                  <span className="flex gap-1.5">
                    <button type="button" disabled={busy} className={button} onClick={() => void act(async () => { const result = await call<{ queued: number; texts: number }>(workspaceId, `/company/payment-links/${link.id}/send`, 'POST', {}); return `Sent to ${result.queued} address${result.queued === 1 ? '' : 'es'}${result.texts ? ` and ${result.texts} text${result.texts === 1 ? '' : 's'}` : ''}.`; })}><Send className="w-3 h-3 inline mr-1" />Send to client</button>
                    <button type="button" disabled={busy} className={button} onClick={() => void act(async () => { await call(workspaceId, `/company/payment-links/${link.id}/cancel`, 'POST', {}); return 'Link switched off.'; })}>Switch off</button>
                  </span>
                )}
              </div>
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="block break-all text-[#adc6ff] underline">{link.url}</a>
            </li>
          ))}
        </ul>

        {summary && Number(summary.owing) > 0 && (
          <form onSubmit={create} className="space-y-2 border-t border-[#222a3d] pt-3">
            <h4 className="text-xs font-semibold text-white">Add a payment link</h4>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Link type" className={field} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as 'stripe' | 'other' })}>
                <option value="other">Link from another gateway</option>
                {summary.stripeAvailable && <option value="stripe">Make a Stripe page</option>}
              </select>
              <input aria-label="Label" className={`${field} flex-1 min-w-[8rem]`} placeholder="Label, e.g. Deposit" maxLength={120} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
              <input aria-label="Amount" className={`${field} w-32`} inputMode="decimal" placeholder={`Amount (${summary.owing})`} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </div>
            {form.provider === 'other' && <input aria-label="Payment link address" required className={`${field} w-full`} placeholder="https://… (the link from your payment gateway)" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />}
            <button type="submit" disabled={busy} className={button}>Add link</button>
          </form>
        )}
      </div>
    </div>
  );
}
