import { openDialLink } from '../../../utils/safeLink'
import { useCallback, useEffect, useState } from 'react'
import { BellRing, Phone, RefreshCw } from 'lucide-react'

interface FollowUpLead { id: string; companyName: string; clientName: string; phone: string | null; email: string | null; stage: string; temperature: string; ownerUserId: string; nextFollowUpAt: string }
interface AwaitingQuote { id: string; quoteNumber: string; title: string; sentAt: string; leadId: string; companyName: string; ownerUserId: string; phone: string | null }
interface Assignee { userId: string; name: string }

async function api<T>(workspaceId: string, base: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/${base}${path}${query}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const startOfTomorrow = () => { const d = new Date(); d.setHours(24, 0, 0, 0); return d.getTime() }
const relative = (iso: string) => {
  const diff = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(diff)
  const text = abs < 3_600_000 ? `${Math.max(1, Math.round(abs / 60_000))} min` : abs < 86_400_000 ? `${Math.round(abs / 3_600_000)} h` : `${Math.round(abs / 86_400_000)} d`
  return diff < 0 ? `overdue by ${text}` : `in ${text}`
}

/** Follow-ups that need a call or message: the viewer's own, or the whole team (managers). Server decides who may ask for the team. */
export function LiveFollowUps({ workspaceId, scope }: { workspaceId: string; scope: 'mine' | 'all' }) {
  const [leads, setLeads] = useState<FollowUpLead[]>([])
  const [quotes, setQuotes] = useState<AwaitingQuote[]>([])
  const [quoteDays, setQuoteDays] = useState(3)
  const [assignees, setAssignees] = useState<Assignee[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try {
      const feed = await api<{ leads: FollowUpLead[]; quotes: AwaitingQuote[]; quoteFollowUpDays: number }>(workspaceId, 'sales', `/follow-ups?scope=${scope}`)
      setLeads(feed.leads)
      setQuotes(feed.quotes)
      setQuoteDays(feed.quoteFollowUpDays)
      if (scope === 'all') api<{ assignees: Assignee[] }>(workspaceId, 'sales', '/assignees').then((r) => setAssignees(r.assignees)).catch(() => setAssignees([]))
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load follow-ups')
    } finally {
      setLoading(false)
    }
  }, [workspaceId, scope])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 60_000)
    return () => window.clearInterval(timer)
  }, [load])

  const run = async (action: () => Promise<string>) => {
    setError('')
    setNotice('')
    try { setNotice(await action()); await load() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') }
  }

  const dial = (leadId: string) => run(async () => {
    const result = await api<{ dialLink: string | null; notice: string }>(workspaceId, 'telephony', '/calls/dial', 'POST', { leadId })
    openDialLink(result.dialLink)
    return result.notice
  })
  const snooze = (lead: FollowUpLead, days: number) => run(async () => {
    const when = new Date(); when.setDate(when.getDate() + days); when.setHours(9, 0, 0, 0)
    await api(workspaceId, 'sales', `/leads/${lead.id}`, 'PATCH', { nextFollowUpAt: when.toISOString() })
    return `Follow-up with ${lead.companyName} moved to ${when.toLocaleDateString()}.`
  })
  const clear = (lead: FollowUpLead) => run(async () => {
    await api(workspaceId, 'sales', `/leads/${lead.id}`, 'PATCH', { nextFollowUpAt: null })
    return `Follow-up with ${lead.companyName} cleared.`
  })

  const nameOf = (userId: string) => assignees.find((a) => a.userId === userId)?.name ?? `User ${userId.slice(0, 8)}`
  const tomorrow = startOfTomorrow()
  const overdue = leads.filter((l) => new Date(l.nextFollowUpAt).getTime() < Date.now())
  const today = leads.filter((l) => { const t = new Date(l.nextFollowUpAt).getTime(); return t >= Date.now() && t < tomorrow })
  const upcoming = leads.filter((l) => new Date(l.nextFollowUpAt).getTime() >= tomorrow)

  const group = (title: string, tone: string, items: FollowUpLead[]) => items.length === 0 ? null : (
    <div key={title}>
      <h3 className={`mb-2 text-xs font-semibold ${tone}`}>{title} ({items.length})</h3>
      <ul className="space-y-1.5">{items.map((lead) => (
        <li key={lead.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
          <div className="min-w-48">
            <span className="font-semibold text-white">{lead.companyName}</span> · {lead.clientName}
            <span className="ml-2 text-[#86948a]">{relative(lead.nextFollowUpAt)} · {new Date(lead.nextFollowUpAt).toLocaleString()}</span>
            {scope === 'all' && <span className="ml-2 rounded bg-[#2b3851] px-1.5 py-0.5">{nameOf(lead.ownerUserId)}</span>}
            <span className="ml-2 text-[#86948a]">{lead.stage}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={!lead.phone} title={lead.phone ?? 'No phone number saved for this lead'} onClick={() => void dial(lead.id)} className="inline-flex items-center gap-1 rounded bg-[#4edea3] px-2 py-1 font-bold text-[#07101f] disabled:opacity-40"><Phone className="h-3 w-3" /> Call</button>
            <button type="button" onClick={() => void snooze(lead, 1)} className="rounded border border-[#2b3851] px-2 py-1 text-white">Tomorrow</button>
            <button type="button" onClick={() => void snooze(lead, 3)} className="rounded border border-[#2b3851] px-2 py-1 text-white">+3 days</button>
            <button type="button" onClick={() => void clear(lead)} className="rounded border border-[#2b3851] px-2 py-1 text-white">Clear</button>
          </div>
        </li>
      ))}</ul>
    </div>
  )

  return (
    <section className="bg-[#080d18] px-4 pb-6 pt-4 text-[#dae2fd] md:px-8">
      <div className="mx-auto max-w-6xl space-y-4 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><BellRing className="h-4 w-4 text-[#f0b44d]" /> {scope === 'all' ? 'Team follow-ups' : 'My follow-ups'}
            {overdue.length > 0 && <span className="rounded bg-red-900/50 px-1.5 py-0.5 text-[11px] text-red-200">{overdue.length} overdue</span>}</h2>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
        </header>
        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
        {loading ? <p className="text-sm text-[#86948a]">Loading follow-ups…</p> : leads.length === 0 && quotes.length === 0
          ? <p className="text-sm text-[#86948a]">Nothing is due. Set a follow-up date on a lead (or when logging a call) and it will appear here.</p>
          : <div className="space-y-4">
            {group('Overdue', 'text-red-300', overdue)}
            {group('Today', 'text-[#f0b44d]', today)}
            {group('Next 7 days', 'text-[#bbcabf]', upcoming)}
            {quotes.length > 0 && <div>
              <h3 className="mb-2 text-xs font-semibold text-[#f0b44d]">Quotes with no answer after {quoteDays} days ({quotes.length})</h3>
              <ul className="space-y-1.5">{quotes.map((quote) => <li key={quote.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
                <span><span className="font-semibold text-white">{quote.companyName}</span> · {quote.quoteNumber} {quote.title} <span className="text-[#86948a]">sent {new Date(quote.sentAt).toLocaleDateString()}</span>{scope === 'all' && <span className="ml-2 rounded bg-[#2b3851] px-1.5 py-0.5">{nameOf(quote.ownerUserId)}</span>}</span>
                <button type="button" disabled={!quote.phone} title={quote.phone ?? 'No phone number saved for this lead'} onClick={() => void dial(quote.leadId)} className="inline-flex items-center gap-1 rounded bg-[#4edea3] px-2 py-1 font-bold text-[#07101f] disabled:opacity-40"><Phone className="h-3 w-3" /> Call</button>
              </li>)}</ul>
            </div>}
          </div>}
        <p className="text-[10px] text-[#86948a]">The list refreshes every minute while this page is open. Browser or email alerts need the background scheduler, which is not built yet.</p>
      </div>
    </section>
  )
}
