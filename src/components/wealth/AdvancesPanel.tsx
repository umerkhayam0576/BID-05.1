import { useCallback, useEffect, useRef, useState } from 'react'
import { Wallet } from 'lucide-react'
import { ApprovalRecordView } from './ApprovalRecordView'

interface Meta { userId: string; canRequest: boolean; canSeeAll: boolean; canDisburse: boolean; maxInstallments: number; accounts: Array<{ id: string; name: string; currency: string; currentBalance: string }> }
interface Advance { id: string; employeeName: string; requestedByUserId: string; amount: string; currency: string; installments: number; installmentAmount: string; reason: string; status: string; repaidAmount: string; outstanding: string }
interface Repayment { amount: string; period: string; state: string }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/workspace/hr/advances${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const TONE: Record<string, string> = { pending_approval: 'bg-[#f0b44d]/20 text-[#f0b44d]', needs_revision: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#8ab4ff]/20 text-[#8ab4ff]', disbursed: 'bg-[#8ab4ff]/20 text-[#8ab4ff]', repaid: 'bg-[#4edea3]/20 text-[#4edea3]', rejected: 'bg-red-900/40 text-red-200', cancelled: 'bg-slate-700/60 text-slate-200' }
const label = (v: string) => v.replace(/_/g, ' ')
const money = (a: string, c: string) => `${c} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`

/** Salary advances. Approval is separate from payment: "disbursed" means recorded in the company ledger, not that money moved. Repaid through payroll. */
export function AdvancesPanel({ workspaceId, readOnlyPreview = false }: { workspaceId: string; readOnlyPreview?: boolean }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [advances, setAdvances] = useState<Advance[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ amount: '', currency: 'USD', installments: '3', reason: '' })
  const [pick, setPick] = useState<Record<string, string>>({})
  const [scope, setScope] = useState<'mine' | 'all'>('mine')
  const scopeChosen = useRef(false)
  const [recordUrl, setRecordUrl] = useState<string | null>(null)
  const [openRepayments, setOpenRepayments] = useState<string | null>(null)
  const [repayments, setRepayments] = useState<Repayment[]>([])

