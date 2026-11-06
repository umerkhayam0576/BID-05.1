import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { projectsApi } from './projectsApi'
import { LiveProjects } from './LiveProjects'

interface Project { id: string; name: string; projectNumber: string | null; status: string; dueDate: string | null; budget?: string }
interface Readiness { rule: string; satisfied: boolean; missing: string | null; budget: string; collected: string; required: string | null; purchaseOrder: string | null; creditApproved: boolean }
interface Candidate { userId: string; name: string; eligible: boolean; score: number; reasons: string[]; blockers: string[]; openHours: number; capacityHours: number }
interface Deadline { projectId: string; text: string; state: string }
interface Workload {
  counts: Record<string, number>
  overdueProjects: Array<{ id: string; name: string; text: string }>
  projects: Array<{ id: string; name: string; status: string; dueDate: string | null; estimatedHours: number; actualHours: number; approvedHours: number }>
  people: Array<{ userId: string; name: string; committedHours: number; capacityHours: number; utilisationPercent: number; activeTimer: { projectId: string; status: string } | null }>
  definitions: Record<string, string>
}
interface TimeEntry { id: string; userId: string; projectName: string | null; elapsedSeconds: number; startedAt: string; note: string | null; approvalStatus: string }
interface FileTypePreset { id: string; label: string; extensions: string[] }
interface Settings { startRule: string; depositPercent: string | null; workingDays: number[]; holidays: string[]; timezone: string; canConfigure: boolean; allowedFileExtensions: string[] | null; defaultFileExtensions: string[]; blockedFileExtensions: string[]; fileTypePresets: FileTypePreset[] }

async function timeApi<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/time${path}${query}`, {
    method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'
const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const hours = (seconds: number) => `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
const RULE_LABELS: Record<string, string> = { none: 'No requirement', deposit: 'Deposit collected', full_payment: 'Full payment collected', purchase_order: 'Client purchase order recorded', credit_terms: 'Credit terms approved by finance' }
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function useAction(reload: () => Promise<void>) {
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const run = async (action: () => Promise<string>) => {
    setError(''); setNotice('')
    try { setNotice(await action()); await reload() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') }
  }
  const banners = <>
    {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
    {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
  </>
  return { run, banners }
}

function WorkloadTab({ workspaceId }: { workspaceId: string }) {
  const [data, setData] = useState<Workload | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { projectsApi<Workload>(workspaceId, '/workload').then(setData).catch((e) => setError(e instanceof Error ? e.message : 'Could not load workload')) }, [workspaceId])
  if (error) return <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>
  if (!data) return <p className="text-sm text-[#86948a]">Loading workload…</p>
  const tiles: Array<[string, string]> = [['active', 'Active projects'], ['dueToday', 'Due today'], ['dueThisWeek', 'Due in 7 days'], ['overdue', 'Overdue'], ['awaitingInternalReview', 'In internal review'], ['awaitingClient', 'Awaiting client'], ['onHold', 'On hold'], ['completedThisMonth', 'Completed this month']]
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">{tiles.map(([key, label]) => <div key={key} title={data.definitions[key]} className={`${card} !p-3`}><p className="text-[11px] text-[#86948a]">{label}</p><p className={`mt-1 font-mono text-2xl ${key === 'overdue' && data.counts[key] > 0 ? 'text-red-300' : 'text-white'}`}>{data.counts[key] ?? 0}</p></div>)}</div>
      {data.overdueProjects.length > 0 && <div className={card}><h3 className="mb-2 text-xs font-semibold text-red-300">Overdue</h3><ul className="space-y-1 text-xs text-[#bbcabf]">{data.overdueProjects.map((p) => <li key={p.id}><span className="text-white">{p.name}</span> — {p.text}</li>)}</ul></div>}
      <div className={card}>
        <h3 className="mb-2 text-xs font-semibold text-white">People and capacity</h3>
        {data.people.length === 0 ? <p className="text-xs text-[#86948a]">No active employees linked to user accounts.</p> : <ul className="space-y-2">{data.people.map((p) => <li key={p.userId} className="text-xs text-[#bbcabf]">
          <div className="flex justify-between"><span className="text-white">{p.name}{p.activeTimer && <span className="ml-2 rounded bg-[#4edea3]/15 px-1.5 py-0.5 text-[10px] text-[#4edea3]">timer {p.activeTimer.status}</span>}</span><span>{p.committedHours}h of {p.capacityHours}h ({p.utilisationPercent}%)</span></div>
          <div className="mt-1 h-1.5 rounded bg-[#222a3d]"><div className={`h-1.5 rounded ${p.utilisationPercent > 100 ? 'bg-red-400' : 'bg-[#4edea3]'}`} style={{ width: `${Math.min(100, p.utilisationPercent)}%` }} /></div>
        </li>)}</ul>}
        <p className="mt-2 text-[10px] text-[#86948a]">{data.definitions.committedHours}</p>
      </div>
      <div className={card}>
        <h3 className="mb-2 text-xs font-semibold text-white">Estimated vs actual hours</h3>
        {data.projects.length === 0 ? <p className="text-xs text-[#86948a]">No open projects.</p> : <table className="w-full text-left text-xs"><thead className="text-[#86948a]"><tr><th className="py-1">Project</th><th>Status</th><th>Estimated</th><th>Tracked</th><th>Approved</th></tr></thead>
          <tbody>{data.projects.map((p) => <tr key={p.id} className="border-t border-[#222a3d] text-[#bbcabf]"><td className="py-1.5 text-white">{p.name}</td><td>{p.status}</td><td>{p.estimatedHours}h</td><td className={p.estimatedHours > 0 && p.actualHours > p.estimatedHours ? 'text-red-300' : ''}>{p.actualHours}h</td><td>{p.approvedHours}h</td></tr>)}</tbody></table>}
        <p className="mt-2 text-[10px] text-[#86948a]">{data.definitions.estimatedHours}. {data.definitions.actualHours}. {data.definitions.approvedHours}.</p>
      </div>
    </div>
  )
}

/** The same live project view employees use (tasks, deliverables, review, hand to client), for owners and managers. */
function ProjectsTab({ workspaceId }: { workspaceId: string }) {
  const [myUserId, setMyUserId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error('Could not identify you')))).then((p) => setMyUserId(p.user.id)).catch((e) => setError(e instanceof Error ? e.message : 'Could not identify you'))
  }, [])
  if (error) return <p role="alert" className="text-sm text-red-300">{error}</p>
  if (!myUserId) return <p className="text-sm text-[#86948a]">Loading projects…</p>
  return <LiveProjects workspaceId={workspaceId} myUserId={myUserId} canCreate onChanged={() => undefined} />
}

