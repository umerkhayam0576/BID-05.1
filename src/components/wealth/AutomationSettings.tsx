import { useCallback, useEffect, useState } from 'react'

interface Param { name: string; label: string; min: number; max: number; integer?: boolean }
interface Row { key: string; label: string; description: string; enabled: boolean; customised: boolean; defaults: Record<string, number>; params: Record<string, number>; specs: Param[] }

async function call<T>(url: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-28 rounded-lg border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'

/** Switch automations on or off and change their numbers. Changes apply on the next scan; nothing needs deploying. */
export function AutomationSettings({ workspaceId }: { workspaceId: string }) {
  const [rows, setRows] = useState<Row[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const q = `workspaceId=${encodeURIComponent(workspaceId)}`

  const load = useCallback(async () => {
    try {
      const r = await call<{ automations: Row[]; canEdit: boolean }>(`/api/automations?${q}`)
      setRows(r.automations)
      setCanEdit(r.canEdit); setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load') }
  }, [q])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }

  return (
    <section className={card} aria-label="Automations">
      <h3 className="mb-1 text-xs font-semibold text-white">Automations</h3>
      <p className="mb-3 text-xs text-[#bbcabf]">Switch each automation on or off and change its numbers here. Changes apply from the next scan (within a minute). No update to the app is needed.</p>
      {error && <p role="alert" className="mb-2 text-xs text-red-300">{error}</p>}
      {notice && <p role="status" className="mb-2 text-xs text-[#8ff0bf]">{notice}</p>}
      {rows.length === 0 && !error && <p className="text-sm text-[#86948a]">Loading…</p>}
      <ul className="space-y-3">{rows.map((a) => {
        const specs = a.specs
        const values = draft[a.key] ?? {}
        const show = (name: string) => values[name] ?? String(a.params[name])
        return (
          <li key={a.key} className="rounded-xl border border-[#222a3d] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-white">{a.label} <span className={a.enabled ? 'text-[#8ff0bf]' : 'text-[#f0b44d]'}>{a.enabled ? 'on' : 'off'}</span>{a.customised ? '' : ' · defaults'}</p>
              {canEdit && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/automations/${a.key}`, 'PUT', { workspaceId, enabled: !a.enabled }); return `${a.label} turned ${a.enabled ? 'off' : 'on'}.` })}>{a.enabled ? 'Turn off' : 'Turn on'}</button>}
            </div>
            <p className="mt-1 text-[#bbcabf]">{a.description}</p>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              {specs.map((s) => (
                <label key={s.name} className="flex flex-col gap-1">{s.label}
                  <input type="number" inputMode="decimal" min={s.min} max={s.max} step={s.integer ? 1 : 'any'} disabled={!canEdit} className={input} value={show(s.name)} onChange={(e) => setDraft({ ...draft, [a.key]: { ...values, [s.name]: e.target.value } })} />
                </label>))}
              {canEdit && (<>
                <button type="button" disabled={busy} className={primary} onClick={() => void act(async () => {
                  const params: Record<string, number> = {}
                  for (const s of specs) params[s.name] = Number(show(s.name))
                  await call(`/api/automations/${a.key}`, 'PUT', { workspaceId, params })
                  setDraft({ ...draft, [a.key]: {} })
                  return `${a.label} saved.`
                })}>Save</button>
                {a.customised && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(`/api/automations/${a.key}`, 'DELETE', { workspaceId }); setDraft({ ...draft, [a.key]: {} }); return `${a.label} is back to the defaults.` })}>Use defaults</button>}
              </>)}
            </div>
          </li>)
      })}</ul>
      {!canEdit && rows.length > 0 && <p className="mt-2 text-xs text-[#86948a]">You can view these settings. Changing them needs governance rights.</p>}
    </section>
  )
}
