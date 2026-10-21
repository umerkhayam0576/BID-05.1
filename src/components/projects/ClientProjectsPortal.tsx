import { FormEvent, useState } from 'react'
import { RfisPanel } from './RfisPanel'
import { ClientFiles, ClientMoney } from './ClientFilesAndMoney'
import { LiveNotifications } from '../employee/live/LiveNotifications'
import { NotificationBell } from '../notifications/NotificationBell'
import { ArrowLeft, CheckCircle2, Download, FileText, LogOut, Send, ShieldCheck } from 'lucide-react'
import { useLive } from '../employee/live/liveApi'
import { projectFileUrl, projectsApi, statusLabel, statusTone, when } from './projectsApi'

interface ProjectRow { id: string; name: string; projectNumber: string; status: string; dueDate: string | null; deliverables: { total: number; accepted: number; awaitingYou: number } }
interface Deliverable { id: string; title: string; description: string | null; status: string; dueDate: string | null; currentVersion: number; submittedAt: string | null; acceptedAt: string | null; versions: Array<{ version: number; fileName: string; note: string | null; uploadedAt: string; fileSizeBytes: number | null; hasFile: boolean }> }
interface Message { id: string; mine: boolean; kind: string; body: string; deliverableId: string | null; at: string; from: string }
interface ClientDetail { project: { id: string; name: string; projectNumber: string; status: string; dueDate: string | null }; deliverables: Deliverable[]; messages: Message[] }
interface ClientQuote { id: string; quoteNumber: string; title: string; currency: string; status: string; validUntil: string | null; subtotal: string; notes: string | null; sentAt: string | null; acceptedAt: string | null; clientResponseNote: string | null; items: Array<{ description: string; quantity: string; unitPrice: string; amount: string }> }

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const chip = (status: string) => <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${statusTone[status] ?? 'bg-[#334155] text-[#cbd5e1]'}`}>{statusLabel(status)}</span>

async function clientQuotesApi<T>(workspaceId: string, quoteId?: string, decision?: 'accepted' | 'declined', note?: string): Promise<T> {
  const response = await fetch(quoteId
    ? `/api/sales/client/quotes/${encodeURIComponent(quoteId)}/decision`
    : `/api/sales/client/quotes?workspaceId=${encodeURIComponent(workspaceId)}`, {
    method: quoteId ? 'POST' : 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json', ...(quoteId ? { 'Content-Type': 'application/json' } : {}) },
    body: quoteId ? JSON.stringify({ workspaceId, decision, note }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `Request failed (${response.status})`
    throw new Error(message)
  }
  return payload as T
}

/** What a client company's user sees: their own projects, what has been handed over, and a conversation with the team. */
export function ClientProjectsPortal({ workspaceId, onLogout }: { workspaceId: string; onLogout?: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  return (
    <div className="min-h-screen bg-[#080d18] text-[#dae2fd]">
      <header className="flex items-center justify-between border-b border-[#222a3d] bg-[#0b1326] px-5 py-3">
        <div className="flex items-center gap-3"><div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#4edea3]/10 text-[#4edea3]"><ShieldCheck className="h-5 w-5" /></div><div><p className="text-sm font-bold text-white">Client portal</p><p className="text-[10px] uppercase tracking-widest text-[#4edea3]">Your projects and deliverables</p></div></div>
        <div className="flex items-center gap-2"><NotificationBell workspaceId={workspaceId} onOpen={(n) => { if (n.entityType === 'project' && n.entityId) setOpenId(n.entityId) }} />{onLogout && <button type="button" onClick={onLogout} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-2 text-xs font-semibold text-[#bbcabf] hover:text-white"><LogOut className="h-4 w-4" />Log out</button>}</div>
      </header>
      <main className="mx-auto max-w-5xl space-y-8 p-4 md:p-8"><LiveNotifications workspaceId={workspaceId} onOpen={(n) => { if (n.entityType === 'project' && n.entityId) setOpenId(n.entityId) }} /><ClientQuotes workspaceId={workspaceId} /><ClientFiles workspaceId={workspaceId} /><ClientMoney workspaceId={workspaceId} />{openId ? <ClientProject workspaceId={workspaceId} projectId={openId} onBack={() => setOpenId(null)} /> : <><ClientProjectList workspaceId={workspaceId} onOpen={setOpenId} /><RfisPanel workspaceId={workspaceId} isClient /></>}</main>
    </div>
  )
}

function ClientQuotes({ workspaceId }: { workspaceId: string }) {
  const list = useLive(() => clientQuotesApi<{ quotes: ClientQuote[] }>(workspaceId), [workspaceId], 30_000)
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState('')
  const decide = async (quote: ClientQuote, decision: 'accepted' | 'declined') => {
    let note: string | undefined
    if (decision === 'accepted') {
      if (!window.confirm(`Accept quotation ${quote.quoteNumber}?`)) return
    } else {
      const response = window.prompt('Why are you declining this quotation?')
      if (!response?.trim()) return
      note = response.trim()
    }
    setSavingId(quote.id)
    setError('')
    try {
      await clientQuotesApi(workspaceId, quote.id, decision, note)
      await list.reload()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Could not record your decision')
    } finally {
      setSavingId('')
    }
  }
  const quotes = list.data?.quotes ?? []
  if (!list.loading && quotes.length === 0 && !list.error) return null
  return (
    <section className="space-y-3">
      <div><h1 className="text-xl font-semibold text-white">Quotations</h1><p className="mt-1 text-xs text-[#86948a]">Review quotations sent to your account.</p></div>
      {(error || list.error) && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">{error || list.error}</p>}
      {list.loading && !list.data && <p className="rounded-xl bg-[#0d1728] p-4 text-sm text-[#86948a]">Loading quotations…</p>}
      <ul className="space-y-3">{quotes.map((quote) => (
        <li key={quote.id} className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-mono text-[10px] text-[#86948a]">{quote.quoteNumber} · {chip(quote.status)}</p><h2 className="mt-2 text-base font-semibold text-white">{quote.title}</h2><p className="mt-1 text-xs text-[#86948a]">{quote.validUntil ? `Valid until ${quote.validUntil}` : 'No expiry date set'}</p></div><p className="font-mono text-sm font-semibold text-[#6ee7b7]">{quote.currency} {Number(quote.subtotal).toFixed(2)}</p></div>
          <ul className="mt-4 divide-y divide-[#222a3d] rounded-lg bg-[#080d18] px-3">{quote.items.map((item, index) => <li key={`${quote.id}-${index}`} className="flex flex-wrap justify-between gap-2 py-2 text-xs"><span className="text-[#dae2fd]">{item.description} · {item.quantity} × {quote.currency} {Number(item.unitPrice).toFixed(2)}</span><span className="text-[#bbcabf]">{quote.currency} {Number(item.amount).toFixed(2)}</span></li>)}</ul>
          {quote.notes && <p className="mt-3 whitespace-pre-wrap text-xs text-[#bbcabf]">{quote.notes}</p>}
          {quote.clientResponseNote && <p className="mt-3 text-xs text-[#86948a]">Your response: {quote.clientResponseNote}</p>}
          {quote.status === 'sent' && <div className="mt-4 flex gap-2"><button type="button" disabled={savingId === quote.id} onClick={() => void decide(quote, 'accepted')} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />Accept quotation</button><button type="button" disabled={savingId === quote.id} onClick={() => void decide(quote, 'declined')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white disabled:opacity-50">Decline quotation</button></div>}
        </li>
      ))}</ul>
    </section>
  )
}

function ClientProjectList({ workspaceId, onOpen }: { workspaceId: string; onOpen: (id: string) => void }) {
  const list = useLive(() => projectsApi<{ projects: ProjectRow[] }>(workspaceId, ''), [workspaceId], 30_000)
  const projects = list.data?.projects ?? []
  return (
    <section>
      <h1 className="text-2xl font-semibold text-white">Your projects</h1>
      {list.error && <p role="alert" className="mt-3 text-sm text-red-300">{list.error}</p>}
      <ul className="mt-5 grid gap-3 md:grid-cols-2">
        {list.loading && !list.data && <li className="rounded-xl bg-[#0d1728] p-5 text-sm text-[#86948a]">Loading…</li>}
        {!list.loading && projects.length === 0 && <li className="rounded-xl bg-[#0d1728] p-5 text-sm text-[#86948a]">No projects have been shared with you yet.</li>}
        {projects.map((p) => (
          <li key={p.id}><button type="button" onClick={() => onOpen(p.id)} className="w-full rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5 text-left hover:border-[#4edea3]/40">
            <div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-white">{p.name}</p><p className="mt-0.5 text-[11px] font-mono text-[#667085]">{p.projectNumber}{p.dueDate ? ` · due ${p.dueDate}` : ''}</p></div>{chip(p.status)}</div>
            <p className="mt-3 text-xs text-[#86948a]">{p.deliverables.accepted} of {p.deliverables.total} deliverables accepted</p>
            {p.deliverables.awaitingYou > 0 && <p className="mt-1 text-xs font-semibold text-[#c084fc]">{p.deliverables.awaitingYou} waiting for your review</p>}
          </button></li>))}
      </ul>
    </section>
  )
}

/** What the client can see about one delivery: when it reached them and what they did with it. Nothing internal. */
function ClientDeliveryHistory({ workspaceId, deliverableId }: { workspaceId: string; deliverableId: string }) {
  const history = useLive(() => projectsApi<{ milestones: Array<{ key: string; label: string; at: string | null }> }>(workspaceId, `/deliverables/${deliverableId}/timeline`), [workspaceId, deliverableId], 60_000)
  const items = history.data?.milestones ?? []
  if (items.length === 0) return null
  return <ol className="mt-3 space-y-0.5 text-[11px]" aria-label="Delivery history">{items.map((m) => <li key={m.key} className="flex gap-2"><span className={m.at ? 'text-[#4edea3]' : 'text-[#475569]'}>{m.at ? '●' : '○'}</span><span className={m.at ? 'text-white' : 'text-[#667085]'}>{m.label}</span><span className="text-[#86948a]">{m.at ? when(m.at) : ''}</span></li>)}</ol>
}

function ClientProject({ workspaceId, projectId, onBack }: { workspaceId: string; projectId: string; onBack: () => void }) {
  const detail = useLive(() => projectsApi<ClientDetail>(workspaceId, `/${projectId}`), [workspaceId, projectId], 15_000)
  const [error, setError] = useState('')
  const [body, setBody] = useState('')
  const [kind, setKind] = useState<'message' | 'change_request' | 'addendum'>('message')
  const d = detail.data

  const run = async (action: () => Promise<unknown>) => { try { await action(); setError(''); await detail.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Action failed') } }
  const decide = (x: Deliverable, action: 'accept' | 'request_revision') => {
    if (action === 'accept') { if (!window.confirm(`Accept version ${x.currentVersion} of "${x.title}"?`)) return; void run(() => projectsApi(workspaceId, `/deliverables/${x.id}/transition`, { method: 'POST', body: { action } })); return }
    const note = window.prompt('What would you like changed?')
    if (!note?.trim()) return
    void run(() => projectsApi(workspaceId, `/deliverables/${x.id}/transition`, { method: 'POST', body: { action, note } }))
  }
  const send = (event: FormEvent) => { event.preventDefault(); void run(() => projectsApi(workspaceId, `/${projectId}/messages`, { method: 'POST', body: { body, kind } }).then(() => setBody(''))) }

  if (!d) return <p className="text-sm text-[#86948a]">{detail.error ? <span className="text-red-300">{detail.error}</span> : 'Loading…'} <button type="button" onClick={onBack} className="ml-3 text-[#7db2ff]">Back</button></p>
  return (
    <section className="space-y-6">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs text-[#7db2ff]"><ArrowLeft className="h-3.5 w-3.5" />All projects</button>
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold text-white">{d.project.name}</h1><p className="mt-0.5 text-xs font-mono text-[#667085]">{d.project.projectNumber}{d.project.dueDate ? ` · due ${d.project.dueDate}` : ''}</p></div>{chip(d.project.status)}</div>
      {(error || detail.error) && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">{error || detail.error}</p>}

      <div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5">
        <h2 className="font-semibold text-white">Deliverables</h2>
        {d.deliverables.length === 0 && <p className="mt-3 text-sm text-[#86948a]">Nothing has been handed over yet. You will be notified when something is ready for your review.</p>}
        <ul className="mt-3 space-y-3">{d.deliverables.map((x) => (
          <li key={x.id} className="rounded-xl bg-[#0a1220] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="flex items-center gap-2 text-sm font-medium text-white"><FileText className="h-4 w-4 text-[#667085]" />{x.title} <span className="text-[11px] text-[#667085]">version {x.currentVersion}</span></p>{chip(x.status)}</div>
            {x.description && <p className="mt-1 text-xs text-[#aeb8c8]">{x.description}</p>}
            <ul className="mt-2 space-y-1 text-[11px] text-[#aeb8c8]">{x.versions.map((v) => <li key={v.version} className="flex flex-wrap items-center gap-2">Version {v.version} · {v.fileName}{v.note ? ` — ${v.note}` : ''} <span className="text-[#667085]">({when(v.uploadedAt)})</span>{v.hasFile && <a href={projectFileUrl(workspaceId, x.id, v.version)} download className="inline-flex items-center gap-1 rounded border border-[#2b3851] px-2 py-1 text-[#7db2ff]"><Download className="h-3 w-3" />Download</a>}</li>)}</ul>
            {x.status === 'submitted' && <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => decide(x, 'accept')} className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f]">Accept delivery</button><button type="button" onClick={() => decide(x, 'request_revision')} className="rounded-lg border border-[#f0b44d]/50 px-4 py-2 text-xs font-semibold text-[#f0b44d]">Request a revision</button></div>}
            {['submitted', 'accepted', 'revision_requested'].includes(x.status) && <ClientDeliveryHistory workspaceId={workspaceId} deliverableId={x.id} />}
            {x.status === 'revision_requested' && <p className="mt-3 text-xs text-[#f0b44d]">Revision requested. The team is working on a new version.</p>}
            {x.status === 'accepted' && <p className="mt-3 inline-flex items-center gap-1 text-xs text-[#4edea3]"><CheckCircle2 className="h-3.5 w-3.5" />Accepted {when(x.acceptedAt)}</p>}
          </li>))}</ul>
      </div>

      <div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5">
        <h2 className="font-semibold text-white">Conversation with the project team</h2>
        <ul className="mt-3 max-h-80 space-y-2 overflow-y-auto">{d.messages.length === 0 && <li className="text-sm text-[#86948a]">No messages yet.</li>}
          {d.messages.map((m) => <li key={m.id} className={`rounded-xl px-3 py-2 text-sm ${m.mine ? 'ml-8 bg-[#4edea3]/10 text-white' : 'mr-8 bg-[#131b2e] text-[#dae2fd]'}`}><p className="text-[10px] opacity-60">{m.from}{m.kind !== 'message' && m.kind !== 'system' ? ` · ${m.kind.replace('_', ' ')}` : ''} · {when(m.at)}</p><p className="whitespace-pre-wrap break-words">{m.body}</p></li>)}</ul>
        <form onSubmit={send} className="mt-3 flex flex-wrap gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Type of message" className={field}><option value="message">Message</option><option value="change_request">Change request</option><option value="addendum">Addendum</option></select>
          <input value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} placeholder="Write to the team…" aria-label="Message" className={`min-w-56 flex-1 ${field}`} />
          <button type="submit" disabled={!body.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Send className="h-3.5 w-3.5" />Send</button>
        </form>
      </div>
    </section>
  )
}