  const load = useCallback(async () => {
    if (readOnlyPreview) return
    try {
      const m = await call<Meta>(workspaceId, '/meta')
      setMeta(m)
      // People who can act on everyone's items (finance, payroll) start on the full list, so work waiting for them is not hidden.
      if (!scopeChosen.current) { scopeChosen.current = true; if (m.canSeeAll && scope !== 'all') { setScope('all'); return } }
      setAdvances((await call<{ advances: Advance[] }>(workspaceId, `/${m.canSeeAll && scope === 'all' ? '?scope=all' : ''}`)).advances)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load salary advances') }
  }, [workspaceId, readOnlyPreview, scope])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const toggleRepayments = async (id: string) => {
    if (openRepayments === id) { setOpenRepayments(null); return }
    setOpenRepayments(id); setRepayments([])
    try { setRepayments((await call<{ repayments: Repayment[] }>(workspaceId, `/${id}/repayments`)).repayments) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load repayments') }
  }

  if (readOnlyPreview) {
    return <section className={`${card} text-[#dae2fd]`} aria-label="Salary advances preview"><h3 className="text-sm font-semibold text-white">Salary advances</h3><p className="mt-1 text-xs text-[#86948a]">Preview only. Employees ask for an advance here; approvers decide under the company policy; finance records the payout; payroll takes the repayments.</p></section>
  }

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Wallet className="h-4 w-4 text-[#4edea3]" /> Salary advances</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">An advance is decided under the company approval policy. Approval does not pay: finance chooses the paying account, and &quot;disbursed&quot; means the payout was recorded in the company ledger. This system does not move real money. It is repaid in equal monthly installments taken from pay when a payroll run is paid, never more than that month&apos;s gross pay. One advance at a time.</p>
      {recordUrl && <ApprovalRecordView url={recordUrl} onClose={() => setRecordUrl(null)} />}

      {meta?.canRequest && (
        <section className={card} aria-label="New salary advance">
          <h3 className="mb-2 text-xs font-semibold text-white">Ask for an advance</h3>
          <form className="grid gap-2 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/', 'POST', { ...form, installments: Number(form.installments) }); setForm({ ...form, amount: '', reason: '' }); return 'Advance request submitted for approval.' }) }}>
            <div className="flex gap-2">
              <input aria-label="Advance amount" className={input} placeholder="Amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
              <input aria-label="Advance currency" className={`${input} w-24`} maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} required />
            </div>
            <input aria-label="Number of installments" className={input} placeholder={`Installments (1 to ${meta.maxInstallments})`} inputMode="numeric" value={form.installments} onChange={(e) => setForm({ ...form, installments: e.target.value })} required />
            <input aria-label="Advance reason" className={`${input} md:col-span-2`} placeholder="What is it for?" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required />
            <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Submit advance for approval</button>
          </form>
        </section>)}

      <section className={card} aria-label="Salary advances list">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-white">{scope === 'all' ? 'All advances' : 'My advances'}</h3>
          {meta?.canSeeAll && <button type="button" className={btn} onClick={() => setScope(scope === 'all' ? 'mine' : 'all')}>{scope === 'all' ? 'Show only mine' : 'Show everyone’s'}</button>}
        </div>
        {advances.length === 0 ? <p className="text-sm text-[#86948a]">No advances yet.</p> : (
          <ul className="divide-y divide-[#222a3d] text-xs">{advances.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{scope === 'all' && <strong className="mr-1 text-white">{a.employeeName}</strong>}{money(a.amount, a.currency)} · {a.installments} × {money(a.installmentAmount, a.currency)} · {a.reason} · <span className={`rounded px-1.5 py-0.5 ${TONE[a.status] ?? 'bg-slate-700/60 text-slate-200'}`}>{label(a.status)}</span>{['disbursed', 'repaid'].includes(a.status) && <span className="ml-1 text-[#86948a]">repaid {money(a.repaidAmount, a.currency)}, outstanding {money(a.outstanding, a.currency)}</span>}</span>
              <span className="flex flex-wrap items-center gap-2">
                {a.status === 'approved' && meta?.canDisburse && (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <select aria-label="Paying account" className="rounded border border-[#2b3851] bg-[#0b1220] px-1 py-0.5 text-xs text-white" value={pick[a.id] ?? ''} onChange={(e) => setPick({ ...pick, [a.id]: e.target.value })}>
                      <option value="">Choose account</option>{meta.accounts.filter((x) => x.currency === a.currency).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.currentBalance})</option>)}
                    </select>
                    <button type="button" disabled={busy || !pick[a.id]} className={primary} onClick={() => void act(async () => { await call(workspaceId, `/${a.id}/disburse`, 'POST', { accountId: pick[a.id] }); return 'Disbursement recorded in the ledger.' })}>Record disbursement</button>
                  </span>)}
                {a.status === 'pending_approval' && a.requestedByUserId === meta?.userId && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/${a.id}/cancel`, 'POST', {}); return 'Request cancelled.' })}>Cancel</button>}
                {['disbursed', 'repaid'].includes(a.status) && <button type="button" className={btn} onClick={() => void toggleRepayments(a.id)}>{openRepayments === a.id ? 'Hide repayments' : 'Repayments'}</button>}
                <button type="button" className={btn} onClick={() => setRecordUrl(`/api/workspace/hr/advances/${a.id}/record?workspaceId=${encodeURIComponent(workspaceId)}`)}>Track record</button>
              </span>
              {openRepayments === a.id && (
                <div className="w-full rounded-lg border border-[#222a3d] bg-[#0b1220] p-3" aria-label="Repayments">
                  {repayments.length === 0 ? <p className="text-[#86948a]">Nothing scheduled yet. The next payroll draft takes the first installment.</p> : (
                    <ul className="space-y-1">{repayments.map((r) => <li key={`${r.period}-${r.state}`}>{r.period}: {money(r.amount, a.currency)} · {r.state}</li>)}</ul>)}
                </div>)}
            </li>))}</ul>)}
      </section>
    </div>
  )
}
