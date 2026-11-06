import { openDialLink } from '../../../utils/safeLink'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Phone } from 'lucide-react'
import { LiveSales } from './LiveSales'
import { LiveFollowUps } from './LiveFollowUps'
import { LiveCommissions } from './LiveCommissions'
import { LiveTelephonySettings } from './LiveTelephonySettings'
import { ClientPortalPanel } from './ClientPortalPanel'

interface ClientRow { id: string; name: string; company: string | null; email: string | null; phone: string | null; status: string }
interface Acquisition { clientId: string; acquirerUserId: string; accountManagerUserId: string; attributionStatus: string }
interface Assignee { userId: string; name: string }
interface Call {
  id: string; ownerUserId: string | null; leadId: string | null; direction: string; status: string; source: string; provider: string
  externalNumber: string | null; startedAt: string | null; durationSeconds: number | null; disposition: string | null; notes: string | null; recordingUrl: string | null
}
interface LeadName { id: string; companyName: string; clientName: string }

async function get<T>(workspaceId: string, path: string): Promise<T> {
  const response = await fetch(`/api${path}${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'
const label = (value: string) => value.replaceAll('_', ' ')

function Clients({ workspaceId }: { workspaceId: string }) {
  const [clients, setClients] = useState<ClientRow[]>([])
  const [acquisitions, setAcquisitions] = useState<Acquisition[]>([])
  const [people, setPeople] = useState<Assignee[]>([])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [portalStatus, setPortalStatus] = useState<Record<string, { status: string; contacts: number; active: number }>>({})
  const [openPortal, setOpenPortal] = useState('')
  const loadPortalStatus = useCallback(() => { get<{ statuses: Record<string, { status: string; contacts: number; active: number }> }>(workspaceId, '/clients/portal-status').then((r) => setPortalStatus(r.statuses)).catch(() => undefined) }, [workspaceId])
  useEffect(() => { loadPortalStatus() }, [loadPortalStatus])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const list = await get<{ clients: ClientRow[] }>(workspaceId, '/projects/clients')
        if (cancelled) return
        setClients(list.clients)
        // Attribution and names are optional extras: a person without those permissions still gets the client list.
        get<{ acquisitions: Acquisition[] }>(workspaceId, '/commissions/acquisitions').then((r) => !cancelled && setAcquisitions(r.acquisitions)).catch(() => undefined)
        get<{ assignees: Assignee[] }>(workspaceId, '/sales/assignees').then((r) => !cancelled && setPeople(r.assignees)).catch(() => undefined)
        setError('')
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : 'Could not load clients')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [workspaceId])

  const nameOf = (id?: string) => (id ? people.find((p) => p.userId === id)?.name ?? `User ${id.slice(0, 8)}` : '—')
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? clients.filter((c) => [c.name, c.company, c.email, c.phone].some((v) => v?.toLowerCase().includes(q))) : clients
  }, [clients, query])

  const dial = async (client: ClientRow) => {
    setError('')
    try {
      const response = await fetch('/api/telephony/calls/dial', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ workspaceId, toNumber: client.phone }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status})`)
      openDialLink(payload.dialLink)
      setNotice(payload.notice)
    } catch (dialError) {
      setError(dialError instanceof Error ? dialError.message : 'Could not start the call')
    }
  }

  return (
    <section className="bg-[#080d18] px-4 pb-8 pt-4 text-[#dae2fd] md:px-8">
      <div className="mx-auto max-w-6xl space-y-4 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-white">Clients ({clients.length})</h2>
          <input aria-label="Search clients" placeholder="Search name, company, email or phone" className={`${field} w-72`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </header>
        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
        {loading ? <p className="text-sm text-[#86948a]">Loading clients…</p> : shown.length === 0 ? <p className="text-sm text-[#86948a]">{clients.length === 0 ? 'No clients yet. A client is created when an accepted quotation becomes a project.' : 'No clients match your search.'}</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-[#86948a]"><tr><th className="py-2 pr-3">Client</th><th className="pr-3">Contact</th><th className="pr-3">Won by</th><th className="pr-3">Account manager</th><th className="pr-3">Status</th><th className="pr-3">Portal access</th><th /></tr></thead>
            <tbody>{shown.map((client) => {
              const acq = acquisitions.find((a) => a.clientId === client.id)
              const portal = portalStatus[client.id]?.status ?? 'not_invited'
              const portalLabel: Record<string, string> = { not_invited: 'not invited', invited: 'invited', active: 'active', expired: 'invitation expired', revoked: 'invitation withdrawn' }
              return <Fragment key={client.id}><tr className="border-t border-[#222a3d] text-[#bbcabf]">
                <td className="py-2 pr-3"><span className="font-semibold text-white">{client.name}</span>{client.company && <span className="block text-[#86948a]">{client.company}</span>}</td>
                <td className="pr-3">{client.email ?? '—'}<span className="block text-[#86948a]">{client.phone ?? 'no phone'}</span></td>
                <td className="pr-3">{acq ? nameOf(acq.acquirerUserId) : <span className="text-[#86948a]">not recorded</span>}{acq?.attributionStatus === 'review_required' && <span className="ml-1 rounded bg-[#f0b44d]/20 px-1.5 py-0.5 text-[10px] text-[#f0b44d]">review</span>}</td>
                <td className="pr-3">{acq ? nameOf(acq.accountManagerUserId) : '—'}</td>
                <td className="pr-3">{client.status}</td>
                <td className="pr-3"><button type="button" aria-expanded={openPortal === client.id} onClick={() => setOpenPortal(openPortal === client.id ? '' : client.id)} className={`rounded border border-[#2b3851] px-2 py-1 ${portal === 'active' ? 'text-[#4edea3]' : portal === 'invited' ? 'text-[#f0b44d]' : 'text-white'}`}>{portalLabel[portal] ?? portal} · manage</button></td>
                <td><button type="button" disabled={!client.phone} onClick={() => void dial(client)} title={client.phone ?? 'No phone number saved'} className="inline-flex items-center gap-1 rounded bg-[#4edea3] px-2 py-1 font-bold text-[#07101f] disabled:opacity-40"><Phone className="h-3 w-3" /> Call</button></td>
              </tr>
              {openPortal === client.id && <tr><td colSpan={7} className="pb-3"><ClientPortalPanel workspaceId={workspaceId} clientId={client.id} onChanged={loadPortalStatus} /></td></tr>}</Fragment>
            })}</tbody>
          </table></div>
        )}
      </div>
    </section>
  )
}

