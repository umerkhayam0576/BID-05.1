import { useEffect, useState } from 'react';
import { announceChange, day, dayTime, money, platformCall, useCompany, usePlans, type CompanyDetail, type SubscriptionStatus } from './platformApi';
import { Badge, card, dangerButton, Empty, Field, Heading, input, Loading, Notice, primaryButton, quietButton, Stat, td, th, TableWrap } from './ui';

const STATUSES: Array<{ key: SubscriptionStatus; label: string }> = [
  { key: 'active', label: 'Active (paying)' }, { key: 'trialing', label: 'On trial' }, { key: 'past_due', label: 'Past due (late)' }, { key: 'cancelled', label: 'Cancelled' },
];

const ACTION_LABEL: Record<string, string> = {
  'platform.company_approved': 'Approved', 'platform.company_rejected': 'Rejected', 'platform.company_suspended': 'Suspended', 'platform.company_reactivated': 'Reactivated', 'platform.subscription_created': 'Plan assigned', 'platform.subscription_changed': 'Plan or payment status changed',
};

/** Plan, price, status and renewal for one company. Records what the company pays; nothing is charged from here. */
function SubscriptionEditor({ company, canEdit, onSaved }: { company: CompanyDetail; canEdit: boolean; onSaved: () => void }) {
  const { data: planData } = usePlans();
  const sub = company.subscription;
  const [planId, setPlanId] = useState(sub?.planId ?? '');
  const [status, setStatus] = useState<SubscriptionStatus>(sub?.status ?? 'active');
  const [price, setPrice] = useState(sub?.priceAmount ?? '');
  const [renewsOn, setRenewsOn] = useState(sub?.renewsOn ?? '');
  const [trialEndsOn, setTrialEndsOn] = useState(sub?.trialEndsOn ?? '');
  const [note, setNote] = useState(sub?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setPlanId(sub?.planId ?? ''); setStatus(sub?.status ?? 'active'); setPrice(sub?.priceAmount ?? ''); setRenewsOn(sub?.renewsOn ?? ''); setTrialEndsOn(sub?.trialEndsOn ?? ''); setNote(sub?.note ?? '');
  }, [sub?.id, sub?.planId, sub?.status, sub?.priceAmount, sub?.renewsOn, sub?.trialEndsOn, sub?.note]);

  const plans = (planData?.plans ?? []).filter((p) => p.status === 'active' || p.id === sub?.planId);
  const chosen = plans.find((p) => p.id === planId);
  const planChanged = planId !== (sub?.planId ?? '');

  const save = async () => {
    setBusy(true); setMessage(null);
    try {
      await platformCall(`/companies/${company.id}/subscription`, 'PUT', {
        planId, status, note,
        // A different plan brings its own list price unless you type one; the same plan keeps the price the company already agreed to.
        ...(price !== '' && (!planChanged || price !== chosen?.priceAmount) ? { priceAmount: Number(price) } : {}),
        renewsOn: renewsOn || null, trialEndsOn: trialEndsOn || null,
      });
      setMessage({ kind: 'good', text: 'Saved.' });
      announceChange(); onSaved();
    } catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not save' }); } finally { setBusy(false); }
  };

  return (
    <section className={`${card} p-4`} aria-label="Subscription">
      <h2 className="mb-3 text-sm font-semibold text-white">Subscription</h2>
      {sub ? (
        <p className="mb-3 text-sm text-[#dae2fd]">
          <strong>{sub.planName}</strong> · <Badge status={sub.status} /> · {money(sub.priceAmount, sub.currency)} per {sub.billingInterval}
          {sub.seatLimit ? <> · {sub.seatsUsed ?? 0} of {sub.seatLimit} seats used{(sub.seatsUsed ?? 0) > sub.seatLimit ? <span className="text-[#ffb95f]"> (over the plan)</span> : null}</> : null}
          <span className="block text-xs text-[#86948a]">Since {day(sub.startedOn)}{sub.renewsOn ? ` · renews ${day(sub.renewsOn)}` : ''}{sub.cancelledOn ? ` · cancelled ${day(sub.cancelledOn)}` : ''}</span>
        </p>
      ) : <p className="mb-3 text-sm text-[#86948a]">This company is not on a plan yet.</p>}
      {!canEdit ? <Notice>Only a platform administrator can change a subscription.</Notice> : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Plan" hint={planChanged && chosen ? `List price ${money(chosen.priceAmount, chosen.currency)} per ${chosen.billingInterval}` : undefined}>
            <select className={input} value={planId} onChange={(e) => { setPlanId(e.target.value); setPrice(''); }}>
              <option value="">Choose a plan…</option>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.priceAmount, p.currency)} / {p.billingInterval}{p.status === 'retired' ? ' (retired)' : ''}</option>)}
            </select>
          </Field>
          <Field label="Status">
            <select className={input} value={status} onChange={(e) => setStatus(e.target.value as SubscriptionStatus)}>{STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
          </Field>
          <Field label="Agreed price (optional)" hint={sub ? `Now ${sub.priceAmount} ${sub.currency}. Leave empty to keep it.` : 'Leave empty to use the plan\'s price. Type a number for a special deal.'}>
            <input className={input} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={sub?.priceAmount ?? chosen?.priceAmount ?? '0.00'} />
          </Field>
          <Field label="Renews on"><input type="date" className={input} value={renewsOn} onChange={(e) => setRenewsOn(e.target.value)} /></Field>
          {status === 'trialing' && <Field label="Trial ends on" hint="Required for a trial."><input type="date" className={input} value={trialEndsOn} onChange={(e) => setTrialEndsOn(e.target.value)} /></Field>}
          <div className="sm:col-span-2"><Field label="Note"><input className={input} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: paid by bank transfer, invoice 2041" /></Field></div>
          <div className="flex items-center gap-3 sm:col-span-2">
            <button type="button" className={primaryButton} disabled={busy || !planId} onClick={() => void save()}>{busy ? 'Saving…' : sub ? 'Save changes' : 'Put on this plan'}</button>
            {message && <Notice kind={message.kind}>{message.text}</Notice>}
          </div>
        </div>
      )}
    </section>
  );
}

