import { useState } from 'react'
import { Download, Mail, Send } from 'lucide-react'
import { useLive } from '../employee/live/liveApi'
import { projectFileUrl } from './projectsApi'

interface FileRow { deliverableId: string; title: string; status: string; version: number; deliveredAt: string | null; projectName: string; projectNumber: string | null; fileName: string; sizeBytes: number | null; canEmail: boolean }
interface Account { id: string; provider: 'google' | 'microsoft'; accountEmail: string; features: string[]; status: string }
interface Provider { id: 'google' | 'microsoft'; label: string; configured: boolean }
interface Summary { currency: string; invoiced: string; paid: string; outstanding: string; overdue: string }
interface Invoice { id: string; number: string; issueDate: string; dueDate: string | null; projectName: string | null; currency: string; total: string; paid: string; balance: string; status: string; overdue: boolean; payLinks: Array<{ id: string; label: string | null; url: string; amount: string | null }> }
interface Payment { id: string; invoiceNumber: string | null; amount: string; currency: string; date: string; method: string | null; reference: string | null }

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const button = 'inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs font-semibold text-[#dae2fd] hover:border-[#4edea3] disabled:opacity-50'
const primary = 'inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-bold text-[#003824] disabled:opacity-50'

async function call<T>(path: string, workspaceId: string, body?: Record<string, unknown>): Promise<T> {
  const url = body ? path : `${path}${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}`
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', credentials: 'include', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload = await response.json().catch(() => null) as { error?: string } | null
  if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/
const recipientsOf = (text: string) => { const parts = text.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean); return { good: [...new Set(parts.filter((p) => EMAIL.test(p)))], bad: parts.filter((p) => !EMAIL.test(p)) } }
const amount = (value: string, currency: string) => `${currency} ${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const size = (bytes: number | null) => (bytes === null ? '' : bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`)

