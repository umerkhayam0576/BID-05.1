import { FormEvent, useEffect, useState } from 'react'
import { BellRing, Building2, CalendarClock, CheckCircle2, Plus, Trash2, Users } from 'lucide-react'
import { comms, useLive } from './liveApi'

interface Reminder { id: string; title: string; note: string; dueAt: string; createdBy: string; createdByName: string; mine: boolean; audienceMode: string; done: boolean }
interface Person { userId: string; name: string; role: string }
interface Department { id: string; name: string }
type Mode = 'none' | 'specific' | 'department' | 'all'
type Filter = 'open' | 'personal' | 'shared' | 'done'

const field = 'w-full rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'

function defaultDue() {
  const date = new Date(Date.now() + 24 * 3600_000)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

function dueInfo(dueAt: string, done: boolean) {
  const diff = new Date(dueAt).getTime() - Date.now()
  const when = new Date(dueAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  if (done) return { text: when, className: 'text-[#86948a]' }
  if (diff < 0) return { text: `Overdue · ${when}`, className: 'text-red-300' }
  if (diff < 24 * 3600_000) return { text: `Due soon · ${when}`, className: 'text-[#f0b44d]' }
  return { text: when, className: 'text-[#86948a]' }
}

export function LiveReminders({ workspaceId, canBroadcast, myUserId, onChanged }: { workspaceId: string; canBroadcast: boolean; myUserId: string; onChanged?: () => void }) {
  const list = useLive(() => comms<{ reminders: Reminder[] }>(workspaceId, '/reminders'), [workspaceId])
  const [people, setPeople] = useState<Person[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [filter, setFilter] = useState<Filter>('open')
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [dueAt, setDueAt] = useState(defaultDue)
  const [mode, setMode] = useState<Mode>('none')
  const [departmentIds, setDepartmentIds] = useState<string[]>([])
  const [userIds, setUserIds] = useState<string[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    comms<{ people: Person[] }>(workspaceId, '/directory').then((r) => { if (!cancelled) setPeople(r.people) }).catch(() => undefined)
    fetch(`/api/workspace/departments?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((r) => { if (!cancelled && r?.departments) setDepartments(r.departments.map((d: Department) => ({ id: d.id, name: d.name }))) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [workspaceId])

  const all = list.data?.reminders ?? []
  const visible = all.filter((r) => {
    if (filter === 'done') return r.done
    if (r.done) return false
    if (filter === 'personal') return r.audienceMode === 'none'
    if (filter === 'shared') return r.audienceMode !== 'none'
    return true
  })
  const openCount = all.filter((r) => !r.done).length
  const toggle = <T,>(items: T[], value: T) => (items.includes(value) ? items.filter((i) => i !== value) : [...items, value])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    if (!title.trim()) return setError('Give the reminder a title.')
    if (mode === 'department' && departmentIds.length === 0) return setError('Choose at least one department.')
    if (mode === 'specific' && userIds.length === 0) return setError('Choose at least one person to tag.')
    setSaving(true)
    try {
      await comms(workspaceId, '/reminders', { method: 'POST', body: { title, note, dueAt: new Date(dueAt).toISOString(), audience: { mode, departmentIds, userIds } } })
      setTitle(''); setNote(''); setDueAt(defaultDue()); setMode('none'); setDepartmentIds([]); setUserIds([]); setShowForm(false)
      await list.reload(); onChanged?.()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save the reminder.')
    } finally {
      setSaving(false)
    }
  }

  const act = async (action: () => Promise<unknown>) => {
    try { await action(); await list.reload(); onChanged?.() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'Action failed') }
  }

  const modes: Array<[Mode, string]> = [['none', 'Only me'], ['specific', 'Tag people'], ...(canBroadcast ? [['department', 'Departments'], ['all', 'Everyone (company)']] as Array<[Mode, string]> : [])]
  const filters: Array<[Filter, string]> = [['open', 'Open'], ['personal', 'Personal'], ['shared', 'Shared & company'], ['done', 'Done']]

  return (
    <section id="employee-reminders" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Reminders</p>
          <h2 className="mt-1 text-lg font-semibold text-white">Personal & company reminders <span className="ml-1 text-xs font-normal text-[#4edea3]">{openCount} open</span></h2>
        </div>
        <button type="button" onClick={() => setShowForm((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]"><Plus className="h-3.5 w-3.5" />New reminder</button>
      </div>

      {showForm && (
        <form onSubmit={submit} className="mt-4 space-y-3 rounded-xl border border-[#2b3851] bg-[#0a1220] p-4">
          <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
            <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder="What should be remembered?" className={`mt-1 ${field}`} /></label>
            <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Due<input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={`mt-1 ${field}`} /></label>
          </div>
          <label className="block text-[10px] uppercase tracking-wider text-[#86948a]">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className={`mt-1 ${field}`} /></label>
          <fieldset>
            <legend className="text-[10px] uppercase tracking-wider text-[#86948a]">Who sees it</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {modes.map(([value, label]) => <button key={value} type="button" onClick={() => setMode(value)} className={`rounded-lg px-3 py-1.5 text-[11px] ${mode === value ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}
            </div>
            {!canBroadcast && <p className="mt-2 text-[10px] text-[#667085]">Company-wide and department reminders are available to HR, finance and administrators.</p>}
            {mode === 'department' && (departments.length === 0
              ? <p className="mt-3 text-[11px] text-[#86948a]">No departments are set up yet.</p>
              : <div className="mt-3 flex flex-wrap gap-2">{departments.map((d) => <button key={d.id} type="button" onClick={() => setDepartmentIds((l) => toggle(l, d.id))} className={`rounded-full px-3 py-1 text-[11px] ${departmentIds.includes(d.id) ? 'bg-[#7db2ff] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{d.name}</button>)}</div>)}
            {mode === 'specific' && <div className="mt-3 grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">{people.filter((p) => p.userId !== myUserId).map((p) => (
              <label key={p.userId} className="flex items-center gap-2 rounded-lg bg-[#0d1728] px-3 py-2 text-xs text-[#bbcabf]"><input type="checkbox" checked={userIds.includes(p.userId)} onChange={() => setUserIds((l) => toggle(l, p.userId))} />{p.name}</label>
            ))}</div>}
          </fieldset>
          {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          <div className="flex gap-2"><button type="submit" disabled={saving} className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">{saving ? 'Saving…' : 'Save reminder'}</button><button type="button" onClick={() => setShowForm(false)} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-[#bbcabf]">Cancel</button></div>
        </form>
      )}

      <div className="mt-4 flex flex-wrap gap-2">{filters.map(([id, label]) => <button key={id} type="button" onClick={() => setFilter(id)} className={`rounded-lg px-3 py-1.5 text-[11px] ${filter === id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3] ring-1 ring-[#4edea3]/30' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}</div>
      {(list.error || (error && !showForm)) && <p role="alert" className="mt-3 text-xs text-red-300">{list.error || error}</p>}

      <ul className="mt-4 space-y-2">
        {list.loading && !list.data && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">Loading…</li>}
        {!list.loading && visible.length === 0 && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">Nothing here. {filter === 'open' ? 'You are all caught up.' : ''}</li>}
        {visible.map((r) => {
          const due = dueInfo(r.dueAt, r.done)
          const shared = r.audienceMode !== 'none'
          return (
            <li key={r.id} className="flex items-start gap-3 rounded-xl bg-[#0a1220] p-3">
              <button type="button" aria-label={r.done ? 'Mark as not done' : 'Mark as done'} onClick={() => void act(() => comms(workspaceId, `/reminders/${r.id}/done`, { method: 'POST', body: { done: !r.done } }))} className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${r.done ? 'border-[#4edea3] bg-[#4edea3] text-[#07101f]' : 'border-[#526078]'}`}>{r.done && <CheckCircle2 className="h-3 w-3" />}</button>
              <div className={`min-w-0 flex-1 ${r.done ? 'opacity-50' : ''}`}>
                <p className={`text-xs font-medium text-white ${r.done ? 'line-through' : ''}`}>{r.title}</p>
                {r.note && <p className="mt-0.5 text-[11px] text-[#aeb8c8]">{r.note}</p>}
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                  <span className={`inline-flex items-center gap-1 font-mono ${due.className}`}><CalendarClock className="h-3 w-3" />{due.text}</span>
                  {shared ? <span className="inline-flex items-center gap-1 text-[#7db2ff]">{r.audienceMode === 'all' ? <Building2 className="h-3 w-3" /> : r.audienceMode === 'department' ? <Users className="h-3 w-3" /> : <BellRing className="h-3 w-3" />}{r.mine ? 'Shared by you' : `From ${r.createdByName}`}</span> : <span className="text-[#667085]">Personal</span>}
                </p>
              </div>
              {r.mine && <button type="button" aria-label="Delete reminder" onClick={() => { if (window.confirm('Delete this reminder for everyone it was shared with?')) void act(() => comms(workspaceId, `/reminders/${r.id}`, { method: 'DELETE' })) }} className="shrink-0 text-[#667085] hover:text-red-300"><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
