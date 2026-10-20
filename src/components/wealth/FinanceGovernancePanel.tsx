import { useCallback, useEffect, useState } from 'react'
import { Scale } from 'lucide-react'
import { ApprovalRecordView } from './ApprovalRecordView'
import { AutomationSettings } from './AutomationSettings'

interface Meta { canManageBudgets: boolean; canSeeAll: boolean; accounts: Array<{ id: string; name: string; currency: string; currentBalance: string }> }
interface Payment { id: string; payeeName: string; amount: string; currency: string; category: string | null; status: string; accountId: string | null; overBudget: boolean; approvalRequestId: string | null }
interface Budget { id: string; name: string; category: string | null; currency: string; limitAmount: string; paid: string; committed: string; pending: string; remaining: string; periodStart: string; periodEnd: string; status: string }
interface Distribution { id: string; totalAmount: string; currency: string; reason: string; status: string; approvalRequestId: string | null; lines: Array<{ id: string; partnerName: string | null; amount: string; profitSharePercent: string; status: string }> }
interface CurrencyReport { currency: string; assets: string; liabilities: string; equity: string; income: string; expenses: string; netIncome: string; balanced: boolean }
interface Recon { financeAccountId: string; name: string; currency: string; financeBalance: string; ledgerBalance: string | null; difference: string | null; inLedger: boolean }
interface LedgerAccount { id: string; code: string; name: string; currency: string; accountType: string; status: string }
interface Proposal { id: string; memo: string; reason: string; currency: string; totalAmount: string; entryDate: string; status: string; approvalRequestId: string | null }
interface JLine { accountId: string; side: 'debit' | 'credit'; amount: string }
interface Grant { id: string; supportUserId: string; reason: string; status: string; expiresAt: string | null; uses: number; lastUsedAt: string | null }

