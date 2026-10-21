import { useEffect, useState } from 'react'
import { comms, useLive } from '../employee/live/liveApi'
import { desktopAlertsOn, setDesktopAlerts } from './desktopAlerts'

interface Row { id: string; label: string; description: string; locked: boolean; inApp: boolean; push: boolean; email: boolean }

const WAYS: Array<{ key: 'inApp' | 'push' | 'email'; label: string; hint: string }> = [
  { key: 'inApp', label: 'In the app', hint: 'The inbox and the bell' },
  { key: 'push', label: 'On my phone', hint: 'Push notification (needs the phone app)' },
  { key: 'email', label: 'By email', hint: 'For notices that are also emailed' },
]

/** Turn each kind of notice on or off, separately for the app, the phone and email. Saved as soon as a switch is flicked. */
export function NotificationSettings({ workspaceId }: { workspaceId: string }) {
  const prefs = useLive(() => comms<{ categories: Row[] }>(workspaceId, '/notification-preferences'), [workspaceId], 300_000)
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [desktop, setDesktop] = useState(desktopAlertsOn())
  const [desktopMessage, setDesktopMessage] = useState('')
  useEffect(() => { if (prefs.data) setRows(prefs.data.categories) }, [prefs.data])

  const toggle = async (row: Row, key: 'inApp' | 'push' | 'email') => {
    const value = !row[key]
    const before = rows
    // Show the change at once; put it back if the server says no.
    setRows(rows.map((r) => (r.id === row.id ? { ...r, [key]: value, ...(key === 'inApp' && !value ? { push: false } : {}) } : r)))
    setError(''); setSaved(false)
    try {
      const result = await comms<{ categories: Row[] }>(workspaceId, '/notification-preferences', { method: 'PUT', body: { categories: { [row.id]: { [key]: value, ...(key === 'inApp' && !value ? { push: false } : {}) } } } })
      setRows(result.categories); setSaved(true)
    } catch (e) { setRows(before); setError(e instanceof Error ? e.message : 'Could not save') }
  }

  const toggleDesktop = async () => {
    setDesktopMessage('')
    const result = await setDesktopAlerts(!desktop)
    setDesktop(result.on)
    if (result.message) setDesktopMessage(result.message)
  }

  return (
    <section aria-label="Notification settings" className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-white">Notification settings</h3>
        <p className="text-xs text-[#86948a]">Choose what you hear about and how. Changes are saved as you make them and apply to this company only.</p>
      </div>
      {prefs.error && <p role="alert" className="text-xs text-red-300">{prefs.error}</p>}
      {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-2 text-xs text-red-200">{error}</p>}
      <div className="overflow-x-auto rounded-xl border border-[#222a3d]">
        <table className="w-full min-w-[34rem] text-left text-xs">
          <thead className="bg-[#0a1220] text-[10px] uppercase tracking-wider text-[#86948a]">
            <tr><th className="px-3 py-2">Kind of notice</th>{WAYS.map((w) => <th key={w.key} className="px-3 py-2 text-center" title={w.hint}>{w.label}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-[#222a3d]">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2"><div className="font-semibold text-white">{r.label}</div><div className="text-[11px] text-[#86948a]">{r.description}</div></td>
                {WAYS.map((w) => {
                  const forced = r.locked && w.key === 'inApp'
                  const off = w.key === 'push' && !r.inApp
                  return (
                    <td key={w.key} className="px-3 py-2 text-center">
                      <button type="button" role="switch" aria-checked={r[w.key]} aria-label={`${r.label}: ${w.label}`} disabled={forced || off} onClick={() => void toggle(r, w.key)}
                        className={`inline-flex h-5 w-9 items-center rounded-full border transition ${r[w.key] ? 'border-[#4edea3] bg-[#4edea3]/30' : 'border-[#2b3851] bg-[#131b2e]'} ${forced || off ? 'opacity-50' : ''}`}>
                        <span className={`h-3.5 w-3.5 rounded-full bg-white transition ${r[w.key] ? 'translate-x-4' : 'translate-x-1'}`} />
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {saved && <p role="status" className="text-xs text-[#4edea3]">Saved.</p>}
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#222a3d] p-3">
        <div><div className="text-xs font-semibold text-white">Alerts on this computer</div><div className="text-[11px] text-[#86948a]">Show a pop-up from your browser when something new arrives, even when this tab is in the background.</div>{desktopMessage && <div role="status" className="mt-1 text-[11px] text-[#f0b44d]">{desktopMessage}</div>}</div>
        <button type="button" role="switch" aria-checked={desktop} aria-label="Alerts on this computer" onClick={() => void toggleDesktop()} className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${desktop ? 'border-[#4edea3] bg-[#4edea3]/30' : 'border-[#2b3851] bg-[#131b2e]'}`}>
          <span className={`h-3.5 w-3.5 rounded-full bg-white transition ${desktop ? 'translate-x-4' : 'translate-x-1'}`} />
        </button>
      </div>
    </section>
  )
}
