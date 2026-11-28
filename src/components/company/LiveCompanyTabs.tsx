import { useState } from 'react'
import { ContractsPanel } from '../projects/ContractsPanel'
import { useLive } from '../employee/live/liveApi'
import { INDUSTRIES, LEGAL_STRUCTURES, VALUATION_METHODS, btn, btnPrimary, card, companyCall, fmt, inner, input, label, useDashboard } from './companyApi'
import type { Dashboard } from './companyApi'

export type TabLink = 'overview' | 'cap-table' | 'p-and-l' | 'distributions' | 'governance' | 'projects' | 'documents' | 'ownership-legal' | 'approvals' | 'partners' | 'finance-governance' | 'sales' | 'project-ops'
interface Props { workspaceId: string; privacyMode: boolean; onGo: (tab: TabLink) => void }

const hide = (privacy: boolean, text: string) => (privacy ? '••••••' : text)
const pct = (v: string | number) => `${Number(v)}%`
const Loading = ({ error, loading }: { error: string; loading: boolean }) => (error ? <p role="alert" className="text-sm text-red-300">{error}</p> : loading ? <p className="text-xs text-[#86948a]">Loading…</p> : null)
const Stat = ({ title, value, sub, tone }: { title: string; value: string; sub?: string; tone?: 'good' | 'warn' }) => (
  <div className={card}><p className="text-[10px] font-mono uppercase tracking-wider text-[#bbcabf]">{title}</p><p className={`mt-1 font-mono text-2xl font-bold ${tone === 'warn' ? 'text-[#f0b44d]' : 'text-[#4edea3]'}`}>{value}</p>{sub && <p className="mt-1 text-xs text-[#bbcabf]">{sub}</p>}</div>
)

