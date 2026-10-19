import { useCallback, useEffect, useState } from 'react'
import { Users } from 'lucide-react'

interface Invitation { id: string; email: string; role: string; ownershipPercent: string; profitSharePercent: string; status: string; expiresAt: string; resendCount: number; declineReason: string | null; token?: string }
interface Owner { userId: string; displayName: string; email: string; ownershipPercent: string; profitSharePercent: string; entityRole: string }
interface ChangeRequest { id: string; status: string; reason: string | null; effectiveDate: string | null; approvalRequestId: string | null; proposedOwnership: Array<{ userId: string; ownershipPercent: string }> }
interface HistoryRow { id: string; ownerUserId: string; ownershipPercent: string; effectiveFrom: string; effectiveTo: string | null; status: string; changeReason: string | null }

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
const TONE: Record<string, string> = { pending: 'bg-[#f0b44d]/20 text-[#f0b44d]', accepted: 'bg-[#4edea3]/20 text-[#4edea3]', applied: 'bg-[#4edea3]/20 text-[#4edea3]', approved: 'bg-[#8ab4ff]/20 text-[#8ab4ff]' }
const pct = (v: string) => `${Number(v)}%`

/** Partner invitations and ownership. Ownership only changes through an approved request, on its effective date. */
export function PartnersPanel({ workspaceId }: { workspaceId: string }) {
  const [invites, setInvites] = useState<Invitation[]>([])
  const [owners, setOwners] = useState<Owner[]>([])
  const [changes, setChanges] = useState<ChangeRequest[]>([])
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ email: '', role: 'member', ownershipPercent: '', message: '' })
  const [split, setSplit] = useState<Record<string, string>>({})
  const [change, setChange] = useState({ effectiveDate: new Date().toISOString().slice(0, 10), reason: '' })

  const load = useCallback(async () => {
    try {
      const [i, o] = await Promise.all([
        call<{ invitations: Invitation[] }>(`/api/entities/${workspaceId}/invitations`),
        call<{ owners: Owner[]; history: HistoryRow[]; changeRequests: ChangeRequest[] }>(`/api/ownership-legal/${workspaceId}/ownership`),
      ])
      setInvites(i.invitations); setOwners(o.owners); setChanges([...o.changeRequests].reverse()); setHistory(o.history)
      setSplit((current) => Object.fromEntries(o.owners.map((x) => [x.userId, current[x.userId] ?? String(Number(x.ownershipPercent))])))
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load partners') }
  }, [workspaceId])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const total = owners.reduce((sum, o) => sum + (Number(split[o.userId]) || 0), 0)
  const name = (id: string) => owners.find((o) => o.userId === id)?.displayName ?? id

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Users className="h-4 w-4 text-[#4edea3]" /> Partners and ownership</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf] break-all">{notice}</div>}

      <section className={card}>
        <h3 className="mb-2 text-xs font-semibold text-white">Current ownership</h3>
        {owners.length === 0 ? <p className="text-sm text-[#86948a]">No members recorded.</p> : (
          <ul className="space-y-1 text-xs">{owners.map((o) => <li key={o.userId}>{o.displayName} ({o.email}) — ownership <strong>{pct(o.ownershipPercent)}</strong>, profit share {pct(o.profitSharePercent)}</li>)}</ul>)}
        <p className="mt-2 text-[11px] text-[#86948a]">Roles control what a person can do. Ownership is separate and changes only through an approved request below.</p>
      </section>

      <section className={card} aria-label="Propose an ownership change">
        <h3 className="mb-2 text-xs font-semibold text-white">Propose an ownership change</h3>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          await call(`/api/ownership-legal/${workspaceId}/ownership/change-requests`, 'POST', { effectiveDate: change.effectiveDate, reason: change.reason, proposedOwnership: owners.map((o) => ({ userId: o.userId, ownershipPercent: split[o.userId] || '0' })) })
          return 'Submitted for approval. Nothing changes until it is approved, and then only on the effective date.' }) }}>
          <div className="grid gap-2 md:grid-cols-2">{owners.map((o) => (
            <label key={o.userId} className="flex items-center justify-between gap-2 text-xs">{o.displayName}
              <input aria-label={`Ownership for ${o.displayName}`} className="w-28 rounded-lg border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-right text-white" inputMode="decimal" value={split[o.userId] ?? ''} onChange={(e) => setSplit({ ...split, [o.userId]: e.target.value })} /></label>))}</div>
          <p className={`text-xs ${Math.abs(total - 100) < 0.00005 ? 'text-[#8ff0bf]' : 'text-[#f6d28b]'}`}>Total: {Number(total.toFixed(4))}% (must be exactly 100%)</p>
          <div className="grid gap-2 md:grid-cols-2">
            <input aria-label="Effective date" type="date" className={input} value={change.effectiveDate} onChange={(e) => setChange({ ...change, effectiveDate: e.target.value })} required />
            <input aria-label="Reason for the change" className={input} placeholder="Why is ownership changing?" value={change.reason} onChange={(e) => setChange({ ...change, reason: e.target.value })} required />
          </div>
          <button type="submit" disabled={busy || owners.length === 0} className={primary}>Submit for approval</button>
        </form>
        {changes.length > 0 && <ul className="mt-3 space-y-1 text-xs">{changes.map((c) => (
          <li key={c.id}><span className={`rounded px-1.5 py-0.5 ${TONE[c.status] ?? 'bg-[#2b3851]'}`}>{c.status.replace('_', ' ')}</span> effective {c.effectiveDate ?? '—'} · {c.proposedOwnership.map((p) => `${name(p.userId)} ${pct(p.ownershipPercent)}`).join(', ')}{c.reason ? ` — ${c.reason}` : ''}
            {c.status === 'pending' && <button type="button" disabled={busy} className={`${btn} ml-2`} onClick={() => void act(async () => { await call(`/api/ownership-legal/${workspaceId}/ownership/change-requests/${c.id}/cancel`, 'POST', {}); return 'Change cancelled.' })}>Cancel</button>}</li>))}</ul>}
        {history.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer text-[#bbcabf]">Ownership history ({history.length})</summary>
          <ul className="mt-1 space-y-0.5">{history.map((h) => <li key={h.id}>{h.effectiveFrom} to {h.effectiveTo ?? 'now'}: {name(h.ownerUserId)} {pct(h.ownershipPercent)}{h.changeReason ? ` — ${h.changeReason}` : ''}</li>)}</ul></details>}
      </section>

      <section className={card}>
        <h3 className="mb-2 text-xs font-semibold text-white">Invite a partner</h3>
        <form className="grid gap-2 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          const r = await call<{ invitation: Invitation; emailQueued: boolean; emailNote: string | null }>(`/api/entities/${workspaceId}/invitations`, 'POST', { email: form.email, role: form.role, ownershipPercent: form.ownershipPercent || 0, message: form.message })
          setForm({ ...form, email: '', message: '' })
          return `Invitation created. ${r.emailQueued ? 'An email is queued.' : r.emailNote ?? ''} One-time link: ${window.location.origin}/?invite=${encodeURIComponent(r.invitation.token ?? '')}` }) }}>
          <input aria-label="Partner email" type="email" className={input} placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          <select aria-label="Partner role" className={input} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="member">Member</option><option value="admin">Admin</option></select>
          <input aria-label="Offered ownership percent" className={input} placeholder="Ownership offered % (informational)" inputMode="decimal" value={form.ownershipPercent} onChange={(e) => setForm({ ...form, ownershipPercent: e.target.value })} />
          <input aria-label="Message" className={input} placeholder="Message (optional)" value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
          <button type="submit" disabled={busy} className={`${primary} md:col-span-2 justify-center`}>Send invitation</button>
          <p className="text-[11px] text-[#86948a] md:col-span-2">Accepting gives membership only. Any ownership offered here still needs an approved ownership change.</p>
        </form>
        {invites.length > 0 && <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{i.email} · {i.role} · offered {pct(i.ownershipPercent)} · <span className={`rounded px-1.5 py-0.5 ${TONE[i.status] ?? 'bg-[#2b3851]'}`}>{i.status}</span>{i.resendCount ? ` · sent ${i.resendCount + 1} times` : ''}{i.declineReason ? ` · "${i.declineReason}"` : ''}</span>
            <span className="flex gap-2">{['pending', 'expired'].includes(i.status) && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { const r = await call<{ invitation: Invitation }>(`/api/entities/${workspaceId}/invitations/${i.id}/resend`, 'POST', {}); return `Sent again; the old link no longer works. New link: ${window.location.origin}/?invite=${encodeURIComponent(r.invitation.token ?? '')}` })}>Send again</button>}
              {i.status === 'pending' && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/entities/${workspaceId}/invitations/${i.id}/revoke`, 'POST', {}); return 'Invitation withdrawn.' })}>Withdraw</button>}</span></li>))}</ul>}
      </section>
    </div>
  )
}