function CallLog({ workspaceId }: { workspaceId: string }) {
  const [calls, setCalls] = useState<Call[]>([])
  const [people, setPeople] = useState<Assignee[]>([])
  const [leadNames, setLeadNames] = useState<LeadName[]>([])
  const [seesAll, setSeesAll] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const [callResult, leadResult] = await Promise.all([
        get<{ calls: Call[]; canSeeAll: boolean }>(workspaceId, '/telephony/calls?limit=100'),
        get<{ leads: LeadName[] }>(workspaceId, '/sales/leads?limit=100'),
      ])
      setCalls(callResult.calls)
      setSeesAll(callResult.canSeeAll)
      setLeadNames(leadResult.leads)
      get<{ assignees: Assignee[] }>(workspaceId, '/sales/assignees').then((r) => setPeople(r.assignees)).catch(() => undefined)
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load calls')
    } finally {
      setLoading(false)
    }
  }, [workspaceId])
  useEffect(() => { void load() }, [load])

  const who = (id: string | null) => (id ? people.find((p) => p.userId === id)?.name ?? `User ${id.slice(0, 8)}` : 'Unassigned')
  const leadOf = (id: string | null) => leadNames.find((l) => l.id === id)

  return (
    <section className="bg-[#080d18] px-4 pb-8 pt-4 text-[#dae2fd] md:px-8">
      <div className="mx-auto max-w-6xl space-y-4 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
        <h2 className="text-sm font-semibold text-white">{seesAll ? 'All team calls' : 'My calls'}</h2>
        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {loading ? <p className="text-sm text-[#86948a]">Loading calls…</p> : calls.length === 0 ? <p className="text-sm text-[#86948a]">No calls recorded yet. Calls appear here when someone dials from the app, logs a call, or a connected phone provider reports one.</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-xs">
            <thead className="text-[#86948a]"><tr><th className="py-2 pr-3">When</th><th className="pr-3">Who</th><th className="pr-3">Lead</th><th className="pr-3">Number</th><th className="pr-3">Direction</th><th className="pr-3">Outcome</th><th className="pr-3">Length</th><th>Source</th></tr></thead>
            <tbody>{calls.map((call) => { const lead = leadOf(call.leadId); return (
              <tr key={call.id} className="border-t border-[#222a3d] align-top text-[#bbcabf]">
                <td className="py-2 pr-3">{call.startedAt ? new Date(call.startedAt).toLocaleString() : '—'}</td>
                <td className="pr-3">{who(call.ownerUserId)}</td>
                <td className="pr-3">{lead ? `${lead.companyName} (${lead.clientName})` : '—'}</td>
                <td className="pr-3 font-mono">{call.externalNumber ?? '—'}</td>
                <td className="pr-3">{call.direction}</td>
                <td className="pr-3">{label(call.status)}{call.disposition ? ` · ${label(call.disposition)}` : ''}{call.notes && <span className="block text-[#86948a]">{call.notes}</span>}{call.recordingUrl && <a className="block text-[#6ee7b7] underline" href={call.recordingUrl} target="_blank" rel="noreferrer noopener">Recording</a>}</td>
                <td className="pr-3">{call.durationSeconds != null ? `${Math.floor(call.durationSeconds / 60)}m ${call.durationSeconds % 60}s` : '—'}</td>
                <td>{call.source === 'webhook' ? call.provider : call.source === 'dial_link' ? 'dial attempt' : 'manual'}</td>
              </tr>) })}</tbody>
          </table></div>
        )}
      </div>
    </section>
  )
}

