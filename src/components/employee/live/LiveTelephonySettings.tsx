import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { PhoneOff, PlugZap, RefreshCw } from 'lucide-react'

interface Provider {
  id: string
  label: string
  capabilities: { clickToCall: string; inboundWebhooks: boolean; webhookAuth: string; recordings: boolean }
  verification: string
  setupSteps: string[]
  limitations: string[]
}
interface Connection {
  id: string
  provider: string
  providerLabel: string
  label: string
  status: 'pending' | 'active' | 'disabled'
  hasSigningSecret: boolean
  lastWebhookAt: string | null
  lastWebhookError: string | null
  verifiedTraffic: boolean
}
interface DncEntry { id: string; phoneE164: string; reason: string | null; createdAt: string }

async function api<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' || method === 'DELETE' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/telephony${path}${query}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'
const when = (value: string | null) => value ? new Date(value).toLocaleString() : 'never'

function Health({ connection }: { connection: Connection }) {
  // "Connected" is only claimed once a verified delivery has actually arrived.
  if (connection.status === 'disabled') return <span className="rounded bg-[#2b3851] px-1.5 py-0.5 text-[#bbcabf]">disabled</span>
  if (connection.lastWebhookError) return <span className="rounded bg-red-900/40 px-1.5 py-0.5 text-red-200">problem: {connection.lastWebhookError}</span>
  if (connection.verifiedTraffic) return <span className="rounded bg-[#4edea3]/20 px-1.5 py-0.5 text-[#4edea3]">receiving calls (last {when(connection.lastWebhookAt)})</span>
  return <span className="rounded bg-[#f0b44d]/20 px-1.5 py-0.5 text-[#f0b44d]">configured, no call received yet</span>
}

