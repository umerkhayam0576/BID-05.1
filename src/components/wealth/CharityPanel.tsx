import { useCallback, useEffect, useState } from 'react'
import { HeartHandshake } from 'lucide-react'
import { ApprovalRecordView } from './ApprovalRecordView'

interface Meta { frequencies: string[]; canChooseAccount: boolean; canSeeAll: boolean; accounts: Array<{ id: string; name: string; currency: string; currentBalance: string }> }
interface CharityRequest { id: string; recipientName: string; purpose: string; amount: string; currency: string; status: string; accountId: string | null; requesterUserId: string }
interface Mandate { id: string; recipientName: string; amount: string; currency: string; frequency: string; startDate: string; totalOccurrences: number; occurrencesDone: number; occurrencesSkipped: number; status: string; accountId: string | null }
interface Payment { id: string; amount: string; currency: string; dueDate: string; status: string; note: string | null; requestId: string | null; mandateId: string | null }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/charity${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const TONE: Record<string, string> = { pending: 'bg-[#f0b44d]/20 text-[#f0b44d]', pending_approval: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#8ab4ff]/20 text-[#8ab4ff]', paid: 'bg-[#4edea3]/20 text-[#4edea3]', active: 'bg-[#4edea3]/20 text-[#4edea3]', rejected: 'bg-red-900/40 text-red-200', blocked: 'bg-red-900/40 text-red-200' }
const label = (v: string) => v.replace(/_/g, ' ')
const money = (a: string, c: string) => `${c} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`

/** Donation requests and recurring mandates. Approval is separate from payment; "paid" means recorded in the company ledger. */
export function CharityPanel({ workspaceId }: { workspaceId: string }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [requests, setRequests] = useState<CharityRequest[]>([])
  const [mandates, setMandates] = useState<Mandate[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ recipientName: '', purpose: '', amount: '', currency: 'USD' })
  const [mForm, setMForm] = useState({ recipientName: '', purpose: '', amount: '', currency: 'USD', frequency: 'monthly', startDate: new Date().toISOString().slice(0, 10), occurrences: '12' })
  const [pick, setPick] = useState<Record<string, string>>({})
  const [recordUrl, setRecordUrl] = useState<string | null>(null)
  const [summary, setSummary] = useState<Array<{ currency: string; paidTotal: string; paidCount: number; committedRemaining: string }>>([])