const TABS = [
  { id: 'follow-ups', label: 'Follow-ups' },
  { id: 'pipeline', label: 'Pipeline & dialer' },
  { id: 'clients', label: 'Clients' },
  { id: 'calls', label: 'Call log' },
  { id: 'commissions', label: 'Commissions' },
  { id: 'phone', label: 'Phone providers' },
] as const
type TabId = typeof TABS[number]['id']

/** The owner's / manager's view of everything sales does. Every call the screens make is still permission-checked by the server. */
export function OwnerSalesHub({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<TabId>('follow-ups')
  return (
    <div className="min-h-screen bg-[#080d18]">
      <nav aria-label="Sales sections" className="flex flex-wrap gap-2 border-b border-[#222a3d] px-4 py-3 md:px-8">
        {TABS.map((item) => (
          <button key={item.id} type="button" aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}
            className={`rounded-lg border px-3 py-2 text-xs font-mono ${tab === item.id ? 'border-[#4edea3]/40 bg-[#4edea3]/10 font-bold text-[#4edea3]' : 'border-transparent text-[#bbcabf] hover:bg-[#131b2e]'}`}>{item.label}</button>
        ))}
      </nav>
      {tab === 'follow-ups' && <LiveFollowUps workspaceId={workspaceId} scope="all" />}
      {tab === 'pipeline' && <LiveSales workspaceId={workspaceId} />}
      {tab === 'clients' && <Clients workspaceId={workspaceId} />}
      {tab === 'calls' && <CallLog workspaceId={workspaceId} />}
      {tab === 'commissions' && <LiveCommissions workspaceId={workspaceId} />}
      {tab === 'phone' && <LiveTelephonySettings workspaceId={workspaceId} />}
    </div>
  )
}
