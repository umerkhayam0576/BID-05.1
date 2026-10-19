import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, RefreshCw, ShieldCheck } from 'lucide-react'

interface Meta { requestTypes: string[]; modes: string[]; riskClasses: string[]; roles: Array<{ code: string; name: string }>; canManagePolicies: boolean; canSeeAll: boolean }
interface RequestRow { id: string; requestType: string; title: string; state: string; executionState: string; amount: string | null; currency: string | null; requesterName: string | null; submittedAt: string; deadlineAt: string | null; policy: string; approvalBasis: string | null }
interface Approver { userId: string; name: string | null; decision: string | null; unavailable: boolean }
interface Detail {
  request: RequestRow & { justification: string | null; executionNote: string | null }
  requesterName: string | null; beneficiaryName: string | null
  policy: { name: string; version: number; mode: string; escalated: boolean; timeoutBehavior: string }
  stages: Array<{ name: string; required: number; current: boolean; approvers: Approver[] }>
  decisions: Array<{ id: string; stage: number; decision: string; comment: string | null; at: string; byName: string | null; onBehalfOfName: string | null; viaDelegation: boolean }>
  youCanDecide: { onBehalf: string | null; onBehalfOfName: string | null; onBehalfOf?: string | null } | null
  note: string
}
interface Policy { id: string; requestType: string; name: string; version: number; status: string; mode: string; requiredCount: number | null; riskClass: string; deadlineHours: number | null; timeoutBehavior: string; amountMin: string | null; amountMax: string | null }
interface Delegation { id: string; delegatorName: string | null; delegateName: string | null; status: string; startsAt: string; endsAt: string; scope: { requestTypes?: string[]; maxAmount?: number } }
interface AuditRow { id: string; sequence: number | null; action: string; source: string; actorUserId: string | null; actorRole: string | null; reason: string | null; correlationId: string | null; createdAt: string }
interface Report { ok: boolean; checked: number; unchained: number; problem: string | null; firstBadSequence: number | null }