function StartAssignTab({ workspaceId }: { workspaceId: string }) {
  const [projectsList, setProjects] = useState<Project[]>([])
  const [queue, setQueue] = useState<string[]>([])
  const [deadlines, setDeadlines] = useState<Record<string, Deadline>>({})
  const [readiness, setReadiness] = useState<Record<string, { readiness: Readiness; canOverride: boolean }>>({})
  const [candidates, setCandidates] = useState<Record<string, Candidate[]>>({})
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [skills, setSkills] = useState<Record<string, string>>({})
  const [poText, setPoText] = useState<Record<string, string>>({})
  const load = useCallback(async () => {
    const [list, q, dl] = await Promise.all([
      projectsApi<{ projects: Project[] }>(workspaceId, '/'),
      projectsApi<{ queue: Array<{ id: string }> }>(workspaceId, '/assignment-queue'),
      projectsApi<{ deadlines: Deadline[] }>(workspaceId, '/deadlines'),
    ])
    setProjects(list.projects.filter((p) => p.status === 'planning' || p.status === 'active' || p.status === 'on_hold'))
    setQueue(q.queue.map((p) => p.id))
    setDeadlines(Object.fromEntries(dl.deadlines.map((d) => [d.projectId, d])))
  }, [workspaceId])
  const { run, banners } = useAction(load)
  useEffect(() => { void load().catch(() => undefined) }, [load])

  const check = (id: string) => run(async () => { const r = await projectsApi<{ readiness: Readiness; canOverride: boolean }>(workspaceId, `/${id}/readiness`); setReadiness((cur) => ({ ...cur, [id]: r })); return r.readiness.satisfied ? 'The start rule is met.' : `Not ready: ${r.readiness.missing}` })
  const start = (id: string, override = false) => run(async () => {
    let reason: string | undefined
    if (override) { reason = window.prompt('Why is this project starting without meeting the rule? (recorded in the audit trail)')?.trim(); if (!reason) throw new Error('A reason is required to override the start rule') }
    const r = await projectsApi<{ needsAssignment: boolean; overridden: boolean }>(workspaceId, `/${id}/activate`, { method: 'POST', body: { override, reason } })
    return `Project started${r.overridden ? ' with a management override' : ''}.${r.needsAssignment ? ' Nobody is assigned yet: it is in the assignment queue.' : ''}`
  })
  const recommend = (id: string) => run(async () => {
    const r = await projectsApi<{ candidates: Candidate[]; anyEligible: boolean }>(workspaceId, `/${id}/assignment-recommendations?skills=${encodeURIComponent(skills[id] ?? '')}`)
    setCandidates((cur) => ({ ...cur, [id]: r.candidates }))
    return r.anyEligible ? 'Ranked by skills, workload and leave. Review the reasons before assigning.' : 'Nobody is eligible right now. You can still assign someone with a recorded reason.'
  })
  const auto = (id: string) => run(async () => {
    const r = await projectsApi<{ assigned: Array<{ name: string }>; queued: boolean; reason?: string }>(workspaceId, `/${id}/auto-assign`, { method: 'POST', body: { skills: (skills[id] ?? '').split(',').map((s) => s.trim()).filter(Boolean) } })
    return r.queued ? `Nobody suitable: the project stays in the queue and managers were notified (${r.reason}).` : `Assigned ${r.assigned.map((a) => a.name).join(', ')}.`
  })
  const assign = (id: string) => run(async () => {
    const userIds = picked[id] ?? []
    if (!userIds.length) throw new Error('Tick at least one person')
    const flagged = (candidates[id] ?? []).filter((c) => userIds.includes(c.userId) && !c.eligible)
    const overrideReason = flagged.length ? window.prompt(`${flagged.map((c) => `${c.name}: ${c.blockers.join('; ')}`).join('\n')}\n\nWhy assign them anyway?`)?.trim() : undefined
    if (flagged.length && !overrideReason) throw new Error('An override reason is required')
    await projectsApi(workspaceId, `/${id}/assign`, { method: 'POST', body: { userIds, overrideReason, skills: (skills[id] ?? '').split(',').map((s) => s.trim()).filter(Boolean) } })
    setPicked((cur) => ({ ...cur, [id]: [] }))
    return 'People assigned and notified.'
  })

  return (
    <div className="space-y-4">
      {banners}
      {projectsList.length === 0 ? <p className="text-sm text-[#86948a]">No projects waiting to start or to be staffed.</p> : projectsList.map((p) => {
        const r = readiness[p.id]
        const dl = deadlines[p.id]
        return (
          <article key={p.id} className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h3 className="text-sm font-semibold text-white">{p.name} <span className="font-mono text-[10px] text-[#86948a]">{p.projectNumber}</span></h3>
                <p className="text-xs text-[#bbcabf]">{p.status === 'planning' ? 'Waiting to start' : p.status === 'active' ? (queue.includes(p.id) ? 'Active — nobody assigned (in queue)' : 'Active') : 'On hold'}{dl ? ` · ${dl.text}` : ''}</p></div>
              {(p.status === 'planning' || p.status === 'on_hold') && <div className="flex gap-2">
                <button type="button" onClick={() => void check(p.id)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white">Check start rule</button>
                <button type="button" onClick={() => void start(p.id)} className="rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-bold text-[#07101f]">Start project</button>
              </div>}
            </div>
            {r && (p.status === 'planning' || p.status === 'on_hold') && <div className={`mt-3 rounded-lg p-3 text-xs ${r.readiness.satisfied ? 'bg-[#4edea3]/10 text-[#8ff0bf]' : 'bg-[#f0b44d]/10 text-[#f6d28b]'}`}>
              <p className="font-semibold">Start rule: {RULE_LABELS[r.readiness.rule] ?? r.readiness.rule} — {r.readiness.satisfied ? 'met' : 'not met'}</p>
              {r.readiness.missing && <p className="mt-1">{r.readiness.missing}</p>}
              {r.readiness.required && <p className="mt-1">Collected {r.readiness.collected} of {r.readiness.required} required (budget {r.readiness.budget}).</p>}
              {!r.readiness.satisfied && <div className="mt-2 flex flex-wrap gap-2">
                {r.readiness.rule === 'purchase_order' && <><input aria-label="Purchase order reference" placeholder="PO reference" className={field} value={poText[p.id] ?? ''} onChange={(e) => setPoText({ ...poText, [p.id]: e.target.value })} /><button type="button" className="rounded-lg border border-[#f0b44d]/50 px-3 py-1.5" onClick={() => void run(async () => { await projectsApi(workspaceId, `/${p.id}/purchase-order`, { method: 'POST', body: { reference: poText[p.id] } }); await check(p.id); return 'Purchase order recorded.' })}>Record PO</button></>}
                {r.readiness.rule === 'credit_terms' && <button type="button" className="rounded-lg border border-[#f0b44d]/50 px-3 py-1.5" onClick={() => { const note = window.prompt('Credit terms approved (finance decision):')?.trim(); if (note) void run(async () => { await projectsApi(workspaceId, `/${p.id}/credit-approval`, { method: 'POST', body: { note } }); await check(p.id); return 'Credit terms approved.' }) }}>Approve credit terms (finance)</button>}
                {r.canOverride && <button type="button" className="rounded-lg border border-red-400/50 px-3 py-1.5 text-red-200" onClick={() => void start(p.id, true)}>Start anyway (override)</button>}
              </div>}
            </div>}
            {p.status === 'active' && <div className="mt-3 space-y-2 border-t border-[#222a3d] pt-3">
              <div className="flex flex-wrap gap-2">
                <input aria-label="Required skills" placeholder="Required skills, comma separated (optional)" className={`${field} min-w-64 flex-1`} value={skills[p.id] ?? ''} onChange={(e) => setSkills({ ...skills, [p.id]: e.target.value })} />
                <button type="button" onClick={() => void recommend(p.id)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white">Recommend people</button>
                <button type="button" onClick={() => void auto(p.id)} className="rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-bold text-[#07101f]">Auto-assign best</button>
              </div>
              {candidates[p.id] && <>
                <ul className="space-y-1.5">{candidates[p.id].map((c) => <li key={c.userId} className={`rounded-lg bg-[#080d18] px-3 py-2 text-xs ${c.eligible ? 'text-[#bbcabf]' : 'text-[#86948a]'}`}>
                  <label className="flex items-start gap-2"><input type="checkbox" checked={(picked[p.id] ?? []).includes(c.userId)} onChange={(e) => setPicked({ ...picked, [p.id]: e.target.checked ? [...(picked[p.id] ?? []), c.userId] : (picked[p.id] ?? []).filter((id) => id !== c.userId) })} />
                    <span><span className="font-semibold text-white">{c.name}</span> <span className="font-mono">score {c.score}</span>{!c.eligible && <span className="ml-2 text-[#f0b44d]">{c.blockers.join('; ')}</span>}
                      <span className="block">{c.reasons.join(' · ')}</span></span></label>
                </li>)}</ul>
                <button type="button" onClick={() => void assign(p.id)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white">Assign selected</button></>}
            </div>}
          </article>
        )
      })}
    </div>
  )
}

function TimesheetsTab({ workspaceId }: { workspaceId: string }) {
  const [entries, setEntries] = useState<TimeEntry[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const load = useCallback(async () => {
    setEntries((await timeApi<{ entries: TimeEntry[] }>(workspaceId, '/entries?userId=all&approvalStatus=submitted')).entries)
    const people = await projectsApi<{ staff: Array<{ userId: string; name: string }> }>(workspaceId, '/people').catch(() => ({ staff: [] }))
    setNames(Object.fromEntries(people.staff.map((s) => [s.userId, s.name])))
  }, [workspaceId])
  const { run, banners } = useAction(load)
  useEffect(() => { void load().catch(() => undefined) }, [load])
  const review = (e: TimeEntry, decision: 'approved' | 'rejected') => {
    const note = decision === 'rejected' ? window.prompt('Why is this time returned?')?.trim() : undefined
    if (decision === 'rejected' && !note) return
    void run(async () => { await timeApi(workspaceId, `/entries/${e.id}/review`, 'POST', { decision, note }); return decision === 'approved' ? 'Time approved.' : 'Time returned to the employee.' })
  }
  const correct = (e: TimeEntry) => {
    const minutes = window.prompt('Corrected duration in minutes', String(Math.round(e.elapsedSeconds / 60)))
    if (minutes === null || !Number.isFinite(Number(minutes))) return
    const note = window.prompt('Reason for the correction (the original value is kept)')?.trim()
    if (note) void run(async () => { await timeApi(workspaceId, `/entries/${e.id}/correct`, 'PATCH', { seconds: Math.round(Number(minutes) * 60), note }); return 'Time corrected.' })
  }
  return (
    <div className={`${card} space-y-3`}>
      <h3 className="text-sm font-semibold text-white">Timesheets waiting for review</h3>
      {banners}
      {entries.length === 0 ? <p className="text-xs text-[#86948a]">Nothing submitted. Employees submit their finished time from the time clock.</p> : <ul className="space-y-1.5">{entries.map((e) => <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
        <span><span className="font-semibold text-white">{names[e.userId] ?? `User ${e.userId.slice(0, 8)}`}</span> · {e.projectName ?? 'Project'} · <span className="font-mono text-white">{hours(e.elapsedSeconds)}</span> · {new Date(e.startedAt).toLocaleDateString()}{e.note ? ` · ${e.note}` : ''}</span>
        <span className="flex gap-1.5"><button type="button" onClick={() => review(e, 'approved')} className="rounded bg-[#4edea3] px-2 py-1 font-bold text-[#07101f]">Approve</button><button type="button" onClick={() => correct(e)} className="rounded border border-[#2b3851] px-2 py-1 text-white">Correct</button><button type="button" onClick={() => review(e, 'rejected')} className="rounded border border-red-400/40 px-2 py-1 text-red-200">Return</button></span>
      </li>)}</ul>}
      <p className="text-[10px] text-[#86948a]">You cannot review your own time. Approval confirms hours worked; it does not approve payroll or billing.</p>
    </div>
  )
}

function RulesTab({ workspaceId }: { workspaceId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [form, setForm] = useState({ startRule: 'none', depositPercent: '', workingDays: [1, 2, 3, 4, 5], holidays: '', timezone: 'UTC' })
  const [staff, setStaff] = useState<Array<{ userId: string; name: string }>>([])
  const [skillForm, setSkillForm] = useState({ userId: '', skills: '', capacity: '40' })
  const [fileTypes, setFileTypes] = useState('')
  const load = useCallback(async () => {
    const s = await projectsApi<Settings>(workspaceId, '/settings')
    setSettings(s)
    setForm({ startRule: s.startRule, depositPercent: s.depositPercent ?? '', workingDays: s.workingDays, holidays: s.holidays.join('\n'), timezone: s.timezone })
    setFileTypes((s.allowedFileExtensions ?? s.defaultFileExtensions).join(' '))
    setStaff((await projectsApi<{ staff: Array<{ userId: string; name: string }> }>(workspaceId, '/people').catch(() => ({ staff: [] }))).staff)
  }, [workspaceId])
  const { run, banners } = useAction(load)
  useEffect(() => { void load().catch(() => undefined) }, [load])
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      await projectsApi(workspaceId, '/settings', { method: 'PUT', body: { startRule: form.startRule, depositPercent: form.startRule === 'deposit' ? form.depositPercent : undefined, workingDays: form.workingDays, holidays: form.holidays.split(/[\s,]+/).filter(Boolean), timezone: form.timezone } })
      return 'Saved. The start rule applies to projects started from now on.'
    })
  }
  // File types are saved on their own; the rest of the settings are sent back unchanged.
  const saveFileTypes = (event: FormEvent<HTMLFormElement>, list: string[] | null) => {
    event.preventDefault()
    void run(async () => {
      await projectsApi(workspaceId, '/settings', { method: 'PUT', body: { startRule: settings!.startRule, depositPercent: settings!.depositPercent ?? undefined, workingDays: settings!.workingDays, holidays: settings!.holidays, timezone: settings!.timezone, allowedFileExtensions: list } })
      return list ? 'Saved. Uploads of other file types are now refused for this company.' : 'Back to the standard list of file types.'
    })
  }
  const addPreset = (preset: FileTypePreset) => setFileTypes((current) => Array.from(new Set([...current.split(/[\s,]+/).filter(Boolean), ...preset.extensions])).join(' '))
  const saveSkills = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => { await projectsApi(workspaceId, `/people/${skillForm.userId}/skills`, { method: 'PUT', body: { skills: skillForm.skills.split(',').map((s) => s.trim()).filter(Boolean), weeklyCapacityHours: Number(skillForm.capacity) } }); return 'Skills saved.' })
  }
  if (!settings) return <p className="text-sm text-[#86948a]">Loading settings…</p>
  return (
    <div className="space-y-4">
      {banners}
      <form onSubmit={save} className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">When can a project start?</h3>
        <select aria-label="Start rule" disabled={!settings.canConfigure} className={`${field} w-full`} value={form.startRule} onChange={(e) => setForm({ ...form, startRule: e.target.value })}>{Object.entries(RULE_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        {form.startRule === 'deposit' && <label className="block text-xs text-[#bbcabf]">Deposit (% of project budget)<input type="number" min="0.01" max="100" step="0.01" required className={`${field} ml-2 w-28`} value={form.depositPercent} onChange={(e) => setForm({ ...form, depositPercent: e.target.value })} /></label>}
        <p className="text-[11px] text-[#86948a]">Deposit and full-payment rules count only money actually collected on invoices linked to the project. An authorised manager can start a project that does not meet the rule, with a recorded reason.</p>
        <h3 className="pt-2 text-sm font-semibold text-white">Working calendar (used for deadlines)</h3>
        <div className="flex flex-wrap gap-2">{DAYS.map((d, i) => <label key={d} className="flex items-center gap-1 text-xs text-[#bbcabf]"><input type="checkbox" disabled={!settings.canConfigure} checked={form.workingDays.includes(i)} onChange={(e) => setForm({ ...form, workingDays: e.target.checked ? [...form.workingDays, i].sort() : form.workingDays.filter((x) => x !== i) })} />{d}</label>)}</div>
        <input aria-label="Time zone" disabled={!settings.canConfigure} placeholder="Time zone, e.g. America/New_York" className={`${field} w-full`} value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
        <textarea aria-label="Holidays" disabled={!settings.canConfigure} placeholder="Holidays, one per line or comma separated (YYYY-MM-DD)" className={`${field} h-20 w-full`} value={form.holidays} onChange={(e) => setForm({ ...form, holidays: e.target.value })} />
        {settings.canConfigure ? <button className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f]">Save</button> : <p className="text-xs text-[#f0b44d]">You can view these settings; changing them needs the project configuration permission.</p>}
      </form>
      <form onSubmit={(event) => saveFileTypes(event, fileTypes.split(/[\s,]+/).filter(Boolean))} className={`${card} space-y-3`} aria-label="Accepted file types">
        <h3 className="text-sm font-semibold text-white">Accepted file types</h3>
        <p className="text-[11px] text-[#86948a]">The kinds of file your team and clients can upload with project deliverables. {settings.allowedFileExtensions ? 'This company has chosen its own list.' : 'This company uses the standard list (office documents, images, archives and drawings).'} Choose what suits your business; programs and scripts are never accepted ({settings.blockedFileExtensions.slice(0, 8).join(' ')} and similar).</p>
        <div className="flex flex-wrap gap-2">{settings.fileTypePresets.map((preset) => <button key={preset.id} type="button" disabled={!settings.canConfigure} onClick={() => addPreset(preset)} className="rounded-full border border-[#2b3851] px-3 py-1 text-[11px] text-white disabled:opacity-50">+ {preset.label}</button>)}</div>
        <textarea aria-label="Accepted file extensions" disabled={!settings.canConfigure} className={`${field} h-20 w-full font-mono`} value={fileTypes} onChange={(e) => setFileTypes(e.target.value)} placeholder=".pdf .docx .xlsx .png" />
        {settings.canConfigure ? (
          <div className="flex gap-2">
            <button className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f]">Save file types</button>
            {settings.allowedFileExtensions && <button type="button" onClick={(event) => saveFileTypes(event as unknown as FormEvent<HTMLFormElement>, null)} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Use the standard list</button>}
          </div>
        ) : <p className="text-xs text-[#f0b44d]">You can view these settings; an administrator changes them.</p>}
      </form>
      <form onSubmit={saveSkills} className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">Team skills and capacity</h3>
        <p className="text-[11px] text-[#86948a]">Automatic assignment ranks people by matching skills, hours already committed against weekly capacity, and approved leave.</p>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Person" required className={`${field} min-w-48`} value={skillForm.userId} onChange={(e) => setSkillForm({ ...skillForm, userId: e.target.value })}><option value="">Choose a person</option>{staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}</select>
          <input aria-label="Skills" placeholder="Skills, comma separated (bim, detailing…)" className={`${field} min-w-64 flex-1`} value={skillForm.skills} onChange={(e) => setSkillForm({ ...skillForm, skills: e.target.value })} />
          <input aria-label="Weekly capacity hours" type="number" min="1" max="100" className={`${field} w-24`} value={skillForm.capacity} onChange={(e) => setSkillForm({ ...skillForm, capacity: e.target.value })} />
          <button className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Save skills</button>
        </div>
      </form>
    </div>
  )
}

interface QaTemplate { id: string; name: string; description: string | null; active: boolean; items: Array<{ id: string; text: string; required: boolean }> }

function QualityTab({ workspaceId }: { workspaceId: string }) {
  const [templates, setTemplates] = useState<QaTemplate[]>([])
  const [settings, setSettings] = useState<(Settings & { qaRequired: boolean; notifyClientsByEmail: boolean; acceptanceReminderDays: number | null; remindClients: boolean; deliveryDays: number | null; paymentReminderDays: number | null; smsClients: boolean }) | null>(null)
  const [form, setForm] = useState({ name: '', items: '' })
  const load = useCallback(async () => {
    setTemplates((await projectsApi<{ templates: QaTemplate[] }>(workspaceId, '/qa-templates')).templates)
    setSettings(await projectsApi(workspaceId, '/settings'))
  }, [workspaceId])
  const { run, banners } = useAction(load)
  useEffect(() => { void load().catch(() => undefined) }, [load])

  // Saving a policy sends the whole current configuration with the one change, so nothing else is altered.
  const savePolicy = (changes: Record<string, unknown>, done: string) => run(async () => {
    if (!settings) return ''
    await projectsApi(workspaceId, '/settings', { method: 'PUT', body: { startRule: settings.startRule, depositPercent: settings.depositPercent ?? undefined, workingDays: settings.workingDays, holidays: settings.holidays, timezone: settings.timezone, ...changes } })
    return done
  })
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      await projectsApi(workspaceId, '/qa-templates', { method: 'POST', body: { name: form.name, items: form.items.split('\n').map((t) => t.trim()).filter(Boolean).map((text) => ({ text, required: true })) } })
      setForm({ name: '', items: '' })
      return 'Review standard created. Reviewers can choose it when they start a checklist.'
    })
  }
  if (!settings) return <p className="text-sm text-[#86948a]">Loading…</p>
  return (
    <div className="space-y-4">
      {banners}
      <section className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">Delivery policy</h3>
        <label className="flex items-start gap-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={!settings.canConfigure} checked={settings.qaRequired} onChange={(e) => void savePolicy({ qaRequired: e.target.checked }, 'Saved.')} /><span><span className="text-white">Require a passed review checklist before approval.</span> A deliverable cannot be approved until its reviewer has completed a checklist for the current version with no failed items.</span></label>
        <label className="flex items-start gap-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={!settings.canConfigure} checked={settings.notifyClientsByEmail} onChange={(e) => void savePolicy({ notifyClientsByEmail: e.target.checked }, 'Saved.')} /><span><span className="text-white">Email clients when something is delivered.</span> The email says what was delivered and when, and points to the signed-in portal. It never contains a file, a file link or a password. The in-app notice is always sent.</span></label>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#bbcabf]">
          <span className="text-white">Tell managers when a client has not responded after</span>
          <input aria-label="Acceptance reminder days" type="number" min="1" max="365" disabled={!settings.canConfigure} className={`${field} w-20`} defaultValue={settings.acceptanceReminderDays ?? ''} onBlur={(e) => { const v = e.target.value.trim(); if ((v === '' ? null : Number(v)) !== settings.acceptanceReminderDays) void savePolicy({ acceptanceReminderDays: v === '' ? null : Number(v) }, v === '' ? 'Escalation switched off.' : 'Saved.') }} />
          <span>days (leave empty for never). Nothing is ever accepted automatically.</span>
        </div>
        <label className="flex items-start gap-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={!settings.canConfigure || settings.acceptanceReminderDays === null} checked={settings.remindClients} onChange={(e) => void savePolicy({ remindClients: e.target.checked }, 'Saved.')} /><span><span className="text-white">Also remind the client.</span> Off by default.</span></label>
        <h3 className="text-sm font-semibold text-white pt-2 border-t border-[#222a3d]">Payment, delivery time and texts</h3>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#bbcabf]">
          <span className="text-white">Give a project</span>
          <input aria-label="Delivery days" type="number" min="1" max="365" disabled={!settings.canConfigure} className={`${field} w-20`} defaultValue={settings.deliveryDays ?? ''} onBlur={(e) => { const v = e.target.value.trim(); if ((v === '' ? null : Number(v)) !== settings.deliveryDays) void savePolicy({ deliveryDays: v === '' ? null : Number(v) }, v === '' ? 'No automatic delivery date.' : 'Saved.') }} />
          <span>working days to deliver once it starts, when it has no due date of its own (empty for none). A project that waits for its deposit starts by itself when the deposit arrives.</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#bbcabf]">
          <span className="text-white">After delivery, remind a client who still owes money every</span>
          <input aria-label="Payment reminder days" type="number" min="1" max="365" disabled={!settings.canConfigure} className={`${field} w-20`} defaultValue={settings.paymentReminderDays ?? ''} onBlur={(e) => { const v = e.target.value.trim(); if ((v === '' ? null : Number(v)) !== settings.paymentReminderDays) void savePolicy({ paymentReminderDays: v === '' ? null : Number(v) }, v === '' ? 'Payment reminders switched off.' : 'Saved.') }} />
          <span>days until the invoice is paid (empty for never). A client who has paid in full only gets the delivery notice.</span>
        </div>
        <label className="flex items-start gap-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={!settings.canConfigure} checked={settings.smsClients} onChange={(e) => void savePolicy({ smsClients: e.target.checked }, 'Saved.')} /><span><span className="text-white">Also text clients</span> when their work is delivered, when a payment is received, and with payment reminders. Needs the client's phone number on file and text-message settings on the server.</span></label>
        {!settings.canConfigure && <p className="text-xs text-[#f0b44d]">You can view these settings; changing them needs the project configuration permission.</p>}
      </section>
      <section className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">Review standards</h3>
        <p className="text-[11px] text-[#86948a]">A review standard is a checklist your reviewers work through, for example "Structural drawings" or "BIM model". Editing one never changes a review already in progress.</p>
        {templates.length === 0 ? <p className="text-xs text-[#86948a]">No standards yet. Reviewers can still type a quick checklist.</p> : <ul className="space-y-1.5">{templates.map((t) => <li key={t.id} className="rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
          <div className="flex flex-wrap items-center justify-between gap-2"><span><span className="font-semibold text-white">{t.name}</span> · {t.items.length} checks{!t.active && <span className="ml-2 text-[#f0b44d]">retired</span>}</span>
            {settings.canConfigure && <button type="button" onClick={() => void run(async () => { await projectsApi(workspaceId, `/qa-templates/${t.id}`, { method: 'PATCH', body: { active: !t.active } }); return t.active ? 'Standard retired.' : 'Standard restored.' })} className="rounded border border-[#2b3851] px-2 py-1 text-white">{t.active ? 'Retire' : 'Restore'}</button>}</div>
          <p className="mt-1 text-[#86948a]">{t.items.map((i) => i.text).join(' · ')}</p></li>)}</ul>}
        {settings.canConfigure && <form onSubmit={create} className="space-y-2 border-t border-[#222a3d] pt-3">
          <input aria-label="Standard name" required maxLength={120} placeholder="Name, e.g. Structural drawings" className={`${field} w-full`} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <textarea aria-label="Checks" required placeholder="One check per line" className={`${field} h-24 w-full`} value={form.items} onChange={(e) => setForm({ ...form, items: e.target.value })} />
          <button className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Create standard</button>
        </form>}
      </section>
    </div>
  )
}