async function call<T>(url: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const TONE: Record<string, string> = { applied: 'bg-[#4edea3]/20 text-[#4edea3]', pending: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#8ab4ff]/20 text-[#8ab4ff]', paid: 'bg-[#4edea3]/20 text-[#4edea3]', active: 'bg-[#4edea3]/20 text-[#4edea3]', rejected: 'bg-red-900/40 text-red-200', revoked: 'bg-red-900/40 text-red-200' }
const money = (a: string, c: string) => `${c} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
const label = (v: string) => v.replace(/_/g, ' ')

type Section = 'payments' | 'budgets' | 'distributions' | 'ledger' | 'support' | 'automations'

/** Payments, budgets, partner distributions, the double-entry ledger and platform support access. Every currency is shown on its own. */
export function FinanceGovernancePanel({ workspaceId }: { workspaceId: string }) {
  const [section, setSection] = useState<Section>('payments')
  const [meta, setMeta] = useState<Meta | null>(null)
  const [payments, setPayments] = useState<Payment[]>([])
  const [budgets, setBudgets] = useState<Budget[]>([])
  const [distributions, setDistributions] = useState<Distribution[]>([])
  const [report, setReport] = useState<CurrencyReport[]>([])
  const [recon, setRecon] = useState<Recon[]>([])
  const [grants, setGrants] = useState<Grant[]>([])
  const [ledgerAccounts, setLedgerAccounts] = useState<LedgerAccount[]>([])
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [jForm, setJForm] = useState({ entryDate: new Date().toISOString().slice(0, 10), memo: '', reason: '', currency: 'USD' })
  const [jLines, setJLines] = useState<JLine[]>([{ accountId: '', side: 'debit', amount: '' }, { accountId: '', side: 'credit', amount: '' }])
  const [recordUrl, setRecordUrl] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<Record<string, string>>({})
  const [pForm, setPForm] = useState({ payeeName: '', amount: '', currency: 'USD', category: '', purpose: '', overBudgetReason: '' })
  const [bForm, setBForm] = useState({ name: '', category: '', currency: 'USD', limitAmount: '', periodStart: `${new Date().getFullYear()}-01-01`, periodEnd: `${new Date().getFullYear()}-12-31` })
  const [dForm, setDForm] = useState({ amount: '', currency: 'USD', reason: '' })
  const q = `workspaceId=${encodeURIComponent(workspaceId)}`

  const load = useCallback(async () => {
    try {
      const m = meta ?? await call<Meta>(`/api/payments/meta?${q}`)
      setMeta(m)
      const scope = m.canSeeAll ? '&scope=all' : ''
      if (section === 'payments') setPayments((await call<{ requests: Payment[] }>(`/api/payments/requests?${q}${scope}`)).requests)
      if (section === 'budgets' && m.canSeeAll) setBudgets((await call<{ budgets: Budget[] }>(`/api/payments/budgets?${q}`)).budgets)
      if (section === 'distributions') setDistributions((await call<{ distributions: Distribution[] }>(`/api/distributions?${q}`)).distributions)
      if (section === 'ledger' && m.canSeeAll) {
        const [r, c] = await Promise.all([call<{ byCurrency: CurrencyReport[] }>(`/api/ledger/report?${q}`), call<{ accounts: Recon[] }>(`/api/ledger/reconciliation?${q}`)])
        setReport(r.byCurrency); setRecon(c.accounts)
        const [a, pr] = await Promise.all([call<{ accounts: LedgerAccount[] }>(`/api/ledger/accounts?${q}`), call<{ proposals: Proposal[] }>(`/api/ledger/proposals?${q}`)])
        setLedgerAccounts(a.accounts); setProposals(pr.proposals)
      }
      if (section === 'support') setGrants((await call<{ grants: Grant[] }>(`/api/support-access/grants?${q}`)).grants)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load') }
  }, [q, section, meta])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const picker = (kind: 'payments/requests' | 'distributions', id: string, currency: string) => meta?.canManageBudgets && (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select aria-label="Paying account" className="rounded border border-[#2b3851] bg-[#0b1220] px-1 py-0.5 text-xs text-white" value={pick[id] ?? ''} onChange={(e) => setPick({ ...pick, [id]: e.target.value })}>
        <option value="">Choose paying account</option>{meta.accounts.filter((a) => a.currency === currency).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currentBalance} {a.currency})</option>)}</select>
      <button type="button" disabled={busy || !pick[id]} className={btn} onClick={() => void act(async () => { const r = await call<{ paid: boolean }>(`/api/${kind}/${kind === 'distributions' ? `${id}/account` : `${id}/account`}`, 'PUT', { workspaceId, accountId: pick[id] }); return r.paid ? 'Account set and the payment was recorded in the ledger.' : 'Paying account set. It is recorded once the approval is complete and the account has enough money.' })}>Set account</button></span>)

  const sections: Array<[Section, string]> = [['payments', 'Payments'], ['budgets', 'Budgets'], ['distributions', 'Partner distributions'], ['ledger', 'Ledger by currency'], ['support', 'Support access'], ['automations', 'Automations']]

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Scale className="h-4 w-4 text-[#4edea3]" /> Finance governance</header>
      <nav className="flex flex-wrap gap-2" aria-label="Finance governance sections">{sections.map(([id, text]) => <button key={id} type="button" onClick={() => { setSection(id); setRecordUrl(null) }} className={`${btn} ${section === id ? 'border-[#4edea3] text-[#4edea3]' : ''}`}>{text}</button>)}</nav>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">Every amount has its own currency. Dollars are totalled with dollars and rupees with rupees; currencies are never added together or converted. Approval does not pay: finance chooses the paying account, and "paid" means recorded in the company ledger. No real money moves from this system.</p>
      {recordUrl && <ApprovalRecordView url={recordUrl} onClose={() => setRecordUrl(null)} />}

      {section === 'payments' && (
        <section className={card} aria-label="Payment requests">
          <h3 className="mb-2 text-xs font-semibold text-white">Payment requests</h3>
          <form className="grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ overBudget: boolean; budget: { name: string } | null }>('/api/payments/requests', 'POST', { workspaceId, ...pForm, overBudgetReason: pForm.overBudgetReason || undefined }); setPForm({ ...pForm, payeeName: '', amount: '', purpose: '', overBudgetReason: '' }); return `Payment request submitted for approval. ${r.budget ? `Counted against budget "${r.budget.name}".` : 'No budget covers it.'}${r.overBudget ? ' It is flagged as over budget.' : ''}` }) }}>
            <input aria-label="Payee" className={input} placeholder="Who is being paid" value={pForm.payeeName} onChange={(e) => setPForm({ ...pForm, payeeName: e.target.value })} required />
            <input aria-label="Payment amount" className={input} placeholder="Amount" inputMode="decimal" value={pForm.amount} onChange={(e) => setPForm({ ...pForm, amount: e.target.value })} required />
            <input aria-label="Payment currency" className={input} placeholder="Currency (USD, PKR...)" maxLength={3} value={pForm.currency} onChange={(e) => setPForm({ ...pForm, currency: e.target.value.toUpperCase() })} required />
            <input aria-label="Payment category" className={input} placeholder="Category (matches a budget)" value={pForm.category} onChange={(e) => setPForm({ ...pForm, category: e.target.value })} />
            <input aria-label="Payment purpose" className={`${input} md:col-span-2`} placeholder="What is it for?" value={pForm.purpose} onChange={(e) => setPForm({ ...pForm, purpose: e.target.value })} required />
            <input aria-label="Reason if over budget" className={`${input} md:col-span-3`} placeholder="Only if it exceeds the budget: why it is needed anyway" value={pForm.overBudgetReason} onChange={(e) => setPForm({ ...pForm, overBudgetReason: e.target.value })} />
            <button type="submit" disabled={busy} className={`${primary} md:col-span-3 justify-center`}>Submit payment for approval</button>
          </form>
          {payments.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><strong className="text-white">{p.payeeName}</strong> · {money(p.amount, p.currency)}{p.category ? ` · ${p.category}` : ''} · <span className={`rounded px-1.5 py-0.5 ${TONE[p.status] ?? 'bg-[#2b3851]'}`}>{label(p.status)}</span>{p.overBudget ? ' · over budget' : ''}{p.status === 'approved' && !p.accountId ? ' · waiting for finance to choose an account' : ''}</span>
              <span className="flex flex-wrap gap-2">{['pending', 'approved'].includes(p.status) && picker('payments/requests', p.id, p.currency)}
                {p.status === 'pending' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/payments/requests/${p.id}/cancel`, 'POST', { workspaceId }); return 'Cancelled.' })}>Cancel</button>}
                <button type="button" className={btn} onClick={() => setRecordUrl(`/api/payments/requests/${p.id}/record?${q}`)}>Track record</button></span></li>))}</ul>}
        </section>)}

      {section === 'budgets' && (
        <section className={card} aria-label="Budgets">
          <h3 className="mb-2 text-xs font-semibold text-white">Budgets</h3>
          {!meta?.canSeeAll ? <p className="text-sm text-[#86948a]">Only finance can see budgets.</p> : (<>
            {meta.canManageBudgets && (
              <form className="mb-3 grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call('/api/payments/budgets', 'POST', { workspaceId, ...bForm, category: bForm.category || undefined }); setBForm({ ...bForm, name: '', limitAmount: '' }); return 'Budget created.' }) }}>
                <input aria-label="Budget name" className={input} placeholder="Budget name" value={bForm.name} onChange={(e) => setBForm({ ...bForm, name: e.target.value })} required />
                <input aria-label="Budget category" className={input} placeholder="Category (optional)" value={bForm.category} onChange={(e) => setBForm({ ...bForm, category: e.target.value })} />
                <div className="flex gap-2"><input aria-label="Budget limit" className={input} placeholder="Limit" inputMode="decimal" value={bForm.limitAmount} onChange={(e) => setBForm({ ...bForm, limitAmount: e.target.value })} required /><input aria-label="Budget currency" className={`${input} w-24`} maxLength={3} value={bForm.currency} onChange={(e) => setBForm({ ...bForm, currency: e.target.value.toUpperCase() })} /></div>
                <input aria-label="Budget starts" type="date" className={input} value={bForm.periodStart} onChange={(e) => setBForm({ ...bForm, periodStart: e.target.value })} required />
                <input aria-label="Budget ends" type="date" className={input} value={bForm.periodEnd} onChange={(e) => setBForm({ ...bForm, periodEnd: e.target.value })} required />
                <button type="submit" disabled={busy} className={`${primary} justify-center`}>Create budget</button>
              </form>)}
            {budgets.length === 0 ? <p className="text-sm text-[#86948a]">No budgets yet.</p> : <ul className="space-y-1 text-xs">{budgets.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2"><span><strong className="text-white">{b.name}</strong> ({b.currency}){b.category ? ` · ${b.category}` : ''} · limit {money(b.limitAmount, b.currency)} · paid {money(b.paid, b.currency)} · committed {money(b.committed, b.currency)} · pending {money(b.pending, b.currency)} · <strong className={Number(b.remaining) < 0 ? 'text-red-300' : 'text-[#8ff0bf]'}>remaining {money(b.remaining, b.currency)}</strong>{b.status === 'closed' ? ' · closed' : ''}</span>
                {meta.canManageBudgets && b.status === 'active' && <button type="button" disabled={busy} className={btn} onClick={() => { const v = window.prompt(`New limit for "${b.name}" (${b.currency}). This needs approval.`); const why = v ? window.prompt('Why is the limit changing?') : null; if (v && why) void act(async () => { await call(`/api/payments/budgets/${b.id}/change`, 'POST', { workspaceId, newLimit: v, reason: why }); return 'Budget change submitted for approval.' }) }}>Ask to change limit</button>}</li>))}</ul>}
          </>)}
        </section>)}

      {section === 'distributions' && (
        <section className={card} aria-label="Partner distributions">
          <h3 className="mb-2 text-xs font-semibold text-white">Partner distributions</h3>
          <form className="grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call('/api/distributions', 'POST', { workspaceId, ...dForm }); setDForm({ ...dForm, amount: '', reason: '' }); return 'Distribution submitted for approval. Each partner\'s share is fixed from the profit-share percentages now.' }) }}>
            <input aria-label="Distribution amount" className={input} placeholder="Total amount" inputMode="decimal" value={dForm.amount} onChange={(e) => setDForm({ ...dForm, amount: e.target.value })} required />
            <input aria-label="Distribution currency" className={input} maxLength={3} value={dForm.currency} onChange={(e) => setDForm({ ...dForm, currency: e.target.value.toUpperCase() })} required />
            <input aria-label="Distribution reason" className={input} placeholder="What is it? (e.g. Q3 profit)" value={dForm.reason} onChange={(e) => setDForm({ ...dForm, reason: e.target.value })} required />
            <button type="submit" disabled={busy} className={`${primary} md:col-span-3 justify-center`}>Submit distribution for approval</button>
          </form>
          {distributions.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{distributions.map((d) => (
            <li key={d.id} className="py-2"><div className="flex flex-wrap items-center justify-between gap-2"><span><strong className="text-white">{money(d.totalAmount, d.currency)}</strong> · {d.reason} · <span className={`rounded px-1.5 py-0.5 ${TONE[d.status] ?? 'bg-[#2b3851]'}`}>{label(d.status)}</span></span>
              <span className="flex flex-wrap gap-2">{['pending', 'approved'].includes(d.status) && picker('distributions', d.id, d.currency)}{d.approvalRequestId && <button type="button" className={btn} onClick={() => setRecordUrl(`/api/distributions/${d.id}/record?${q}`)}>Track record</button>}</span></div>
              <p className="mt-1 text-[#bbcabf]">{d.lines.map((l) => `${l.partnerName ?? 'Partner'} ${Number(l.profitSharePercent)}% = ${money(l.amount, d.currency)}${l.status === 'paid' ? ' (paid)' : ''}`).join(' · ')}</p></li>))}</ul>}
        </section>)}

      {section === 'ledger' && (
        <section className={card} aria-label="Ledger by currency">
          <h3 className="mb-2 text-xs font-semibold text-white">Double-entry ledger, one currency at a time</h3>
          {!meta?.canSeeAll ? <p className="text-sm text-[#86948a]">Only finance can see the ledger.</p> : (<>
            {report.length === 0 ? <p className="text-sm text-[#86948a]">No ledger entries yet. Payments, donations, distributions and loans are recorded here as they happen.</p> : (
              <div className="grid gap-3 md:grid-cols-2">{report.map((r) => (
                <div key={r.currency} className="rounded-xl border border-[#222a3d] p-3 text-xs"><p className="mb-1 font-semibold text-white">{r.currency} <span className={r.balanced ? 'text-[#8ff0bf]' : 'text-red-300'}>{r.balanced ? 'balanced' : 'OUT OF BALANCE'}</span></p>
                  <p>Assets {money(r.assets, r.currency)} · Liabilities {money(r.liabilities, r.currency)} · Equity {money(r.equity, r.currency)}</p><p>Income {money(r.income, r.currency)} · Expenses {money(r.expenses, r.currency)} · Net {money(r.netIncome, r.currency)}</p></div>))}</div>)}
            <h4 className="mt-4 mb-1 text-xs font-semibold text-white">Do the books agree with the bank accounts?</h4>
            <ul className="space-y-0.5 text-xs">{recon.map((a) => <li key={a.financeAccountId}>{a.name} ({a.currency}): account {money(a.financeBalance, a.currency)} · ledger {a.ledgerBalance === null ? 'not started' : money(a.ledgerBalance, a.currency)}{a.inLedger && a.difference !== '0.00' ? <span className="text-[#f0b44d]"> · difference {money(a.difference ?? '0', a.currency)} (money moved through a flow that is not journaled yet)</span> : ''}</li>)}</ul>
            <h4 className="mt-4 mb-1 text-xs font-semibold text-white">Propose a manual journal entry</h4>
            <p className="mb-2 text-xs text-[#bbcabf]">Nothing is posted until the entry is approved in Approvals. Debits must equal credits, in one currency.</p>
            {meta?.canManageBudgets ? (
              <div className="space-y-2 text-xs">
                <div className="grid gap-2 md:grid-cols-4">
                  <input aria-label="Entry date" type="date" className={input} value={jForm.entryDate} onChange={(e) => setJForm({ ...jForm, entryDate: e.target.value })} />
                  <input aria-label="Currency" className={input} maxLength={3} value={jForm.currency} onChange={(e) => setJForm({ ...jForm, currency: e.target.value.toUpperCase() })} />
                  <input aria-label="Memo" className={`${input} md:col-span-2`} placeholder="What is this entry?" value={jForm.memo} onChange={(e) => setJForm({ ...jForm, memo: e.target.value })} />
                </div>
                <input aria-label="Reason" className={input} placeholder="Why is a manual entry needed?" value={jForm.reason} onChange={(e) => setJForm({ ...jForm, reason: e.target.value })} />
                {jLines.map((l, i) => (
                  <div key={i} className="grid gap-2 md:grid-cols-[1fr_8rem_8rem_auto]">
                    <select aria-label={`Line ${i + 1} account`} className={input} value={l.accountId} onChange={(e) => setJLines(jLines.map((x, j) => (j === i ? { ...x, accountId: e.target.value } : x)))}>
                      <option value="">Choose account</option>{ledgerAccounts.filter((a) => a.status === 'active' && a.currency === jForm.currency).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select>
                    <select aria-label={`Line ${i + 1} side`} className={input} value={l.side} onChange={(e) => setJLines(jLines.map((x, j) => (j === i ? { ...x, side: e.target.value as JLine['side'] } : x)))}><option value="debit">Debit</option><option value="credit">Credit</option></select>
                    <input aria-label={`Line ${i + 1} amount`} inputMode="decimal" className={input} placeholder="0.00" value={l.amount} onChange={(e) => setJLines(jLines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                    <button type="button" className={btn} disabled={jLines.length <= 2} onClick={() => setJLines(jLines.filter((_, j) => j !== i))}>Remove</button>
                  </div>))}
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={btn} onClick={() => setJLines([...jLines, { accountId: '', side: 'debit', amount: '' }])}>Add line</button>
                  <button type="button" disabled={busy} className={primary} onClick={() => void act(async () => {
                    await call('/api/ledger/proposals', 'POST', { workspaceId, ...jForm, lines: jLines.map((l) => ({ accountId: l.accountId, [l.side]: l.amount })) })
                    setJForm({ ...jForm, memo: '', reason: '' }); setJLines([{ accountId: '', side: 'debit', amount: '' }, { accountId: '', side: 'credit', amount: '' }])
                    return 'Submitted for approval. It is posted to the ledger only once approved.'
                  })}>Submit for approval</button>
                </div>
              </div>) : <p className="text-xs text-[#86948a]">Only people with finance management rights can propose entries.</p>}
            {proposals.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{proposals.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{p.entryDate} · {p.memo} · {money(p.totalAmount, p.currency)} · <span className={`rounded px-1.5 py-0.5 ${TONE[p.status] ?? 'bg-[#2b3851]'}`}>{label(p.status)}</span></span>
                {p.status === 'pending' && meta?.canManageBudgets && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/ledger/proposals/${p.id}/cancel`, 'POST', { workspaceId }); return 'Proposal cancelled.' })}>Cancel</button>}</li>))}</ul>}
          </>)}
        </section>)}

      {section === 'automations' && <AutomationSettings workspaceId={workspaceId} />}

      {section === 'support' && (
        <section className={card} aria-label="Platform support access">
          <h3 className="mb-2 text-xs font-semibold text-white">Platform support access</h3>
          <p className="mb-2 text-xs text-[#bbcabf]">Platform support has no standing access. They must ask; you decide through Approvals; access is limited to technical diagnostics and lasts at most 24 hours; you can end it here at any moment; every use is in your audit trail.</p>
          {grants.length === 0 ? <p className="text-sm text-[#86948a]">Support has never asked for access.</p> : <ul className="divide-y divide-[#222a3d] text-xs">{grants.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{g.reason} · <span className={`rounded px-1.5 py-0.5 ${TONE[g.status] ?? 'bg-[#2b3851]'}`}>{g.status}</span>{g.expiresAt ? ` · until ${new Date(g.expiresAt).toLocaleString()}` : ''} · used {g.uses} time{g.uses === 1 ? '' : 's'}{g.lastUsedAt ? `, last ${new Date(g.lastUsedAt).toLocaleString()}` : ''}</span>
              {['active', 'requested'].includes(g.status) && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/support-access/grants/${g.id}/revoke`, 'POST', { workspaceId }); return 'Support access ended.' })}>End access now</button>}</li>))}</ul>}
        </section>)}
    </div>
  )
}
