import { useCallback, useEffect, useState } from 'react'
import { Receipt } from 'lucide-react'
import { ApprovalRecordView } from './ApprovalRecordView'

interface Meta { canSubmit: boolean; canSeeAll: boolean; canReimburse: boolean; accounts: Array<{ id: string; name: string; currency: string; currentBalance: string }> }
interface Claim { id: string; category: string; description: string; amount: string; currency: string; expenseDate: string; status: string; employeeUserId: string | null; approvalRequestId: string }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/expenses${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const TONE: Record<string, string> = { pending_approval: 'bg-[#f0b44d]/20 text-[#f0b44d]', needs_revision: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#8ab4ff]/20 text-[#8ab4ff]', reimbursed: 'bg-[#4edea3]/20 text-[#4edea3]', rejected: 'bg-red-900/40 text-red-200', cancelled: 'bg-slate-700/60 text-slate-200' }
const label = (v: string) => v.replace(/_/g, ' ')
const money = (a: string, c: string) => `${c} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
const today = () => new Date().toISOString().slice(0, 10)

/** Expense claims. Approval is separate from payment: "reimbursed" means the payment was recorded in the company ledger, not that money moved. */
export function ExpenseClaimsPanel({ workspaceId, readOnlyPreview = false }: { workspaceId: string; readOnlyPreview?: boolean }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [claims, setClaims] = useState<Claim[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ category: '', description: '', amount: '', currency: 'USD', expenseDate: today() })
  const [pick, setPick] = useState<Record<string, string>>({})
  const [recordUrl, setRecordUrl] = useState<string | null>(null)
  const [scope, setScope] = useState<'mine' | 'all'>('mine')

  const load = useCallback(async () => {
    if (readOnlyPreview) return
    try {
      const m = await call<Meta>(workspaceId, '/meta')
      setMeta(m)
      const useScope = m.canSeeAll && scope === 'all' ? '?scope=all' : ''
      setClaims((await call<{ claims: Claim[] }>(workspaceId, `/claims${useScope}`)).claims)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load expense claims') }
  }, [workspaceId, readOnlyPreview, scope])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }

  if (readOnlyPreview) {
    return <section className={`${card} text-[#dae2fd]`} aria-label="Expense claims preview"><h3 className="text-sm font-semibold text-white">Expense claims</h3><p className="mt-1 text-xs text-[#86948a]">Preview only. Employees submit claims here; approvers decide under the company policy; finance records the reimbursement.</p></section>
  }

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Receipt className="h-4 w-4 text-[#4edea3]" /> Expense claims</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">Every claim is decided under the company approval policy. Approval does not pay: finance chooses the paying account, and "reimbursed" means the payment was recorded in the company ledger. This system does not move real money. Receipts cannot be attached yet.</p>
      {recordUrl && <ApprovalRecordView url={recordUrl} onClose={() => setRecordUrl(null)} />}

      {meta?.canSubmit && (
        <section className={card} aria-label="New expense claim">
          <h3 className="mb-2 text-xs font-semibold text-white">New claim</h3>
          <form className="grid gap-2 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/claims', 'POST', form); setForm({ ...form, description: '', amount: '' }); return 'Claim submitted for approval.' }) }}>
            <input aria-label="Expense category" className={input} placeholder="Category (travel, meals, supplies...)" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} required />
            <input aria-label="Expense date" type="date" max={today()} className={input} value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} required />
            <div className="flex gap-2">
              <input aria-label="Expense amount" className={input} placeholder="Amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
              <input aria-label="Expense currency" className={`${input} w-24`} maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} required />
            </div>
            <input aria-label="Expense description" className={input} placeholder="What was it for?" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required />
            <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Submit claim for approval</button>
          </form>
        </section>)}

      <section className={card} aria-label="Expense claims list">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-white">{scope === 'all' ? 'All claims' : 'My claims'}</h3>
          {meta?.canSeeAll && <button type="button" className={btn} onClick={() => setScope(scope === 'all' ? 'mine' : 'all')}>{scope === 'all' ? 'Show only mine' : 'Show everyone’s'}</button>}
        </div>
        {claims.length === 0 ? <p className="text-sm text-[#86948a]">No claims yet.</p> : (
          <ul className="divide-y divide-[#222a3d] text-xs">{claims.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><strong className="text-white">{c.category}</strong> · {money(c.amount, c.currency)} · {c.description} · {c.expenseDate} · <span className={`rounded px-1.5 py-0.5 ${TONE[c.status] ?? 'bg-slate-700/60 text-slate-200'}`}>{label(c.status)}</span></span>
              <span className="flex flex-wrap items-center gap-2">
                {c.status === 'approved' && meta?.canReimburse && (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <select aria-label="Reimbursing account" className="rounded border border-[#2b3851] bg-[#0b1220] px-1 py-0.5 text-xs text-white" value={pick[c.id] ?? ''} onChange={(e) => setPick({ ...pick, [c.id]: e.target.value })}>
                      <option value="">Choose account</option>{meta.accounts.filter((a) => a.currency === c.currency).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currentBalance})</option>)}
                    </select>
                    <button type="button" disabled={busy || !pick[c.id]} className={primary} onClick={() => void act(async () => { await call(workspaceId, `/claims/${c.id}/reimburse`, 'POST', { accountId: pick[c.id] }); return 'Reimbursement recorded in the ledger.' })}>Record reimbursement</button>
                  </span>)}
                {c.status === 'pending_approval' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/claims/${c.id}/cancel`, 'POST', {}); return 'Claim cancelled.' })}>Cancel</button>}
                <button type="button" className={btn} onClick={() => setRecordUrl(`/api/expenses/claims/${c.id}/record?workspaceId=${encodeURIComponent(workspaceId)}`)}>Track record</button>
              </span>
            </li>))}</ul>)}
      </section>
    </div>
  )
}
