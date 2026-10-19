import { DeliverableQuality } from './DeliverableQuality'
import { FormEvent, useState } from 'react'
import { ArrowLeft, CheckCircle2, ClipboardList, Download, FileUp, MessageSquare, Plus, Send, Users } from 'lucide-react'
import { useLive } from '../employee/live/liveApi'
import { projectFileUrl, projectsApi, statusLabel, statusTone, uploadProjectFile, when } from './projectsApi'

interface ProjectRow { id: string; name: string; projectNumber: string; status: string; dueDate: string | null; budget?: string; progressPercent: number; tasks: { total: number; open: number; done: number }; deliverables: { total: number; accepted: number; open: number } }
interface Person { userId: string; name: string }
interface Task { id: string; title: string; status: string; priority: string; dueDate: string | null; assigneeUserId: string | null; reviewerUserId: string | null; assigneeName: string | null; reviewerName: string | null }
interface Deliverable { id: string; title: string; status: string; dueDate: string | null; currentVersion: number; responsibleUserId: string | null; reviewerUserId: string | null; responsibleName: string | null; reviewerName: string | null; versions: Array<{ version: number; fileName: string; note: string | null; uploadedAt: string; uploadedByName: string | null; fileSizeBytes: number | null; sha256: string | null; hasFile: boolean }> }
interface Message { id: string; audience: 'internal' | 'client'; kind: string; body: string; at: string; authorName: string | null; mine: boolean }
interface Detail { canManage: boolean; project: { id: string; name: string; projectNumber: string; status: string; dueDate: string | null; budget?: string }; people: Array<{ userId: string; name: string; accessRole: string }>; tasks: Task[]; deliverables: Deliverable[]; messages: Message[] }

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const chip = (status: string) => <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${statusTone[status] ?? 'bg-[#334155] text-[#cbd5e1]'}`}>{statusLabel(status)}</span>

export function LiveProjects({ workspaceId, myUserId, canCreate, onChanged }: { workspaceId: string; myUserId: string; canCreate: boolean; onChanged?: () => void }) {
  const list = useLive(() => projectsApi<{ projects: ProjectRow[] }>(workspaceId, ''), [workspaceId], 30_000)
  const [openId, setOpenId] = useState<string | null>(null)
  const [showNew, setShowNew] = useState(false)
  const [name, setName] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [error, setError] = useState('')

  const create = async (event: FormEvent) => {
    event.preventDefault()
    try {
      const { id } = await projectsApi<{ id: string }>(workspaceId, '', { method: 'POST', body: { name, dueDate: dueDate || undefined } })
      setName(''); setDueDate(''); setShowNew(false); setError('')
      await list.reload(); setOpenId(id)
    } catch (createError) { setError(createError instanceof Error ? createError.message : 'Could not create the project') }
  }

  if (openId) return <ProjectDetail workspaceId={workspaceId} projectId={openId} myUserId={myUserId} onBack={() => { setOpenId(null); void list.reload(); onChanged?.() }} />

  const projects = list.data?.projects ?? []
  return (
    <section id="employee-projects" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Delivery</p><h2 className="mt-1 text-lg font-semibold text-white">Projects</h2></div>
        {canCreate && <button type="button" onClick={() => setShowNew((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]"><Plus className="h-3.5 w-3.5" />New project</button>}
      </div>
      {showNew && (
        <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-[#2b3851] bg-[#0a1220] p-4">
          <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} className={`mt-1 block min-w-56 ${field}`} /></label>
          <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Due date<input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={`mt-1 block ${field}`} /></label>
          <button type="submit" disabled={!name.trim()} className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">Create</button>
        </form>
      )}
      {(error || list.error) && <p role="alert" className="mt-3 text-xs text-red-300">{error || list.error}</p>}
      <ul className="mt-4 grid gap-3 xl:grid-cols-2">
        {list.loading && !list.data && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">Loading…</li>}
        {!list.loading && projects.length === 0 && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">You are not on any project yet.{canCreate ? ' Create the first one.' : ''}</li>}
        {projects.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => setOpenId(p.id)} className="w-full rounded-xl border border-[#222a3d] bg-[#0a1220] p-4 text-left hover:border-[#4edea3]/40">
              <div className="flex items-start justify-between gap-2"><div><p className="text-sm font-semibold text-white">{p.name}</p><p className="mt-0.5 text-[10px] font-mono text-[#667085]">{p.projectNumber}{p.dueDate ? ` · due ${p.dueDate}` : ''}</p></div>{chip(p.status)}</div>
              <div className="mt-3 flex items-center gap-3"><div className="h-1.5 flex-1 rounded-full bg-[#222a3d]"><div className="h-1.5 rounded-full bg-[#4edea3]" style={{ width: `${p.progressPercent}%` }} /></div><span className="text-[10px] font-mono text-[#bbcabf]">{p.progressPercent}%</span></div>
              <p className="mt-2 text-[10px] text-[#86948a]">{p.tasks.open} open task{p.tasks.open === 1 ? '' : 's'} · {p.deliverables.accepted}/{p.deliverables.total} deliverables accepted</p>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ProjectDetail({ workspaceId, projectId, myUserId, onBack }: { workspaceId: string; projectId: string; myUserId: string; onBack: () => void }) {
  const detail = useLive(() => projectsApi<Detail>(workspaceId, `/${projectId}`), [workspaceId, projectId], 15_000)
  const people = useLive(() => projectsApi<{ staff: Person[]; clientUsers: Person[] }>(workspaceId, '/people').catch(() => ({ staff: [] as Person[], clientUsers: [] as Person[] })), [workspaceId], 120_000)
  const [tab, setTab] = useState<'tasks' | 'deliverables' | 'conversation' | 'people'>('tasks')
  const [error, setError] = useState('')
  const d = detail.data

  const run = async (action: () => Promise<unknown>) => {
    try { await action(); setError(''); await detail.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Action failed') }
  }

  if (!d) return <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5 text-xs text-[#86948a]">{detail.error ? <span className="text-red-300">{detail.error}</span> : 'Loading…'}<button type="button" onClick={onBack} className="ml-4 text-[#7db2ff]">Back</button></section>

  const tabs: Array<[typeof tab, string]> = [['tasks', `Tasks (${d.tasks.length})`], ['deliverables', `Deliverables (${d.deliverables.length})`], ['conversation', 'Conversation'], ['people', 'People']]
  return (
    <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-[11px] text-[#7db2ff]"><ArrowLeft className="h-3.5 w-3.5" />All projects</button>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-lg font-semibold text-white">{d.project.name}</h2><p className="mt-0.5 text-[10px] font-mono text-[#667085]">{d.project.projectNumber}{d.project.dueDate ? ` · due ${d.project.dueDate}` : ''}{d.project.budget !== undefined ? ` · budget ${Number(d.project.budget).toLocaleString()}` : ''}</p></div>
        <div className="flex items-center gap-2">{chip(d.project.status)}
          {d.canManage && !['completed', 'cancelled'].includes(d.project.status) && (
            <select aria-label="Project status" value="" onChange={(e) => { if (e.target.value) void run(() => projectsApi(workspaceId, `/${projectId}`, { method: 'PATCH', body: { status: e.target.value } })) }} className={field}>
              <option value="">Change status…</option>{['planning', 'active', 'on_hold', 'completed', 'cancelled'].filter((s) => s !== d.project.status).map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </select>)}
        </div>
      </div>
      {(error || detail.error) && <p role="alert" className="mt-3 rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-200">{error || detail.error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">{tabs.map(([id, label]) => <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-lg px-3 py-1.5 text-[11px] ${tab === id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3] ring-1 ring-[#4edea3]/30' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}</div>

      {tab === 'tasks' && <TasksTab d={d} staff={people.data?.staff ?? []} myUserId={myUserId} workspaceId={workspaceId} projectId={projectId} run={run} />}
      {tab === 'deliverables' && <DeliverablesTab d={d} staff={people.data?.staff ?? []} myUserId={myUserId} workspaceId={workspaceId} projectId={projectId} run={run} />}
      {tab === 'conversation' && <ConversationTab d={d} workspaceId={workspaceId} projectId={projectId} run={run} />}
      {tab === 'people' && <PeopleTab d={d} people={people.data} workspaceId={workspaceId} projectId={projectId} run={run} />}
    </section>
  )
}

type Run = (action: () => Promise<unknown>) => Promise<void>

function TasksTab({ d, staff, myUserId, workspaceId, projectId, run }: { d: Detail; staff: Person[]; myUserId: string; workspaceId: string; projectId: string; run: Run }) {
  const [title, setTitle] = useState('')
  const [assignee, setAssignee] = useState('')
  const [reviewer, setReviewer] = useState('')
  const act = (task: Task, action: string, needsNote = false) => {
    const note = needsNote ? window.prompt('What needs to change?') : ''
    if (needsNote && !note?.trim()) return
    void run(() => projectsApi(workspaceId, `/tasks/${task.id}/transition`, { method: 'POST', body: { action, note: note ?? '' } }))
  }
  return (
    <div className="mt-4 space-y-3">
      {d.canManage && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => projectsApi(workspaceId, `/${projectId}/tasks`, { method: 'POST', body: { title, assigneeUserId: assignee || undefined, reviewerUserId: reviewer || undefined } }).then(() => { setTitle(''); setAssignee(''); setReviewer('') })) }} className="flex flex-wrap items-end gap-2 rounded-xl border border-[#2b3851] bg-[#0a1220] p-3">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New task" aria-label="Task title" className={`min-w-56 flex-1 ${field}`} />
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assignee" className={field}><option value="">Assignee…</option>{staff.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
          <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} aria-label="Reviewer" className={field}><option value="">Reviewer…</option>{staff.filter((p) => p.userId !== assignee).map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
          <button type="submit" disabled={!title.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />Add</button>
        </form>)}
      {d.tasks.length === 0 && <p className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">No tasks yet.</p>}
      <ul className="space-y-2">{d.tasks.map((t) => {
        const mine = t.assigneeUserId === myUserId
        const reviewing = t.reviewerUserId === myUserId && !mine
        return (
          <li key={t.id} className="rounded-xl bg-[#0a1220] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="flex items-center gap-2 text-xs font-medium text-white"><ClipboardList className="h-3.5 w-3.5 text-[#667085]" />{t.title}</p>{chip(t.status)}</div>
            <p className="mt-1 text-[10px] text-[#86948a]">{t.assigneeName ? `Assigned to ${t.assigneeName}` : 'Unassigned'}{t.reviewerName ? ` · reviewed by ${t.reviewerName}` : ''}{t.dueDate ? ` · due ${t.dueDate}` : ''}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
              {mine && ['todo', 'changes_requested'].includes(t.status) && <button type="button" onClick={() => act(t, 'start')} className="rounded-md bg-[#7db2ff] px-3 py-1 font-bold text-[#07101f]">Start</button>}
              {mine && t.status === 'in_progress' && <button type="button" onClick={() => act(t, 'submit')} className="rounded-md bg-[#f0b44d] px-3 py-1 font-bold text-[#07101f]">Submit for review</button>}
              {reviewing && t.status === 'in_review' && <><button type="button" onClick={() => act(t, 'approve')} className="rounded-md bg-[#4edea3] px-3 py-1 font-bold text-[#07101f]">Approve</button><button type="button" onClick={() => act(t, 'return', true)} className="rounded-md border border-red-400/40 px-3 py-1 text-red-300">Return</button></>}
              {d.canManage && !['done', 'cancelled'].includes(t.status) && <button type="button" onClick={() => { if (window.confirm('Cancel this task?')) act(t, 'cancel') }} className="rounded-md border border-[#2b3851] px-3 py-1 text-[#bbcabf]">Cancel</button>}
            </div>
          </li>)
      })}</ul>
    </div>
  )
}

function DeliverablesTab({ d, staff, myUserId, workspaceId, projectId, run }: { d: Detail; staff: Person[]; myUserId: string; workspaceId: string; projectId: string; run: Run }) {
  const [title, setTitle] = useState('')
  const [responsible, setResponsible] = useState('')
  const [reviewer, setReviewer] = useState('')
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({})
  const act = (x: Deliverable, action: string, needsNote = false) => {
    const note = needsNote ? window.prompt('What needs to change?') : ''
    if (needsNote && !note?.trim()) return
    void run(() => projectsApi(workspaceId, `/deliverables/${x.id}/transition`, { method: 'POST', body: { action, note: note ?? '' } }))
  }
  const upload = (x: Deliverable, file: File | undefined) => {
    if (!file) return
    const note = window.prompt('Note for this version (optional)') ?? ''
    setUploadProgress((current) => ({ ...current, [x.id]: 0 }))
    void run(() => uploadProjectFile(workspaceId, x.id, file, note, (percent) => {
      setUploadProgress((current) => ({ ...current, [x.id]: percent }))
    }).finally(() => {
      setUploadProgress((current) => {
        const { [x.id]: _finished, ...remaining } = current
        return remaining
      })
    }))
  }
  const usage = useLive(() => d.canManage
    ? projectsApi<{ provider: string; usedBytes: number; quotaBytes: number; maxFileBytes: number }>(workspaceId, '/storage/usage')
    : Promise.resolve(null), [workspaceId, d.canManage], 30_000)
  return (
    <div className="mt-4 space-y-3">
      <p className="text-[11px] text-[#86948a]">Files are stored privately and retained by the company. Clients can download only the version currently handed over to them.</p>
      {d.canManage && <StorageUsage usage={usage.data} error={usage.error} />}
      {d.canManage && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => projectsApi(workspaceId, `/${projectId}/deliverables`, { method: 'POST', body: { title, responsibleUserId: responsible || undefined, reviewerUserId: reviewer || undefined } }).then(() => { setTitle(''); setResponsible(''); setReviewer('') })) }} className="flex flex-wrap items-end gap-2 rounded-xl border border-[#2b3851] bg-[#0a1220] p-3">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New deliverable" aria-label="Deliverable title" className={`min-w-56 flex-1 ${field}`} />
          <select value={responsible} onChange={(e) => setResponsible(e.target.value)} aria-label="Responsible" className={field}><option value="">Responsible…</option>{staff.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
          <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} aria-label="Reviewer" className={field}><option value="">Reviewer…</option>{staff.filter((p) => p.userId !== responsible).map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
          <button type="submit" disabled={!title.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />Add</button>
        </form>)}
      {d.deliverables.length === 0 && <p className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">No deliverables yet.</p>}
      <ul className="space-y-2">{d.deliverables.map((x) => {
        const responsibleMe = x.responsibleUserId === myUserId
        const reviewing = x.reviewerUserId === myUserId && !responsibleMe
        return (
          <li key={x.id} className="rounded-xl bg-[#0a1220] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-medium text-white">{x.title} <span className="text-[10px] text-[#667085]">v{x.currentVersion}</span></p>{chip(x.status)}</div>
            <p className="mt-1 text-[10px] text-[#86948a]">{x.responsibleName ? `Responsible: ${x.responsibleName}` : 'No one responsible'}{x.reviewerName ? ` · reviewer: ${x.reviewerName}` : ''}{x.dueDate ? ` · due ${x.dueDate}` : ''}</p>
            {x.versions.length > 0 && <ul className="mt-2 space-y-1 text-[10px] text-[#aeb8c8]">{x.versions.map((v) => <li key={v.version} className="flex flex-wrap items-center gap-2">v{v.version} · {v.fileName}{v.note ? ` — ${v.note}` : ''} <span className="text-[#667085]">({v.uploadedByName}, {when(v.uploadedAt)})</span>{v.hasFile && <a href={projectFileUrl(workspaceId, x.id, v.version)} download className="inline-flex items-center gap-1 rounded border border-[#2b3851] px-2 py-1 text-[#7db2ff]"><Download className="h-3 w-3" />Download</a>}</li>)}</ul>}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              {(responsibleMe || d.canManage) && ['draft', 'revision_requested'].includes(x.status) && <label className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#7db2ff] px-3 py-1 font-bold text-[#07101f]"><FileUp className="h-3 w-3" />Upload version<input type="file" className="hidden" disabled={uploadProgress[x.id] !== undefined} onChange={(e) => { upload(x, e.target.files?.[0]); e.target.value = '' }} /></label>}
              {uploadProgress[x.id] !== undefined && <span role="status" className="text-[#7db2ff]">Uploading {uploadProgress[x.id]}%</span>}
              {(responsibleMe || d.canManage) && x.status === 'draft' && x.currentVersion > 0 && <button type="button" onClick={() => act(x, 'submit_review')} className="rounded-md bg-[#f0b44d] px-3 py-1 font-bold text-[#07101f]">Send for review</button>}
              {reviewing && x.status === 'internal_review' && <><button type="button" onClick={() => act(x, 'approve')} className="rounded-md bg-[#4edea3] px-3 py-1 font-bold text-[#07101f]">Approve</button><button type="button" onClick={() => act(x, 'return', true)} className="rounded-md border border-red-400/40 px-3 py-1 text-red-300">Return</button></>}
              {d.canManage && x.status === 'approved_for_submission' && <button type="button" onClick={() => { if (window.confirm('Hand this deliverable to the client?')) act(x, 'submit_client') }} className="rounded-md bg-[#c084fc] px-3 py-1 font-bold text-[#07101f]">Submit to client</button>}
              {d.canManage && x.status === 'accepted' && <button type="button" onClick={() => act(x, 'archive')} className="rounded-md border border-[#2b3851] px-3 py-1 text-[#bbcabf]">Archive</button>}
              {x.status === 'submitted' && <span className="text-[#c084fc]">Waiting for the client</span>}
              {x.status === 'accepted' && <span className="inline-flex items-center gap-1 text-[#4edea3]"><CheckCircle2 className="h-3 w-3" />Accepted by the client</span>}
            </div>
            <DeliverableQuality workspaceId={workspaceId} deliverable={x} reviewing={reviewing} responsibleMe={responsibleMe} canManage={d.canManage} onChanged={() => void run(async () => undefined)} />
          </li>)
      })}</ul>
    </div>
  )
}

function StorageUsage({ usage, error }: { usage: { provider: string; usedBytes: number; quotaBytes: number; maxFileBytes: number } | null; error: string }) {
  if (error) return <p role="alert" className="text-[11px] text-red-300">Storage usage unavailable: {error}</p>
  if (!usage) return <p className="text-[11px] text-[#86948a]">Loading storage usage…</p>
  const toGiB = (bytes: number) => (bytes / (1024 ** 3)).toFixed(2)
  return <div className="rounded-lg border border-[#2b3851] bg-[#0a1220] px-3 py-2 text-[10px] text-[#bbcabf]">
    <p>Provider: private server storage ({usage.provider}) · {toGiB(usage.usedBytes)} / {toGiB(usage.quotaBytes)} GiB used · max file {Math.round(usage.maxFileBytes / (1024 ** 2))} MiB</p>
    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#222a3d]"><div className="h-full bg-[#4edea3]" style={{ width: `${Math.min(100, (usage.usedBytes / usage.quotaBytes) * 100)}%` }} /></div>
  </div>
}

function ConversationTab({ d, workspaceId, projectId, run }: { d: Detail; workspaceId: string; projectId: string; run: Run }) {
  const [audience, setAudience] = useState<'internal' | 'client'>('internal')
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const send = async (event: FormEvent) => {
    event.preventDefault()
    try { await projectsApi(workspaceId, `/${projectId}/messages`, { method: 'POST', body: { audience, body } }); setBody(''); setError(''); await run(async () => undefined) }
    catch (e) { setError(e instanceof Error ? e.message : 'Message could not be sent.') }
  }
  return (
    <div className="mt-4">
      <ul className="max-h-80 space-y-2 overflow-y-auto rounded-xl bg-[#0a1220] p-3">
        {d.messages.length === 0 && <li className="text-xs text-[#86948a]">No messages yet.</li>}
        {d.messages.map((m) => (
          <li key={m.id} className={`rounded-lg px-3 py-2 text-xs ${m.audience === 'client' ? 'border border-[#7db2ff]/30 bg-[#7db2ff]/10 text-[#dce8ff]' : 'bg-[#131b2e] text-[#dae2fd]'}`}>
            <p className="text-[10px] opacity-70">{m.authorName}{m.kind !== 'message' ? ` · ${m.kind.replace('_', ' ')}` : ''} · {m.audience === 'client' ? 'visible to client' : 'internal only'} · {when(m.at)}</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words">{m.body}</p>
          </li>))}
      </ul>
      {error && <p role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-200">{error}</p>}
      <form onSubmit={send} className="mt-3 flex flex-wrap gap-2">
        <select value={audience} onChange={(e) => setAudience(e.target.value as 'internal' | 'client')} aria-label="Audience" className={field}><option value="internal">Internal note (staff only)</option><option value="client">Message to the client</option></select>
        <input value={body} onChange={(e) => { setBody(e.target.value); if (error) setError('') }} maxLength={4000} placeholder="Write a message…" aria-label="Message" className={`min-w-56 flex-1 ${field}`} />
        <button type="submit" disabled={!body.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Send className="h-3.5 w-3.5" />Send</button>
      </form>
      {audience === 'client' && <p className="mt-2 text-[10px] text-[#667085]"><MessageSquare className="mr-1 inline h-3 w-3" />Messages to the client are checked against company policy: do not share personal phone numbers, emails, social handles, credentials or payment details.</p>}
    </div>
  )
}

function PeopleTab({ d, people, workspaceId, projectId, run }: { d: Detail; people: { staff: Person[]; clientUsers: Person[] } | null; workspaceId: string; projectId: string; run: Run }) {
  const [userId, setUserId] = useState('')
  const [kind, setKind] = useState<'member' | 'manager' | 'client'>('member')
  const onProject = new Set(d.people.map((p) => p.userId))
  const options = (kind === 'client' ? people?.clientUsers : people?.staff)?.filter((p) => !onProject.has(p.userId)) ?? []
  return (
    <div className="mt-4 space-y-3">
      <ul className="space-y-1">{d.people.map((p) => (
        <li key={p.userId} className="flex items-center justify-between rounded-lg bg-[#0a1220] px-3 py-2 text-xs"><span className="flex items-center gap-2 text-white"><Users className="h-3.5 w-3.5 text-[#667085]" />{p.name}</span>
          <span className="flex items-center gap-3"><span className="text-[#86948a]">{p.accessRole === 'client' ? 'Client' : p.accessRole}</span>{d.canManage && <button type="button" onClick={() => { if (window.confirm(`Remove ${p.name} from this project?`)) void run(() => projectsApi(workspaceId, `/${projectId}/access/${p.userId}`, { method: 'DELETE' })) }} className="text-[#667085] hover:text-red-300">Remove</button>}</span></li>))}</ul>
      {d.canManage && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => projectsApi(workspaceId, `/${projectId}/access`, { method: 'POST', body: { userId, accessRole: kind } }).then(() => setUserId(''))) }} className="flex flex-wrap gap-2 rounded-xl border border-[#2b3851] bg-[#0a1220] p-3">
          <select value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setUserId('') }} aria-label="Access type" className={field}><option value="member">Team member</option><option value="manager">Project manager</option><option value="client">Client contact</option></select>
          <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Person" className={field}><option value="">Choose…</option>{options.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
          <button type="submit" disabled={!userId} className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">Add</button>
        </form>)}
    </div>
  )
}
