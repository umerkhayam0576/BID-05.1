import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, dayTime, platformCall } from './platformApi';
import { Badge, card, Empty, Heading, Loading, Notice, quietButton, Stat, TableWrap, td, th } from './ui';

interface ProblemCategory { key: string; label: string; explain: string; retryable: boolean; count: number }
interface ProblemRow { id: string; what: string; companyId: string | null; company: string; status: string; category: string; attempts: number; since: string }
interface Problems {
  generatedAt: string;
  scheduler: { running: boolean; lastScanAt: string | null };
  email: { configured: boolean };
  backup: { configured: boolean; stale: boolean; ageHours: number | null; copyFailed: boolean };
  waiting: { count: number; oldestMinutes: number };
  totals: { blocked: number; failed: number; dead: number; stuck: number; all: number };
  categories: ProblemCategory[];
  companies: Array<{ id: string | null; name: string; count: number }>;
  recent: ProblemRow[];
}

/**
 * What is going wrong in the background across every company: emails that could not be sent (invitations, notices, monthly statements), jobs that
 * stopped, and whether the scheduler is alive. Plain reasons and counts only; what a job said or who it was for is never shown here.
 */
export function ProblemsView({ canRetry, onOpenCompany }: { canRetry: boolean; onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useLive(() => platformCall<Problems>('/problems'), [], 30_000);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');

  const retry = async (key: string, body: { category?: string; companyId?: string }) => {
    setBusy(key); setNote(''); setFailure('');
    try {
      const r = await platformCall<{ retried: number }>('/problems/retry', 'POST', body);
      setNote(r.retried ? `${r.retried} put back in line. They are tried again within a minute.` : 'Nothing to retry.');
      announceChange(); await reload();
    } catch (e) { setFailure(e instanceof Error ? e.message : 'Could not retry'); } finally { setBusy(''); }
  };

  if (loading && !data) return <Loading what="the problems" />;
  if (!data) return <Notice kind="error">{error || 'Could not load the problems'}</Notice>;
  const healthy = data.totals.all === 0 && data.scheduler.running && (!data.backup.configured || (!data.backup.stale && !data.backup.copyFailed));
  return (
    <div className="space-y-5">
      <Heading title="Problems and deliveries" note="What is failing in the background across every company: emails that could not be sent (invitations, notices, monthly statements), jobs that stopped, and whether the scheduler is alive. Reasons are plain categories; what a message said or who it was for stays inside the company."
        actions={<button type="button" className={quietButton} onClick={() => void reload()}>Refresh</button>} />
      {failure && <Notice kind="error">{failure}</Notice>}
      {note && <Notice kind="good">{note}</Notice>}
      {healthy && <Notice kind="good">Nothing is failing, and the scheduler is running.</Notice>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Backups" value={!data.backup.configured ? 'Not set up' : data.backup.stale ? 'Too old' : data.backup.copyFailed ? 'Not copied' : 'Up to date'} tone={!data.backup.configured ? 'warn' : data.backup.stale || data.backup.copyFailed ? 'bad' : 'good'} sub={data.backup.ageHours === null ? 'No backup yet' : `Last good one ${data.backup.ageHours < 1 ? 'less than an hour' : `${data.backup.ageHours} h`} ago`} />
        <Stat label="Scheduler" value={data.scheduler.running ? 'Running' : 'Not running'} tone={data.scheduler.running ? 'good' : 'bad'} sub={data.scheduler.lastScanAt ? `Last pass ${dayTime(data.scheduler.lastScanAt)}` : 'It has not run yet'} />
        <Stat label="Email" value={data.email.configured ? 'Set up' : 'Not set up'} tone={data.email.configured ? 'good' : 'warn'} sub={data.email.configured ? 'The server can send email' : 'Emails wait until SMTP is configured'} />
        <Stat label="In trouble" value={data.totals.all} tone={data.totals.all ? 'bad' : 'good'} sub={`${data.totals.blocked} waiting on a fix, ${data.totals.dead} gave up, ${data.totals.failed} failed${data.totals.stuck ? `, ${data.totals.stuck} stuck` : ''}`} />
        <Stat label="Waiting to run" value={data.waiting.count} tone={data.waiting.oldestMinutes > 10 ? 'warn' : undefined} sub={data.waiting.count ? `Oldest has waited ${data.waiting.oldestMinutes} min` : 'Nothing is queued'} />
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">By kind of problem</h2>
        {data.categories.length === 0 ? <Empty>No problems.</Empty> : (
          <ul className={`${card} divide-y divide-[#2d3449]`}>
            {data.categories.map((c) => (
              <li key={c.key} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-[#dae2fd]">{c.label} <span className="ml-1 rounded-full border border-[#2d3449] px-2 py-0.5 text-[11px] text-[#86948a]">{c.count}</span></div>
                  <div className="mt-0.5 text-xs text-[#86948a]">{c.explain}</div>
                </div>
                {canRetry && c.retryable && <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => void retry(c.key, { category: c.key })}>{busy === c.key ? 'Retrying…' : `Retry these ${c.count}`}</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.companies.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-white">By company</h2>
          <TableWrap>
            <thead><tr><th className={th}>Company</th><th className={th}>In trouble</th><th className={th} /></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {data.companies.map((c) => (
                <tr key={c.id ?? 'platform'}>
                  <td className={td}>{c.id ? <button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(c.id!)}>{c.name}</button> : c.name}</td>
                  <td className={td}>{c.count}</td>
                  <td className={`${td} text-right`}>{canRetry && c.id && <button type="button" className={quietButton} disabled={Boolean(busy)} onClick={() => void retry(c.id!, { companyId: c.id! })}>{busy === c.id ? 'Retrying…' : 'Retry for this company'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </section>
      )}

      {data.recent.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-white">Most recent</h2>
          <TableWrap>
            <thead><tr><th className={th}>What</th><th className={th}>Company</th><th className={th}>State</th><th className={th}>Why</th><th className={th}>Tries</th><th className={th}>Since</th></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {data.recent.map((r) => (
                <tr key={r.id}>
                  <td className={td}>{r.what}</td>
                  <td className={td}>{r.companyId ? <button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(r.companyId!)}>{r.company}</button> : r.company}</td>
                  <td className={td}><Badge status={r.status === 'dead' ? 'rejected' : r.status === 'blocked' ? 'pending' : 'suspended'} /> <span className="ml-1 text-xs text-[#86948a]">{r.status}</span></td>
                  <td className={`${td} text-xs text-[#86948a]`}>{data.categories.find((c) => c.key === r.category)?.label ?? r.category}</td>
                  <td className={td}>{r.attempts}</td>
                  <td className={`${td} whitespace-nowrap text-xs text-[#86948a]`}>{dayTime(r.since)}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </section>
      )}
    </div>
  );
}
