import { useCallback, useEffect, useState } from 'react';
import { announceChange, dayTime, platformCall, useRegistrationMode, type AuditEvent } from './platformApi';
import { card, Empty, Heading, Loading, Notice, primaryButton, quietButton, td, th, TableWrap } from './ui';

const LABEL: Record<string, string> = {
  'platform.role_granted': 'Platform role given', 'platform.role_revoked': 'Platform role removed', 'platform.access_denied': 'Platform access refused',
  'platform.company_approved': 'Company approved', 'platform.company_rejected': 'Company rejected', 'platform.registration_mode_changed': 'Registration mode changed',
  'platform.plan_created': 'Plan created', 'platform.plan_changed': 'Plan changed', 'platform.subscription_created': 'Plan given to a company', 'platform.subscription_changed': 'Subscription changed',
};

/** Everything the platform's own people did, newest first. Each entry is chained to the one before it, so tampering shows. */
export function AuditView() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (before?: number) => {
    try {
      const page = await platformCall<{ events: AuditEvent[]; more: boolean }>(`/audit-logs?limit=50${before ? `&before=${before}` : ''}`);
      setEvents((current) => (before ? [...current, ...page.events] : page.events));
      setMore(page.more); setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load the audit trail'); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const verify = async () => {
    setCheck(null);
    try {
      const report = await platformCall<{ ok: boolean; checked: number; problem: string | null; firstBadSequence: number | null }>('/audit-logs/verify');
      setCheck(report.ok ? { ok: true, text: `Intact: all ${report.checked} entries check out.` } : { ok: false, text: `Problem at entry ${report.firstBadSequence}: ${report.problem}` });
    } catch (failure) { setCheck({ ok: false, text: failure instanceof Error ? failure.message : 'Could not check' }); }
  };

  return (
    <div>
      <Heading title="Audit trail" note="What platform staff did, and who tried to get in without permission. Entries cannot be edited or removed."
        actions={<button type="button" className={quietButton} onClick={() => void verify()}>Check it has not been tampered with</button>} />
      {check && <div className="mb-3"><Notice kind={check.ok ? 'good' : 'error'}>{check.text}</Notice></div>}
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {loading ? <Loading what="the audit trail" /> : events.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
        <>
          <TableWrap>
            <thead><tr><th className={th}>#</th><th className={th}>When</th><th className={th}>What</th><th className={th}>By</th><th className={th}>Detail</th></tr></thead>
            <tbody>{events.map((e) => (
              <tr key={e.id} className="border-t border-[#2d3449]">
                <td className={`${td} font-mono text-xs text-[#86948a]`}>{e.sequence}</td>
                <td className={`${td} whitespace-nowrap`}>{dayTime(e.createdAt)}</td>
                <td className={td}>{LABEL[e.action] ?? e.action}</td>
                <td className={td}>{e.source === 'cli' ? 'Server command' : e.actorRole?.replace('platform_', 'platform ') ?? 'Signed-in person'}</td>
                <td className={`${td} text-xs text-[#86948a]`}>{e.reason ? `${e.reason}. ` : ''}{e.details ? Object.entries(e.details).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `${k}: ${String(v)}`).join(' · ') : ''}</td>
              </tr>))}
            </tbody>
          </TableWrap>
          {more && <button type="button" className={`${quietButton} mt-3`} onClick={() => void load(events[events.length - 1]?.sequence)}>Load older entries</button>}
        </>
      )}
    </div>
  );
}

/** Platform-wide settings. For now: whether new companies wait for approval. */
export function SettingsView({ canEdit }: { canEdit: boolean }) {
  const { data, error, loading, reload } = useRegistrationMode();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  const [summaryMessage, setSummaryMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  // Every hook above this line, always: returning early before one would change how many hooks run between renders.
  if (loading && !data) return <Loading what="settings" />;
  const mode = data?.registrationMode ?? 'approval';
  const summaryOn = data?.dailySummary?.enabled ?? true;
  const summaryHour = data?.dailySummary?.hourUtc ?? 7;

  const changeSummary = async (enabled: boolean) => {
    setBusy(true); setSummaryMessage(null);
    try { await platformCall('/settings/daily-summary', 'PUT', { enabled }); setSummaryMessage({ kind: 'good', text: enabled ? 'You will get the daily summary again.' : 'The daily summary is off.' }); announceChange(); await reload(); }
    catch (failure) { setSummaryMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not change it' }); } finally { setBusy(false); }
  };

  const change = async (next: 'approval' | 'open') => {
    setBusy(true); setMessage(null);
    try { await platformCall('/settings/registration-mode', 'PUT', { mode: next }); setMessage({ kind: 'good', text: next === 'approval' ? 'New companies will now wait for your approval.' : 'New companies now go live straight away.' }); announceChange(); await reload(); }
    catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not change it' }); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Heading title="Settings" />
      {error && <Notice kind="error">{error}</Notice>}
      <section className={`${card} p-4`}>
        <h2 className="text-sm font-semibold text-white">When a company registers</h2>
        <p className="mt-1 max-w-2xl text-sm text-[#86948a]">
          <strong className="text-[#dae2fd]">Wait for approval</strong> (recommended): the company can set itself up, but cannot invite clients, send email or connect a bank until you approve it.<br />
          <strong className="text-[#dae2fd]">Go live at once</strong>: anyone who registers a company can use everything immediately. Companies already waiting stay in the queue.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={mode === 'approval'} disabled={!canEdit || busy || mode === 'approval'} onClick={() => void change('approval')} className={mode === 'approval' ? primaryButton : quietButton}>Wait for approval{mode === 'approval' ? ' ✓' : ''}</button>
          <button type="button" aria-pressed={mode === 'open'} disabled={!canEdit || busy || mode === 'open'} onClick={() => void change('open')} className={mode === 'open' ? primaryButton : quietButton}>Go live at once{mode === 'open' ? ' ✓' : ''}</button>
        </div>
        {!canEdit && <div className="mt-3"><Notice>Only a platform administrator can change this.</Notice></div>}
        {message && <div className="mt-3"><Notice kind={message.kind}>{message.text}</Notice></div>}
      </section>
      <section className={`${card} p-4`}>
        <h2 className="text-sm font-semibold text-white">Daily summary email</h2>
        <p className="mt-1 max-w-2xl text-sm text-[#86948a]">
          Once a day, after {String(summaryHour).padStart(2, '0')}:00 UTC, every platform administrator is emailed what happened in the last 24 hours (new companies, companies waiting for approval, people joining) and where things stand (paying companies, overdue subscriptions, companies that have gone quiet). It is only sent when there is something to report. Needs the server's mail settings.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={summaryOn} disabled={!canEdit || busy || summaryOn} onClick={() => void changeSummary(true)} className={summaryOn ? primaryButton : quietButton}>On{summaryOn ? ' ✓' : ''}</button>
          <button type="button" aria-pressed={!summaryOn} disabled={!canEdit || busy || !summaryOn} onClick={() => void changeSummary(false)} className={!summaryOn ? primaryButton : quietButton}>Off{!summaryOn ? ' ✓' : ''}</button>
        </div>
        {summaryMessage && <div className="mt-3"><Notice kind={summaryMessage.kind}>{summaryMessage.text}</Notice></div>}
      </section>
    </div>
  );
}
