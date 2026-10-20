import { FormEvent, useState } from 'react'
import { useLive } from '../employee/live/liveApi'
import { projectsApi } from './projectsApi'

export interface ContractRow {
  id: string; title: string; contractNumber: string | null; status: string; value: string; currency: string; startDate: string | null; endDate: string | null
  terms: string | null; signedByName: string | null; signedAt: string | null; clientName: string | null; projectName: string | null; pastEnd: boolean; endingSoon: boolean
}
export interface ContractList { contracts: ContractRow[]; next: Record<string, string[]> }

export async function contractApi<T>(workspaceId: string, path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: Record<string, unknown>): Promise<T> {
  const url = method === 'GET' ? `/api/contracts${path}${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : `/api/contracts${path}`
  const response = await fetch(url, {
    method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const tone: Record<string, string> = {
  draft: 'bg-[#334155] text-[#cbd5e1]', sent: 'bg-[#adc6ff]/20 text-[#adc6ff]', signed: 'bg-[#4edea3]/20 text-[#4edea3]',
  active: 'bg-[#4edea3]/25 text-[#4edea3]', completed: 'bg-[#334155] text-[#cbd5e1]', terminated: 'bg-[#ffb4ab]/20 text-[#ffb4ab]',
}
const ACTION: Record<string, string> = { sent: 'Mark as sent', signed: 'Record signature', active: 'Start (make active)', completed: 'Mark completed', terminated: 'Terminate', draft: 'Back to draft' }
const empty = { title: '', contractNumber: '', clientId: '', projectId: '', value: '', currency: 'USD', startDate: '', endDate: '', terms: '' }

/** Contracts: the agreement with each client (terms, value, dates) and where it stands. Signed contracts are not edited, only ended or replaced. */
export function ContractsPanel({ workspaceId }: { workspaceId: string }) {
  const list = useLive(() => contractApi<ContractList>(workspaceId, ''), [workspaceId], 60_000)
  const clients = useLive(() => projectsApi<{ clients: Array<{ id: string; name: string }> }>(workspaceId, '/clients').catch(() => ({ clients: [] })), [workspaceId], 300_000)
  const projects = useLive(() => projectsApi<{ projects: Array<{ id: string; name: string }> }>(workspaceId, ''), [workspaceId], 300_000)
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState(empty)
  const [open, setOpen] = useState<string | null>(null)
  const [signers, setSigners] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    try { await run(); setError(''); await list.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(false) }
  }
  const create = (event: FormEvent) => {
    event.preventDefault()
    void act(async () => {
      await contractApi(workspaceId, '', 'POST', { ...form, value: form.value === '' ? 0 : Number(form.value), clientId: form.clientId || undefined, projectId: form.projectId || undefined, startDate: form.startDate || undefined, endDate: form.endDate || undefined })
      setForm(empty); setShowNew(false)
    })
  }

  const rows = list.data?.contracts ?? []
  const next = list.data?.next ?? {}
  return (
    <section className="space-y-4" aria-label="Contracts">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Contracts</h2>
          <p className="text-xs text-[#9aa7c0]">The agreement with each client: terms, value, dates and where it stands.</p>
        </div>
        <button type="button" onClick={() => setShowNew((v) => !v)} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-semibold text-[#0b1326]">{showNew ? 'Cancel' : 'New contract'}</button>
      </header>
      {showNew && (
        <form onSubmit={create} className="grid gap-2 rounded-lg border border-[#2b3851] bg-[#0f1830] p-4 sm:grid-cols-2">
          <input aria-label="Contract title" required className={`${field} sm:col-span-2`} placeholder="Title (for example: Master services agreement)" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <select aria-label="Client" className={field} value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })}><option value="">Client (optional)</option>{(clients.data?.clients ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select aria-label="Project" className={field} value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}><option value="">Project (optional)</option>{(projects.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <input aria-label="Contract number" className={field} placeholder="Contract number (optional)" value={form.contractNumber} onChange={(e) => setForm({ ...form, contractNumber: e.target.value })} />
          <div className="flex gap-2"><input aria-label="Value" type="number" min="0" step="0.01" className={`${field} min-w-0 flex-1`} placeholder="Value" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /><input aria-label="Currency" maxLength={3} className={`${field} w-20 uppercase`} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} /></div>
          <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Starts<input type="date" className={`${field} mt-1 block w-full`} value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
          <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Ends<input type="date" className={`${field} mt-1 block w-full`} value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label>
          <textarea aria-label="Terms" rows={4} className={`${field} sm:col-span-2`} placeholder="Terms" value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} />
          <div className="flex justify-end sm:col-span-2"><button disabled={busy} type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#0b1326] disabled:opacity-50">Save as draft</button></div>
        </form>
      )}
      {error && <p role="alert" className="rounded-lg border border-[#ffb4ab]/40 bg-[#ffb4ab]/10 p-3 text-xs text-[#ffb4ab]">{error}</p>}
      {list.error && <p role="alert" className="text-xs text-[#ffb4ab]">{list.error}</p>}
      {list.loading && !list.data ? <p className="text-xs text-[#9aa7c0]">Loading…</p> : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">No contracts yet. Add one when a client agrees to work with you.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((c) => (
            <li key={c.id} className="rounded-lg border border-[#2b3851] bg-[#131b2e] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <button type="button" onClick={() => setOpen(open === c.id ? null : c.id)} className="text-left">
                  <div className="text-sm font-semibold text-white">{c.title}{c.contractNumber ? ` · ${c.contractNumber}` : ''}</div>
                  <div className="text-[11px] text-[#9aa7c0]">{[c.clientName, c.projectName].filter(Boolean).join(' · ') || 'No client or project linked'} · {Number(c.value).toLocaleString()} {c.currency}{c.startDate || c.endDate ? ` · ${c.startDate ?? '…'} to ${c.endDate ?? 'open-ended'}` : ''}</div>
                </button>
                <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider">
                  {c.pastEnd && <span className="rounded-full bg-[#ffb4ab]/20 px-2 py-0.5 text-[#ffb4ab]">Past its end date</span>}
                  {c.endingSoon && <span className="rounded-full bg-[#f0b44d]/20 px-2 py-0.5 text-[#f0b44d]">Ending soon</span>}
                  <span className={`rounded-full px-2 py-0.5 ${tone[c.status] ?? tone.draft}`}>{c.status}</span>
                </div>
              </div>
              {c.signedByName && <p className="mt-1 text-[11px] text-[#9aa7c0]">Signed by {c.signedByName}{c.signedAt ? ` on ${c.signedAt.slice(0, 10)}` : ''}</p>}
              {open === c.id && c.terms && <p className="mt-3 whitespace-pre-wrap rounded-md bg-[#0b1326] p-3 text-xs text-[#bbcabf]">{c.terms}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {(next[c.status] ?? []).map((to) => to === 'signed' ? (
                  <form key={to} className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await contractApi(workspaceId, `/${c.id}/status`, 'POST', { status: 'signed', signedByName: signers[c.id] ?? '' }); setSigners((prev) => ({ ...prev, [c.id]: '' })) }) }}>
                    <input aria-label="Signed by" required className={field} placeholder="Signed by (name)" value={signers[c.id] ?? ''} onChange={(e) => setSigners((prev) => ({ ...prev, [c.id]: e.target.value }))} />
                    <button type="submit" disabled={busy} className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#0b1326]">{ACTION.signed}</button>
                  </form>
                ) : (
                  <button key={to} type="button" disabled={busy} onClick={() => { if (to !== 'terminated' || window.confirm('Terminate this contract? This cannot be undone.')) void act(() => contractApi(workspaceId, `/${c.id}/status`, 'POST', { status: to })) }}
                    className={`rounded-md border px-3 py-1.5 text-xs ${to === 'terminated' ? 'border-[#ffb4ab]/40 text-[#ffb4ab]' : 'border-[#2b3851] text-[#dae2fd]'}`}>{ACTION[to]}</button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