const TABS = [{ id: 'workload', label: 'Workload' }, { id: 'projects', label: 'Projects & deliverables' }, { id: 'start', label: 'Start & assign' }, { id: 'timesheets', label: 'Timesheets' }, { id: 'quality', label: 'Quality & delivery' }, { id: 'rules', label: 'Rules & skills' }] as const

/** Owner / project manager view of starting, staffing and measuring projects. Every action is permission-checked by the server. */
export function OwnerProjectOps({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<typeof TABS[number]['id']>('workload')
  return (
    <div className="space-y-4">
      <nav aria-label="Project operations" className="flex flex-wrap gap-2">
        {TABS.map((t) => <button key={t.id} type="button" aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)} className={`rounded-lg border px-3 py-2 text-xs font-mono ${tab === t.id ? 'border-[#4edea3]/40 bg-[#4edea3]/10 font-bold text-[#4edea3]' : 'border-transparent text-[#bbcabf] hover:bg-[#131b2e]'}`}>{t.label}</button>)}
      </nav>
      {tab === 'workload' && <WorkloadTab workspaceId={workspaceId} />}
      {tab === 'projects' && <ProjectsTab workspaceId={workspaceId} />}
      {tab === 'start' && <StartAssignTab workspaceId={workspaceId} />}
      {tab === 'timesheets' && <TimesheetsTab workspaceId={workspaceId} />}
      {tab === 'quality' && <QualityTab workspaceId={workspaceId} />}
      {tab === 'rules' && <RulesTab workspaceId={workspaceId} />}
    </div>
  )
}
