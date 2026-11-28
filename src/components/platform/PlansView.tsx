import { useState } from 'react';
import { announceChange, money, platformCall, usePlans, useStats, type Plan } from './platformApi';
import { Badge, card, Empty, Field, Heading, input, Loading, Notice, primaryButton, quietButton, Stat, td, th, TableWrap } from './ui';

function NewPlan({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ code: '', name: '', priceAmount: '', currency: 'USD', billingInterval: 'month', seatLimit: '', storageLimitMb: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const save = async () => {
    setBusy(true); setError('');
    try {
      await platformCall('/plans', 'POST', { ...form, priceAmount: Number(form.priceAmount || 0), seatLimit: form.seatLimit ? Number(form.seatLimit) : null, storageLimitMb: form.storageLimitMb ? Number(form.storageLimitMb) : null });
      announceChange(); onDone();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not create the plan'); } finally { setBusy(false); }
  };

  return (
    <div className={`${card} p-4`}>
      <h2 className="mb-3 text-sm font-semibold text-white">New plan</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Name"><input className={input} value={form.name} maxLength={80} onChange={set('name')} placeholder="Starter" /></Field>
        <Field label="Code" hint="Short, lower case. Cannot be reused."><input className={input} value={form.code} maxLength={40} onChange={set('code')} placeholder="starter" /></Field>
        <Field label="Seats (optional)" hint="Staff the plan is meant for."><input className={input} inputMode="numeric" value={form.seatLimit} onChange={(e) => setForm({ ...form, seatLimit: e.target.value.replace(/\D/g, '') })} placeholder="No limit" /></Field>
        <Field label="Stored files, MB (optional)" hint="Applied when limits are on. Empty uses the server default."><input className={input} inputMode="numeric" value={form.storageLimitMb} onChange={(e) => setForm({ ...form, storageLimitMb: e.target.value.replace(/\D/g, '') })} placeholder="Default" /></Field>
        <Field label="Price"><input className={input} inputMode="decimal" value={form.priceAmount} onChange={(e) => setForm({ ...form, priceAmount: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="49.00" /></Field>
        <Field label="Currency"><input className={input} value={form.currency} maxLength={3} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label="Billed"><select className={input} value={form.billingInterval} onChange={set('billingInterval')}><option value="month">Every month</option><option value="year">Every year</option></select></Field>
        <div className="sm:col-span-3"><Field label="Description (optional)"><input className={input} value={form.description} maxLength={500} onChange={set('description')} /></Field></div>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className={primaryButton} disabled={busy || !form.name.trim() || !form.code.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Create plan'}</button>
        <button type="button" className={quietButton} onClick={onDone}>Cancel</button>
        {error && <Notice kind="error">{error}</Notice>}
      </div>
    </div>
  );
}

function PlanRow({ plan, canEdit, onChanged }: { plan: Plan; canEdit: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(plan.priceAmount);
  const [seats, setSeats] = useState(plan.seatLimit?.toString() ?? '');
  const [storage, setStorage] = useState(plan.storageLimitMb?.toString() ?? '');
  const [error, setError] = useState('');

  const patch = async (body: object) => {
    setError('');
    try { await platformCall(`/plans/${plan.id}`, 'PATCH', body); announceChange(); setEditing(false); onChanged(); } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save'); }
  };

  return (
    <tr className="border-t border-[#2d3449]">
      <td className={td}><div className="font-medium text-white">{plan.name}</div><div className="text-xs text-[#86948a]">{plan.code}{plan.description ? ` · ${plan.description}` : ''}</div></td>
      <td className={td}>{editing
        ? <input aria-label={`Price of ${plan.name}`} className={`${input} max-w-28`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} />
        : <>{money(plan.priceAmount, plan.currency)}<div className="text-xs text-[#86948a]">per {plan.billingInterval}</div></>}</td>
      <td className={td}>{editing
        ? <div className="space-y-1"><input aria-label={`Seats of ${plan.name}`} className={`${input} max-w-20`} inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))} placeholder="∞" /><input aria-label={`Stored files in MB of ${plan.name}`} className={`${input} max-w-28`} inputMode="numeric" value={storage} onChange={(e) => setStorage(e.target.value.replace(/\D/g, ''))} placeholder="Files MB" /></div>
        : <>{plan.seatLimit ?? 'No limit'}<div className="text-xs text-[#86948a]">{plan.storageLimitMb ? `${plan.storageLimitMb} MB of files` : 'Default file space'}</div></>}</td>
      <td className={td}>{plan.companies}</td>
      <td className={td}><Badge status={plan.status} /></td>
      <td className={td}>
        {canEdit && (editing ? (
          <div className="flex flex-col gap-1">
            <div className="flex gap-2"><button type="button" className={primaryButton} onClick={() => void patch({ priceAmount: Number(price || 0), seatLimit: seats ? Number(seats) : null, storageLimitMb: storage ? Number(storage) : null })}>Save</button><button type="button" className={quietButton} onClick={() => setEditing(false)}>Cancel</button></div>
            <span className="text-[11px] text-[#86948a]">A new price applies to new subscriptions. Companies already on the plan keep theirs.</span>
          </div>
        ) : (
          <div className="flex gap-2">
            <button type="button" className={quietButton} onClick={() => { setPrice(plan.priceAmount); setSeats(plan.seatLimit?.toString() ?? ''); setStorage(plan.storageLimitMb?.toString() ?? ''); setEditing(true); }}>Edit</button>
            <button type="button" className={quietButton} onClick={() => void patch({ status: plan.status === 'active' ? 'retired' : 'active' })}>{plan.status === 'active' ? 'Retire' : 'Reactivate'}</button>
          </div>
        ))}
        {error && <div className="mt-1 text-xs text-[#ffb4ab]">{error}</div>}
      </td>
    </tr>
  );
}

/** The price list, and what the companies on it add up to. */
export function PlansView({ canEdit }: { canEdit: boolean }) {
  const { data, error, loading, reload } = usePlans();
  const { data: stats } = useStats();
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-5">
      <Heading title="Plans & revenue" note="What you charge, and what the companies on each plan add up to. This records what companies have agreed to pay; no card is charged from here."
        actions={canEdit && !adding ? <button type="button" className={primaryButton} onClick={() => setAdding(true)}>New plan</button> : undefined} />
      {error && <Notice kind="error">{error}</Notice>}
      {stats && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stats.subscriptions.revenue.length === 0 ? <Stat label="Monthly revenue" value="—" sub="Nothing recurring yet" /> : stats.subscriptions.revenue.map((r) => (
            <Stat key={r.currency} label={`Monthly revenue (${r.currency})`} value={money(r.monthlyRecurring, r.currency)} tone="good" sub={`${money(r.yearlyRecurring, r.currency)} a year${Number(r.pastDueMonthly) > 0 ? ` · ${money(r.pastDueMonthly, r.currency)}/month overdue` : ''}`} />
          ))}
          <Stat label="Paying" value={stats.subscriptions.counts.active} sub={`${stats.subscriptions.counts.trialing} on trial · ${stats.subscriptions.counts.past_due} overdue`} />
          <Stat label="Cancelled" value={stats.subscriptions.counts.cancelled} />
          <Stat label="Not on a plan" value={stats.subscriptions.companiesWithoutPlan} tone={stats.subscriptions.companiesWithoutPlan ? 'warn' : undefined} sub="Open a company to give it a plan" />
        </div>
      )}
      {adding && <NewPlan onDone={() => { setAdding(false); void reload(); }} />}
      {loading && !data ? <Loading what="plans" /> : !data || data.plans.length === 0 ? <Empty>No plans yet.{canEdit ? ' Create the first one with “New plan”.' : ''}</Empty> : (
        <TableWrap>
          <thead><tr><th className={th}>Plan</th><th className={th}>Price</th><th className={th}>Seats</th><th className={th}>Companies</th><th className={th}>Status</th><th className={th}>{canEdit ? 'Actions' : ''}</th></tr></thead>
          <tbody>{data.plans.map((p) => <PlanRow key={p.id} plan={p} canEdit={canEdit} onChanged={() => void reload()} />)}</tbody>
        </TableWrap>
      )}
    </div>
  );
}
