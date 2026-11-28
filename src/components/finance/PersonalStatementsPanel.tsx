import { useState } from 'react'
import { useLive } from '../employee/live/liveApi'

interface Delivery { status: 'queued' | 'sent' | 'failed' }
interface Statement { id: string; period: string; label: string; hash: string; deliveries: Record<string, Delivery>; totals: Array<{ currency: string; income: string; spending: string; saved: string; netWorth: string }> }
interface Payload { emailConfigured: boolean; settings: { enabled: boolean; sendDay: number; extraRecipients: string[]; passwordSet: boolean; passwordAvailable: boolean }; recipients: string[]; statements: Statement[] }

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white'
const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7) }

async function call<T>(path: string, method: 'GET' | 'POST' | 'PUT', body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/personal-finance/statements${path}`, {
    method, credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

function deliveryText(s: Statement) {
  const all = Object.values(s.deliveries ?? {})
  if (!all.length) return 'Not sent yet'
  const sent = all.filter((d) => d.status === 'sent').length
  const failed = all.filter((d) => d.status === 'failed').length
  return [sent ? `Sent to ${sent}` : '', all.length - sent - failed ? `${all.length - sent - failed} waiting` : '', failed ? `${failed} failed` : ''].filter(Boolean).join(', ')
}

/** Your own monthly statements: a saved copy of each month of your personal money, emailed to you (and any address you add). Only you can see them. */
export function PersonalStatementsPanel() {
  const live = useLive(() => call<Payload>('', 'GET'), [], 60_000)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [extra, setExtra] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const data = live.data
  if (live.loading && !data) return <p className="text-xs text-[#9aa7c0]">Loading your monthly statements…</p>
  if (!data) return null

  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(''); setNote('')
    try { setNote(await work()); await live.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong') } finally { setBusy(false) }
  }
  const sendMonth = (period: string) => act(async () => {
    const r = await call<{ queued: number; madeNow: boolean }>('/send', 'POST', { period })
    return r.queued ? `${r.madeNow ? 'Statement made and ' : 'Statement '}queued for ${r.queued} address${r.queued === 1 ? '' : 'es'}.` : 'There is nobody to send it to.'
  })
  const save = (body: Record<string, unknown>) => act(async () => { await call('/settings', 'PUT', body); return 'Saved.' })
  const s = data.settings
  const extraText = extra ?? s.extraRecipients.join(', ')

  return (
    <section className="mt-8 space-y-4 border-t border-[#2b3851] pt-6" aria-label="Monthly statements">
      <header>
        <h3 className="text-base font-semibold text-white">Monthly statements</h3>
        <p className="text-xs text-[#9aa7c0]">Each finished month of your personal money is saved and emailed to you as a PDF and a spreadsheet, so you always hold a copy outside the app. Only you can see these. Accounts and money in and out are exact for the month; what you own and owe is as recorded on the day the statement is made.</p>
      </header>
      {!data.emailConfigured && <p role="status" className="rounded-lg border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3 text-xs text-[#f0b44d]">Email is not set up on the server yet, so statements are made but wait to be sent.</p>}
      {error && <p role="alert" className="rounded-lg border border-[#ffb4ab]/40 bg-[#ffb4ab]/10 p-3 text-xs text-[#ffb4ab]">{error}</p>}
      {note && <p role="status" className="rounded-lg border border-[#4edea3]/40 bg-[#4edea3]/10 p-3 text-xs text-[#4edea3]">{note}</p>}
      <div className="flex flex-wrap items-center gap-3 text-xs text-[#bbcabf]">
        <span>Goes to: <strong className="text-white">{data.recipients.length ? data.recipients.join(', ') : 'nobody yet'}</strong></span>
        <button type="button" disabled={busy} onClick={() => sendMonth(lastMonth())} className="ml-auto rounded-lg bg-[#4edea3] px-3 py-2 font-semibold text-[#0b1326] disabled:opacity-50">Send last month&apos;s statement now</button>
      </div>
      {data.statements.length === 0 ? <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">No statements yet. The first one is made at the start of next month, or send last month&apos;s now.</p> : (
        <div className="overflow-auto rounded-lg border border-[#2b3851]">
          <table className="w-full min-w-max text-left text-xs">
            <thead className="bg-[#131b2e] text-[10px] uppercase tracking-wider text-[#9aa7c0]"><tr><th className="px-3 py-2">Month</th><th className="px-3 py-2 text-right">Money in</th><th className="px-3 py-2 text-right">Money out</th><th className="px-3 py-2 text-right">Saved</th><th className="px-3 py-2 text-right">Net worth</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Fingerprint</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-[#2b3851]">
              {data.statements.map((st) => (
                <tr key={st.id}>
                  <td className="px-3 py-2 text-white">{st.label}</td>
                  {(['income', 'spending', 'saved', 'netWorth'] as const).map((k) => <td key={k} className="px-3 py-2 text-right tabular-nums text-[#dae2fd]">{st.totals.length ? st.totals.map((t) => <div key={t.currency}>{t[k]} {t.currency}</div>) : '—'}</td>)}
                  <td className="px-3 py-2 text-[#bbcabf]">{deliveryText(st)}</td>
                  <td className="px-3 py-2 font-mono text-[10px] text-[#9aa7c0]" title={st.hash}>{st.hash.slice(0, 12)}…</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <a className="mr-3 text-[#4edea3]" href={`/api/personal-finance/statements/${st.id}/pdf`} download>PDF</a>
                    <a className="mr-3 text-[#4edea3]" href={`/api/personal-finance/statements/${st.id}/csv`} download>CSV</a>
                    <button type="button" disabled={busy} onClick={() => sendMonth(st.period)} className="text-[#4edea3] disabled:opacity-50">Send again</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="grid gap-3 rounded-lg border border-[#2b3851] bg-[#131b2e] p-4 text-xs sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault()
        void save({ extraRecipients: extraText.split(/[,\s;]+/).filter(Boolean), ...(password ? { pdfPassword: password } : {}) }).then(() => { setExtra(null); setPassword('') })
      }}>
        <label className="flex items-center gap-2 text-[#dae2fd] sm:col-span-2"><input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} />Email me a statement every month</label>
        <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Send on day of the month (1 to 28)
          <select aria-label="Day of the month" className={`${field} mt-1 block w-full`} value={s.sendDay} disabled={busy} onChange={(e) => void save({ sendDay: Number(e.target.value) })}>{Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}</select>
        </label>
        <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Extra addresses (up to 5, separated by commas)
          <input aria-label="Extra addresses" className={`${field} mt-1 block w-full`} value={extraText} onChange={(e) => setExtra(e.target.value)} placeholder="me@personal.com" />
        </label>
        <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0] sm:col-span-2">PDF password {s.passwordSet ? '(one is set; type a new one to change it)' : '(optional)'}
          <input aria-label="PDF password" type="password" autoComplete="new-password" className={`${field} mt-1 block w-full`} value={password} onChange={(e) => setPassword(e.target.value)} disabled={!s.passwordAvailable} placeholder={s.passwordAvailable ? '8 or more characters' : 'The server cannot store a password yet'} />
          <span className="mt-1 block normal-case tracking-normal text-[#667085]">With a password the PDF is protected and the plain spreadsheet is not attached (the PDF holds every transaction).</span>
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <button type="submit" disabled={busy} className="rounded-lg bg-[#4edea3] px-3 py-2 font-semibold text-[#0b1326] disabled:opacity-50">Save addresses and password</button>
          {s.passwordSet && <button type="button" disabled={busy} onClick={() => void save({ pdfPassword: null })} className="rounded-lg border border-[#2b3851] px-3 py-2 text-[#dae2fd]">Remove password</button>}
        </div>
      </form>
    </section>
  )
}