async function api<T>(workspaceId: string, path: string, method = 'GET', body?: object, base = '/api/approvals'): Promise<T> {
  const url = `${base}${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')
const label = (v: string) => v.replace(/_/g, ' ')
const TONE: Record<string, string> = { pending: 'bg-[#f0b44d]/20 text-[#f0b44d]', approved: 'bg-[#4edea3]/20 text-[#4edea3]', rejected: 'bg-red-900/40 text-red-200', expired: 'bg-red-900/40 text-red-200', cancelled: 'bg-[#2b3851] text-[#bbcabf]', needs_revision: 'bg-[#f0b44d]/20 text-[#f0b44d]' }
const money = (r: { amount: string | null; currency: string | null }) => (r.amount ? `${r.currency ?? ''} ${Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}` : '—')

type Section = 'inbox' | 'mine' | 'all' | 'policies' | 'delegation' | 'audit'

/** Approval inbox, my requests, policies, delegation/absence and the tamper-evident audit trail. All decisions are enforced on the server; this screen only shows and submits them. */
export function ApprovalsPanel({ workspaceId }: { workspaceId: string }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [section, setSection] = useState<Section>('inbox')
  const [rows, setRows] = useState<RequestRow[]>([])
  const [detail, setDetail] = useState<Detail | null>(null)
  const [policies, setPolicies] = useState<Policy[]>([])
  const [delegations, setDelegations] = useState<{ given: Delegation[]; received: Delegation[] }>({ given: [], received: [] })
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [comment, setComment] = useState('')
  const [form, setForm] = useState({ requestType: 'payment', title: '', amount: '', currency: 'USD', justification: '' })
  const [dForm, setDForm] = useState({ delegateUserId: '', startsAt: '', endsAt: '' })
  const [pForm, setPForm] = useState({ requestType: 'payment', name: '', mode: 'single', eligibleRoles: 'OWNER', requiredCount: '2', amountMin: '', amountMax: '', deadlineHours: '' })

  const load = useCallback(async () => {
    try {
      const m = meta ?? await api<Meta>(workspaceId, '/meta')
      setMeta(m)
      if (section === 'inbox' || section === 'mine' || section === 'all') setRows((await api<{ requests: RequestRow[] }>(workspaceId, `/requests?scope=${section}`)).requests)
      if (section === 'policies') setPolicies((await api<{ policies: Policy[] }>(workspaceId, '/policies')).policies)
      if (section === 'delegation') setDelegations(await api(workspaceId, '/delegations'))
      if (section === 'audit') setAudit((await api<{ logs: AuditRow[] }>(workspaceId, '/audit-logs?limit=50', 'GET', undefined, '/api/workspace')).logs)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load approvals') }
  }, [workspaceId, section, meta])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const open = (id: string) => act(async () => { setDetail(await api<Detail>(workspaceId, `/requests/${id}`)); setComment(''); return '' })
  const decide = (decision: string) => detail && act(async () => {
    const onBehalfOf = detail.youCanDecide?.onBehalfOf ?? null
    await api(workspaceId, `/requests/${detail.request.id}/decide`, 'POST', { decision, comment, onBehalfOf })
    setDetail(await api<Detail>(workspaceId, `/requests/${detail.request.id}`)); setComment(''); return 'Your decision was recorded.'
  })

  const tabs: Array<[Section, string]> = [['inbox', 'Waiting for me'], ['mine', 'My requests'], ...(meta?.canSeeAll ? [['all', 'All requests'] as [Section, string]] : []), ['policies', 'Policies'], ['delegation', 'Delegation & absence'], ['audit', 'Audit trail']]

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-sm font-semibold text-white"><CheckCircle2 className="h-4 w-4 text-[#4edea3]" /> Approvals</h2>
        <button type="button" onClick={() => void load()} className={btn}><RefreshCw className="h-3.5 w-3.5" /> Refresh</button></header>
      <nav className="flex flex-wrap gap-2" aria-label="Approvals sections">
        {tabs.map(([id, text]) => <button key={id} type="button" onClick={() => { setSection(id); setDetail(null) }} className={`${btn} ${section === id ? 'border-[#4edea3] text-[#4edea3]' : ''}`}>{text}</button>)}
      </nav>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}

      {detail && ['inbox', 'mine', 'all'].includes(section) && (
        <section className={card} aria-label="Request detail">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-white">{detail.request.title}</h3><button type="button" onClick={() => setDetail(null)} className={btn}>Close</button></div>
          <p className="mt-1 text-xs text-[#bbcabf]">{label(detail.request.requestType)} · {money(detail.request)} · requested by {detail.requesterName ?? 'unknown'}{detail.beneficiaryName ? ` for ${detail.beneficiaryName}` : ''} · rule: {detail.policy.name} v{detail.policy.version} ({label(detail.policy.mode)})</p>
          <p className="mt-1 text-xs"><span className={`rounded px-1.5 py-0.5 ${TONE[detail.request.state] ?? ''}`}>{label(detail.request.state)}</span> <span className="text-[#86948a]">· action: {label(detail.request.executionState)}{detail.request.approvalBasis === 'policy_continuation' ? ' · continued under its pre-authorised policy (not a vote)' : ''}{detail.policy.escalated ? ' · escalated' : ''}</span></p>
          {detail.request.justification && <p className="mt-2 text-sm">{detail.request.justification}</p>}
          <div className="mt-3 space-y-2">{detail.stages.map((s, i) => (
            <div key={i} className="rounded-lg border border-[#222a3d] p-2 text-xs"><p className="font-semibold text-white">{s.name} — needs {s.required} of {s.approvers.length}{s.current ? ' (current)' : ''}</p>
              <ul className="mt-1 space-y-0.5">{s.approvers.map((a) => <li key={a.userId}>{a.name ?? a.userId}: {a.decision ? label(a.decision) : 'waiting'}{a.unavailable && !a.decision ? ' (away)' : ''}</li>)}</ul></div>))}</div>
          {detail.decisions.length > 0 && <ul className="mt-3 space-y-1 text-xs">{detail.decisions.map((d) => <li key={d.id}>{when(d.at)} — {d.byName}{d.onBehalfOfName ? ` (as delegate for ${d.onBehalfOfName})` : ''}: <strong>{label(d.decision)}</strong>{d.comment ? ` — ${d.comment}` : ''}</li>)}</ul>}
          {detail.youCanDecide && (
            <div className="mt-3 space-y-2 border-t border-[#222a3d] pt-3">
              <p className="text-xs text-[#bbcabf]">{detail.youCanDecide.onBehalfOfName ? `You are deciding as the delegate for ${detail.youCanDecide.onBehalfOfName}; it is recorded under your own name.` : 'Your decision is recorded under your own name.'}</p>
              <textarea aria-label="Comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment (required to reject or ask for changes)" className={input} rows={2} />
              <div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void decide('approve')} className={primary}>Approve</button>
                <button type="button" disabled={busy || !comment.trim()} onClick={() => void decide('reject')} className={btn}>Reject</button>
                <button type="button" disabled={busy || !comment.trim()} onClick={() => void decide('request_revision')} className={btn}>Ask for changes</button></div>
            </div>)}
          {detail.request.state === 'pending' && !detail.youCanDecide && detail.request.requesterName && <button type="button" disabled={busy} className={`${btn} mt-3`} onClick={() => void act(async () => { await api(workspaceId, `/requests/${detail.request.id}/cancel`, 'POST', {}); setDetail(null); return 'Request cancelled.' })}>Cancel this request</button>}
          <p className="mt-3 text-[11px] text-[#86948a]">{detail.note}</p>
        </section>)}

      {['inbox', 'mine', 'all'].includes(section) && (
        <section className={card}>
          {rows.length === 0 ? <p className="text-sm text-[#86948a]">{section === 'inbox' ? 'Nothing is waiting for your decision.' : 'No requests.'}</p> : (
            <ul className="divide-y divide-[#222a3d]">{rows.map((r) => (
              <li key={r.id}><button type="button" onClick={() => void open(r.id)} className="flex w-full flex-wrap items-center justify-between gap-2 py-2 text-left text-sm">
                <span><span className="font-medium text-white">{r.title}</span> <span className="text-xs text-[#86948a]">· {label(r.requestType)} · {money(r)} · by {r.requesterName ?? 'unknown'}</span></span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] ${TONE[r.state] ?? ''}`}>{label(r.state)}</span></button></li>))}</ul>)}
          {section === 'mine' && meta && (
            <form className="mt-4 grid gap-2 border-t border-[#222a3d] pt-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api(workspaceId, '/requests', 'POST', { ...form, amount: form.amount === '' ? undefined : Number(form.amount), idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2)}` }); setForm({ ...form, title: '', amount: '', justification: '' }); return 'Request submitted for approval.' }) }}>
              <h3 className="text-xs font-semibold text-white md:col-span-2">New request</h3>
              <select aria-label="Request type" className={input} value={form.requestType} onChange={(e) => setForm({ ...form, requestType: e.target.value })}>{meta.requestTypes.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>
              <input aria-label="Title" className={input} placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
              <input aria-label="Amount" className={input} placeholder="Amount (optional)" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              <input aria-label="Currency" className={input} placeholder="Currency" maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
              <textarea aria-label="Reason" className={`${input} md:col-span-2`} placeholder="Why is this needed?" value={form.justification} onChange={(e) => setForm({ ...form, justification: e.target.value })} rows={2} />
              <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Submit for approval</button>
            </form>)}
        </section>)}

      {section === 'policies' && meta && (
        <section className={card}>
          <h3 className="mb-2 text-xs font-semibold text-white">Approval policies</h3>
          {policies.length === 0 ? <p className="text-sm text-[#86948a]">No policy exists yet, so no request can be submitted. Create one below.</p> : (
            <ul className="space-y-1 text-xs">{policies.map((p) => <li key={p.id}><strong className="text-white">{label(p.requestType)} — {p.name}</strong> v{p.version} · {label(p.mode)}{p.requiredCount ? ` (${p.requiredCount})` : ''} · risk {p.riskClass}{p.amountMin || p.amountMax ? ` · ${p.amountMin ?? '0'} to ${p.amountMax ?? 'no limit'}` : ''}{p.deadlineHours ? ` · ${p.deadlineHours}h deadline, then ${p.timeoutBehavior}` : ''}</li>)}</ul>)}
          {meta.canManagePolicies ? (
            <form className="mt-4 grid gap-2 border-t border-[#222a3d] pt-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => {
              const body: Record<string, unknown> = { requestType: pForm.requestType, name: pForm.name, mode: pForm.mode, eligibleRoles: pForm.eligibleRoles.split(',').map((x) => x.trim()).filter(Boolean) }
              if (pForm.mode === 'n_of_m') body.requiredCount = Number(pForm.requiredCount)
              if (pForm.amountMin) body.amountMin = Number(pForm.amountMin)
              if (pForm.amountMax) body.amountMax = Number(pForm.amountMax)
              if (pForm.deadlineHours) body.deadlineHours = Number(pForm.deadlineHours)
              await api(workspaceId, '/policies', 'POST', body); setPForm({ ...pForm, name: '' }); return 'Policy saved as a new version. Requests already submitted keep the rule they started under.' }) }}>
              <h3 className="text-xs font-semibold text-white md:col-span-2">New policy or new version (same name replaces the old one for future requests)</h3>
              <select aria-label="Policy request type" className={input} value={pForm.requestType} onChange={(e) => setPForm({ ...pForm, requestType: e.target.value })}>{meta.requestTypes.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>
              <input aria-label="Policy name" className={input} placeholder="Policy name" value={pForm.name} onChange={(e) => setPForm({ ...pForm, name: e.target.value })} required />
              <select aria-label="Mode" className={input} value={pForm.mode} onChange={(e) => setPForm({ ...pForm, mode: e.target.value })}>{meta.modes.filter((m) => m !== 'sequential').map((m) => <option key={m} value={m}>{label(m)}</option>)}</select>
              <input aria-label="Approver roles" className={input} placeholder="Approver roles, e.g. OWNER, FINANCE" value={pForm.eligibleRoles} onChange={(e) => setPForm({ ...pForm, eligibleRoles: e.target.value })} />
              {pForm.mode === 'n_of_m' && <input aria-label="Required approvals" className={input} placeholder="Approvals required" value={pForm.requiredCount} onChange={(e) => setPForm({ ...pForm, requiredCount: e.target.value })} />}
              <input aria-label="Minimum amount" className={input} placeholder="Applies from amount (optional)" value={pForm.amountMin} onChange={(e) => setPForm({ ...pForm, amountMin: e.target.value })} />
              <input aria-label="Maximum amount" className={input} placeholder="Applies below amount (optional)" value={pForm.amountMax} onChange={(e) => setPForm({ ...pForm, amountMax: e.target.value })} />
              <input aria-label="Deadline hours" className={input} placeholder="Deadline in hours (optional)" value={pForm.deadlineHours} onChange={(e) => setPForm({ ...pForm, deadlineHours: e.target.value })} />
              <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Save policy</button>
              <p className="text-[11px] text-[#86948a] md:col-span-2">The person asking, and anyone who benefits, can never approve their own request. A deadline escalates a request and later expires it; it never counts as approval.</p>
            </form>) : <p className="mt-3 text-xs text-[#86948a]">Only people allowed to manage governance can change policies.</p>}
        </section>)}

      {section === 'delegation' && (
        <section className={card}>
          <h3 className="mb-2 text-xs font-semibold text-white">Delegation</h3>
          <p className="mb-2 text-xs text-[#bbcabf]">A delegate acts only after accepting, only inside the dates, and always under their own name. Each person still gets one vote.</p>
          <ul className="space-y-1 text-xs">
            {delegations.given.map((d) => <li key={d.id}>You → {d.delegateName}: {d.status.replace('_', ' ')} · {when(d.startsAt)} to {when(d.endsAt)} {['active', 'pending_acceptance'].includes(d.status) && <button type="button" className={btn} onClick={() => void act(async () => { await api(workspaceId, `/delegations/${d.id}/revoke`, 'POST', {}); return 'Delegation revoked.' })}>Revoke</button>}</li>)}
            {delegations.received.map((d) => <li key={d.id}>{d.delegatorName} → you: {d.status.replace('_', ' ')} · {when(d.startsAt)} to {when(d.endsAt)} {d.status === 'pending_acceptance' && <><button type="button" className={primary} onClick={() => void act(async () => { await api(workspaceId, `/delegations/${d.id}/accept`, 'POST', {}); return 'Delegation accepted.' })}>Accept</button> <button type="button" className={btn} onClick={() => void act(async () => { await api(workspaceId, `/delegations/${d.id}/decline`, 'POST', {}); return 'Delegation declined.' })}>Decline</button></>}</li>)}
          </ul>
          <form className="mt-3 grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api(workspaceId, '/delegations', 'POST', { delegateUserId: dForm.delegateUserId, startsAt: new Date(dForm.startsAt).toISOString(), endsAt: new Date(dForm.endsAt).toISOString() }); return 'Delegation offered. The delegate must accept it.' }) }}>
            <input aria-label="Delegate user id" className={input} placeholder="Delegate user id" value={dForm.delegateUserId} onChange={(e) => setDForm({ ...dForm, delegateUserId: e.target.value })} required />
            <input aria-label="Delegation starts" type="datetime-local" className={input} value={dForm.startsAt} onChange={(e) => setDForm({ ...dForm, startsAt: e.target.value })} required />
            <input aria-label="Delegation ends" type="datetime-local" className={input} value={dForm.endsAt} onChange={(e) => setDForm({ ...dForm, endsAt: e.target.value })} required />
            <button type="submit" disabled={busy} className={`${primary} md:col-span-3 justify-center`}>Offer delegation</button>
          </form>
          <button type="button" disabled={busy} className={`${btn} mt-3`} onClick={() => void act(async () => { const now = new Date(); await api(workspaceId, '/absences', 'POST', { startsAt: now.toISOString(), endsAt: new Date(now.getTime() + 7 * 86_400_000).toISOString() }); return 'You are marked away for 7 days. Approvals still need the same number of people.' })}>I am away for the next 7 days</button>
        </section>)}

      {section === 'audit' && (
        <section className={card}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-semibold text-white">Audit trail (append-only, hash-chained)</h3>
            <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { const r = await api<Report>(workspaceId, '/audit-logs/verify', 'GET', undefined, '/api/workspace'); setReport(r); return '' })}><ShieldCheck className="h-3.5 w-3.5" /> Verify integrity</button></div>
          {report && <p role="status" className={`mb-2 text-xs ${report.ok ? 'text-[#8ff0bf]' : 'text-red-300'}`}>{report.ok ? `Intact: ${report.checked} chained events checked${report.unchained ? `, ${report.unchained} older events pre-date the chain and are not covered` : ''}.` : `Problem at event ${report.firstBadSequence}: ${report.problem}`}</p>}
          {audit.length === 0 ? <p className="text-sm text-[#86948a]">No events yet, or you do not have permission to read the audit trail.</p> : (
            <ul className="space-y-1 text-xs">{audit.map((a) => <li key={a.id}>#{a.sequence ?? '—'} {when(a.createdAt)} · <strong className="text-white">{a.action}</strong> · {a.source}{a.actorRole ? ` · ${a.actorRole}` : ''}{a.reason ? ` — ${a.reason}` : ''}</li>)}</ul>)}
        </section>)}
    </div>
  )
}
