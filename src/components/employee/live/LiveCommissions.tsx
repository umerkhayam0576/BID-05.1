import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Coins, RefreshCw } from 'lucide-react'

interface Commission {
  id: string
  kind: 'new_client' | 'repeat_client'
  recipientUserId: string
  ratePercent: string
  baseAmount: string
  amount: string
  currency: string
  status: string
  statusNote: string | null
  createdAt: string
}
interface Policy { id: string; kind: string; name: string; ratePercent: string; effectiveFrom: string; effectiveTo: string | null; repeatWindowMonths: number | null }
interface Acquisition { id: string; clientName: string | null; acquirerUserId: string; attributionStatus: string }
interface Assignee { userId: string; name: string }
type Summary = Record<string, Record<string, { total: string; count: number }>>

async function api<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api${path}${query}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const label = (value: string) => value.replaceAll('_', ' ')
const money = (value: string, currency: string) => `${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'
const STATUS_TONE: Record<string, string> = {
  estimated: 'bg-[#2b3851] text-[#bbcabf]', pending_eligibility: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#4edea3]/15 text-[#4edea3]',
  payable: 'bg-[#4edea3]/25 text-[#8ff0bf]', paid: 'bg-[#6ee7b7]/30 text-white', reversed: 'bg-red-900/40 text-red-200', disputed: 'bg-orange-900/40 text-orange-200',
}

/** Own commissions for everyone; policies, approvals, payouts and attribution decisions for people with the matching permissions (enforced by the server). */
export function LiveCommissions({ workspaceId }: { workspaceId: string }) {
  const [commissions, setCommissions] = useState<Commission[]>([])
  const [summary, setSummary] = useState<Summary>({})
  const [seesAll, setSeesAll] = useState(false)
  const [policies, setPolicies] = useState<Policy[]>([])
  const [acquisitions, setAcquisitions] = useState<Acquisition[]>([])
  const [assignees, setAssignees] = useState<Assignee[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [policyForm, setPolicyForm] = useState({ kind: 'new_client', name: '', ratePercent: '', effectiveFrom: new Date().toISOString().slice(0, 10), repeatWindowMonths: '' })
  const [resolveChoice, setResolveChoice] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      const [list, sum] = await Promise.all([
        api<{ commissions: Commission[]; seesAll: boolean }>(workspaceId, '/commissions?limit=100'),
        api<{ byCurrency: Summary }>(workspaceId, '/commissions/summary'),
      ])
      setCommissions(list.commissions)
      setSummary(sum.byCurrency)
      setSeesAll(list.seesAll)
      if (list.seesAll) {
        const [pol, acq] = await Promise.all([
          api<{ policies: Policy[] }>(workspaceId, '/commissions/policies'),
          api<{ acquisitions: Acquisition[] }>(workspaceId, '/commissions/acquisitions'),
        ])
        setPolicies(pol.policies)
        setAcquisitions(acq.acquisitions)
        api<{ assignees: Assignee[] }>(workspaceId, '/sales/assignees').then((r) => setAssignees(r.assignees)).catch(() => setAssignees([]))
      }
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load commissions')
    } finally {
      setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => { void load() }, [load])

  const act = async (action: () => Promise<string>) => {
    setError('')
    setNotice('')
    try { setNotice(await action()); await load() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') }
  }

  const transition = (row: Commission, to: string, extra: Record<string, unknown> = {}) => act(async () => {
    await api(workspaceId, `/commissions/${row.id}/transition`, 'POST', { to, ...extra })
    return `Commission marked ${label(to)}.`
  })
  const withNote = (row: Commission, to: string, question: string) => {
    const note = window.prompt(question)
    if (note && note.trim()) void transition(row, to, { note: note.trim() })
  }

  const createPolicy = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void act(async () => {
      await api(workspaceId, '/commissions/policies', 'POST', {
        ...policyForm, repeatWindowMonths: policyForm.kind === 'repeat_client' && policyForm.repeatWindowMonths ? Number(policyForm.repeatWindowMonths) : undefined,
      })
      setPolicyForm({ ...policyForm, name: '', ratePercent: '', repeatWindowMonths: '' })
      return 'Policy created. It applies to payments collected from its start date; existing commissions are unchanged.'
    })
  }

  const nameOf = (userId: string) => assignees.find((a) => a.userId === userId)?.name ?? (seesAll ? `User ${userId.slice(0, 8)}` : 'You')
  const held = acquisitions.filter((a) => a.attributionStatus === 'review_required')

  return (
    <section className="bg-[#080d18] px-4 pb-10 text-[#dae2fd] md:px-8">
      <div className="mx-auto max-w-6xl space-y-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Coins className="h-4 w-4 text-[#f0b44d]" /> {seesAll ? 'Commissions' : 'My commissions'}</h2>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
        </header>
        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}

        {loading ? <p className="text-sm text-[#86948a]">Loading commissions…</p> : <>
          {Object.keys(summary).length === 0 ? <p className="text-sm text-[#86948a]">No commissions yet. A commission is created when a client payment is collected under an active commission policy.</p> :
            Object.entries(summary).map(([currency, byStatus]) => {
              const sum = (...statuses: string[]) => statuses.reduce((total, s) => total + Number(byStatus[s]?.total ?? 0), 0).toFixed(2)
              return <div key={currency} className="grid gap-3 sm:grid-cols-4">
                {[['Owed (approved + payable)', sum('approved', 'payable')], ['Estimated, awaiting approval', sum('estimated')], ['On hold (attribution review)', sum('pending_eligibility')], ['Paid out', sum('paid')]].map(([title, value]) =>
                  <div key={title} className="rounded-xl border border-[#222a3d] bg-[#080d18] p-3"><p className="text-[11px] text-[#86948a]">{title}</p><p className="mt-1 font-mono text-lg text-white">{money(value, currency)}</p></div>)}
              </div>
            })}

          {commissions.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-xs">
            <thead className="text-[#86948a]"><tr><th className="py-2 pr-3">Date</th>{seesAll && <th className="pr-3">Person</th>}<th className="pr-3">Type</th><th className="pr-3">Basis</th><th className="pr-3">Rate</th><th className="pr-3">Commission</th><th className="pr-3">Status</th>{seesAll && <th>Actions</th>}</tr></thead>
            <tbody>{commissions.map((row) => <tr key={row.id} className="border-t border-[#222a3d] text-[#bbcabf]">
              <td className="py-2 pr-3">{new Date(row.createdAt).toLocaleDateString()}</td>
              {seesAll && <td className="pr-3">{nameOf(row.recipientUserId)}</td>}
              <td className="pr-3">{row.kind === 'new_client' ? 'New client' : 'Repeat client'}</td>
              <td className="pr-3 font-mono">{money(row.baseAmount, row.currency)}</td>
              <td className="pr-3 font-mono">{Number(row.ratePercent)}%</td>
              <td className="pr-3 font-mono text-white">{money(row.amount, row.currency)}</td>
              <td className="pr-3"><span className={`rounded px-1.5 py-0.5 ${STATUS_TONE[row.status] ?? ''}`}>{label(row.status)}</span>{row.statusNote && <p className="mt-1 text-[10px] text-[#86948a]">{row.statusNote}</p>}</td>
              {seesAll && <td><div className="flex flex-wrap gap-1.5">
                {row.status === 'estimated' && <button type="button" onClick={() => void transition(row, 'approved')} className="rounded border border-[#2b3851] px-2 py-1 text-white">Approve</button>}
                {row.status === 'approved' && <button type="button" onClick={() => void transition(row, 'payable')} className="rounded border border-[#2b3851] px-2 py-1 text-white">Mark payable</button>}
                {row.status === 'payable' && <button type="button" onClick={() => { const ref = window.prompt('Payout reference (bank transfer id, cheque number…)'); if (ref?.trim()) void transition(row, 'paid', { payoutReference: ref.trim() }) }} className="rounded bg-[#4edea3] px-2 py-1 font-bold text-[#07101f]">Record payout</button>}
                {['estimated', 'approved', 'payable'].includes(row.status) && <button type="button" onClick={() => withNote(row, 'disputed', 'Reason for the dispute')} className="rounded border border-[#2b3851] px-2 py-1 text-white">Dispute</button>}
                {row.status === 'disputed' && <button type="button" onClick={() => withNote(row, 'approved', 'Why is the dispute settled?')} className="rounded border border-[#2b3851] px-2 py-1 text-white">Settle</button>}
                {['estimated', 'pending_eligibility', 'approved', 'payable', 'disputed'].includes(row.status) && <button type="button" onClick={() => withNote(row, 'reversed', 'Reason for reversing this commission (e.g. refund)')} className="rounded border border-red-400/40 px-2 py-1 text-red-200">Reverse</button>}
              </div></td>}
            </tr>)}</tbody>
          </table></div>}
          <p className="text-[10px] text-[#86948a]">Commission = collected payment, excluding tax, times the rate of the policy in force on the payment date. Recording a payout here does not move money; it records that you paid it.</p>

          {seesAll && held.length > 0 && <div className="rounded-xl border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3">
            <h3 className="text-xs font-semibold text-[#f6d28b]">Who gets credit for these clients?</h3>
            <p className="mt-1 text-[11px] text-[#f6d28b]/80">The lead changed hands with a commission review flag. Commissions for these clients are on hold until you decide.</p>
            {held.map((acq) => <div key={acq.id} className="mt-2 flex flex-wrap items-center gap-2 text-xs text-white">
              <span className="min-w-40">{acq.clientName ?? 'Client'} (currently {nameOf(acq.acquirerUserId)})</span>
              <select aria-label="Credited person" className={field} value={resolveChoice[acq.id] ?? ''} onChange={(e) => setResolveChoice({ ...resolveChoice, [acq.id]: e.target.value })}>
                <option value="">Choose a person</option>{assignees.map((a) => <option key={a.userId} value={a.userId}>{a.name}</option>)}
              </select>
              <button type="button" disabled={!resolveChoice[acq.id]} onClick={() => { const reason = window.prompt('Why is this person credited?'); if (reason?.trim()) void act(async () => { const r = await api<{ commissionsReleased: number }>(workspaceId, `/commissions/acquisitions/${acq.id}/resolve`, 'POST', { acquirerUserId: resolveChoice[acq.id], reason: reason.trim() }); return `Attribution confirmed. ${r.commissionsReleased} commission(s) released for approval.` }) }} className="rounded-lg bg-[#4edea3] px-3 py-1.5 font-bold text-[#07101f] disabled:opacity-40">Confirm</button>
            </div>)}
          </div>}

          {seesAll && <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h3 className="mb-2 text-xs font-semibold text-white">Commission policies</h3>
              {policies.length === 0 ? <p className="text-xs text-[#86948a]">No policy yet, so no commission is being calculated. Create one to start.</p> : <ul className="space-y-1.5">
                {policies.map((p) => <li key={p.id} className="rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
                  <span className="font-semibold text-white">{p.name}</span> · {label(p.kind)} · {Number(p.ratePercent)}% · from {p.effectiveFrom}{p.effectiveTo ? ` until ${p.effectiveTo}` : ' (current)'}{p.repeatWindowMonths ? ` · first ${p.repeatWindowMonths} months only` : ''}
                </li>)}
              </ul>}
            </div>
            <form onSubmit={createPolicy} className="space-y-2">
              <h3 className="text-xs font-semibold text-white">New policy</h3>
              <p className="text-[11px] text-[#86948a]">Policies are never edited. A new one replaces the current one from its start date.</p>
              <div className="flex gap-2">
                <select aria-label="Policy type" className={`${field} flex-1`} value={policyForm.kind} onChange={(e) => setPolicyForm({ ...policyForm, kind: e.target.value })}><option value="new_client">New client (credited to the person who won the client)</option><option value="repeat_client">Repeat client (credited to the account manager)</option></select>
                <button type="button" className="rounded-lg border border-[#2b3851] px-2 text-[11px] text-[#bbcabf]" title="Fill in the common example. Nothing is applied until you save." onClick={() => setPolicyForm({ ...policyForm, name: policyForm.kind === 'new_client' ? 'New client acquisition' : 'Repeat client', ratePercent: policyForm.kind === 'new_client' ? '10' : '1' })}>Example rate</button>
              </div>
              <input aria-label="Policy name" required maxLength={120} placeholder="Name" className={`${field} w-full`} value={policyForm.name} onChange={(e) => setPolicyForm({ ...policyForm, name: e.target.value })} />
              <div className="flex gap-2">
                <input aria-label="Rate percent" required type="number" min="0" max="100" step="0.001" placeholder="Rate %" className={`${field} w-28`} value={policyForm.ratePercent} onChange={(e) => setPolicyForm({ ...policyForm, ratePercent: e.target.value })} />
                <input aria-label="Starts on" required type="date" className={`${field} flex-1`} value={policyForm.effectiveFrom} onChange={(e) => setPolicyForm({ ...policyForm, effectiveFrom: e.target.value })} />
                {policyForm.kind === 'repeat_client' && <input aria-label="Months" type="number" min="1" placeholder="Months (optional)" className={`${field} w-36`} value={policyForm.repeatWindowMonths} onChange={(e) => setPolicyForm({ ...policyForm, repeatWindowMonths: e.target.value })} />}
              </div>
              <button className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Create policy</button>
            </form>
          </div>}
        </>}
      </div>
    </section>
  )
}
