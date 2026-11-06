import { openDialLink } from '../../../utils/safeLink'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronUp, Phone, PhoneCall, UserCog } from 'lucide-react'

export interface PanelLead {
  id: string
  companyName: string
  clientName: string
  email: string | null
  phone: string | null
  website: string | null
  ownerUserId: string
}

interface Call {
  id: string
  direction: 'inbound' | 'outbound'
  status: string
  source: string
  provider: string
  externalNumber: string | null
  startedAt: string | null
  durationSeconds: number | null
  disposition: string | null
  notes: string | null
  recordingUrl: string | null
}

interface OwnershipEvent {
  id: string
  eventType: 'created' | 'reassigned' | 'merged'
  fromOwnerUserId: string | null
  toOwnerUserId: string | null
  changedByUserId: string
  reason: string | null
  commissionAttribution: 'unchanged' | 'review_required'
  createdAt: string
}

interface Assignee { userId: string; name: string; email: string }

const DISPOSITIONS = ['connected', 'interested', 'callback_requested', 'not_interested', 'no_answer', 'voicemail', 'wrong_number', 'do_not_call', 'other']
const FINAL_STATUSES = ['completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled']

async function request<T>(workspaceId: string, base: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/${base}${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  }
  return payload as T
}

const label = (value: string) => value.replaceAll('_', ' ')
const when = (value: string | null) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Unknown time'
const duration = (seconds: number | null) => seconds == null ? '' : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`
const field = 'rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white'

/** Calls, ownership history, reassignment and duplicate merge for one lead. Loads only when opened. */
export function LeadWorkPanel({ workspaceId, lead, leads, canManage, canAssign, onChanged }: {
  workspaceId: string
  lead: PanelLead
  leads: PanelLead[]
  canManage: boolean
  canAssign: boolean
  onChanged: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [calls, setCalls] = useState<Call[]>([])
  const [history, setHistory] = useState<OwnershipEvent[]>([])
  const [assignees, setAssignees] = useState<Assignee[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showLog, setShowLog] = useState(false)
  const [log, setLog] = useState({ direction: 'outbound', externalNumber: '', status: 'completed', disposition: '', durationMinutes: '', notes: '', followUpAt: '' })
  const [reassign, setReassign] = useState({ toUserId: '', reason: '', review: false })
  const [merge, setMerge] = useState({ intoLeadId: '', reason: '' })

  const nameOf = useCallback((userId: string | null) => {
    if (!userId) return '—'
    return assignees.find((a) => a.userId === userId)?.name ?? `User ${userId.slice(0, 8)}`
  }, [assignees])

  const load = useCallback(async () => {
    try {
      const [callResult, historyResult] = await Promise.all([
        request<{ calls: Call[] }>(workspaceId, 'telephony', `/calls?leadId=${lead.id}&limit=20`),
        request<{ events: OwnershipEvent[] }>(workspaceId, 'sales', `/leads/${lead.id}/ownership-history`),
      ])
      setCalls(callResult.calls)
      setHistory(historyResult.events)
      if (canAssign) setAssignees((await request<{ assignees: Assignee[] }>(workspaceId, 'sales', '/assignees')).assignees)
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load this lead')
    }
  }, [workspaceId, lead.id, canAssign])

  useEffect(() => { if (open) void load() }, [open, load])

  const run = async (action: () => Promise<string>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setNotice(await action())
      await load()
      await onChanged()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'The action failed')
    } finally {
      setBusy(false)
    }
  }

  const dial = () => run(async () => {
    const result = await request<{ dialLink: string | null; notice: string }>(workspaceId, 'telephony', '/calls/dial', 'POST', { leadId: lead.id })
    openDialLink(result.dialLink)
    return result.notice
  })

  const submitLog = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      const minutes = log.durationMinutes.trim()
      await request(workspaceId, 'telephony', '/calls', 'POST', {
        leadId: lead.id,
        direction: log.direction,
        externalNumber: log.externalNumber || lead.phone,
        status: log.status,
        disposition: log.disposition || null,
        durationSeconds: log.status === 'completed' && minutes ? Math.round(Number(minutes) * 60) : null,
        notes: log.notes || null,
        followUpAt: log.followUpAt ? new Date(log.followUpAt).toISOString() : null,
      })
      setShowLog(false)
      setLog({ direction: 'outbound', externalNumber: '', status: 'completed', disposition: '', durationMinutes: '', notes: '', followUpAt: '' })
      return 'Call logged.'
    })
  }

  const submitReassign = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      await request(workspaceId, 'sales', `/leads/${lead.id}/reassign`, 'POST', {
        toUserId: reassign.toUserId, reason: reassign.reason, commissionAttribution: reassign.review ? 'review_required' : 'unchanged',
      })
      setReassign({ toUserId: '', reason: '', review: false })
      return 'Lead reassigned. Commission attribution was not changed.'
    })
  }

  const submitMerge = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = leads.find((l) => l.id === merge.intoLeadId)
    if (!target || !window.confirm(`Merge "${lead.companyName}" into "${target.companyName}"? The merged record is hidden, not deleted, and this cannot be undone from the screen.`)) return
    void run(async () => {
      await request(workspaceId, 'sales', `/leads/${lead.id}/merge`, 'POST', { intoLeadId: merge.intoLeadId, reason: merge.reason })
      return `Merged into ${target.companyName}.`
    })
  }

  return (
    <div className="mt-3 border-t border-[#222a3d] pt-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-[#bbcabf]">
        {lead.phone && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" />{lead.phone}</span>}
        {lead.email && <span>{lead.email}</span>}
        {lead.website && <a href={lead.website} target="_blank" rel="noreferrer noopener" className="text-[#6ee7b7] underline">{lead.website.replace(/^https?:\/\//, '')}</a>}
        <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[#2b3851] px-3 py-1.5 text-white">
          Calls &amp; ownership {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>

      {open && <div className="mt-3 space-y-4 rounded-xl bg-[#0d1728] p-3">
        {error && <div role="alert" className="rounded-lg border border-red-400/30 bg-red-950/30 px-3 py-2 text-xs text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-3 py-2 text-xs text-[#8ff0bf]">{notice}</div>}

        {canManage && <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !lead.phone} onClick={() => void dial()} title={lead.phone ? undefined : 'Add a phone number to this lead to dial it'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><PhoneCall className="h-3.5 w-3.5" /> Dial {lead.phone ?? ''}</button>
          <button type="button" onClick={() => setShowLog((value) => !value)} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">{showLog ? 'Close call log' : 'Log a call'}</button>
        </div>}

        {showLog && <form onSubmit={submitLog} className="grid gap-2 sm:grid-cols-3">
          <select aria-label="Direction" value={log.direction} onChange={(e) => setLog({ ...log, direction: e.target.value })} className={field}><option value="outbound">Outbound</option><option value="inbound">Inbound</option></select>
          <select aria-label="Outcome" value={log.status} onChange={(e) => setLog({ ...log, status: e.target.value })} className={field}>{FINAL_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
          <select aria-label="Disposition" value={log.disposition} onChange={(e) => setLog({ ...log, disposition: e.target.value })} className={field}><option value="">No disposition</option>{DISPOSITIONS.map((d) => <option key={d} value={d}>{label(d)}</option>)}</select>
          <input aria-label="Phone number" placeholder={lead.phone ?? '+15551234567 (required)'} value={log.externalNumber} onChange={(e) => setLog({ ...log, externalNumber: e.target.value })} className={field} required={!lead.phone} />
          <input aria-label="Duration in minutes" type="number" min="0" max="1440" step="0.5" placeholder="Minutes" disabled={log.status !== 'completed'} value={log.durationMinutes} onChange={(e) => setLog({ ...log, durationMinutes: e.target.value })} className={`${field} disabled:opacity-40`} />
          <input aria-label="Follow-up" type="datetime-local" value={log.followUpAt} onChange={(e) => setLog({ ...log, followUpAt: e.target.value })} className={field} />
          <textarea aria-label="Call notes" maxLength={4000} placeholder="Notes" value={log.notes} onChange={(e) => setLog({ ...log, notes: e.target.value })} className={`${field} sm:col-span-3`} />
          <div className="sm:col-span-3"><button disabled={busy} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">{busy ? 'Saving…' : 'Save call'}</button></div>
        </form>}

        <section>
          <h4 className="mb-2 text-xs font-semibold text-white">Call history</h4>
          {calls.length === 0 ? <p className="text-xs text-[#86948a]">No calls recorded for this lead.</p> : <ul className="space-y-1.5">
            {calls.map((call) => <li key={call.id} className="rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
              <span className="font-semibold text-white">{call.direction === 'inbound' ? 'Inbound' : 'Outbound'}</span> · {label(call.status)}{call.durationSeconds != null ? ` · ${duration(call.durationSeconds)}` : ''}{call.disposition ? ` · ${label(call.disposition)}` : ''}
              <span className="ml-2 text-[#86948a]">{when(call.startedAt)} · {call.source === 'webhook' ? `recorded by ${call.provider}` : call.source === 'dial_link' ? 'dial attempt (outcome not confirmed)' : 'logged manually'}</span>
              {call.notes && <p className="mt-1 text-[#86948a]">{call.notes}</p>}
              {call.recordingUrl && <a href={call.recordingUrl} target="_blank" rel="noreferrer noopener" className="mt-1 block text-[#6ee7b7] underline">Recording</a>}
            </li>)}
          </ul>}
        </section>

        <section>
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-white"><UserCog className="h-3.5 w-3.5" /> Ownership history</h4>
          <ul className="space-y-1.5">
            {history.map((event) => <li key={event.id} className="rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
              <span className="font-semibold text-white">{label(event.eventType)}</span>
              {event.eventType === 'created' ? ` · owner ${nameOf(event.toOwnerUserId)}` : ` · ${nameOf(event.fromOwnerUserId)} → ${nameOf(event.toOwnerUserId)}`}
              <span className="ml-2 text-[#86948a]">{when(event.createdAt)}</span>
              {event.commissionAttribution === 'review_required' && <span className="ml-2 rounded bg-[#f0b44d]/20 px-1.5 py-0.5 text-[10px] text-[#f0b44d]">commission review needed</span>}
              {event.reason && <p className="mt-1 text-[#86948a]">{event.reason}</p>}
            </li>)}
          </ul>
          <p className="mt-1 text-[10px] text-[#86948a]">Reassigning or merging never moves commission credit by itself.</p>
        </section>

        {canAssign && <div className="grid gap-4 md:grid-cols-2">
          <form onSubmit={submitReassign} className="space-y-2">
            <h4 className="text-xs font-semibold text-white">Reassign lead</h4>
            <select aria-label="New owner" required value={reassign.toUserId} onChange={(e) => setReassign({ ...reassign, toUserId: e.target.value })} className={`${field} w-full`}>
              <option value="">Choose a person</option>
              {assignees.filter((a) => a.userId !== lead.ownerUserId).map((a) => <option key={a.userId} value={a.userId}>{a.name} ({a.email})</option>)}
            </select>
            <input aria-label="Reason for reassignment" required maxLength={500} placeholder="Reason (required)" value={reassign.reason} onChange={(e) => setReassign({ ...reassign, reason: e.target.value })} className={`${field} w-full`} />
            <label className="flex items-center gap-2 text-xs text-[#bbcabf]"><input type="checkbox" checked={reassign.review} onChange={(e) => setReassign({ ...reassign, review: e.target.checked })} /> Flag commission attribution for review</label>
            <button disabled={busy} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white disabled:opacity-50">Reassign</button>
          </form>
          <form onSubmit={submitMerge} className="space-y-2">
            <h4 className="text-xs font-semibold text-white">Merge into another lead</h4>
            <select aria-label="Lead to keep" required value={merge.intoLeadId} onChange={(e) => setMerge({ ...merge, intoLeadId: e.target.value })} className={`${field} w-full`}>
              <option value="">Choose the lead to keep</option>
              {leads.filter((l) => l.id !== lead.id).map((l) => <option key={l.id} value={l.id}>{l.companyName} — {l.clientName}</option>)}
            </select>
            <input aria-label="Reason for merge" required maxLength={500} placeholder="Reason (required)" value={merge.reason} onChange={(e) => setMerge({ ...merge, reason: e.target.value })} className={`${field} w-full`} />
            <button disabled={busy} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white disabled:opacity-50">Merge</button>
          </form>
        </div>}
      </div>}
    </div>
  )
}