  const load = useCallback(async () => {
    try {
      const m = await call<Meta>(workspaceId, '/meta')
      setMeta(m)
      const scope = m.canSeeAll ? '?scope=all' : ''
      const [r, d] = await Promise.all([call<{ requests: CharityRequest[] }>(workspaceId, `/requests${scope}`), call<{ mandates: Mandate[] }>(workspaceId, `/mandates${scope}`)])
      setRequests(r.requests); setMandates(d.mandates)
      if (m.canSeeAll) {
        setPayments((await call<{ payments: Payment[] }>(workspaceId, '/payments')).payments)
        setSummary((await call<{ byCurrency: Array<{ currency: string; paidTotal: string; paidCount: number; committedRemaining: string }> }>(workspaceId, '/summary')).byCurrency)
      }
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load donations') }
  }, [workspaceId])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const accountPicker = (kind: 'requests' | 'mandates', id: string, currency: string) => meta?.canChooseAccount && (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select aria-label="Paying account" className="rounded border border-[#2b3851] bg-[#0b1220] px-1 py-0.5 text-xs text-white" value={pick[id] ?? ''} onChange={(e) => setPick({ ...pick, [id]: e.target.value })}>
        <option value="">Choose paying account</option>{meta.accounts.filter((a) => a.currency === currency).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currentBalance})</option>)}</select>
      <button type="button" disabled={busy || !pick[id]} className={btn} onClick={() => void act(async () => { const r = await call<{ paid?: boolean }>(workspaceId, `/${kind}/${id}/account`, 'PUT', { accountId: pick[id] }); return r.paid ? 'Account set and the donation was recorded as paid.' : 'Paying account set.' })}>Set account</button>
    </span>)

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><HeartHandshake className="h-4 w-4 text-[#4edea3]" /> Charity and giving</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">Every donation is decided under the company approval policy. Approval does not pay: finance chooses the paying account, and "paid" means the donation was recorded in the company ledger. This system does not move real money.</p>

      {recordUrl && <ApprovalRecordView url={recordUrl} onClose={() => setRecordUrl(null)} />}
      {summary.length > 0 && <section className={card} aria-label="Giving by currency"><h3 className="mb-2 text-xs font-semibold text-white">Giving by currency</h3><ul className="space-y-1 text-xs">{summary.map((s) => <li key={s.currency}><strong className="text-white">{s.currency}</strong>: paid {money(s.paidTotal, s.currency)} in {s.paidCount} payment{s.paidCount === 1 ? '' : 's'}; still committed under recurring donations {money(s.committedRemaining, s.currency)}</li>)}</ul><p className="mt-1 text-[11px] text-[#86948a]">Currencies are never added together.</p></section>}
      <section className={card} aria-label="Donation requests">
        <h3 className="mb-2 text-xs font-semibold text-white">Donation requests</h3>
        <form className="grid gap-2 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/requests', 'POST', form); setForm({ ...form, recipientName: '', purpose: '', amount: '' }); return 'Donation request submitted for approval.' }) }}>
          <input aria-label="Charity name" className={input} placeholder="Charity or recipient" value={form.recipientName} onChange={(e) => setForm({ ...form, recipientName: e.target.value })} required />
          <div className="flex gap-2"><input aria-label="Donation amount" className={input} placeholder="Amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required /><input aria-label="Donation currency" className={`${input} w-24`} maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></div>
          <input aria-label="Donation purpose" className={`${input} md:col-span-2`} placeholder="What is it for?" value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} required />
          <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Submit donation for approval</button>
        </form>
        {requests.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><strong className="text-white">{r.recipientName}</strong> · {money(r.amount, r.currency)} · {r.purpose} · <span className={`rounded px-1.5 py-0.5 ${TONE[r.status] ?? 'bg-[#2b3851]'}`}>{label(r.status)}</span>{r.status === 'approved' && !r.accountId ? ' · waiting for finance to choose a paying account' : ''}</span>
            <span className="flex flex-wrap gap-2">{['pending', 'approved'].includes(r.status) && accountPicker('requests', r.id, r.currency)}
              {r.status === 'pending' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/requests/${r.id}/cancel`, 'POST', {}); return 'Request cancelled.' })}>Cancel</button>}
              <button type="button" className={btn} onClick={() => setRecordUrl(`/api/charity/requests/${r.id}/record?workspaceId=${encodeURIComponent(workspaceId)}`)}>Track record</button></span></li>))}</ul>}
      </section>

      <section className={card} aria-label="Recurring mandates">
        <h3 className="mb-2 text-xs font-semibold text-white">Recurring donations</h3>
        <form className="grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ commitment: string }>(workspaceId, '/mandates', 'POST', { ...mForm, occurrences: Number(mForm.occurrences) }); return `Submitted for approval as a total commitment of ${r.commitment} ${mForm.currency}.` }) }}>
          <input aria-label="Mandate charity" className={input} placeholder="Charity or recipient" value={mForm.recipientName} onChange={(e) => setMForm({ ...mForm, recipientName: e.target.value })} required />
          <input aria-label="Mandate amount" className={input} placeholder="Amount per payment" inputMode="decimal" value={mForm.amount} onChange={(e) => setMForm({ ...mForm, amount: e.target.value })} required />
          <input aria-label="Mandate currency" className={input} maxLength={3} value={mForm.currency} onChange={(e) => setMForm({ ...mForm, currency: e.target.value.toUpperCase() })} />
          <select aria-label="Frequency" className={input} value={mForm.frequency} onChange={(e) => setMForm({ ...mForm, frequency: e.target.value })}>{(meta?.frequencies ?? ['monthly']).map((f) => <option key={f} value={f}>{f}</option>)}</select>
          <input aria-label="Start date" type="date" className={input} value={mForm.startDate} onChange={(e) => setMForm({ ...mForm, startDate: e.target.value })} required />
          <input aria-label="Number of payments" className={input} placeholder="Number of payments" inputMode="numeric" value={mForm.occurrences} onChange={(e) => setMForm({ ...mForm, occurrences: e.target.value })} required />
          <input aria-label="Mandate purpose" className={`${input} md:col-span-3`} placeholder="What is it for?" value={mForm.purpose} onChange={(e) => setMForm({ ...mForm, purpose: e.target.value })} required />
          <button type="submit" disabled={busy} className={`${primary} md:col-span-3 justify-center`}>Submit recurring donation for approval</button>
          <p className="text-[11px] text-[#86948a] md:col-span-3">A recurring donation always has a limit. The approval covers the whole commitment (amount x number of payments). To change the amount or recipient, cancel it and submit a new one.</p>
        </form>
        {mandates.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{mandates.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><strong className="text-white">{m.recipientName}</strong> · {money(m.amount, m.currency)} {m.frequency} · {m.occurrencesDone} of {m.totalOccurrences} paid{m.occurrencesSkipped ? `, ${m.occurrencesSkipped} skipped` : ''} · <span className={`rounded px-1.5 py-0.5 ${TONE[m.status] ?? 'bg-[#2b3851]'}`}>{label(m.status)}</span>{m.status === 'active' && !m.accountId ? ' · no paying account yet' : ''}</span>
            <span className="flex flex-wrap gap-2">{!['completed', 'rejected', 'cancelled'].includes(m.status) && accountPicker('mandates', m.id, m.currency)}
              {m.status === 'active' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/mandates/${m.id}/pause`, 'POST', {}); return 'Paused.' })}>Pause</button>}
              {m.status === 'paused' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { const r = await call<{ skipped: number }>(workspaceId, `/mandates/${m.id}/resume`, 'POST', {}); return r.skipped ? `Resumed. ${r.skipped} payment(s) that fell due while paused were skipped, not paid.` : 'Resumed.' })}>Resume</button>}
              {!['completed', 'rejected', 'cancelled'].includes(m.status) && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/mandates/${m.id}/cancel`, 'POST', {}); return 'Cancelled.' })}>Cancel</button>}
              <button type="button" className={btn} onClick={() => setRecordUrl(`/api/charity/mandates/${m.id}/record?workspaceId=${encodeURIComponent(workspaceId)}`)}>Track record</button></span></li>))}</ul>}
      </section>

      {meta?.canSeeAll && (
        <section className={card} aria-label="Recorded donation payments">
          <h3 className="mb-2 text-xs font-semibold text-white">Recorded payments</h3>
          {payments.length === 0 ? <p className="text-sm text-[#86948a]">Nothing recorded yet.</p> : <ul className="space-y-1 text-xs">{payments.map((p) => <li key={p.id}>{p.dueDate} · {money(p.amount, p.currency)} · <span className={`rounded px-1.5 py-0.5 ${TONE[p.status] ?? ''}`}>{p.status}</span>{p.note ? ` — ${p.note}` : ''}</li>)}</ul>}
        </section>)}
    </div>
  )
}
