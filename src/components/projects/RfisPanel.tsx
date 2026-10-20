import { FormEvent, useState } from 'react'
import { useLive } from '../employee/live/liveApi'
import { projectsApi } from './projectsApi'

export interface RfiRow {
  id: string; projectId: string; projectName: string; projectNumber: string | null; number: number; direction: 'from_client' | 'to_client'
  subject: string; question: string; status: 'open' | 'answered' | 'closed'; dueDate: string | null; overdue: boolean; needsMyResponse: boolean
  assigneeName: string | null; raisedByName: string | null; response: string | null; respondedByName: string | null; respondedAt: string | null; createdAt: string
}
export interface RfiList { rfis: RfiRow[]; summary: { open: number; needsMyResponse: number; overdue: number } }

export async function rfiApi<T>(workspaceId: string, path: string, body?: Record<string, unknown>): Promise<T> {
  const url = body ? `/api/rfis${path}` : `/api/rfis${path}${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}`
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const stateTone: Record<string, string> = { open: 'bg-[#f0b44d]/20 text-[#f0b44d]', answered: 'bg-[#4edea3]/20 text-[#4edea3]', closed: 'bg-[#334155] text-[#cbd5e1]' }

/**
 * RFIs: formal questions on a project, in either direction (the client asks the company, or the company asks the client).
 * Shows what is waiting on the signed-in person first. Used by the Studio and available to clients and staff alike.
 */
export function RfisPanel({ workspaceId, isClient = false, canRaiseToClient = true }: { workspaceId: string; isClient?: boolean; canRaiseToClient?: boolean }) {
  const list = useLive(() => rfiApi<RfiList>(workspaceId, ''), [workspaceId], 30_000)
  const projects = useLive(() => projectsApi<{ projects: Array<{ id: string; name: string }> }>(workspaceId, ''), [workspaceId], 120_000)
  const [filter, setFilter] = useState<'needs' | 'open' | 'all'>('needs')
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState({ projectId: '', subject: '', question: '', dueDate: '', direction: 'from_client' })
  const [answering, setAnswering] = useState<string | null>(null)
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    try { await run(); setError(''); await list.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(false) }
  }
  const raise = (event: FormEvent) => {
    event.preventDefault()
    void act(async () => {
      await rfiApi(workspaceId, '', { ...form, projectId: form.projectId || projects.data?.projects[0]?.id, dueDate: form.dueDate || undefined })
      setForm({ projectId: '', subject: '', question: '', dueDate: '', direction: 'from_client' }); setShowNew(false)
    })
  }

  const rows = (list.data?.rfis ?? []).filter((r) => filter === 'all' || (filter === 'open' ? r.status === 'open' : r.needsMyResponse))
  const summary = list.data?.summary

  return (
    <section className="space-y-4" aria-label="RFIs">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">RFIs</h2>
          <p className="text-xs text-[#9aa7c0]">Formal questions on a project. {isClient ? 'Ask the team a question or answer what they have asked you.' : 'Answer what clients ask, or ask the client for what you need.'}</p>
        </div>
        <button type="button" onClick={() => setShowNew((v) => !v)} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-semibold text-[#0b1326]">{showNew ? 'Cancel' : 'Raise an RFI'}</button>
      </header>

      {summary && (
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-lg border border-[#2b3851] bg-[#131b2e] p-3"><div className="text-xl font-bold text-white">{summary.needsMyResponse}</div><div className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Waiting on you</div></div>
          <div className="rounded-lg border border-[#2b3851] bg-[#131b2e] p-3"><div className="text-xl font-bold text-white">{summary.open}</div><div className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Open</div></div>
          <div className="rounded-lg border border-[#2b3851] bg-[#131b2e] p-3"><div className={`text-xl font-bold ${summary.overdue ? 'text-[#ffb4ab]' : 'text-white'}`}>{summary.overdue}</div><div className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Overdue</div></div>
        </div>
      )}

      {showNew && (
        <form onSubmit={raise} className="grid gap-2 rounded-lg border border-[#2b3851] bg-[#0f1830] p-4 sm:grid-cols-2">
          <select aria-label="Project" className={field} value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
            {(projects.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {!isClient && canRaiseToClient && (
            <select aria-label="Direction" className={field} value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
              <option value="from_client">Logging a question from the client</option>
              <option value="to_client">Asking the client</option>
            </select>
          )}
          <input aria-label="Subject" required className={`${field} sm:col-span-2`} placeholder="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <textarea aria-label="Question" required rows={3} className={`${field} sm:col-span-2`} placeholder="The question" value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} />
          <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Respond by<input type="date" className={`${field} mt-1 block w-full`} value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} /></label>
          <div className="flex items-end justify-end"><button disabled={busy} type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#0b1326] disabled:opacity-50">Send RFI</button></div>
        </form>
      )}

      {error && <p role="alert" className="rounded-lg border border-[#ffb4ab]/40 bg-[#ffb4ab]/10 p-3 text-xs text-[#ffb4ab]">{error}</p>}
      {list.error && <p role="alert" className="text-xs text-[#ffb4ab]">{list.error}</p>}

      <div className="flex gap-2 text-xs">
        {([['needs', 'Waiting on you'], ['open', 'All open'], ['all', 'Everything']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setFilter(key)} className={`rounded-full border px-3 py-1 ${filter === key ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#2b3851] text-[#9aa7c0]'}`}>{label}</button>
        ))}
      </div>

      {list.loading && !list.data ? <p className="text-xs text-[#9aa7c0]">Loading…</p> : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">{filter === 'needs' ? 'Nothing is waiting on you.' : 'No RFIs here yet.'}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-lg border border-[#2b3851] bg-[#131b2e] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">RFI {r.number}: {r.subject}</div>
                  <div className="text-[11px] text-[#9aa7c0]">{r.projectName}{r.projectNumber ? ` (${r.projectNumber})` : ''} · {r.direction === 'from_client' ? `asked by ${r.raisedByName ?? 'the client'}${r.assigneeName ? `, for ${r.assigneeName} to answer` : ''}` : `asked of the client by ${r.raisedByName ?? 'the team'}`}</div>
                </div>
                <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider">
                  {r.needsMyResponse && <span className="rounded-full bg-[#adc6ff]/20 px-2 py-0.5 text-[#adc6ff]">Waiting on you</span>}
                  {r.overdue && <span className="rounded-full bg-[#ffb4ab]/20 px-2 py-0.5 text-[#ffb4ab]">Overdue</span>}
                  <span className={`rounded-full px-2 py-0.5 ${stateTone[r.status]}`}>{r.status}</span>
                </div>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-xs text-[#dae2fd]">{r.question}</p>
              {r.dueDate && r.status === 'open' && <p className="mt-1 text-[11px] text-[#9aa7c0]">Respond by {r.dueDate}</p>}
              {r.response && <p className="mt-3 whitespace-pre-wrap rounded-md bg-[#0b1326] p-3 text-xs text-[#bbcabf]"><strong className="text-[#4edea3]">Response{r.respondedByName ? ` from ${r.respondedByName}` : ''}:</strong> {r.response}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {r.needsMyResponse && answering !== r.id && <button type="button" onClick={() => { setAnswering(r.id); setAnswer('') }} className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#0b1326]">Respond</button>}
                {!isClient && r.status !== 'closed' && <button type="button" disabled={busy} onClick={() => void act(() => rfiApi(workspaceId, `/${r.id}/close`, {}))} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-xs text-[#9aa7c0]">Close</button>}
              </div>
              {answering === r.id && (
                <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await rfiApi(workspaceId, `/${r.id}/respond`, { response: answer }); setAnswering(null) }) }}>
                  <textarea aria-label="Your response" required rows={3} className={`${field} w-full`} value={answer} onChange={(e) => setAnswer(e.target.value)} />
                  <div className="flex gap-2"><button disabled={busy} type="submit" className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#0b1326]">Send response</button><button type="button" onClick={() => setAnswering(null)} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-xs text-[#9aa7c0]">Cancel</button></div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