function YearPicker({ year, onChange }: { year: number; onChange: (y: number) => void }) {
  const now = new Date().getUTCFullYear()
  return <label className="flex items-center gap-2 text-xs text-[#bbcabf]">Year<select aria-label="Year" className={input} value={year} onChange={(e) => onChange(Number(e.target.value))}>{Array.from({ length: 6 }, (_, i) => now - i).map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
}

/** The company's details, which owners and administrators can correct. */
function DetailsCard({ d, workspaceId, onSaved }: { d: Dashboard; workspaceId: string; onSaved: () => void }) {
  const c = d.company
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ name: c.name, legalStructure: c.legalStructure, industryType: c.industryType, industryLabel: c.industryLabel ?? '', country: c.country ?? '', taxId: c.taxId ?? '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true); setError('')
    try { await companyCall(`/api/entities/${encodeURIComponent(workspaceId)}`, { method: 'PATCH', body: form }); setEditing(false); onSaved() } catch (e) { setError(e instanceof Error ? e.message : 'Could not save') } finally { setBusy(false) }
  }
  const row = (k: string, v: string | null) => <div className="flex justify-between gap-4 border-b border-[#222a3d] py-1.5 text-xs"><span className="text-[#bbcabf]">{k}</span><span className="text-right text-[#dae2fd]">{v || '—'}</span></div>
  return (
    <section aria-label="Company details" className={card}>
      <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-white">Company details</h3>{d.can.editDetails && !editing && <button type="button" className={btn} onClick={() => setEditing(true)}>Edit details</button>}</div>
      {error && <p role="alert" className="mb-2 rounded border border-red-400/30 bg-red-500/10 p-2 text-xs text-red-200">{error}</p>}
      {editing ? (
        <div className="grid gap-2 md:grid-cols-2">
          <input aria-label="Company name" className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select aria-label="Legal structure" className={input} value={form.legalStructure} onChange={(e) => setForm({ ...form, legalStructure: e.target.value })}>{LEGAL_STRUCTURES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select aria-label="Industry" className={input} value={form.industryType} onChange={(e) => setForm({ ...form, industryType: e.target.value })}>{INDUSTRIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <input aria-label="Line of business (in your words)" className={input} placeholder="Line of business, in your words" value={form.industryLabel} onChange={(e) => setForm({ ...form, industryLabel: e.target.value })} />
          <input aria-label="Country" className={input} placeholder="Country" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} />
          <input aria-label="Tax ID" className={input} placeholder="Tax ID" value={form.taxId} onChange={(e) => setForm({ ...form, taxId: e.target.value })} />
          <div className="flex gap-2 md:col-span-2"><button type="button" className={btnPrimary} disabled={busy} onClick={() => void save()}>Save details</button><button type="button" className={btn} onClick={() => setEditing(false)}>Cancel</button></div>
        </div>
      ) : (
        <div>{row('Name', c.name)}{row('Legal structure', label(LEGAL_STRUCTURES, c.legalStructure))}{row('Industry', c.industryLabel || label(INDUSTRIES, c.industryType))}{row('Country', c.country)}{row('Currency', c.currency)}{row('Tax ID', c.taxId)}{row('On Refay Management since', c.createdAt.slice(0, 10))}</div>
      )}
    </section>
  )
}

/** What the owners say the company is worth, with the history. Owners and administrators record a new one; old ones are never edited. */
function ValuationCard({ d, workspaceId, privacy, onSaved }: { d: Dashboard; workspaceId: string; privacy: boolean; onSaved: () => void }) {
  const history = useLive(() => (d.can.seeMoney || d.can.govern ? companyCall<{ valuations: Array<{ id: string; amount: string; currency: string; asOf: string; method: string; note: string | null; by: string | null }> }>(`/api/entities/${encodeURIComponent(workspaceId)}/valuations`) : Promise.resolve({ valuations: [] })), [workspaceId, d.valuation?.asOf, d.valuation?.amount], 120_000)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ amount: '', currency: d.company.currency, asOf: new Date().toISOString().slice(0, 10), method: 'owner_estimate', note: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true); setError('')
    try { await companyCall(`/api/entities/${encodeURIComponent(workspaceId)}/valuations`, { method: 'POST', body: form }); setOpen(false); setForm({ ...form, amount: '', note: '' }); onSaved(); await history.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Could not record') } finally { setBusy(false) }
  }
  const v = d.valuation
  return (
    <section aria-label="Company valuation" className={card}>
      <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-white">Valuation</h3>{d.can.editDetails && <button type="button" className={btn} onClick={() => setOpen(!open)}>Record a valuation</button>}</div>
      {v ? <p className="text-xs text-[#bbcabf]"><span className="font-mono text-lg font-bold text-[#4edea3]">{hide(privacy, fmt(v.amount, v.currency))}</span> as of {v.asOf} · {label(VALUATION_METHODS, v.method)}{v.note ? ` · ${v.note}` : ''}</p>
        : <p className="text-xs text-[#bbcabf]">No valuation has been recorded, so equity values are not shown. {d.can.editDetails ? 'Record one to see each owner\'s equity value.' : 'An owner or administrator can record one.'}</p>}
      {error && <p role="alert" className="mt-2 rounded border border-red-400/30 bg-red-500/10 p-2 text-xs text-red-200">{error}</p>}
      {open && (
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          <input aria-label="Valuation amount" className={input} inputMode="decimal" placeholder="Amount, e.g. 2500000" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <input aria-label="Valuation currency" className={input} maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
          <input aria-label="Valuation date" className={input} type="date" value={form.asOf} onChange={(e) => setForm({ ...form, asOf: e.target.value })} />
          <select aria-label="Valuation method" className={input} value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>{VALUATION_METHODS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
          <input aria-label="Valuation note" className={`${input} md:col-span-2`} placeholder="Note (optional)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          <div><button type="button" className={btnPrimary} disabled={busy || !form.amount} onClick={() => void save()}>Save valuation</button></div>
        </div>
      )}
      {(history.data?.valuations.length ?? 0) > 1 && (
        <ul className="mt-3 space-y-1 text-[11px] text-[#bbcabf]">{history.data!.valuations.map((h) => <li key={h.id} className="flex justify-between border-b border-[#222a3d] py-1"><span>{h.asOf} · {label(VALUATION_METHODS, h.method)}{h.by ? ` · ${h.by}` : ''}</span><span className="font-mono text-[#dae2fd]">{hide(privacy, fmt(h.amount, h.currency))}</span></li>)}</ul>
      )}
    </section>
  )
}

export function LiveOverview({ workspaceId, privacyMode, onGo }: Props) {
  const [year, setYear] = useState(new Date().getUTCFullYear())
  const dash = useDashboard(workspaceId, year)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  const pl = d.profitAndLoss?.[0]
  const pos = d.position?.[0]
  const mine = d.yourProfit?.[0]
  const g = d.governance
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between"><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">{d.company.name}: overview</h2><YearPicker year={year} onChange={setYear} /></div>
      <Loading error={dash.error} loading={false} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat title="Your equity value" value={d.valuation ? hide(privacyMode, fmt(d.valuation.yourEquityValue, d.valuation.currency)) : 'Not valued yet'} sub={`${pct(d.you.ownershipPercent)} ownership${d.valuation ? ` of ${hide(privacyMode, fmt(d.valuation.amount, d.valuation.currency))}` : ''}`} />
        <Stat title={`Your share of ${year} profit`} value={mine ? hide(privacyMode, fmt(mine.attributed, mine.currency)) : `${pct(d.you.profitSharePercent)}`} sub={mine ? `${pct(d.you.profitSharePercent)} of net income ${hide(privacyMode, fmt(mine.netIncome, mine.currency))}` : 'Profit share'} />
        {d.can.seeMoney && pl ? <Stat title={`Net income ${year}`} value={hide(privacyMode, fmt(pl.netIncome, pl.currency))} sub={`Income ${hide(privacyMode, fmt(pl.income, pl.currency))} · Expenses ${hide(privacyMode, fmt(pl.expenses, pl.currency))}`} tone={Number(pl.netIncome) < 0 ? 'warn' : 'good'} /> : null}
        {d.can.seeMoney && pos ? <Stat title="Cash now" value={hide(privacyMode, fmt(pos.cash, pos.currency))} sub={`Clients owe ${hide(privacyMode, fmt(pos.clientsOwe, pos.currency))}${Number(pos.clientsOweOverdue) > 0 ? ` (${hide(privacyMode, fmt(pos.clientsOweOverdue, pos.currency))} overdue)` : ''}`} /> : null}
      </div>
      {d.can.seeMoney && !pl && <p className="text-xs text-[#bbcabf]">Nothing has been recorded in the books for {year} yet.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <DetailsCard key={`${d.company.name}${d.company.legalStructure}${d.company.country}${d.company.taxId}${d.company.industryLabel}`} d={d} workspaceId={workspaceId} onSaved={() => void dash.reload()} />
        <ValuationCard d={d} workspaceId={workspaceId} privacy={privacyMode} onSaved={() => void dash.reload()} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className={card} aria-label="Work in hand">
          <h3 className="mb-2 text-sm font-semibold text-white">Work in hand</h3>
          <div className="flex flex-wrap gap-2 text-xs">{Object.keys(d.work.projects).length === 0 ? <span className="text-[#bbcabf]">No projects yet.</span> : Object.entries(d.work.projects).map(([s, n]) => <span key={s} className="rounded-full border border-[#2b3851] px-2.5 py-1 text-[#dae2fd]">{n} {s.replace(/_/g, ' ')}</span>)}</div>
          {d.work.contracts.length > 0 && <ul className="mt-3 space-y-1 text-xs text-[#bbcabf]">{d.work.contracts.map((c) => <li key={c.status + c.currency} className="flex justify-between"><span>{c.count} contract{c.count === 1 ? '' : 's'} {c.status}</span><span className="font-mono text-[#dae2fd]">{hide(privacyMode, fmt(c.value, c.currency))}</span></li>)}</ul>}
          <button type="button" className={`${btn} mt-3`} onClick={() => onGo('projects')}>Pipeline and contracts</button>
        </section>
        {g ? (
          <section className={card} aria-label="Needs a decision">
            <h3 className="mb-2 text-sm font-semibold text-white">Needs a decision</h3>
            <ul className="space-y-1.5 text-xs text-[#bbcabf]">
              <li className="flex justify-between"><span>Approvals waiting</span><button type="button" className="font-mono text-[#4edea3] underline" onClick={() => onGo('approvals')}>{g.approvalsWaiting}</button></li>
              <li className="flex justify-between"><span>Ownership changes open</span><button type="button" className="font-mono text-[#4edea3] underline" onClick={() => onGo('ownership-legal')}>{g.ownershipChangesOpen}</button></li>
              <li className="flex justify-between"><span>Legal documents expiring in 60 days</span><button type="button" className="font-mono text-[#f0b44d] underline" onClick={() => onGo('documents')}>{g.documents.expiringSoon}</button></li>
              <li className="flex justify-between"><span>Legal documents expired</span><button type="button" className="font-mono text-red-300 underline" onClick={() => onGo('documents')}>{g.documents.expired}</button></li>
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}

export function LiveCapTable({ workspaceId, privacyMode, onGo }: Props) {
  const dash = useDashboard(workspaceId)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  const rows = d.owners?.rows ?? []
  const value = (percent: string) => (d.valuation ? hide(privacyMode, fmt(Math.round(Number(d.valuation.amount) * Number(percent)) / 100, d.valuation.currency)) : '—')
  return (
    <section className={`${card} space-y-4`} aria-label="Ownership and cap table">
      <div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Ownership and cap table</h2><p className="text-xs text-[#bbcabf]">Who owns the company and who shares its profit. Changes go through approval; nothing here is edited directly.</p></div>
      {!d.owners ? (
        <div className={inner}><p className="text-sm text-[#dae2fd]">Your stake: {pct(d.you.ownershipPercent)} ownership, {pct(d.you.profitSharePercent)} of profit{d.valuation ? `, worth ${value(d.you.ownershipPercent)}` : ''}.</p><p className="mt-1 text-xs text-[#bbcabf]">Only owners and administrators can see everyone's share.</p></div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-[#222a3d]">
            <table className="w-full min-w-[40rem] text-left text-xs">
              <thead className="bg-[#0a1220] text-[10px] uppercase tracking-wider text-[#86948a]"><tr><th className="px-3 py-2">Owner</th><th className="px-3 py-2">Role</th><th className="px-3 py-2 text-right">Ownership</th><th className="px-3 py-2 text-right">Profit share</th><th className="px-3 py-2 text-right">Equity value</th></tr></thead>
              <tbody className="divide-y divide-[#222a3d]">
                {rows.map((o) => <tr key={o.userId}><td className="px-3 py-2 text-white">{o.name ?? o.email ?? o.userId}<div className="text-[10px] text-[#86948a]">{o.email}</div></td><td className="px-3 py-2">{o.role}</td><td className="px-3 py-2 text-right font-mono">{pct(o.ownershipPercent)}</td><td className="px-3 py-2 text-right font-mono">{pct(o.profitSharePercent)}</td><td className="px-3 py-2 text-right font-mono">{value(o.ownershipPercent)}</td></tr>)}
                {Number(d.owners.unallocatedPercent) > 0 && <tr><td className="px-3 py-2 text-[#86948a]" colSpan={2}>Not allocated to anyone</td><td className="px-3 py-2 text-right font-mono text-[#f0b44d]">{pct(d.owners.unallocatedPercent)}</td><td colSpan={2} /></tr>}
              </tbody>
            </table>
          </div>
          {!d.valuation && <p className="text-xs text-[#f0b44d]">Equity values need a valuation. Record one on the Overview tab.</p>}
          <div className="flex flex-wrap gap-2"><button type="button" className={btnPrimary} onClick={() => onGo('ownership-legal')}>Propose an ownership change</button><button type="button" className={btn} onClick={() => onGo('partners')}>Invite a partner</button></div>
        </>
      )}
    </section>
  )
}

export function LiveProfitLoss({ workspaceId, privacyMode, onGo }: Props) {
  const [year, setYear] = useState(new Date().getUTCFullYear())
  const dash = useDashboard(workspaceId, year)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  if (!d.can.seeMoney) return <section className={card}><p className="text-sm text-[#bbcabf]">The company's financial statements are visible to people with finance access.</p></section>
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between"><div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Profit and loss, and position</h2><p className="text-xs text-[#bbcabf]">From the company's books. Each currency is shown on its own and never converted.</p></div><YearPicker year={year} onChange={setYear} /></div>
      {(d.profitAndLoss ?? []).length === 0 && <p className="text-xs text-[#bbcabf]">Nothing has been recorded in the books for {year}.</p>}
      {(d.profitAndLoss ?? []).map((p) => (
        <section key={p.currency} className={card} aria-label={`${p.currency} profit and loss`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-white">{p.currency}, {year}</h3><p className="font-mono text-xs text-[#bbcabf]">Income <b className="text-[#4edea3]">{hide(privacyMode, fmt(p.income, p.currency))}</b> · Expenses <b className="text-[#dae2fd]">{hide(privacyMode, fmt(p.expenses, p.currency))}</b> · Net <b className={Number(p.netIncome) < 0 ? 'text-red-300' : 'text-[#4edea3]'}>{hide(privacyMode, fmt(p.netIncome, p.currency))}</b></p></div>
          <div className="overflow-x-auto"><table className="w-full min-w-[30rem] text-left text-xs"><thead className="text-[10px] uppercase tracking-wider text-[#86948a]"><tr><th className="py-1">Month</th><th className="py-1 text-right">Income</th><th className="py-1 text-right">Expenses</th><th className="py-1 text-right">Net</th></tr></thead>
            <tbody className="divide-y divide-[#222a3d]">{p.months.map((m) => <tr key={m.month}><td className="py-1">{m.month}</td><td className="py-1 text-right font-mono">{hide(privacyMode, fmt(m.income, p.currency))}</td><td className="py-1 text-right font-mono">{hide(privacyMode, fmt(m.expenses, p.currency))}</td><td className={`py-1 text-right font-mono ${Number(m.net) < 0 ? 'text-red-300' : ''}`}>{hide(privacyMode, fmt(m.net, p.currency))}</td></tr>)}</tbody></table></div>
          {p.accounts.length > 0 && <div className="mt-4"><p className="mb-1 text-xs font-semibold text-white">By account</p><ul className="space-y-1 text-xs">{p.accounts.map((a) => <li key={a.code} className="flex justify-between border-b border-[#222a3d] py-1"><span className="text-[#bbcabf]">{a.code} · {a.name} <i className="text-[10px] text-[#86948a]">{a.type}</i></span><span className="font-mono text-[#dae2fd]">{hide(privacyMode, fmt(a.amount, p.currency))}</span></li>)}</ul></div>}
        </section>
      ))}
      {(d.position ?? []).map((p) => (
        <section key={p.currency} className={card} aria-label={`${p.currency} position`}>
          <h3 className="mb-2 text-sm font-semibold text-white">Position now ({p.currency})</h3>
          <div className="grid grid-cols-2 gap-3 text-xs md:grid-cols-3 lg:grid-cols-6">
            {([['Cash', p.cash], ['Clients owe', p.clientsOwe], ['Overdue', p.clientsOweOverdue], ['Assets', p.assets], ['Liabilities', p.liabilities], ['Equity', p.equity]] as const).map(([k, v]) => <div key={k} className={inner}><p className="text-[10px] uppercase text-[#86948a]">{k}</p><p className="font-mono text-sm text-[#dae2fd]">{hide(privacyMode, fmt(v, p.currency))}</p></div>)}
          </div>
        </section>
      ))}
      <button type="button" className={btn} onClick={() => onGo('finance-governance')}>Open payments, budgets and ledger</button>
    </div>
  )
}

interface DistributionRow { id: string; currency: string; totalAmount: string; reason: string; status: string; createdAt: string; paidAt: string | null; lines: Array<{ id: string; partnerName: string | null; amount: string; profitSharePercent: string; status: string }> }

export function LiveDistributions({ workspaceId, privacyMode, onGo }: Props) {
  const dash = useDashboard(workspaceId)
  const list = useLive(() => companyCall<{ distributions: DistributionRow[] }>(`/api/distributions?workspaceId=${encodeURIComponent(workspaceId)}`).catch(() => ({ distributions: [] as DistributionRow[] })), [workspaceId], 30_000)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  return (
    <div className="space-y-6">
      <div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Distributions</h2><p className="text-xs text-[#bbcabf]">Profit paid out to owners. Each one is proposed, approved under the company's rules, then paid and recorded in the books.</p></div>
      <div className="grid gap-4 md:grid-cols-2">
        <section className={card} aria-label="Your distributions"><h3 className="mb-2 text-sm font-semibold text-white">To you</h3>{d.distributions.yours.length === 0 ? <p className="text-xs text-[#bbcabf]">Nothing paid or owed to you yet.</p> : d.distributions.yours.map((y) => <p key={y.currency} className="font-mono text-xs text-[#bbcabf]">Received <b className="text-[#4edea3]">{hide(privacyMode, fmt(y.paid, y.currency))}</b> · Waiting <b className="text-[#f0b44d]">{hide(privacyMode, fmt(y.pending, y.currency))}</b></p>)}</section>
        {d.distributions.company && <section className={card} aria-label="Company distributions"><h3 className="mb-2 text-sm font-semibold text-white">All owners</h3>{d.distributions.company.length === 0 ? <p className="text-xs text-[#bbcabf]">No distributions yet.</p> : d.distributions.company.map((y) => <p key={y.currency} className="font-mono text-xs text-[#bbcabf]">Paid <b className="text-[#4edea3]">{hide(privacyMode, fmt(y.paid, y.currency))}</b> · Waiting <b className="text-[#f0b44d]">{hide(privacyMode, fmt(y.pending, y.currency))}</b></p>)}</section>}
      </div>
      <section className={card} aria-label="Distribution history">
        <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-white">History</h3><button type="button" className={btnPrimary} onClick={() => onGo('finance-governance')}>Propose a distribution</button></div>
        {(list.data?.distributions ?? []).length === 0 && <p className="text-xs text-[#bbcabf]">No distributions have been proposed.</p>}
        <ul className="space-y-3">{(list.data?.distributions ?? []).map((x) => (
          <li key={x.id} className={inner}>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="text-white">{x.reason}</span><span className="font-mono text-[#4edea3]">{hide(privacyMode, fmt(x.totalAmount, x.currency))}</span></div>
            <p className="text-[11px] text-[#86948a]">{x.createdAt.slice(0, 10)} · {x.status.replace(/_/g, ' ')}{x.paidAt ? ` · paid ${x.paidAt.slice(0, 10)}` : ''}</p>
            <ul className="mt-2 space-y-0.5 text-[11px] text-[#bbcabf]">{x.lines.map((l) => <li key={l.id} className="flex justify-between"><span>{l.partnerName ?? 'Owner'} ({pct(l.profitSharePercent)})</span><span className="font-mono">{hide(privacyMode, fmt(l.amount, x.currency))} · {l.status}</span></li>)}</ul>
          </li>
        ))}</ul>
      </section>
    </div>
  )
}

export function LiveGovernance({ workspaceId, onGo }: Props) {
  const dash = useDashboard(workspaceId)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  const g = d.governance
  if (!g) return <section className={card}><p className="text-sm text-[#bbcabf]">Governance is visible to owners, administrators and people who manage the company's decision rules.</p></section>
  const agreements = Object.entries(g.agreements)
  return (
    <div className="space-y-6">
      <div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Governance</h2><p className="text-xs text-[#bbcabf]">Decisions waiting, the agreements the company is bound by, and who holds signing authority.</p></div>
      <div className="grid gap-4 md:grid-cols-4">
        <Stat title="Approvals waiting" value={String(g.approvalsWaiting)} sub="Open the approvals area" tone={g.approvalsWaiting ? 'warn' : 'good'} />
        <Stat title="Ownership changes open" value={String(g.ownershipChangesOpen)} />
        <Stat title="Legal documents" value={String(g.documents.total)} sub={`${g.documents.expiringSoon} expiring soon · ${g.documents.expired} expired`} tone={g.documents.expired ? 'warn' : 'good'} />
        <Stat title="Agreements" value={String(agreements.reduce((t, [, n]) => t + n, 0))} sub={agreements.map(([s, n]) => `${n} ${s.replace(/_/g, ' ')}`).join(' · ') || 'None yet'} />
      </div>
      {d.owners && (
        <section className={card} aria-label="Signing authority"><h3 className="mb-2 text-sm font-semibold text-white">Owners and signing authority</h3>
          <ul className="space-y-1 text-xs">{d.owners.rows.map((o) => <li key={o.userId} className="flex justify-between border-b border-[#222a3d] py-1.5"><span className="text-[#dae2fd]">{o.name ?? o.email}</span><span className="text-[#bbcabf]">{o.role} · {pct(o.ownershipPercent)} ownership</span></li>)}</ul>
        </section>
      )}
      <div className="flex flex-wrap gap-2"><button type="button" className={btnPrimary} onClick={() => onGo('approvals')}>Approvals and audit</button><button type="button" className={btn} onClick={() => onGo('ownership-legal')}>Agreements, signatures and ownership</button><button type="button" className={btn} onClick={() => onGo('documents')}>Legal documents</button></div>
    </div>
  )
}

export function LivePipeline({ workspaceId, privacyMode, onGo }: Props) {
  const dash = useDashboard(workspaceId)
  const d = dash.data
  if (!d) return <Loading error={dash.error} loading={dash.loading} />
  return (
    <div className="space-y-6">
      <div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Commercial pipeline and contracts</h2><p className="text-xs text-[#bbcabf]">Work in hand and the contracts that cover it.</p></div>
      <div className="flex flex-wrap gap-2 text-xs">{Object.entries(d.work.projects).map(([s, n]) => <span key={s} className="rounded-full border border-[#2b3851] px-2.5 py-1 text-[#dae2fd]">{n} {s.replace(/_/g, ' ')}</span>)}{d.work.contracts.map((c) => <span key={c.status + c.currency} className="rounded-full border border-[#2b3851] px-2.5 py-1 text-[#bbcabf]">{c.count} contract{c.count === 1 ? '' : 's'} {c.status}: {hide(privacyMode, fmt(c.value, c.currency))}</span>)}</div>
      <ContractsPanel workspaceId={workspaceId} />
      <div className="flex flex-wrap gap-2"><button type="button" className={btn} onClick={() => onGo('sales')}>Sales and clients</button><button type="button" className={btn} onClick={() => onGo('project-ops')}>Project operations</button></div>
    </div>
  )
}
