import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, money, platformCall } from './platformApi';
import { Badge, card, Empty, Field, Heading, input, Loading, Notice, primaryButton, quietButton, Stat, TableWrap, td, th } from './ui';

interface Invoice {
  id: string; number: string; companyId: string; company: string; plan: string; periodStart: string; periodEnd: string; amount: string; currency: string; status: 'open' | 'paid' | 'void';
  overdue: boolean; daysLate: number; issuedOn: string; dueOn: string; paidOn: string | null; paymentMethod: string | null; paymentReference: string | null; voidReason: string | null; lastSentAt: string | null;
}
interface Money { currency: string; amount: string }
interface Billing {
  autoBilling: boolean; dueDays: number; paymentInstructions: string;
  summary: { outstanding: Money[]; overdue: Money[]; overdueCount: number; openCount: number; paidLast30Days: Money[] };
  invoices: Invoice[];
  upcoming: Array<{ companyId: string; company: string; plan: string; amount: string; currency: string; periodStart: string; periodEnd: string; canInvoiceNow: boolean }>;
  trials: Array<{ companyId: string; company: string; plan: string; trialEndsOn: string; ended: boolean }>;
}
type Filter = 'all' | 'open' | 'overdue' | 'paid' | 'void';

const lines = (rows: Money[]) => rows.length ? rows.map((m) => money(m.amount, m.currency)).join(' · ') : '0';

