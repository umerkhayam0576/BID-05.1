import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, dayTime, platformCall } from './platformApi';
import { Badge, Empty, Heading, Loading, Notice, primaryButton, Stat, TableWrap, td, th } from './ui';

interface Run { id: string; startedAt: string; finishedAt: string | null; trigger: 'scheduled' | 'manual'; status: 'running' | 'succeeded' | 'failed'; totalBytes: number; files: number; encrypted: boolean; verified: boolean; copyStatus: 'none' | 'ok' | 'failed'; error: string | null; purged: boolean }
interface Status { configured: boolean; encrypted: boolean; encryptionKeyProblem: boolean; keepDays: number; hourUtc: number; copyCommandSet: boolean; lastSuccessAt: string | null; ageHours: number | null; stale: boolean; lastCopyFailed: boolean; runs: Run[] }

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const age = (hours: number | null) => hours === null ? 'never' : hours < 1 ? 'less than an hour ago' : hours < 48 ? `${hours} hour${hours === 1 ? '' : 's'} ago` : `${Math.round(hours / 24)} days ago`;

/** Automatic backups: when the last good one was made, whether it was checked and encrypted, and every attempt. The backup files themselves are never shown or sent here. */
export function BackupsView({ canRun }: { canRun: boolean }) {
  const { data, error, loading, reload } = useLive(() => platformCall<Status>('/backups'), [], 30_000);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');

  const runNow = async () => {
    setBusy(true); setNote(''); setFailure('');
    try { await platformCall('/backups/run', 'POST', {}); setNote('Backup finished and checked.'); announceChange(); await reload(); }
    catch (e) { setFailure(e instanceof Error ? e.message : 'The backup failed'); await reload(); } finally { setBusy(false); }
  };

  if (loading && !data) return <Loading what="the backups" />;
  if (!data) return <Notice kind="error">{error || 'Could not load the backups'}</Notice>;
  return (
    <div className="space-y-5">
      <Heading title="Backups" note="A copy of the database, every stored file and the uploaded photos, made every day, read back to check it, and encrypted. A backup on the same server only protects you from mistakes: also keep a copy somewhere else."
        actions={canRun && data.configured ? <button type="button" className={primaryButton} disabled={busy} onClick={() => void runNow()}>{busy ? 'Backing up…' : 'Back up now'}</button> : undefined} />
      {failure && <Notice kind="error">{failure}</Notice>}
      {note && <Notice kind="good">{note}</Notice>}
      {!data.configured && <Notice kind="error">Automatic backups are not set up on this server. Set BACKUP_DIR (and BACKUP_ENCRYPTION_KEY) in the server settings, restart, and the first backup runs at {String(data.hourUtc).padStart(2, '0')}:00 UTC. Until then nothing protects your data from a lost disk.</Notice>}
      {data.configured && data.stale && <Notice kind="error">{data.lastSuccessAt ? `The last good backup was ${age(data.ageHours)}. Something is stopping the daily backup: see the latest attempt below.` : 'No backup has worked yet.'}</Notice>}
      {data.configured && !data.stale && data.lastCopyFailed && <Notice kind="error">The latest backup was made, but copying it off the server failed. See below.</Notice>}
      {data.configured && !data.encrypted && <Notice kind="error">Backups are NOT encrypted: set BACKUP_ENCRYPTION_KEY. They contain every company&apos;s data.</Notice>}
      {data.encryptionKeyProblem && <Notice kind="error">BACKUP_ENCRYPTION_KEY is not a valid 32-byte key, so backups cannot be made.</Notice>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Last good backup" value={data.lastSuccessAt ? age(data.ageHours) : 'None yet'} tone={!data.configured ? 'warn' : data.stale ? 'bad' : 'good'} sub={data.lastSuccessAt ? dayTime(data.lastSuccessAt) : undefined} />
        <Stat label="Encrypted" value={data.encrypted ? 'Yes' : 'No'} tone={data.encrypted ? 'good' : 'bad'} sub="AES-256, with your key" />
        <Stat label="Kept for" value={`${data.keepDays} days`} sub="The three newest good ones are always kept" />
        <Stat label="Copied elsewhere" value={data.copyCommandSet ? (data.lastCopyFailed ? 'Failing' : 'Automatically') : 'Not automatic'} tone={data.copyCommandSet ? (data.lastCopyFailed ? 'bad' : 'good') : 'warn'} sub={data.copyCommandSet ? 'A copy command runs after each backup' : 'Pull them to another machine yourself'} />
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">Attempts</h2>
        {data.runs.length === 0 ? <Empty>No backups yet.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>Started</th><th className={th}>How</th><th className={th}>Result</th><th className={th}>Size</th><th className={th}>Checked</th><th className={th}>Copied off</th><th className={th}>Note</th></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {data.runs.map((r) => (
                <tr key={r.id}>
                  <td className={`${td} whitespace-nowrap text-xs`}>{dayTime(r.startedAt)}</td>
                  <td className={`${td} text-xs`}>{r.trigger === 'manual' ? 'By hand' : 'Daily'}</td>
                  <td className={td}><Badge status={r.status === 'succeeded' ? 'active' : r.status === 'running' ? 'trialing' : 'rejected'} />{r.purged && <div className="text-[11px] text-[#86948a]">removed (old)</div>}</td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{r.status === 'succeeded' ? `${size(r.totalBytes)} · ${r.files} files${r.encrypted ? ' · encrypted' : ''}` : '—'}</td>
                  <td className={`${td} text-xs`}>{r.status === 'succeeded' ? (r.verified ? 'Read back OK' : 'No') : '—'}</td>
                  <td className={`${td} text-xs`}>{r.copyStatus === 'ok' ? 'Yes' : r.copyStatus === 'failed' ? <span className="text-[#ffb4ab]">Failed</span> : '—'}</td>
                  <td className={`${td} max-w-xs text-xs text-[#ffb4ab]`}>{r.error}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>
      <p className="text-xs text-[#86948a]">To restore: decrypt the files with <code>npm run backup:decrypt</code>, then load the database copy into a NEW empty database with <code>pg_restore</code>. Practise this once a month on a spare database; a backup you have never restored is not yet proven. The steps are in the deployment guide.</p>
    </div>
  );
}
