import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { projectsApi } from './projectsApi'

interface Milestone { key: string; label: string; at: string | null; detail?: Record<string, unknown> | null }
interface Defect { id: string; description: string; severity: string; status: 'open' | 'fixed' | 'verified' | 'waived'; foundInVersion: number; fixedInVersion: number | null; resolutionNote: string | null; fixNote: string | null }
interface ReviewItem { id: string; text: string; required: boolean; result?: 'pending' | 'pass' | 'fail' | 'na'; note?: string }
interface Review { id: string; version: number; status: 'in_progress' | 'passed' | 'failed'; templateName: string | null; items: ReviewItem[] }
interface Template { id: string; name: string; active: boolean; items: Array<{ text: string; required: boolean }> }

const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-2 py-1.5 text-[11px] text-white'
const DEFECT_TONE: Record<Defect['status'], string> = { open: 'bg-red-900/40 text-red-200', fixed: 'bg-[#f0b44d]/20 text-[#f0b44d]', verified: 'bg-[#4edea3]/20 text-[#4edea3]', waived: 'bg-[#2b3851] text-[#bbcabf]' }
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null)

/** Review checklist, defects and the delivery timeline for one deliverable. The server decides who may do what; this only offers the buttons that make sense. */
export function DeliverableQuality({ workspaceId, deliverable, reviewing, responsibleMe, canManage, onChanged }: {
  workspaceId: string
  deliverable: { id: string; status: string; currentVersion: number }
  reviewing: boolean
  responsibleMe: boolean
  canManage: boolean
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [timeline, setTimeline] = useState<Milestone[]>([])
  const [timelineNote, setTimelineNote] = useState('')
  const [defects, setDefects] = useState<Defect[]>([])
  const [review, setReview] = useState<Review | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [templateId, setTemplateId] = useState('')
  const [quickList, setQuickList] = useState('')
  const [newDefect, setNewDefect] = useState({ description: '', severity: 'major' })
  const base = `/deliverables/${deliverable.id}`

  const load = useCallback(async () => {
    try {
      const [tl, df, rv] = await Promise.all([
        projectsApi<{ milestones: Milestone[]; note?: string }>(workspaceId, `${base}/timeline`),
        projectsApi<{ defects: Defect[] }>(workspaceId, `${base}/defects`),
        projectsApi<{ reviews: Review[] }>(workspaceId, `${base}/review`),
      ])
      setTimeline(tl.milestones); setTimelineNote(tl.note ?? ''); setDefects(df.defects)
      setReview(rv.reviews.find((r) => r.version === deliverable.currentVersion) ?? null)
      if (reviewing) setTemplates((await projectsApi<{ templates: Template[] }>(workspaceId, '/qa-templates').catch(() => ({ templates: [] }))).templates.filter((t) => t.active))
      setError('')
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load quality details') }
  }, [workspaceId, base, deliverable.currentVersion, reviewing])
  useEffect(() => { if (open) void load() }, [open, load, deliverable.status])

  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await action()); await load(); onChanged() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') } finally { setBusy(false) }
  }
  const post = (path: string, body: Record<string, unknown> = {}) => projectsApi(workspaceId, path, { method: 'POST', body })

  const startReview = () => run(async () => {
    const lines = quickList.split('\n').map((l) => l.trim()).filter(Boolean)
    await post(`${base}/review/start`, templateId ? { templateId } : { items: lines.map((text) => ({ text, required: true })) })
    setQuickList('')
    return 'Checklist started for this version.'
  })
  const setResult = (item: ReviewItem, result: 'pass' | 'fail' | 'na') => {
    let note = ''
    if (result === 'fail') { note = window.prompt('What is wrong with this item?')?.trim() ?? ''; if (!note) return }
    void run(async () => { await projectsApi(workspaceId, `${base}/review/items/${item.id}`, { method: 'PATCH', body: { result, note } }); return '' })
  }
  const complete = () => run(async () => {
    const r = await projectsApi<{ review: Review; failedCount: number }>(workspaceId, `${base}/review/complete`, { method: 'POST', body: {} })
    return r.review.status === 'passed' ? 'Checklist passed. You can approve this deliverable.' : `Checklist failed: ${r.failedCount} defect(s) were logged. Send it back for changes.`
  })
  const addDefect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => { await post(`${base}/defects`, newDefect); setNewDefect({ description: '', severity: 'major' }); return 'Defect logged.' })
  }

  const canRunReview = reviewing && deliverable.status === 'internal_review'
  const canLog = (reviewing || canManage) && ['draft', 'internal_review'].includes(deliverable.status)
  const openCount = defects.filter((d) => d.status === 'open' || d.status === 'fixed').length

  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 rounded-md border border-[#2b3851] px-2 py-1 text-[10px] text-[#bbcabf]">
        Quality &amp; delivery {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}{!open && openCount > 0 ? <span className="ml-1 rounded bg-red-900/40 px-1 text-red-200">{openCount} open</span> : null}
      </button>
      {open && <div className="mt-2 space-y-3 rounded-lg bg-[#080d18] p-3 text-[11px] text-[#bbcabf]">
        {error && <div role="alert" className="rounded border border-red-400/30 bg-red-950/30 px-2 py-1.5 text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded border border-[#4edea3]/30 bg-[#4edea3]/10 px-2 py-1.5 text-[#8ff0bf]">{notice}</div>}

        <section>
          <h5 className="mb-1 font-semibold text-white">Delivery timeline</h5>
          <ol className="space-y-0.5">{timeline.map((m) => <li key={m.key} className="flex gap-2"><span className={m.at ? 'text-[#4edea3]' : 'text-[#475569]'}>{m.at ? '●' : '○'}</span><span className={m.at ? 'text-white' : ''}>{m.label}</span><span className="text-[#86948a]">{when(m.at) ?? '—'}{m.key === 'client_emailed' && m.detail && typeof m.detail.state === 'string' ? ` (${m.detail.state === 'waiting' ? 'waiting: email not set up or retrying' : String(m.detail.state).replace('_', ' ')})` : ''}</span></li>)}</ol>
          {timelineNote && <p className="mt-1 text-[10px] text-[#86948a]">{timelineNote}</p>}
        </section>

        {(canRunReview || review) && <section>
          <h5 className="mb-1 font-semibold text-white">Review checklist {review && <span className="font-normal text-[#86948a]">(version {review.version}{review.templateName ? ` · ${review.templateName}` : ''} · {review.status.replace('_', ' ')})</span>}</h5>
          {!review && canRunReview && <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <select aria-label="Review standard" className={field} value={templateId} onChange={(e) => setTemplateId(e.target.value)}><option value="">Quick checklist (type items below)</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.items.length} items)</option>)}</select>
              <button type="button" disabled={busy || (!templateId && !quickList.trim())} onClick={() => void startReview()} className="rounded bg-[#4edea3] px-3 py-1 font-bold text-[#07101f] disabled:opacity-40">Start checklist</button>
            </div>
            {!templateId && <textarea aria-label="Quick checklist items" placeholder="One check per line" className={`${field} h-16 w-full`} value={quickList} onChange={(e) => setQuickList(e.target.value)} />}
          </div>}
          {review && <ul className="space-y-1">{review.items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#0d1728] px-2 py-1.5">
            <span><span className={item.result === 'pass' ? 'text-[#4edea3]' : item.result === 'fail' ? 'text-red-300' : item.result === 'na' ? 'text-[#86948a]' : 'text-white'}>{item.text}</span>{!item.required && <span className="ml-1 text-[#667085]">(optional)</span>}{item.note ? <span className="block text-[#86948a]">{item.note}</span> : null}</span>
            {canRunReview && review.status === 'in_progress' ? <span className="flex gap-1">{(['pass', 'fail', 'na'] as const).map((r) => <button key={r} type="button" disabled={busy || (r === 'na' && item.required)} onClick={() => setResult(item, r)} className={`rounded border px-2 py-0.5 ${item.result === r ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#2b3851] text-white'} disabled:opacity-30`}>{r === 'na' ? 'N/A' : r}</button>)}</span> : <span className="text-[#86948a]">{item.result ?? 'pending'}</span>}
          </li>)}</ul>}
          {review?.status === 'in_progress' && canRunReview && <button type="button" disabled={busy} onClick={() => void complete()} className="mt-2 rounded bg-[#f0b44d] px-3 py-1 font-bold text-[#07101f]">Complete checklist</button>}
        </section>}

        <section>
          <h5 className="mb-1 font-semibold text-white">Defects ({defects.length})</h5>
          {defects.length === 0 ? <p className="text-[#86948a]">No defects recorded.</p> : <ul className="space-y-1">{defects.map((d) => <li key={d.id} className="rounded bg-[#0d1728] px-2 py-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span><span className={`mr-2 rounded px-1.5 py-0.5 ${DEFECT_TONE[d.status]}`}>{d.status}</span><span className="text-white">{d.description}</span> <span className="text-[#667085]">· {d.severity} · found in v{d.foundInVersion}{d.fixedInVersion ? ` · fixed in v${d.fixedInVersion}` : ''}</span></span>
              <span className="flex gap-1">
                {d.status === 'open' && (responsibleMe || canManage) && deliverable.status === 'draft' && <button type="button" disabled={busy} onClick={() => { const note = window.prompt('What did you change? (optional)') ?? ''; void run(async () => { await post(`/defects/${d.id}/fix`, { note }); return 'Marked fixed. The reviewer will check it.' }) }} className="rounded border border-[#2b3851] px-2 py-0.5 text-white">Mark fixed</button>}
                {d.status === 'fixed' && canRunReview && <><button type="button" disabled={busy} onClick={() => void run(async () => { await post(`/defects/${d.id}/verify`, {}); return 'Fix verified.' })} className="rounded bg-[#4edea3] px-2 py-0.5 font-bold text-[#07101f]">Verify</button><button type="button" disabled={busy} onClick={() => { const note = window.prompt('What is still wrong?')?.trim(); if (note) void run(async () => { await post(`/defects/${d.id}/reopen`, { note }); return 'Sent back.' }) }} className="rounded border border-red-400/40 px-2 py-0.5 text-red-200">Not fixed</button></>}
                {(d.status === 'open' || d.status === 'fixed') && canManage && <button type="button" disabled={busy} onClick={() => { const reason = window.prompt('Why is this defect being accepted as it is? (recorded)')?.trim(); if (reason) void run(async () => { await post(`/defects/${d.id}/waive`, { reason }); return 'Defect waived.' }) }} className="rounded border border-[#2b3851] px-2 py-0.5 text-[#bbcabf]">Waive</button>}
              </span>
            </div>
            {d.resolutionNote && <p className="mt-0.5 text-[#86948a]">{d.resolutionNote}</p>}
          </li>)}</ul>}
          {canLog && <form onSubmit={addDefect} className="mt-2 flex flex-wrap gap-2">
            <input aria-label="Defect description" required maxLength={1000} placeholder="Log a defect" className={`${field} min-w-56 flex-1`} value={newDefect.description} onChange={(e) => setNewDefect({ ...newDefect, description: e.target.value })} />
            <select aria-label="Severity" className={field} value={newDefect.severity} onChange={(e) => setNewDefect({ ...newDefect, severity: e.target.value })}><option value="minor">minor</option><option value="major">major</option><option value="critical">critical</option></select>
            <button disabled={busy} className="rounded border border-[#2b3851] px-3 py-1 text-white">Add defect</button>
          </form>}
          <p className="mt-1 text-[10px] text-[#86948a]">Approval needs every defect verified by the reviewer or waived by a manager with a reason.</p>
        </section>
      </div>}
    </div>
  )
}
