import { useMemo, useState } from 'react';
import { Eye, Flag, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  PEOPLE, POLICY_RULES, RuleId, SecurityAlert, canOversee, getPerson, isOwner, personName, reviewAlert, updatePolicy, usePortalState,
} from './portalStore';

type Tab = 'alerts' | 'activity' | 'policy';

function ruleLabels(ids: RuleId[]): string {
  return ids.map((id) => POLICY_RULES.find((rule) => rule.id === id)?.label ?? id).join(' · ');
}

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function PortalOversight({ onOpenJob, onOpenChat }: { onOpenJob: (jobId: string) => void; onOpenChat: (chatId: string) => void }) {
  const { alerts, jobs, policy, currentUserId } = usePortalState();
  const me = getPerson(currentUserId);
  const owner = isOwner(me);
  const [tab, setTab] = useState<Tab>('alerts');
  const [alertFilter, setAlertFilter] = useState<'open' | 'all'>('open');

  const openAlerts = alerts.filter((alert) => alert.status === 'open');
  const shownAlerts = alertFilter === 'open' ? openAlerts : alerts;
  const flaggedMessageIds = useMemo(() => new Set(alerts.map((alert) => alert.messageId).filter(Boolean)), [alerts]);
  const activity = useMemo(() => jobs
    .flatMap((job) => job.messages.filter((message) => message.kind !== 'system').map((message) => ({ job, message })))
    .sort((a, b) => b.message.at.localeCompare(a.message.at)), [jobs]);

  if (!canOversee(me, policy)) {
    return <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5 text-sm text-[#86948a]">You do not have access to oversight. Ask an owner to grant it.</section>;
  }

  const toggleIn = (list: string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  const tabs: Array<[Tab, string, number?]> = [['alerts', 'Security alerts', openAlerts.length], ['activity', 'All client conversations'], ['policy', 'Policy & access']];

  const alertCard = (alert: SecurityAlert) => (
    <li key={alert.id} className={`rounded-xl border p-4 ${alert.status === 'open' ? (alert.severity === 'high' ? 'border-red-400/30 bg-red-500/5' : 'border-[#f0b44d]/30 bg-[#f0b44d]/5') : 'border-[#222a3d] bg-[#0a1220] opacity-70'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 text-xs font-semibold text-white">
            <ShieldAlert className={`h-4 w-4 ${alert.severity === 'high' ? 'text-red-300' : 'text-[#f0b44d]'}`} />
            {alert.blocked ? 'Blocked' : 'Sent & flagged'} · {ruleLabels(alert.ruleIds)}
          </p>
          <p className="mt-1 text-[10px] text-[#86948a]">{personName(alert.authorId)} in {alert.refName} · {when(alert.at)}</p>
        </div>
        <span className="rounded-full bg-[#131b2e] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[#bbcabf]">{alert.status === 'open' ? `${alert.severity} severity` : `${alert.status}${alert.reviewedBy ? ` by ${personName(alert.reviewedBy)}` : ''}`}</span>
      </div>
      <blockquote className="mt-3 rounded-lg bg-[#0a1220] p-3 text-xs text-[#dae2fd]">“{alert.excerpt}”</blockquote>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => (alert.source === 'job' ? onOpenJob(alert.refId) : onOpenChat(alert.refId))} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-[11px] text-[#7db2ff]">Open conversation</button>
        {alert.status === 'open' ? (
          <>
            <button type="button" onClick={() => reviewAlert(alert.id, currentUserId, 'reviewed')} className="rounded-md bg-[#4edea3] px-3 py-1.5 text-[11px] font-bold text-[#07101f]">Mark reviewed</button>
            <button type="button" onClick={() => reviewAlert(alert.id, currentUserId, 'dismissed')} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-[11px] text-[#bbcabf]">Dismiss as false alarm</button>
          </>
        ) : <button type="button" onClick={() => reviewAlert(alert.id, currentUserId, 'open')} className="rounded-md border border-[#2b3851] px-3 py-1.5 text-[11px] text-[#bbcabf]">Reopen</button>}
      </div>
    </li>
  );

  return (
    <section id="employee-oversight" className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex items-center gap-2"><Eye className="h-4 w-4 text-[#f0b44d]" /><h2 className="text-lg font-semibold text-white">Oversight & security</h2></div>
      <p className="mt-1 text-[11px] text-[#86948a]">Check and balance for client communication. Owners see every client conversation and every flagged message, and decide who else can.</p>

      <div className="mt-4 flex flex-wrap gap-2">
        {tabs.map(([id, label, badge]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-lg px-3 py-1.5 text-[11px] ${tab === id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3] ring-1 ring-[#4edea3]/30' : 'border border-[#2b3851] text-[#bbcabf]'}`}>
            {label}{badge ? <span className="ml-1.5 rounded-full bg-red-500 px-1.5 text-[9px] font-bold text-white">{badge}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'alerts' && (
        <div className="mt-4">
          <div className="mb-3 flex gap-2 text-[11px]">
            <button type="button" onClick={() => setAlertFilter('open')} className={alertFilter === 'open' ? 'font-semibold text-[#4edea3]' : 'text-[#86948a]'}>Open ({openAlerts.length})</button>
            <span className="text-[#2b3851]">|</span>
            <button type="button" onClick={() => setAlertFilter('all')} className={alertFilter === 'all' ? 'font-semibold text-[#4edea3]' : 'text-[#86948a]'}>All ({alerts.length})</button>
          </div>
          {shownAlerts.length === 0 ? (
            <p className="flex items-center gap-2 rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]"><ShieldCheck className="h-4 w-4 text-[#4edea3]" />No {alertFilter === 'open' ? 'open ' : ''}alerts. Try sending a client message containing a phone number from an employee account to see one.</p>
          ) : <ul className="space-y-3">{shownAlerts.map(alertCard)}</ul>}
        </div>
      )}

      {tab === 'activity' && (
        <ul className="mt-4 max-h-[32rem] space-y-2 overflow-y-auto">
          {activity.map(({ job, message }) => (
            <li key={message.id} className="rounded-xl bg-[#0a1220] p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => onOpenJob(job.id)} className="font-semibold text-[#7db2ff] hover:underline">{job.name}</button>
                <span className="text-[10px] text-[#667085]">{when(message.at)}</span>
              </div>
              <p className="mt-1 text-[#dae2fd]"><span className="font-semibold text-white">{message.authorName}</span>{message.kind !== 'message' ? ` (${message.kind.replace('_', ' ')})` : ''}: {message.text}</p>
              {flaggedMessageIds.has(message.id) && <p className="mt-1 inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-red-300"><Flag className="h-3 w-3" />Flagged by policy</p>}
            </li>
          ))}
        </ul>
      )}

      {tab === 'policy' && (
        <div className="mt-4 space-y-5">
          {!owner && <p className="rounded-lg border border-[#2b3851] bg-[#0a1220] p-3 text-xs text-[#86948a]">Only an owner can change the policy. You can see the current settings.</p>}
          <fieldset disabled={!owner} className="space-y-5 border-0 p-0">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">When a message breaks a rule</h3>
              <div className="mt-2 flex flex-wrap gap-2">
                {([['flag', 'Send it, flag it and alert the owner'], ['block', 'Block it, and alert the owner']] as const).map(([mode, label]) => (
                  <button key={mode} type="button" onClick={() => updatePolicy(currentUserId, (p) => ({ ...p, mode }))} className={`rounded-lg px-3 py-2 text-[11px] ${policy.mode === mode ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>
                ))}
              </div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">Rules</h3>
              <ul className="mt-2 grid gap-2 md:grid-cols-2">
                {POLICY_RULES.map((rule) => (
                  <li key={rule.id}>
                    <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-[#0a1220] p-3">
                      <input type="checkbox" checked={policy.rules[rule.id]} onChange={() => updatePolicy(currentUserId, (p) => ({ ...p, rules: { ...p.rules, [rule.id]: !p.rules[rule.id] } }))} className="mt-0.5" />
                      <span><span className="block text-xs font-semibold text-white">{rule.label} <span className={`ml-1 text-[9px] uppercase ${rule.severity === 'high' ? 'text-red-300' : 'text-[#f0b44d]'}`}>{rule.severity}</span></span><span className="mt-0.5 block text-[10px] text-[#86948a]">{rule.description}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">Receives security alerts</h3>
                <ul className="mt-2 space-y-1">{PEOPLE.map((person) => (
                  <li key={person.id}><label className="flex items-center gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={person.role === 'owner'} checked={person.role === 'owner' || policy.alertRecipientIds.includes(person.id)} onChange={() => updatePolicy(currentUserId, (p) => ({ ...p, alertRecipientIds: toggleIn(p.alertRecipientIds, person.id) }))} />{person.name}<span className="text-[10px] text-[#667085]">{person.title}{person.role === 'owner' ? ' · always' : ''}</span></label></li>
                ))}</ul>
              </div>
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86948a]">Can read all client conversations</h3>
                <ul className="mt-2 space-y-1">{PEOPLE.map((person) => (
                  <li key={person.id}><label className="flex items-center gap-2 rounded-lg bg-[#0a1220] px-3 py-2 text-xs text-[#bbcabf]"><input type="checkbox" disabled={person.role === 'owner'} checked={person.role === 'owner' || policy.oversightIds.includes(person.id)} onChange={() => updatePolicy(currentUserId, (p) => ({ ...p, oversightIds: toggleIn(p.oversightIds, person.id) }))} />{person.name}<span className="text-[10px] text-[#667085]">{person.title}{person.role === 'owner' ? ' · always' : ''}</span></label></li>
                ))}</ul>
              </div>
            </div>
          </fieldset>
        </div>
      )}
    </section>
  );
}