/** Telephony provider connections (people with integrations.manage) and the do-not-call list (everyone in sales). */
export function LiveTelephonySettings({ workspaceId }: { workspaceId: string }) {
  const [providers, setProviders] = useState<Provider[]>([])
  const [secretStorage, setSecretStorage] = useState(true)
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [dnc, setDnc] = useState<DncEntry[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [shownUrl, setShownUrl] = useState('')
  const [form, setForm] = useState({ provider: 'quo', label: '', signingSecret: '' })
  const [dncForm, setDncForm] = useState({ phone: '', reason: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const catalogue = await api<{ providers: Provider[]; secretStorageAvailable: boolean }>(workspaceId, '/providers')
      setProviders(catalogue.providers)
      setSecretStorage(catalogue.secretStorageAvailable)
      setDnc((await api<{ numbers: DncEntry[] }>(workspaceId, '/do-not-call')).numbers)
      // Connection management needs a stronger permission; people without it simply do not see that section.
      try { setConnections((await api<{ connections: Connection[] }>(workspaceId, '/connections')).connections) } catch { setConnections(null) }
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load telephony settings')
    }
  }, [workspaceId])

  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<string>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try { setNotice(await action()); await load() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') } finally { setBusy(false) }
  }

  const provider = providers.find((p) => p.id === form.provider)
  const needsSecret = form.provider === 'quo'

  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      const result = await api<{ webhookUrl: string | null }>(workspaceId, '/connections', 'POST', {
        provider: form.provider, label: form.label || undefined, signingSecret: form.signingSecret || undefined,
      })
      setShownUrl(result.webhookUrl ?? '')
      setForm({ provider: form.provider, label: '', signingSecret: '' })
      return result.webhookUrl ? 'Connection created. Copy the webhook URL below now: it is shown only once.' : 'Connection created. This provider has no webhook; calls are logged by hand.'
    })
  }

  const rotate = (connection: Connection) => {
    if (!window.confirm('Rotate the webhook URL? The old URL stops working immediately and you must paste the new one into the provider.')) return
    void run(async () => {
      const result = await api<{ webhookUrl: string }>(workspaceId, `/connections/${connection.id}/rotate-url`, 'POST', {})
      setShownUrl(result.webhookUrl)
      return 'Webhook URL rotated. Copy the new URL below now: it is shown only once.'
    })
  }

  const toggle = (connection: Connection) => run(async () => {
    const next = connection.status === 'disabled' ? 'active' : 'disabled'
    await api(workspaceId, `/connections/${connection.id}`, 'PATCH', { status: next })
    return next === 'active' ? 'Connection enabled.' : 'Connection disabled. Incoming events are now refused.'
  })

  const changeSecret = (connection: Connection) => {
    const secret = window.prompt('Paste the new signing secret from the provider')
    if (secret?.trim()) void run(async () => { await api(workspaceId, `/connections/${connection.id}`, 'PATCH', { signingSecret: secret.trim() }); return 'Signing secret updated.' })
  }

  const addDnc = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      await api(workspaceId, '/do-not-call', 'POST', { phone: dncForm.phone, reason: dncForm.reason || undefined })
      setDncForm({ phone: '', reason: '' })
      return 'Number added. It can no longer be dialed from this workspace.'
    })
  }

  const removeDnc = (entry: DncEntry) => {
    if (!window.confirm(`Remove ${entry.phoneE164} from the do-not-call list? Only do this if the person has asked to be contacted again.`)) return
    void run(async () => { await api(workspaceId, `/do-not-call/${entry.id}`, 'DELETE'); return 'Number removed from the do-not-call list.' })
  }

  return (
    <section className="bg-[#080d18] px-4 pb-10 text-[#dae2fd] md:px-8">
      <div className="mx-auto max-w-6xl space-y-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><PlugZap className="h-4 w-4 text-[#4edea3]" /> Phone providers &amp; do-not-call</h2>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
        </header>
        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
        {shownUrl && <div className="rounded-xl border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3 text-xs text-[#f6d28b]">
          <p className="font-semibold">Webhook URL (shown once — paste it into your provider now)</p>
          <div className="mt-2 flex flex-wrap items-center gap-2"><code className="break-all rounded bg-[#080d18] px-2 py-1 text-white">{shownUrl}</code>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(shownUrl); setNotice('Copied.') }} className="rounded-lg border border-[#f0b44d]/60 px-3 py-1.5 font-bold">Copy</button>
            <button type="button" onClick={() => setShownUrl('')} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-white">I have saved it</button></div>
        </div>}

        {connections !== null && <div className="space-y-4">
          {!secretStorage && <div role="alert" className="rounded-xl border border-[#f0b44d]/40 bg-[#f0b44d]/10 px-4 py-3 text-xs text-[#f6d28b]">The server has no INTEGRATION_ENCRYPTION_KEY, so signing secrets cannot be stored. Providers that need a secret (such as Quo) cannot be connected until an administrator sets it.</div>}
          <h3 className="text-xs font-semibold text-white">Connections</h3>
          {connections.length === 0 ? <p className="text-xs text-[#86948a]">No phone provider connected. Dialing still works through your own phone, and you can log calls by hand.</p> : <ul className="space-y-2">
            {connections.map((c) => <li key={c.id} className="rounded-xl bg-[#080d18] p-3 text-xs text-[#bbcabf]">
              <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-white">{c.label}</span><span>{c.providerLabel}</span><Health connection={c} />{!c.hasSigningSecret && c.provider !== 'google_voice' && c.provider !== 'manual' && <span className="text-[#f0b44d]">no signing secret (URL only)</span>}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void toggle(c)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-white">{c.status === 'disabled' ? 'Enable' : 'Disable'}</button>
                {providers.find((p) => p.id === c.provider)?.capabilities.inboundWebhooks && <>
                  <button type="button" disabled={busy} onClick={() => rotate(c)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-white">Rotate webhook URL</button>
                  <button type="button" disabled={busy} onClick={() => changeSecret(c)} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-white">Change signing secret</button></>}
              </div>
            </li>)}
          </ul>}

          <form onSubmit={create} className="space-y-2 rounded-xl border border-[#222a3d] p-3">
            <h3 className="text-xs font-semibold text-white">Connect a provider</h3>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Provider" className={field} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>{providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
              <input aria-label="Connection name" maxLength={80} placeholder="Name (optional)" className={`${field} min-w-40 flex-1`} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
              {(needsSecret || form.provider === 'generic_webhook') && <input aria-label="Signing secret" type="password" autoComplete="off" required={needsSecret} placeholder={needsSecret ? 'Quo signing secret (whsec_…)' : 'Signing secret (recommended)'} className={`${field} min-w-56 flex-1`} value={form.signingSecret} onChange={(e) => setForm({ ...form, signingSecret: e.target.value })} />}
            </div>
            {provider && <div className="rounded-lg bg-[#080d18] p-3 text-[11px] text-[#bbcabf]">
              <p className="font-semibold text-white">How to set it up</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">{provider.setupSteps.map((step) => <li key={step}>{step}</li>)}</ol>
              <p className="mt-2 font-semibold text-white">Limits</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{provider.limitations.map((limit) => <li key={limit}>{limit}</li>)}</ul>
              <p className="mt-2 text-[#86948a]">{provider.verification === 'documented' ? 'Built to the provider’s public documentation; confirm with a real test call.' : provider.verification === 'partially_documented' ? 'Only partly documented by the provider; confirm field names with a real test call.' : 'No connection to verify.'}</p>
            </div>}
            <button disabled={busy || (needsSecret && !secretStorage)} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40">{busy ? 'Saving…' : 'Create connection'}</button>
          </form>
        </div>}

        <div className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold text-white"><PhoneOff className="h-3.5 w-3.5" /> Do-not-call list</h3>
          <form onSubmit={addDnc} className="flex flex-wrap gap-2">
            <input aria-label="Phone number to block" required placeholder="+15551234567" className={`${field} w-44`} value={dncForm.phone} onChange={(e) => setDncForm({ ...dncForm, phone: e.target.value })} />
            <input aria-label="Reason" maxLength={300} placeholder="Reason (optional)" className={`${field} min-w-48 flex-1`} value={dncForm.reason} onChange={(e) => setDncForm({ ...dncForm, reason: e.target.value })} />
            <button disabled={busy} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white disabled:opacity-50">Add number</button>
          </form>
          {dnc.length === 0 ? <p className="text-xs text-[#86948a]">No blocked numbers.</p> : <ul className="space-y-1.5">
            {dnc.map((entry) => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080d18] px-3 py-2 text-xs text-[#bbcabf]">
              <span><span className="font-mono text-white">{entry.phoneE164}</span>{entry.reason ? ` — ${entry.reason}` : ''} <span className="text-[#86948a]">added {new Date(entry.createdAt).toLocaleDateString()}</span></span>
              {connections !== null && <button type="button" disabled={busy} onClick={() => removeDnc(entry)} className="rounded-lg border border-red-400/40 px-2 py-1 text-red-200">Remove</button>}
            </li>)}
          </ul>}
          <p className="text-[10px] text-[#86948a]">Blocked numbers cannot be dialed. Only people who manage integrations can remove a number.</p>
        </div>
      </div>
    </section>
  )
}
