import { useState } from 'react'
import { Eye, ShieldAlert, ShieldCheck } from 'lucide-react'
import { POLICY_RULES, type RuleId } from '../../../shared/messagePolicy'
import { comms, useLive } from './liveApi'

interface Alert { id: string; source: string; authorName: string; ruleIds: RuleId[]; severity: 'high' | 'medium'; excerpt: string; blocked: boolean; status: 'open' | 'reviewed' | 'dismissed'; createdAt: string }
interface Policy { rules: Record<RuleId, boolean>; mode?: 'flag' | 'block'; alertRecipientUserIds?: string[]; canEdit: boolean }
interface Person { userId: string; name: string; role: string }

const labels = (ids: RuleId[]) => ids.map((id) => POLICY_RULES.find((r) => r.id === id)?.label ?? id).join(' · ')
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function LiveOversight({ workspaceId, onChanged }: { workspaceId: string; onChanged?: () => void }) {
  const alerts = useLive(() => comms<{ alerts: Alert[] }>(workspaceId, '/security-alerts'), [workspaceId], 15_000)
  const policy = useLive(() => comms<Policy>(workspaceId, '/message-policy'), [workspaceId], 60_000)
  const people = useLive(() => comms<{ people: Person[] }>(workspaceId, '/directory'), [workspaceId], 120_000)
  const [tab, setTab] = useState<'alerts' | 'policy'>('alerts')
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [error, setError] = useState('')

  const all = alerts.data?.alerts ?? []
  const open = all.filter((a) => a.status === 'open')
  const shown = filter === 'open' ? open : all
  const p = policy.data

  const review = async (id: string, status: Alert['status']) => {
    try { await comms(workspaceId, `/security-alerts/${id}/review`, { method: 'POST', body: { status } }); await alerts.reload(); onChanged?.() } catch (e) { setError(e instanceof Error ? e.message : 'Could not update the alert') }
  }
  const save = async (change: Record<string, unknown>) => {
    try { await comms(workspaceId, '/message-policy', { method: 'PUT', body: change }); setError(''); await policy.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the policy') }
  }

  return (
    <section id="employee-oversight" className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex items-center gap-2"><Eye className="h-4 w-4 text-[#f0b44d]" /><h2 className="text-lg font-semibold text-white">Oversight & security</h2></div>
      <p className="mt-1 text-[11px] text-[#86948a]">Check and balance for internal communication. Messages that share credentials, payment or identity details raise an alert here and notify the owner.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {([['alerts', `Security alerts${open.length ? ` (${open.length})` : ''}`], ['policy', 'Policy']] as const).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-lg px-3 py-1.5 text-[11px] ${tab === id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3] ring-1 ring-[#4edea3]/30' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>
        ))}
      </div>
      {(error || alerts.error) && <p role="alert" className="mt-3 text-xs text-red-300">{error || alerts.error}</p>}

      {tab === 'alerts' && (
        <div className="mt-4">
          <div className="mb-3 flex gap-2 text-[11px]">
            <button type="button" onClick={() => setFilter('open')} className={filter === 'open' ? 'font-semibold text-[#4edea3]' : 'text-[#86948a]'}>Open ({open.length})</button>
            <span className="text-[#2b3851]">|</span>
            <button type="button" onClick={() => setFilter('all')} className={filter === 'all' ? 'font-semibold text-[#4edea3]' : 'text-[#86948a]'}>All ({all.length})</button>
          </div>
          {shown.length === 0 ? <p className="flex items-center gap-2 rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]"><ShieldCheck className="h-4 w-4 text-[#4edea3]" />No {filter === 'open' ? 'open ' : ''}alerts.</p> : (
            <ul className="space-y-3">{shown.map((a) => (
              <li key={a.id} className={`rounded-xl border p-4 ${a.status === 'open' ? (a.severity === 'high' ? 'border-red-400/30 bg-red-500/5' : 'border-[#f0b44d]/30 bg-[#f0b44d]/5') : 'border-[#222a3d] bg-[#0a1220] opacity-70'}`}>
                <p className="flex items-center gap-2 text-xs font-semibold text-white"><ShieldAlert className={`h-4 w-4 ${a.severity === 'high' ? 'text-red-300' : 'text-[#f0b44d]'}`} />{a.blocked ? 'Blocked' : 'Sent & flagged'} · {labels(a.ruleIds)}</p>
                <p className="mt-1 text-[10px] text-[#86948a]">{a.authorName} · {when(a.createdAt)} · {a.status}</p>
                <blockquote className="mt-3 rounded-lg bg-[#0a1220] p-3 text-xs text-[#dae2fd]">“{a.excerpt}”</blockquote>
                <div className="mt-3 flex flex-wrap gap-2">
                  {a.status === 'open' ? (<>
                    <button type="button" onClick={() => void review(a.id, 'reviewed')} className="rounded-md bg-[#4edea3] px-3 py-1.5 text-[11px] font-bold text-[#07101f]">Mark reviewed</button>
                    <button type="button" onClick={() => void review(a.id, 'dismissed')} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-[11px] text-[#bbcabf]">Dismiss as false alarm</button>
                  </>) : <button type="button" onClick={() => void review(a.id, 'open')} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-[11px] text-[#bbcabf]">Reopen</button>}
                </div>
              </li>
            ))}</ul>
          )}
        </div>
      )}

      {tab === 'policy' && p && (
        <div className="mt-4 space-y-5">
          {!p.canEdit && <p className="rounded-lg border border-[#2b3851] bg-[#0a1220] p-3 text-xs text-[#86948a]">Only an owner or administrator can change the policy. You can see the current settings.</p>}
          <fieldset disabled={!p.canEdit} className="space-y-5 border-0 p-0">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">When a message breaks a rule</h3>
              <div className="mt-2 flex flex-wrap gap-2">{([['flag', 'Send it, flag it and alert the owner'], ['block', 'Block it, and alert the owner']] as const).map(([mode, label]) => (
                <button key={mode} type="button" onClick={() => void save({ mode })} className={`rounded-lg px-3 py-2 text-[11px] ${p.mode === mode ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>
              ))}</div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">Rules (internal chat checks the first three)</h3>
              <ul className="mt-2 grid gap-2 md:grid-cols-2">{POLICY_RULES.map((rule) => (
                <li key={rule.id}><label className="flex cursor-pointer items-start gap-3 rounded-lg bg-[#0a1220] p-3">
                  <input type="checkbox" checked={p.rules[rule.id]} onChange={() => void save({ rules: { [rule.id]: !p.rules[rule.id] } })} className="mt-0.5" />
                  <span><span className="block text-xs font-semibold text-white">{rule.label} <span className={`ml-1 text-[9px] uppercase ${rule.severity === 'high' ? 'text-red-300' : 'text-[#f0b44d]'}`}>{rule.severity}</span></span><span className="mt-0.5 block text-[10px] text-[#86948a]">{rule.description}</span></span>
                </label></li>
              ))}</ul>
            </div>
            {p.alertRecipientUserIds && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">Also receives security alerts (owners always do)</h3>
                <ul className="mt-2 grid gap-1 sm:grid-cols-2">{(people.data?.people ?? []).map((person) => {
                  const checked = p.alertRecipientUserIds!.includes(person.userId)
                  return <li key={person.userId}><label className="flex items-center gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs text-[#bbcabf]"><input type="checkbox" checked={checked} onChange={() => void save({ alertRecipientUserIds: checked ? p.alertRecipientUserIds!.filter((id) => id !== person.userId) : [...p.alertRecipientUserIds!, person.userId] })} />{person.name}</label></li>
                })}</ul>
              </div>
            )}
          </fieldset>
        </div>
      )}
    </section>
  )
}