/** Suspend a company (everyone in it is shut out at once) or let it back in. Needs a reason to suspend; the owner is told. */
function StatusControls({ company, onChanged }: { company: CompanyDetail; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  const suspended = company.status === 'suspended';
  const canSuspend = company.status === 'active' || company.status === 'pending';
  if (!suspended && !canSuspend) return null;

  const run = async () => {
    setBusy(true); setMessage(null);
    try {
      await platformCall(`/companies/${company.id}/${suspended ? 'reactivate' : 'suspend'}`, 'POST', suspended ? { note: reason } : { reason });
      setMessage({ kind: 'good', text: suspended ? 'The company can be used again. Its owner has been told.' : 'The company is suspended. Everyone in it is shut out, and its owner has been told why.' });
      setOpen(false); setReason(''); announceChange(); onChanged();
    } catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not save' }); } finally { setBusy(false); }
  };

  return (
    <section className={`${card} p-4`} aria-label="Company access">
      <h2 className="mb-1 text-sm font-semibold text-white">Access</h2>
      <p className="mb-3 text-sm text-[#86948a]">{suspended ? 'This company is suspended: its people can sign in but cannot open anything in it, and nothing is sent on its behalf.' : 'Suspending shuts every person in this company out of it straight away, and stops anything being sent on its behalf. Nothing is deleted.'}</p>
      {message && <div className="mb-3"><Notice kind={message.kind}>{message.text}</Notice></div>}
      {!open ? (
        <button type="button" className={suspended ? primaryButton : dangerButton} onClick={() => { setOpen(true); setMessage(null); }}>{suspended ? 'Reactivate this company…' : 'Suspend this company…'}</button>
      ) : (
        <div className="space-y-2">
          <Field label={suspended ? 'Note (optional, the owner sees it)' : 'Why? The owner will read this.'}>
            <textarea className={`${input} min-h-20`} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={suspended ? 'For example: payment received' : 'For example: unpaid invoices for 90 days'} />
          </Field>
          <div className="flex gap-2">
            <button type="button" className={suspended ? primaryButton : dangerButton} disabled={busy || (!suspended && !reason.trim())} onClick={() => void run()}>{busy ? 'Saving…' : suspended ? 'Reactivate' : 'Confirm suspension'}</button>
            <button type="button" className={quietButton} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Fix a company's name or country. Its currency, status and everything inside it stay as they are. */
function EditCompany({ company, onChanged }: { company: CompanyDetail; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(company.name);
  const [country, setCountry] = useState(company.country ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  const changed = name.trim() !== company.name || country.trim() !== (company.country ?? '');

  const save = async () => {
    setBusy(true); setMessage(null);
    try {
      await platformCall(`/companies/${company.id}`, 'PATCH', { ...(name.trim() !== company.name ? { name } : {}), ...(country.trim() !== (company.country ?? '') ? { country } : {}) });
      setMessage({ kind: 'good', text: 'Saved. The change is in the audit trail, and the company can see it in its own.' }); setOpen(false); announceChange(); onChanged();
    } catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not save' }); } finally { setBusy(false); }
  };

  return (
    <section className={`${card} p-4`} aria-label="Company details">
      <h2 className="mb-1 text-sm font-semibold text-white">Details</h2>
      <p className="mb-3 text-sm text-[#86948a]">Correct a misspelt name or the country. The currency, status and everything inside the company are not changed.</p>
      {message && <div className="mb-3"><Notice kind={message.kind}>{message.text}</Notice></div>}
      {!open ? <button type="button" className={quietButton} onClick={() => { setOpen(true); setName(company.name); setCountry(company.country ?? ''); setMessage(null); }}>Edit name or country…</button> : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Company name"><input className={input} maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Country"><input className={input} maxLength={80} value={country} onChange={(e) => setCountry(e.target.value)} /></Field>
          </div>
          <div className="flex gap-2">
            <button type="button" className={primaryButton} disabled={busy || !changed || !name.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</button>
            <button type="button" className={quietButton} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

export function CompanyDetailView({ companyId, canEdit, onBack }: { companyId: string; canEdit: boolean; onBack: () => void }) {
  const { data: company, error, loading, reload } = useCompany(companyId);
  if (loading && !company) return <Loading what="the company" />;
  if (!company) return <div className="space-y-3"><button type="button" className={quietButton} onClick={onBack}>← Back</button><Notice kind="error">{error || 'Company not found'}</Notice></div>;

  return (
    <div className="space-y-5">
      <Heading title={company.name} actions={<button type="button" className={quietButton} onClick={onBack}>← All companies</button>}
        note={`${company.country ?? 'No country'} · ${company.currency} · ${company.legalStructure.toUpperCase()} · ${company.industryType} · registered ${day(company.createdAt)}`} />
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-2 text-sm text-[#dae2fd]">
        <Badge status={company.status} />
        <span className="text-[#86948a]">Last active {day(company.lastActiveAt)}</span>
        {company.quiet && <span className="rounded-full border border-[#ffb95f]/60 px-2 py-0.5 text-[10px] font-mono uppercase text-[#ffb95f]">Quiet</span>}
        {company.statusReason && <span className="text-[#86948a]">“{company.statusReason}” — {dayTime(company.statusChangedAt)}</span>}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Staff" value={company.people.staff} sub={Object.entries(company.people.byRole).filter(([r]) => r !== 'client').map(([r, n]) => `${n} ${r}`).join(' · ') || undefined} />
        <Stat label="Client logins" value={company.people.clientLogins} />
        <Stat label="Projects" value={company.usage.projects} sub={`${company.usage.clientRecords} client records`} />
        <Stat label="Invoices issued" value={company.usage.issuedInvoices} />
      </div>

      <section className={`${card} p-4`}>
        <h2 className="mb-2 text-sm font-semibold text-white">Owners</h2>
        {company.owners.length === 0 ? <p className="text-sm text-[#86948a]">No active owner.</p> : (
          <ul className="space-y-1 text-sm text-[#dae2fd]">{company.owners.map((o) => <li key={o.userId}>{o.name} <span className="text-[#86948a]">({o.email})</span></li>)}</ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">People in this company ({company.members.length})</h2>
        {company.members.length === 0 ? <Empty>Nobody has an account in this company yet.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>Person</th><th className={th}>Role</th><th className={th}>Joined</th></tr></thead>
            <tbody>{company.members.map((m) => (
              <tr key={m.userId} className="border-t border-[#2d3449]">
                <td className={td}>{m.name}{m.accountStatus !== 'active' && <span className="ml-2 text-xs text-[#ffb4ab]">{m.accountStatus}</span>}<div className="text-xs text-[#86948a]">{m.email}</div></td>
                <td className={td}>{m.role}</td>
                <td className={td}>{day(m.since)}</td>
              </tr>))}
            </tbody>
          </TableWrap>
        )}
        <p className="mt-2 text-xs text-[#86948a]">Names, emails and roles of people with an account here. Pay, reviews and documents stay private to the company.</p>
      </section>

      <SubscriptionEditor company={company} canEdit={canEdit} onSaved={() => void reload()} />
      {canEdit && <EditCompany key={company.name + (company.country ?? '')} company={company} onChanged={() => void reload()} />}
      {canEdit && <StatusControls company={company} onChanged={() => void reload()} />}

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">What this company invoiced and collected from its own clients</h2>
        {company.money.length === 0 ? <Empty>No invoices issued yet.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>Currency</th><th className={th}>Invoiced</th><th className={th}>Collected</th><th className={th}>Still owed</th></tr></thead>
            <tbody>{company.money.map((m) => <tr key={m.currency} className="border-t border-[#2d3449]"><td className={td}>{m.currency}</td><td className={td}>{money(m.invoiced, m.currency)}</td><td className={td}>{money(m.collected, m.currency)}</td><td className={td}>{money(m.outstanding, m.currency)}</td></tr>)}</tbody>
          </TableWrap>
        )}
        <p className="mt-2 text-xs text-[#86948a]">Totals only. Client names, files, messages and individual invoices stay private to the company unless its owner grants support access.</p>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">Platform history with this company</h2>
        {company.history.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
          <ul className={`${card} divide-y divide-[#2d3449]`}>{company.history.map((h) => (
            <li key={h.sequence} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm">
              <span className="text-[#dae2fd]">{ACTION_LABEL[h.action] ?? h.action}{h.reason ? <span className="text-[#86948a]"> — {h.reason}</span> : null}</span>
              <span className="text-xs text-[#86948a]">{dayTime(h.createdAt)}</span>
            </li>))}
          </ul>
        )}
      </section>
    </div>
  );
}