/** Everything delivered to the client in one place; open it, or send it on to their own people from their own Gmail or Outlook. */
export function ClientFiles({ workspaceId }: { workspaceId: string }) {
  const files = useLive(() => call<{ files: FileRow[]; companyMail: boolean }>('/api/client-portal/files', workspaceId), [workspaceId], 15_000)
  const accounts = useLive(() => call<{ accounts: Account[] }>('/api/connected-apps', workspaceId).catch(() => ({ accounts: [] as Account[] })), [workspaceId], 30_000)
  const providers = useLive(() => call<{ providers: Provider[] }>('/api/connected-apps/providers', workspaceId).catch(() => ({ providers: [] as Provider[] })), [workspaceId], 600_000)
  const history = useLive(() => call<{ sent: Array<{ id: string; sentAt: string; fileName: string; to: string[] }> }>('/api/client-portal/files/sent', workspaceId).catch(() => ({ sent: [] })), [workspaceId], 60_000)
  const [openId, setOpenId] = useState<string | null>(null)
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const [via, setVia] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const usable = (accounts.data?.accounts ?? []).filter((a) => a.status === 'active' && a.features.includes('email'))
  const chosen = via || usable[0]?.id || 'company'
  const recipients = recipientsOf(to)
  const list = files.data?.files ?? []

  const connect = async (provider: 'google' | 'microsoft') => {
    setBusy(`c${provider}`); setError(''); setMessage('')
    try {
      const { authorizeUrl } = await call<{ authorizeUrl: string }>('/api/connected-apps/connect', workspaceId, { provider, features: ['email'] })
      window.open(authorizeUrl, '_blank', 'noopener')
      setMessage('Finish signing in in the new tab, then come back here. Your account appears below within a few seconds.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start the connection') } finally { setBusy('') }
  }
  const disconnect = async (id: string) => {
    setBusy(`d${id}`); setError('')
    try { await call(`/api/connected-apps/${id}/disconnect`, workspaceId, {}); await accounts.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Could not disconnect') } finally { setBusy('') }
  }
  const send = async (f: FileRow) => {
    setBusy(`s${f.deliverableId}`); setError(''); setMessage('')
    try {
      const sent = await call<{ from: string; to: string[] }>('/api/client-portal/files/share', workspaceId, { deliverableId: f.deliverableId, to: recipients.good, message: text, ...(chosen !== 'company' ? { accountId: chosen } : {}) })
      setMessage(`Sent to ${sent.to.join(', ')} from ${sent.from}.`); setOpenId(null); setTo(''); setText(''); void history.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the file') } finally { setBusy('') }
  }

  return (
    <section aria-label="Files delivered to you" className="space-y-3">
      <h3 className="text-sm font-semibold text-white">Files delivered to you</h3>
      {message && <p role="status" className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 p-2 text-xs text-[#4edea3]">{message}</p>}
      {(error || files.error) && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-2 text-xs text-red-200">{error || files.error}</p>}
      {!files.loading && list.length === 0 && <p className="text-xs text-[#86948a]">Nothing has been delivered yet. New deliveries appear here and arrive in your email.</p>}
      {list.map((f) => (
        <article key={f.deliverableId} className="rounded-xl border border-[#222a3d] bg-[#0b1326] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="text-sm font-semibold text-white">{f.title}</p><p className="text-[11px] text-[#86948a]">{f.projectName}{f.projectNumber ? ` (${f.projectNumber})` : ''} · version {f.version}{f.deliveredAt ? ` · ${f.deliveredAt.slice(0, 10)}` : ''} · {f.fileName} {size(f.sizeBytes)}</p></div>
            <div className="flex gap-2">
              <a className={button} href={projectFileUrl(workspaceId, f.deliverableId, f.version)} download><Download className="h-3.5 w-3.5" />Download</a>
              {f.canEmail && <button type="button" className={primary} onClick={() => { setOpenId(openId === f.deliverableId ? null : f.deliverableId); setError(''); setMessage('') }}><Send className="h-3.5 w-3.5" />Send by email</button>}
            </div>
          </div>
          {openId === f.deliverableId && (
            <div className="mt-3 grid gap-2">
              <input aria-label="Send to" className={field} placeholder="name@company.com, other@company.com" value={to} onChange={(e) => setTo(e.target.value)} />
              <textarea aria-label="Message" className={field} rows={3} placeholder="Message (optional)" value={text} onChange={(e) => setText(e.target.value)} />
              {usable.length > 0 ? (
                <label className="flex items-center gap-2 text-[11px] text-[#86948a]">Send from
                  <select aria-label="Send from" className={field} value={chosen} onChange={(e) => setVia(e.target.value)}>
                    {usable.map((a) => <option key={a.id} value={a.id}>{a.accountEmail}</option>)}
                    {files.data?.companyMail && <option value="company">Company mail (replies come to you)</option>}
                  </select>
                </label>
              ) : files.data?.companyMail ? <p className="text-[11px] text-[#86948a]">It will go through the company's mail with your address as the reply address. Connect your own email below to send from your own mailbox.</p>
                : <p className="text-[11px] text-[#f0b44d]">Connect your Gmail or Outlook below to send files from your own mailbox.</p>}
              {recipients.bad.length > 0 && <p className="text-[11px] text-[#f0b44d]">Not an email address: {recipients.bad.join(', ')}</p>}
              <div><button type="button" className={primary} disabled={!recipients.good.length || recipients.bad.length > 0 || busy === `s${f.deliverableId}` || (usable.length === 0 && !files.data?.companyMail)} onClick={() => void send(f)}><Mail className="h-3.5 w-3.5" />Send file</button></div>
            </div>
          )}
        </article>
      ))}
      {(history.data?.sent ?? []).length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold text-white">Sent by you</p>
          <ul className="space-y-1 text-xs">{history.data!.sent.slice(0, 20).map((s) => <li key={s.id} className="rounded-lg border border-[#222a3d] px-3 py-1.5">{s.fileName} <span className="text-[#86948a]">to {s.to.join(', ')} · {s.sentAt.slice(0, 10)}</span></li>)}</ul>
        </div>
      )}
      <div className="rounded-xl border border-[#222a3d] p-3">
        <p className="text-xs font-semibold text-white">Your email</p>
        <p className="mb-2 text-[11px] text-[#86948a]">Connect your own Gmail or Outlook so the files you send on come from you. Refay Management can send as you but cannot read your mail.</p>
        {(accounts.data?.accounts ?? []).map((a) => (
          <div key={a.id} className="mb-1 flex items-center justify-between gap-2 text-xs text-[#dae2fd]"><span>{a.provider === 'google' ? 'Gmail' : 'Outlook'}: {a.accountEmail}{a.status !== 'active' ? ' (needs reconnecting)' : ''}</span><button type="button" className={button} disabled={busy === `d${a.id}`} onClick={() => void disconnect(a.id)}>Disconnect</button></div>
        ))}
        <div className="mt-2 flex flex-wrap gap-2">
          {(providers.data?.providers ?? []).map((p) => <button key={p.id} type="button" className={button} disabled={!p.configured || busy === `c${p.id}`} onClick={() => void connect(p.id)}>Connect {p.id === 'google' ? 'Gmail' : 'Outlook'}{!p.configured ? ' (not set up yet)' : ''}</button>)}
          <button type="button" className={button} onClick={() => void accounts.reload()}>Refresh</button>
        </div>
      </div>
    </section>
  )
}

/** The client's own money with the company: invoices, what is paid, what is still owed and what is late. */
export function ClientMoney({ workspaceId }: { workspaceId: string }) {
  const data = useLive(() => call<{ summary: Summary[]; invoices: Invoice[]; payments: Payment[] }>('/api/client-portal/finance', workspaceId), [workspaceId], 30_000)
  const d = data.data
  return (
    <section aria-label="Invoices and payments" className="space-y-3">
      <h3 className="text-sm font-semibold text-white">Invoices and payments</h3>
      {data.error && <p role="alert" className="text-xs text-red-300">{data.error}</p>}
      {d && d.invoices.length === 0 && <p className="text-xs text-[#86948a]">No invoices yet. When the company sends you an invoice it appears here.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {d?.summary.map((s) => (
          <div key={s.currency} className="rounded-xl border border-[#222a3d] bg-[#0b1326] p-3 text-xs">
            <p className="font-semibold text-white">{s.currency}</p>
            <p className="flex justify-between text-[#86948a]">Invoiced<span className="text-white">{amount(s.invoiced, s.currency)}</span></p>
            <p className="flex justify-between text-[#86948a]">Paid<span className="text-white">{amount(s.paid, s.currency)}</span></p>
            <p className="flex justify-between text-[#86948a]">Still to pay<span className="font-bold text-[#4edea3]">{amount(s.outstanding, s.currency)}</span></p>
            {Number(s.overdue) > 0 && <p className="mt-1 text-[#f0b44d]">{amount(s.overdue, s.currency)} is past its due date.</p>}
          </div>
        ))}
      </div>
      {d && d.invoices.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[#222a3d]">
          <table className="w-full min-w-[34rem] text-left text-xs">
            <thead className="bg-[#0a1220] text-[10px] uppercase tracking-wider text-[#86948a]"><tr><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Project</th><th className="px-3 py-2">Due</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2 text-right">To pay</th><th className="px-3 py-2">Status</th></tr></thead>
            <tbody className="divide-y divide-[#222a3d]">
              {d.invoices.map((i) => (
                <tr key={i.id}><td className="px-3 py-2 text-white">{i.number}<div className="text-[10px] text-[#86948a]">issued {i.issueDate}</div></td><td className="px-3 py-2">{i.projectName ?? ''}</td><td className="px-3 py-2">{i.dueDate ?? ''}</td><td className="px-3 py-2 text-right">{amount(i.total, i.currency)}</td><td className="px-3 py-2 text-right">{amount(i.balance, i.currency)}{i.payLinks.map((l) => <a key={l.id} href={l.url} target="_blank" rel="noopener noreferrer" className={`${primary} mt-1 flex justify-center`}>{l.label || 'Pay now'}{l.amount ? ` · ${amount(l.amount, i.currency)}` : ''}</a>)}</td><td className={`px-3 py-2 font-semibold ${i.status === 'paid' ? 'text-[#4edea3]' : i.overdue ? 'text-red-300' : ''}`}>{i.status === 'paid' ? 'paid' : i.overdue ? 'overdue' : i.status.replace(/_/g, ' ')}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d && d.payments.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold text-white">Payments received</p>
          <ul className="space-y-1 text-xs">{d.payments.map((p) => <li key={p.id} className="flex justify-between rounded-lg border border-[#222a3d] px-3 py-1.5"><span>{p.invoiceNumber ?? 'Payment'} · {p.date}{p.method ? ` · ${p.method.replace(/_/g, ' ')}` : ''}{p.reference ? ` · ${p.reference}` : ''}</span><span className="font-semibold text-[#4edea3]">{amount(p.amount, p.currency)}</span></li>)}</ul>
        </div>
      )}
      <p className="text-[11px] text-[#86948a]">Where an invoice shows a Pay now button, it opens a secure payment page. Once the payment is confirmed it appears here. Otherwise, please pay using the details on your invoice.</p>
    </section>
  )
}
