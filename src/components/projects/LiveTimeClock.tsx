import { useCallback, useEffect, useRef, useState } from 'react'
import { Clock, Pause, Play, Square } from 'lucide-react'
import { projectsApi } from './projectsApi'

interface ProjectRow { id: string; name: string; status: string; dueDate: string | null }
interface Deadline { projectId: string; state: string; text: string }
interface Entry {
  id: string; projectId: string; projectName?: string | null; taskId: string | null; note: string | null; status: 'running' | 'paused' | 'stopped'
  elapsedSeconds: number; approvalStatus: string; startedAt: string; reviewNote: string | null
}

async function timeApi<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/time${path}${query}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const STATE_TONE: Record<string, string> = { overdue: 'text-red-300', due_today: 'text-[#f0b44d]', due_soon: 'text-[#f0b44d]', awaiting_client: 'text-[#8ab4ff]', on_track: 'text-[#4edea3]', none: 'text-[#86948a]', closed: 'text-[#86948a]' }
const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'

/**
 * The time clock. The number on screen is only a display: it is recalculated from the server's elapsed time
 * (refreshed every 30 seconds and whenever the tab regains focus), so a refresh, a second tab or a restart shows the true value.
 */
export function LiveTimeClock({ workspaceId }: { workspaceId: string }) {
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [deadlines, setDeadlines] = useState<Record<string, Deadline>>({})
  const [active, setActive] = useState<Entry | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [shown, setShown] = useState(0)
  const [projectId, setProjectId] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const base = useRef<{ elapsed: number; at: number; running: boolean }>({ elapsed: 0, at: 0, running: false })

  const sync = useCallback(async () => {
    try {
      const [current, list, mine, dl] = await Promise.all([
        timeApi<{ entry: Entry | null }>(workspaceId, '/active'),
        timeApi<{ entries: Entry[] }>(workspaceId, '/entries'),
        projectsApi<{ projects: ProjectRow[] }>(workspaceId, '/'),
        projectsApi<{ deadlines: Deadline[] }>(workspaceId, '/deadlines'),
      ])
      setActive(current.entry)
      base.current = { elapsed: current.entry?.elapsedSeconds ?? 0, at: performance.now(), running: current.entry?.status === 'running' }
      setShown(current.entry?.elapsedSeconds ?? 0)
      setEntries(list.entries.filter((e) => e.status === 'stopped').slice(0, 15))
      setProjects(mine.projects.filter((p) => p.status === 'active'))
      setDeadlines(Object.fromEntries(dl.deadlines.map((d) => [d.projectId, d])))
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load the time clock')
    }
  }, [workspaceId])

  useEffect(() => {
    void sync()
    const refresh = window.setInterval(() => void sync(), 30_000)
    const onFocus = () => { if (document.visibilityState === 'visible') void sync() }
    document.addEventListener('visibilitychange', onFocus)
    return () => { window.clearInterval(refresh); document.removeEventListener('visibilitychange', onFocus) }
  }, [sync])

  useEffect(() => {
    const tick = window.setInterval(() => {
      const { elapsed, at, running } = base.current
      setShown(running ? elapsed + (performance.now() - at) / 1000 : elapsed)
    }, 1000)
    return () => window.clearInterval(tick)
  }, [])

  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await action()); await sync() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed'); await sync() } finally { setBusy(false) }
  }
  const start = () => run(async () => { await timeApi(workspaceId, '/start', 'POST', { projectId, note: note || undefined }); setNote(''); return 'Timer started.' })
  const pause = () => run(async () => { await timeApi(workspaceId, '/pause', 'POST', {}); return 'Timer paused.' })
  const resume = () => run(async () => { await timeApi(workspaceId, '/resume', 'POST', {}); return 'Timer resumed.' })
  const stop = () => run(async () => { await timeApi(workspaceId, '/stop', 'POST', { entryId: active?.id }); return 'Timer stopped. Submit your time when you are ready for your manager to review it.' })
  const submit = (ids: string[]) => run(async () => { const r = await timeApi<{ submitted: number }>(workspaceId, '/entries/submit', 'POST', { entryIds: ids }); return `${r.submitted} entr${r.submitted === 1 ? 'y' : 'ies'} sent to your manager. Nothing is approved until they review it.` })

  const activeProject = projects.find((p) => p.id === active?.projectId)
  const submittable = entries.filter((e) => e.approvalStatus === 'open' || e.approvalStatus === 'rejected')

  return (
    <section className="space-y-4 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 text-[#dae2fd] md:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Clock className="h-4 w-4 text-[#4edea3]" /> Time clock</h2>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}

      {active ? (
        <div className="flex flex-wrap items-center gap-4 rounded-xl bg-[#080d18] p-4">
          <div>
            <p className="font-mono text-4xl text-white" aria-live="off">{clock(shown)}</p>
            <p className="mt-1 text-xs text-[#bbcabf]">{active.status === 'paused' ? 'Paused' : 'Working'} on <span className="font-semibold text-white">{activeProject?.name ?? 'a project'}</span>{active.note ? ` — ${active.note}` : ''}</p>
            <p className="text-[10px] text-[#86948a]">Time is counted by the server, so closing this page does not stop or change it.</p>
          </div>
          <div className="ml-auto flex gap-2">
            {active.status === 'running'
              ? <button type="button" disabled={busy} onClick={() => void pause()} className="inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-white"><Pause className="h-3.5 w-3.5" /> Pause</button>
              : <button type="button" disabled={busy} onClick={() => void resume()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f]"><Play className="h-3.5 w-3.5" /> Resume</button>}
            <button type="button" disabled={busy} onClick={() => void stop()} className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 px-4 py-2 text-xs text-red-200"><Square className="h-3.5 w-3.5" /> Stop</button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void start() }} className="flex flex-wrap items-center gap-2">
          <select aria-label="Project" required value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${field} min-w-56`}>
            <option value="">Choose a project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input aria-label="What are you working on" maxLength={500} placeholder="What are you working on? (optional)" value={note} onChange={(e) => setNote(e.target.value)} className={`${field} min-w-60 flex-1`} />
          <button disabled={busy || !projectId} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Play className="h-3.5 w-3.5" /> Start timer</button>
          {projects.length === 0 && <p className="w-full text-xs text-[#86948a]">You have no active projects to track time on. A project becomes active once a manager starts it.</p>}
        </form>
      )}

      {projects.length > 0 && <div>
        <h3 className="mb-2 text-xs font-semibold text-white">My active projects</h3>
        <ul className="space-y-1.5">{projects.map((p) => {
          const d = deadlines[p.id]
          return <li key={p.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs"><span className="text-white">{p.name}</span><span className={STATE_TONE[d?.state ?? 'none']}>{d?.text ?? 'No deadline set'}{p.dueDate ? ` · due ${p.dueDate}` : ''}</span></li>
        })}</ul>
      </div>}

      {entries.length > 0 && <div>
        <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Recent time</h3>
          {submittable.length > 0 && <button type="button" disabled={busy} onClick={() => void submit(submittable.map((e) => e.id))} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white">Submit {submittable.length} for review</button>}</div>
        <ul className="space-y-1.5">{entries.map((e) => <li key={e.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
          <span><span className="font-mono text-white">{clock(e.elapsedSeconds)}</span> · {e.projectName ?? 'Project'} · {new Date(e.startedAt).toLocaleDateString()}{e.note ? ` · ${e.note}` : ''}</span>
          <span>{e.approvalStatus === 'open' ? 'not submitted' : e.approvalStatus}{e.approvalStatus === 'rejected' && e.reviewNote ? ` — ${e.reviewNote}` : ''}</span>
        </li>)}</ul>
        <p className="mt-2 text-[10px] text-[#86948a]">Tracked time is not payroll and not billing: approval only confirms the hours worked.</p>
      </div>}
    </section>
  )
}