/** What Refay Management bills each company for its plan: what is owed and overdue, what comes next, and recording payments. It records; it never charges a card. */
export function BillingView({ canEdit, onOpenCompany }: { canEdit: boolean; onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useLive(() => platformCall<Billing>('/billing'), [], 60_000);
  const [filter, setFilter] = useState<Filter>('open');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');
  const [paying, setPaying] = useState<string | null>(null);
  const [pay, setPay] = useState({ paidOn: '', method: 'Bank transfer', reference: '' });
  const [howToPay, setHowToPay] = useState<string | null>(null);

  const run = async (key: string, work: () => Promise<string>) => {
    setBusy(key); setNote(''); setFailure('');
    try { setNote(await work()); announceChange(); await reload(); } catch (e) { setFailure(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(''); }
  };

  if (loading && !data) return <Loading what="the billing" />;
  if (!data) return <Notice kind="error">{error || 'Could not load the billing'}</Notice>;
  const shown = data.invoices.filter((i) => filter === 'all' || (filter === 'overdue' ? i.overdue : i.status === filter));
  const FILTERS: Array<[Filter, string]> = [['open', 'Open'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Cancelled'], ['all', 'All']];

  return (
    <div className="space-y-6">
      <Heading title="Billing" note="What you bill each company for its plan, and what has been paid. This records invoices and payments you receive; it does not charge a card. Each company's owners can be emailed the invoice."
        actions={canEdit ? <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => void run('auto', async () => { await platformCall('/settings/auto-billing', 'PUT', { enabled: !data.autoBilling }); return data.autoBilling ? 'Automatic billing is off.' : 'Automatic billing is on.'; })}>{data.autoBilling ? 'Turn automatic billing off' : 'Turn automatic billing on'}</button> : undefined} />
      {failure && <Notice kind="error">{failure}</Notice>}
      {note && <Notice kind="good">{note}</Notice>}
      <Notice kind={data.autoBilling ? 'good' : 'info'}>{data.autoBilling ? `Automatic billing is ON: once a day it creates invoices coming up within a week, turns an invoiced trial into a paying subscription, and marks a subscription past due when an invoice is a week overdue.` : `Automatic billing is OFF: nothing is created or changed on its own. You create, send and mark invoices here. Invoices fall due ${data.dueDays} days after they are issued.`}</Notice>

      <section className={`${card} space-y-2 p-4`}>
        <h2 className="text-sm font-semibold text-white">How companies pay you</h2>
        <p className="text-xs text-[#86948a]">Bank details or a payment link. It appears on every invoice, in the invoice email, and on each company&apos;s Plan &amp; billing page.</p>
        <textarea aria-label="How companies pay" className={`${input} min-h-24`} value={howToPay ?? data.paymentInstructions} maxLength={1000} disabled={!canEdit} onChange={(e) => setHowToPay(e.target.value)} placeholder="Bank name, account number, and a note to use the invoice number as the reference" />
        {canEdit && howToPay !== null && howToPay !== data.paymentInstructions && <div className="flex gap-2"><button type="button" className={primaryButton} disabled={Boolean(busy)} onClick={() => void run('how', async () => { await platformCall('/settings/payment-instructions', 'PUT', { text: howToPay }); setHowToPay(null); return 'Saved. New invoices and emails use it.'; })}>Save</button><button type="button" className={quietButton} onClick={() => setHowToPay(null)}>Undo</button></div>}
      </section>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Owed now" value={lines(data.summary.outstanding)} sub={`${data.summary.openCount} open invoice${data.summary.openCount === 1 ? '' : 's'}`} />
        <Stat label="Overdue" value={data.summary.overdueCount} tone={data.summary.overdueCount ? 'bad' : 'good'} sub={data.summary.overdueCount ? lines(data.summary.overdue) : 'Nothing is overdue'} />
        <Stat label="Paid in the last 30 days" value={lines(data.summary.paidLast30Days)} tone="good" />
      </div>

      {(data.upcoming.length > 0 || data.trials.length > 0) && (
        <section className="grid gap-4 lg:grid-cols-2">
          <div>
            <h2 className="mb-2 text-sm font-semibold text-white">Coming up (next 30 days)</h2>
            {data.upcoming.length === 0 ? <Empty>Nothing to invoice soon.</Empty> : (
              <ul className={`${card} divide-y divide-[#2d3449]`}>
                {data.upcoming.map((u) => (
                  <li key={u.companyId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <div className="min-w-0"><button type="button" className="text-sm text-[#dae2fd] underline-offset-2 hover:underline" onClick={() => onOpenCompany(u.companyId)}>{u.company}</button><div className="text-xs text-[#86948a]">{u.plan} · {money(u.amount, u.currency)} · period from {u.periodStart}</div></div>
                    {canEdit && <button type="button" className={u.canInvoiceNow ? primaryButton : quietButton} disabled={!u.canInvoiceNow || Boolean(busy)} title={u.canInvoiceNow ? undefined : 'Not due yet'} onClick={() => void run(u.companyId, async () => { await platformCall(`/companies/${u.companyId}/invoices`, 'POST', {}); return `Invoice created for ${u.company}.`; })}>{u.canInvoiceNow ? 'Create invoice' : 'Not due yet'}</button>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h2 className="mb-2 text-sm font-semibold text-white">Trials ending</h2>
            {data.trials.length === 0 ? <Empty>No trials are ending.</Empty> : (
              <ul className={`${card} divide-y divide-[#2d3449]`}>
                {data.trials.map((t) => (
                  <li key={t.companyId} className="px-4 py-3"><button type="button" className="text-sm text-[#dae2fd] underline-offset-2 hover:underline" onClick={() => onOpenCompany(t.companyId)}>{t.company}</button><div className="text-xs text-[#86948a]">{t.plan} · {t.ended ? <span className="text-[#ffb95f]">trial ended {t.trialEndsOn}</span> : `trial ends ${t.trialEndsOn}`}</div></li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">Invoices</h2>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Invoice filter">
            {FILTERS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={filter === key} onClick={() => setFilter(key)} className={`rounded-full border px-3 py-1 text-xs ${filter === key ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#2d3449] text-[#dae2fd]'}`}>{label}</button>)}
          </div>
        </div>
        {shown.length === 0 ? <Empty>No invoices here.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>Invoice</th><th className={th}>Company</th><th className={th}>Period</th><th className={th}>Amount</th><th className={th}>Due</th><th className={th}>State</th><th className={th} /></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {shown.map((i) => (
                <tr key={i.id}>
                  <td className={`${td} whitespace-nowrap font-mono text-xs`}>{i.number}</td>
                  <td className={td}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(i.companyId)}>{i.company}</button><div className="text-xs text-[#86948a]">{i.plan}</div></td>
                  <td className={`${td} whitespace-nowrap text-xs text-[#86948a]`}>{i.periodStart} to {i.periodEnd}</td>
                  <td className={`${td} whitespace-nowrap`}>{money(i.amount, i.currency)}</td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{i.dueOn}{i.overdue && <div className="text-[#ffb4ab]">{i.daysLate} day{i.daysLate === 1 ? '' : 's'} late</div>}</td>
                  <td className={td}>
                    <Badge status={i.status === 'paid' ? 'active' : i.status === 'void' ? 'cancelled' : i.overdue ? 'past_due' : 'pending'} />
                    <div className="mt-0.5 text-[11px] text-[#86948a]">{i.status === 'paid' ? `Paid ${i.paidOn}${i.paymentMethod ? `, ${i.paymentMethod}` : ''}${i.paymentReference ? ` (${i.paymentReference})` : ''}` : i.status === 'void' ? i.voidReason : i.lastSentAt ? `Emailed ${i.lastSentAt.slice(0, 10)}` : 'Not emailed yet'}</div>
                  </td>
                  <td className={td}>
                    {canEdit && i.status === 'open' && (paying === i.id ? (
                      <div className="w-60 space-y-2">
                        <Field label="Date paid"><input type="date" className={input} value={pay.paidOn} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} aria-label="Date paid" /></Field>
                        <Field label="Method"><input className={input} value={pay.method} maxLength={40} onChange={(e) => setPay({ ...pay, method: e.target.value })} aria-label="Payment method" /></Field>
                        <Field label="Reference"><input className={input} value={pay.reference} maxLength={80} onChange={(e) => setPay({ ...pay, reference: e.target.value })} aria-label="Payment reference" /></Field>
                        <div className="flex gap-2"><button type="button" className={primaryButton} disabled={Boolean(busy)} onClick={() => void run(i.id, async () => { await platformCall(`/invoices/${i.id}/paid`, 'POST', { paidOn: pay.paidOn || undefined, method: pay.method, reference: pay.reference }); setPaying(null); return `${i.number} marked paid.`; })}>Mark paid</button><button type="button" className={quietButton} onClick={() => setPaying(null)}>Cancel</button></div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => void run(i.id, async () => { const r = await platformCall<{ sent: number }>(`/invoices/${i.id}/send`, 'POST', {}); return `${i.overdue ? 'Reminder' : 'Invoice'} queued for ${r.sent} owner${r.sent === 1 ? '' : 's'}.`; })}>{i.overdue ? 'Send reminder' : 'Email owners'}</button>
                        <button type="button" className={quietButton} onClick={() => { setPaying(i.id); setPay({ paidOn: '', method: 'Bank transfer', reference: '' }); }}>Mark paid</button>
                        <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => { const reason = window.prompt(`Why is ${i.number} being cancelled?`); if (reason) void run(i.id, async () => { await platformCall(`/invoices/${i.id}/void`, 'POST', { reason }); return `${i.number} cancelled.`; }); }}>Cancel invoice</button>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>
    </div>
  );
}
