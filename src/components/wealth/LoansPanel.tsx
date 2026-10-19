import { useCallback, useEffect, useState } from 'react'
import { Landmark } from 'lucide-react'

interface Loan { id: string; currency: string; loanNumber: string; borrowerName: string; principalAmount: string; currentBalance: string; status: string; nextPaymentDue: string | null; maturityDate: string | null; borrowerUserId: string }
interface Installment { id: string; scheduleVersion: number; sequence: number; dueDate: string; totalDue: string; paidAmount: string; status: string; overdue: boolean; outstanding: string }
interface Schedule { loan: Loan; installments: Installment[]; restructures: Array<{ id: string; status: string; newTermMonths: number; reason: string }> }
interface Application { id: string; currency: string; applicantName: string; requestedAmount: string; requestedTermMonths: number | null; status: string; eligibilityStatus: string; metadata: { approvalRequestId?: string; disbursementAccountId?: string } | null }
interface Account { id: string; name: string; currency: string; currentBalance: string }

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
const usd = (v: string, currency: string) => `${currency} ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2 })}`

/** Loan applications, repayment schedules and restructuring. Decisions happen in Approvals; paying out happens here once finance chooses the account. */
export function LoansPanel({ workspaceId }: { workspaceId: string }) {
  const [mine, setMine] = useState<Array<{ loan: Loan }>>([])
  const [applications, setApplications] = useState<Application[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [allLoans, setAllLoans] = useState<Loan[]>([])
  const [schedule, setSchedule] = useState<Schedule | null>(null)
  const [canFinance, setCanFinance] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ requestedAmount: '', requestedTermMonths: '12', purpose: '', currency: '' })
  const [pick, setPick] = useState<Record<string, string>>({})
  const [rForm, setRForm] = useState({ newTermMonths: '12', reason: '' })
  const q = `workspaceId=${encodeURIComponent(workspaceId)}`

  const load = useCallback(async () => {
    try {
      setMine((await call<{ loans: Array<{ loan: Loan }> }>(`/api/loans/mine?${q}`)).loans)
      try {
        const [apps, loans, accts] = await Promise.all([
          call<Application[]>(`/api/finance/company/loan-applications?${q}`),
          call<Loan[]>(`/api/finance/company/loans?${q}`),
          call<{ accounts?: Account[] } | Account[]>(`/api/finance/company/accounts?${q}`),
        ])
        setApplications(apps); setAllLoans(loans); setAccounts(Array.isArray(accts) ? accts : accts.accounts ?? []); setCanFinance(true)
      } catch { setCanFinance(false) }
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load loans') }
  }, [q])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const open = (loanId: string) => act(async () => { setSchedule(await call<Schedule>(`/api/loans/${loanId}/schedule?${q}`)); return '' })
  const loanList = canFinance ? allLoans : mine.map((m) => m.loan)

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Landmark className="h-4 w-4 text-[#4edea3]" /> Loans and repayments</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">When the company has a loan approval policy, an application is decided in Approvals by the people the policy names (never by the applicant). Approval does not pay out: finance chooses the account, and the loan is created and the repayment schedule generated at that moment. Each loan has its own currency (the company currency unless you choose another); its repayments and paying account must be in that currency.</p>

      <section className={card} aria-label="Apply for a loan">
        <h3 className="mb-2 text-xs font-semibold text-white">Apply for a company loan</h3>
        <form className="grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ approvalRequestId: string | null; eligibility: { eligible: boolean; reasons: string[] } }>('/api/finance/company/loan-applications', 'POST', { workspaceId, requestedAmount: Number(form.requestedAmount), requestedTermMonths: Number(form.requestedTermMonths), purpose: form.purpose, currency: form.currency || undefined }); return `Application submitted${r.approvalRequestId ? ' for approval' : ''}. ${r.eligibility.eligible ? 'You meet the loan policy.' : `Note: ${r.eligibility.reasons.join('; ')}.`}` }) }}>
          <div className="flex gap-2"><input aria-label="Loan amount" className={input} placeholder="Amount" inputMode="decimal" value={form.requestedAmount} onChange={(e) => setForm({ ...form, requestedAmount: e.target.value })} required /><input aria-label="Loan currency" className={`${input} w-24`} placeholder="Currency" maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></div>
          <input aria-label="Loan term in months" className={input} placeholder="Term (months)" inputMode="numeric" value={form.requestedTermMonths} onChange={(e) => setForm({ ...form, requestedTermMonths: e.target.value })} required />
          <input aria-label="Loan purpose" className={input} placeholder="Purpose" value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} required />
          <button type="submit" disabled={busy} className={`${primary} md:col-span-3 justify-center`}>Submit application</button>
        </form>
      </section>

      {canFinance && applications.some((a) => a.status === 'pending' && a.metadata?.approvalRequestId) && (
        <section className={card} aria-label="Applications waiting for payout">
          <h3 className="mb-2 text-xs font-semibold text-white">Applications decided through Approvals</h3>
          <ul className="divide-y divide-[#222a3d] text-xs">{applications.filter((a) => a.status === 'pending' && a.metadata?.approvalRequestId).map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{a.applicantName} · {usd(a.requestedAmount, a.currency)} over {a.requestedTermMonths ?? '?'} months · {a.eligibilityStatus}{a.metadata?.disbursementAccountId ? ' · paying account chosen' : ''}</span>
              <span className="inline-flex flex-wrap items-center gap-1"><select aria-label="Disbursement account" className="rounded border border-[#2b3851] bg-[#0b1220] px-1 py-0.5 text-xs text-white" value={pick[a.id] ?? ''} onChange={(e) => setPick({ ...pick, [a.id]: e.target.value })}><option value="">Choose paying account</option>{accounts.filter((x) => x.currency === a.currency).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.currentBalance})</option>)}</select>
                <button type="button" disabled={busy || !pick[a.id]} className={btn} onClick={() => void act(async () => { const r = await call<{ disbursed: boolean }>(`/api/loans/applications/${a.id}/account`, 'PUT', { workspaceId, accountId: pick[a.id] }); return r.disbursed ? 'The loan was approved, disbursed and its schedule created.' : 'Account saved. The loan is paid out once the approval is complete and the account has enough money.' })}>Set account</button></span></li>))}</ul>
        </section>)}

      <section className={card} aria-label="Loans">
        <h3 className="mb-2 text-xs font-semibold text-white">{canFinance ? 'All company loans' : 'My loans'}</h3>
        {loanList.length === 0 ? <p className="text-sm text-[#86948a]">No loans.</p> : (
          <ul className="divide-y divide-[#222a3d] text-xs">{loanList.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><strong className="text-white">{l.loanNumber}</strong>{canFinance ? ` · ${l.borrowerName}` : ''} · balance {usd(l.currentBalance, l.currency)} of {usd(l.principalAmount, l.currency)} · {l.status.replace('_', ' ')}{l.nextPaymentDue ? ` · next due ${l.nextPaymentDue}` : ''}</span>
              <button type="button" disabled={busy} className={btn} onClick={() => void open(l.id)}>Schedule</button></li>))}</ul>)}
      </section>

      {schedule && (
        <section className={card} aria-label="Repayment schedule">
          <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Repayment schedule {schedule.loan.loanNumber}</h3><button type="button" className={btn} onClick={() => setSchedule(null)}>Close</button></div>
          {schedule.installments.length === 0 ? <p className="text-sm text-[#86948a]">This loan has no schedule yet.</p> : (
            <table className="w-full text-left text-xs"><thead className="text-[#86948a]"><tr><th className="py-1">#</th><th>Due</th><th>Amount</th><th>Paid</th><th>Status</th></tr></thead>
              <tbody>{schedule.installments.map((i) => <tr key={i.id} className={i.status === 'superseded' ? 'text-[#86948a] line-through' : i.overdue ? 'text-red-300' : ''}><td className="py-1">{i.sequence}{i.scheduleVersion > 1 ? ` (v${i.scheduleVersion})` : ''}</td><td>{i.dueDate}</td><td>{usd(i.totalDue, schedule.loan.currency)}</td><td>{usd(i.paidAmount, schedule.loan.currency)}</td><td>{i.overdue ? 'overdue' : i.status}</td></tr>)}</tbody></table>)}
          {schedule.restructures.map((r) => <p key={r.id} className="mt-2 text-xs text-[#bbcabf]">Restructure to {r.newTermMonths} months: {r.status} — {r.reason}</p>)}
          {schedule.loan.status === 'active' && (
            <form className="mt-3 grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(`/api/loans/${schedule.loan.id}/restructure`, 'POST', { workspaceId, newTermMonths: Number(rForm.newTermMonths), reason: rForm.reason }); return 'Restructure submitted for approval. Nothing changes until it is approved.' }) }}>
              <input aria-label="New term in months" className={input} placeholder="New term (months)" inputMode="numeric" value={rForm.newTermMonths} onChange={(e) => setRForm({ ...rForm, newTermMonths: e.target.value })} required />
              <input aria-label="Reason for restructuring" className={`${input} md:col-span-2`} placeholder="Why does the schedule need to change?" value={rForm.reason} onChange={(e) => setRForm({ ...rForm, reason: e.target.value })} required />
              <button type="submit" disabled={busy} className={`${btn} md:col-span-3 justify-center`}>Ask to restructure this loan</button>
            </form>)}
        </section>)}
    </div>
  )
}
