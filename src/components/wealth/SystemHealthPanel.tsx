import { useCallback, useEffect, useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'

interface Problem { id: string; kind: string; status: string; attempts: number; maxAttempts: number; lastError: string | null; runAt: string; updatedAt: string; summary: string | null }
interface Status {
  now: string
  canManage: boolean
  scheduler: { enabled: boolean; running: boolean; lastScanAt: string | null; note: string | null; runs: Array<{ name: string; lastRunAt: string; lastDurationMs: number | null; lastResult: Record<string, unknown>; lastError: string | null }> }
  email: { configured: boolean; lastTest: { at: string; ok: boolean; error: string | null } | null; note: string | null }
  jobs: { byStatus: Record<string, number>; queuedOldestAt: string | null }
  problems: Problem[]
}

async function call<T>(workspaceId: string, path: string, method = 'GET'): Promise<T> {
  const response = await fetch(`/api/system${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never')
const TONE: Record<string, string> = { dead: 'text-red-300', blocked: 'text-[#f0b44d]', failed: 'text-[#f0b44d]', running: 'text-[#8ab4ff]' }
const RUN_LABELS: Record<string, string> = { 'scan:follow-ups': 'Follow-up reminders', 'scan:quotes': 'Unanswered quotations', 'scan:deadlines': 'Project deadlines', 'scan:forgotten-timers': 'Forgotten timers', worker: 'Job worker' }

/** Is the background machinery alive, does email actually work, and what has failed. Honest by design: "configured" is never shown as "working". */
export function SystemHealthPanel({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setStatus(await call<Status>(workspaceId, '/status')); setError('') } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load system status') }
  }, [workspaceId])
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 30_000); return () => window.clearInterval(t) }, [load])

  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await action()) } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') } finally { setBusy(false); await load() }
  }

  if (!status) return error ? <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div> : <p className="text-sm text-[#86948a]">Loading system status…</p>
  const blocked = status.jobs.byStatus.blocked ?? 0

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center justify-between"><h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Activity className="h-4 w-4 text-[#4edea3]" /> System health</h2>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button></header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}

      <section className={card}>
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold text-white">Background scheduler
          <span className={`rounded px-1.5 py-0.5 text-[10px] ${status.scheduler.running ? 'bg-[#4edea3]/20 text-[#4edea3]' : 'bg-red-900/40 text-red-200'}`}>{status.scheduler.running ? 'running' : 'not running'}</span></h3>
        {status.scheduler.note && <p className="mb-2 text-xs text-[#f6d28b]">{status.scheduler.note}</p>}
        {!status.scheduler.enabled && <p className="mb-2 text-xs text-[#f6d28b]">The scheduler is switched off on this server (SCHEDULER_ENABLED=false).</p>}
        <ul className="space-y-1 text-xs text-[#bbcabf]">{status.scheduler.runs.map((r) => <li key={r.name} className="flex flex-wrap justify-between gap-2">
          <span>{RUN_LABELS[r.name] ?? r.name}</span><span className={r.lastError ? 'text-red-300' : ''}>{r.lastError ? `failed: ${r.lastError}` : `last ran ${when(r.lastRunAt)}${typeof r.lastResult?.queued === 'number' ? ` · queued ${r.lastResult.queued}` : ''}`}</span></li>)}
          {status.scheduler.runs.length === 0 && <li className="text-[#86948a]">No scan has run yet. Reminders and deadline warnings start after the server's first scan.</li>}</ul>
        <p className="mt-2 text-[10px] text-[#86948a]">Scans look for follow-ups, unanswered quotations, approaching or missed deadlines and forgotten timers every minute, and notify each person once.</p>
      </section>

      <section className={card}>
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold text-white">Email
          <span className={`rounded px-1.5 py-0.5 text-[10px] ${status.email.lastTest?.ok ? 'bg-[#4edea3]/20 text-[#4edea3]' : status.email.configured ? 'bg-[#f0b44d]/20 text-[#f0b44d]' : 'bg-[#2b3851] text-[#bbcabf]'}`}>
            {status.email.lastTest?.ok ? 'verified' : status.email.configured ? 'configured, not verified' : 'not configured'}</span></h3>
        {status.email.note && <p className="mb-2 text-xs text-[#bbcabf]">{status.email.note}</p>}
        {status.email.lastTest && <p className={`mb-2 text-xs ${status.email.lastTest.ok ? 'text-[#8ff0bf]' : 'text-red-300'}`}>Last test {when(status.email.lastTest.at)}: {status.email.lastTest.ok ? 'delivered' : `failed — ${status.email.lastTest.error}`}</p>}
        {status.canManage && <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !status.email.configured} onClick={() => void run(async () => { const r = await call<{ sentTo: string }>(workspaceId, '/test-email', 'POST'); return `Test email sent to ${r.sentTo}. Check your inbox to confirm it arrived.` })} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-40">Send me a test email</button>
          {blocked > 0 && <button type="button" disabled={busy || !status.email.configured} onClick={() => void run(async () => { const r = await call<{ requeued: number }>(workspaceId, '/jobs/retry-blocked', 'POST'); return `${r.requeued} waiting message(s) queued to send.` })} className="rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-bold text-[#07101f] disabled:opacity-40">Send {blocked} waiting message{blocked === 1 ? '' : 's'}</button>}
        </div>}
        {!status.email.configured && <p className="mt-2 text-[10px] text-[#86948a]">An administrator sets SMTP_HOST, SMTP_FROM (and SMTP_USER / SMTP_PASS if the server needs a login) in the server environment. See docs/OPERATIONS.md.</p>}
      </section>

      <section className={card}>
        <h3 className="mb-2 text-xs font-semibold text-white">Background jobs</h3>
        <div className="mb-3 flex flex-wrap gap-2 text-xs">{['queued', 'running', 'succeeded', 'failed', 'blocked', 'dead'].map((k) => <span key={k} className="rounded bg-[#080d18] px-2 py-1 text-[#bbcabf]"><span className={TONE[k] ?? ''}>{k}</span> <span className="font-mono text-white">{status.jobs.byStatus[k] ?? 0}</span></span>)}</div>
        {status.problems.length === 0 ? <p className="text-xs text-[#86948a]">Nothing is failing.</p> : <ul className="space-y-1.5">{status.problems.map((p) => <li key={p.id} className="rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
          <div className="flex flex-wrap items-center justify-between gap-2"><span><span className={`font-semibold ${TONE[p.status] ?? ''}`}>{p.status}</span> · {p.kind}{p.summary ? ` · ${p.summary}` : ''} · attempt {p.attempts}/{p.maxAttempts}</span>
            {status.canManage && p.status !== 'running' && <button type="button" disabled={busy} onClick={() => void run(async () => { await call(workspaceId, `/jobs/${p.id}/retry`, 'POST'); return 'Queued to try again.' })} className="rounded border border-[#2b3851] px-2 py-1 text-white">Try again</button>}</div>
          {p.lastError && <p className="mt-1 text-[#86948a]">{p.lastError}</p>}
        </li>)}</ul>}
      </section>
    </div>
  )
}
