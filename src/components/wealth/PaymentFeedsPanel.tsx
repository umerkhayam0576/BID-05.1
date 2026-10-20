import { useCallback, useEffect, useState } from 'react'
import { Landmark } from 'lucide-react'

interface Provider { id: string; name: string; webhook: boolean; summary: string; status: string }
interface Connection { id: string; provider: string; label: string; status: string; lastEventAt: string | null; lastError: string | null; receivesWebhooks: boolean; defaultAccountId: string | null }
interface Movement {
  id: string; provider: string; connectionLabel: string; externalId: string; direction: 'in' | 'out'; kind: string; amount: string; feeAmount: string; currency: string; status: string; method: string | null
  counterpartyName: string | null; reference: string | null; description: string | null; occurredAt: string; source: string; matchState: string; invoiceNumber: string | null
  paymentRequest: { id: string; payee: string; status: string } | null; approval: string | null
  suggestion: { kind: 'invoice'; invoiceNumber: string; why: string } | { kind: 'payment_request'; paymentRequestId: string; payee: string; why: string } | null
}
interface Summary { currency: string; moneyIn: string; moneyOut: string; unmatched: number }
interface Account { id: string; name: string; currency: string; currentBalance: string }
interface RecordData {
  movement: { amount: string; feeAmount: string; currency: string; direction: string; status: string; counterpartyName: string | null; reference: string | null; description: string | null; occurredAt: string }
  howPaid: { provider: string; connection: string; method: string | null; source: string; providerReference: string; receivedHereAt: string; feeReported: boolean; evidenceHash: string | null }
  howApproved: { kind: string; note?: string | null; invoiceNumber?: string; invoiceStatus?: string; payee?: string; purpose?: string; requestStatus?: string; approval?: { title: string; requestedBy: { name: string }; requestedAt: string; decidedAt: string | null; policy: { name: string; version: number; mode: string }; stages: Array<{ name: string; required: number; approvers: Array<{ name: string; decision: string | null; decidedAt: string | null; comment: string | null }> }> } | null }
  handledBy: { name: string | null; at: string; note: string | null } | null
  ledger: { memo: string; date: string; lines: Array<{ account: string; debit: string; credit: string }> } | null
  auditTrail: Array<{ sequence: number | null; at: string; action: string; by: string | null; role: string | null; reason: string | null }>
}
interface SetupResult { webhookUrlPath: string | null; signingSecret: string | null }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/payment-feeds${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const e = new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`) as Error & { details?: unknown }
    if (payload && typeof payload === 'object' && 'errors' in payload) e.details = (payload as { errors: unknown }).errors
    throw e
  }
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const money = (a: string, c: string) => `${c} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
const label = (v: string) => v.replace(/_/g, ' ')
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')
const APPROVAL_LABEL: Record<string, string> = { approved_request: 'approved payment request', none_on_record: 'no approval on record', ignored: 'ignored', pending_review: 'waiting for finance' }

/** The company's payment and bank activity: where each movement came from, how it was paid, who handled it and how it was approved. */
export function PaymentFeedsPanel({ workspaceId }: { workspaceId: string }) {
  const [providers, setProviders] = useState<Provider[]>([])
  const [storageOk, setStorageOk] = useState(true)
  const [connections, setConnections] = useState<Connection[]>([])
  const [canManage, setCanManage] = useState(false)
  const [canHandle, setCanHandle] = useState(false)
  const [movements, setMovements] = useState<Movement[]>([])
  const [summary, setSummary] = useState<Summary[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [filters, setFilters] = useState({ state: '', direction: '' })
  const [denied, setDenied] = useState(false)
  const [error, setError] = useState('')
  const [lineErrors, setLineErrors] = useState<Array<{ line: number; message: string }>>([])
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<SetupResult | null>(null)
  const [newConn, setNewConn] = useState({ provider: 'generic_webhook', label: '', secret: '', defaultAccountId: '' })
  const [imp, setImp] = useState({ connectionId: '', csv: '', defaultCurrency: '' })
  const [record, setRecord] = useState<RecordData | null>(null)
  const [handling, setHandling] = useState<string | null>(null)
  const [form, setForm] = useState({ action: 'other_income', accountId: '', invoiceNumber: '', paymentRequestId: '', note: '' })
  const [auditResult, setAuditResult] = useState('')

  const load = useCallback(async () => {
    try {
      const p = await call<{ secretStorageAvailable: boolean; providers: Provider[] }>(workspaceId, '/providers')
      setProviders(p.providers); setStorageOk(p.secretStorageAvailable)
      const c = await call<{ canManage: boolean; canHandle: boolean; connections: Connection[] }>(workspaceId, '/connections')
      setConnections(c.connections); setCanManage(c.canManage); setCanHandle(c.canHandle)
      // Accounts first: the Handle action needs them, and it must never be offered before they are known.
      if (c.canHandle) {
        const response = await fetch(`/api/finance/company/accounts?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } })
        const payload = await response.json().catch(() => [])
        setAccounts(Array.isArray(payload) ? payload.filter((a: Account & { status?: string }) => a.status === undefined || a.status === 'active') : [])
      }
      const query = new URLSearchParams({ limit: '100', ...(filters.state ? { state: filters.state } : {}), ...(filters.direction ? { direction: filters.direction } : {}) })
      const summaryData = await call<{ byCurrency: Summary[] }>(workspaceId, '/summary')
      const list = await call<{ movements: Movement[] }>(workspaceId, `/movements?${query}`)
      setSummary(summaryData.byCurrency)
      setMovements(list.movements)
      setError('')
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not load payments'
      if (message.startsWith('Permission denied')) setDenied(true); else setError(message)
    }
  }, [workspaceId, filters])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice(''); setLineErrors([])
    try { setNotice(await fn()) } catch (e) {
      setError(e instanceof Error ? e.message : 'The action failed')
      const details = (e as { details?: unknown }).details
      if (Array.isArray(details)) setLineErrors(details as Array<{ line: number; message: string }>)
    } finally { setBusy(false); await load() }
  }
  const open = async (id: string) => { setRecord(null); try { setRecord(await call<RecordData>(workspaceId, `/movements/${id}/record`)) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the record') } }

  if (denied) return <p className="text-sm text-[#bbcabf]">The money history is open to finance staff and to the company&apos;s partners. Your role does not include it.</p>

  const provider = providers.find((p) => p.id === newConn.provider)
  const needsSecret = newConn.provider === 'stripe' || newConn.provider === 'airwallex'
  const importable = connections.filter((c) => c.status === 'active')

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Landmark className="h-4 w-4 text-[#4edea3]" /> Payments &amp; bank feeds</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}{lineErrors.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs">{lineErrors.slice(0, 10).map((l) => <li key={l.line}>Line {l.line}: {l.message}</li>)}</ul>}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">Every payment or bank line that reaches this company is stored here as evidence, once. It reaches the books only when finance matches or records it, and each step is written to the tamper-evident audit trail. Partners and finance can open any movement to see how it was paid, who handled it and how it was approved. This system records money; it never moves it.</p>

      <section className={card} aria-label="Totals by currency">
        <h3 className="mb-2 text-xs font-semibold text-white">Totals</h3>
        {summary.length === 0 ? <p className="text-sm text-[#86948a]">No movements yet.</p> : (
          <ul className="grid gap-2 md:grid-cols-3">{summary.map((s) => (
            <li key={s.currency} className="rounded-lg border border-[#222a3d] p-3 text-xs"><strong className="text-white">{s.currency}</strong><br />In {money(s.moneyIn, s.currency)}<br />Out {money(s.moneyOut, s.currency)}<br /><span className={s.unmatched ? 'text-[#f0b44d]' : 'text-[#86948a]'}>{s.unmatched} waiting for finance</span></li>))}</ul>)}
        <p className="mt-2 text-[11px] text-[#86948a]">Different currencies are never added together. Ignored movements are left out.</p>
      </section>

      <section className={card} aria-label="Money history">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-white">Money history</h3>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Filter by state" className="rounded border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-xs text-white" value={filters.state} onChange={(e) => setFilters({ ...filters, state: e.target.value })}><option value="">All states</option><option value="unmatched">Waiting for finance</option><option value="matched">Recorded</option><option value="ignored">Ignored</option></select>
            <select aria-label="Filter by direction" className="rounded border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-xs text-white" value={filters.direction} onChange={(e) => setFilters({ ...filters, direction: e.target.value })}><option value="">In and out</option><option value="in">Money in</option><option value="out">Money out</option></select>
            <a className={btn} href={`/api/payment-feeds/export.csv?workspaceId=${encodeURIComponent(workspaceId)}${filters.state ? `&state=${filters.state}` : ''}${filters.direction ? `&direction=${filters.direction}` : ''}`}>Export CSV</a>
            <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { const r = await call<{ ok: boolean; checked: number; problem: string | null }>(workspaceId, '/audit/verify'); setAuditResult(r.ok ? `Audit trail intact: ${r.checked} events verified.` : `Audit trail problem: ${r.problem}`); return r.ok ? 'The audit trail is intact.' : 'The audit trail has a problem.' })}>Verify audit trail</button>
          </div>
        </div>
        {auditResult && <p className="mb-2 text-xs text-[#8ff0bf]">{auditResult}</p>}
        {movements.length === 0 ? <p className="text-sm text-[#86948a]">Nothing to show.</p> : (
          <ul className="divide-y divide-[#222a3d] text-xs">{movements.map((m) => (
            <li key={m.id} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><strong className={m.direction === 'in' ? 'text-[#4edea3]' : 'text-[#ff9aa5]'}>{m.direction === 'in' ? '+' : '−'}{money(m.amount, m.currency)}</strong> · {new Date(m.occurredAt).toLocaleDateString()} · {m.connectionLabel}{m.method ? ` · ${label(m.method)}` : ''}{m.counterpartyName ? ` · ${m.counterpartyName}` : ''}{m.reference ? ` · ${m.reference}` : ''} · <span className="rounded bg-slate-700/60 px-1.5 py-0.5">{m.matchState === 'unmatched' ? 'waiting for finance' : m.matchState === 'matched' ? 'recorded' : 'ignored'}</span>{m.status !== 'succeeded' && <span className="ml-1 text-[#f0b44d]">{m.status}</span>}{m.invoiceNumber && <span className="ml-1">· invoice {m.invoiceNumber}</span>}{m.approval && <span className="ml-1 text-[#86948a]">· {APPROVAL_LABEL[m.approval] ?? m.approval}</span>}</span>
                <span className="flex gap-2">
                  <button type="button" className={btn} onClick={() => void open(m.id)}>Details</button>
                  {canHandle && m.matchState === 'unmatched' && m.status === 'succeeded' && <button type="button" className={btn} onClick={() => { setHandling(handling === m.id ? null : m.id); setForm({ action: m.suggestion?.kind ?? (m.direction === 'in' ? 'invoice' : 'payment_request'), accountId: accounts.find((a) => a.currency === m.currency)?.id ?? '', invoiceNumber: m.suggestion?.kind === 'invoice' ? m.suggestion.invoiceNumber : (m.reference ?? ''), paymentRequestId: m.suggestion?.kind === 'payment_request' ? m.suggestion.paymentRequestId : '', note: '' }) }}>Handle</button>}
                </span>
              </div>
              {m.suggestion && m.matchState === 'unmatched' && <p className="mt-1 text-[11px] text-[#8ab4ff]" aria-label="Suggested match">Suggested: {m.suggestion.kind === 'invoice' ? `invoice ${m.suggestion.invoiceNumber}` : `approved payment request to ${m.suggestion.payee}`}. {m.suggestion.why}. Check it before recording.</p>}
              {handling === m.id && (
                <form className="mt-2 grid gap-2 rounded-lg border border-[#222a3d] bg-[#0b1220] p-3 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, `/movements/${m.id}/post`, 'POST', { action: form.action, accountId: form.accountId || null, invoiceNumber: form.invoiceNumber || null, paymentRequestId: form.paymentRequestId || null, note: form.note || null }); setHandling(null); return 'Recorded in the books.' }) }}>
                  <select aria-label="What is this" className={input} value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                    {m.direction === 'in' ? <><option value="invoice">Payment of an invoice</option><option value="other_income">Other income</option></> : <><option value="payment_request">Approved payment request</option><option value="expense">Expense without a request</option></>}
                    <option value="ignore">Ignore</option>
                  </select>
                  {form.action !== 'ignore' && form.action !== 'payment_request' && <select aria-label="Company bank account" className={input} value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })} required><option value="">Choose account</option>{accounts.filter((a) => a.currency === m.currency).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currentBalance})</option>)}</select>}
                  {form.action === 'invoice' && <input aria-label="Invoice number" className={input} placeholder="Invoice number" value={form.invoiceNumber} onChange={(e) => setForm({ ...form, invoiceNumber: e.target.value })} required />}
                  {form.action === 'payment_request' && <input aria-label="Payment request id" className={input} placeholder="Payment request id" value={form.paymentRequestId} onChange={(e) => setForm({ ...form, paymentRequestId: e.target.value })} required />}
                  {(form.action === 'ignore' || form.action === 'expense') && <input aria-label="Reason" className={input} placeholder="Reason (required)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} required />}
                  <button type="submit" disabled={busy} className={primary}>Record</button>
                </form>)}
            </li>))}</ul>)}
      </section>

      {record && (
        <section className={`${card} border-[#2b3851]`} aria-label="Movement record">
          <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Movement record</h3><button type="button" className={btn} onClick={() => setRecord(null)}>Close</button></div>
          <div className="space-y-3 text-xs">
            <p><strong className="text-white">{record.movement.direction === 'in' ? 'Money received' : 'Money paid out'}: {money(record.movement.amount, record.movement.currency)}</strong>{Number(record.movement.feeAmount) > 0 ? ` (fee ${money(record.movement.feeAmount, record.movement.currency)})` : ''} · {when(record.movement.occurredAt)}{record.movement.counterpartyName ? ` · ${record.movement.counterpartyName}` : ''}</p>
            <div><p className="font-semibold text-white">How it was paid</p><p>{record.howPaid.provider} ({record.howPaid.connection}){record.howPaid.method ? `, ${label(record.howPaid.method)}` : ''}. Arrived by {record.howPaid.source === 'webhook' ? 'a signed message from the provider' : record.howPaid.source === 'import' ? 'a statement import' : 'manual entry'} on {when(record.howPaid.receivedHereAt)}. Provider reference <code>{record.howPaid.providerReference}</code>. {record.howPaid.feeReported ? 'The provider reported its fee.' : 'The provider fee was not reported.'}</p>{record.howPaid.evidenceHash && <p className="text-[#86948a]">Evidence fingerprint {record.howPaid.evidenceHash.slice(0, 16)}…</p>}</div>
            <div><p className="font-semibold text-white">How it was approved</p>
              {record.howApproved.kind === 'payment_request' && record.howApproved.approval ? (
                <div><p>Payment request to <strong>{record.howApproved.payee}</strong>: {record.howApproved.purpose} ({record.howApproved.requestStatus}). Requested by {record.howApproved.approval.requestedBy.name} on {when(record.howApproved.approval.requestedAt)}; decided {when(record.howApproved.approval.decidedAt)} under {record.howApproved.approval.policy.name} v{record.howApproved.approval.policy.version} ({label(record.howApproved.approval.policy.mode)}).</p>
                  {record.howApproved.approval.stages.map((s, i) => <ul key={i} className="ml-4 list-disc">{s.approvers.map((a) => <li key={a.name}>{a.name}: {a.decision ? `${a.decision} on ${when(a.decidedAt)}` : 'no decision'}{a.comment ? ` — “${a.comment}”` : ''}</li>)}</ul>)}</div>
              ) : record.howApproved.kind === 'invoice' ? <p>Payment of invoice {record.howApproved.invoiceNumber} ({record.howApproved.invoiceStatus}), matched by finance.</p>
                : record.howApproved.kind === 'no_approval_on_record' ? <p className="text-[#f0b44d]">No approval on record. {record.howApproved.note}</p>
                  : <p>{record.howApproved.note ?? label(record.howApproved.kind)}</p>}
            </div>
            {record.handledBy && <p>Handled by <strong className="text-white">{record.handledBy.name}</strong> on {when(record.handledBy.at)}{record.handledBy.note ? ` — “${record.handledBy.note}”` : ''}.</p>}
            {record.ledger && <div><p className="font-semibold text-white">In the books</p><p>{record.ledger.memo} ({record.ledger.date})</p><table className="mt-1 w-full text-left"><thead><tr><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead><tbody>{record.ledger.lines.map((l, i) => <tr key={i}><td>{l.account}</td><td className="text-right">{Number(l.debit) ? l.debit : ''}</td><td className="text-right">{Number(l.credit) ? l.credit : ''}</td></tr>)}</tbody></table></div>}
            <div><p className="font-semibold text-white">Audit trail</p>{record.auditTrail.length === 0 ? <p className="text-[#86948a]">No events.</p> : <ol className="ml-4 list-decimal">{record.auditTrail.map((e, i) => <li key={i}>{e.sequence ? `#${e.sequence} ` : ''}{e.action.replace(/[_.]/g, ' ')} · {e.by} · {when(e.at)}{e.reason ? ` — “${e.reason}”` : ''}</li>)}</ol>}</div>
          </div>
        </section>)}

      {canHandle && (
        <section className={card} aria-label="Import a statement">
          <h3 className="mb-2 text-xs font-semibold text-white">Import a statement</h3>
          <p className="mb-2 text-[11px] text-[#86948a]">Works for any bank or provider that can export CSV (Wise, Mercury, PayPal, Payoneer, your bank). Needs a Date, an Amount (negative is money out) or Debit and Credit columns, and a Currency column. Dates must look like 2026-03-31. If any line is wrong the whole file is refused and nothing is stored; importing the same file twice adds nothing.</p>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ rows: number; created: number; duplicates: number }>(workspaceId, `/connections/${imp.connectionId}/import`, 'POST', { csv: imp.csv, defaultCurrency: imp.defaultCurrency || undefined }); setImp({ ...imp, csv: '' }); return `Imported ${r.created} new of ${r.rows} lines (${r.duplicates} already there).` }) }}>
            <div className="grid gap-2 md:grid-cols-3">
              <select aria-label="Import into connection" className={input} value={imp.connectionId} onChange={(e) => setImp({ ...imp, connectionId: e.target.value })} required><option value="">Which account is this from?</option>{importable.map((c) => <option key={c.id} value={c.id}>{c.label} ({providers.find((p) => p.id === c.provider)?.name ?? c.provider})</option>)}</select>
              <input aria-label="Statement currency" className={input} placeholder="Currency if the file has none (USD)" maxLength={3} value={imp.defaultCurrency} onChange={(e) => setImp({ ...imp, defaultCurrency: e.target.value.toUpperCase() })} />
              <input aria-label="Statement file" type="file" accept=".csv,text/csv" className="text-xs text-white" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => setImp((cur) => ({ ...cur, csv: t }))) }} />
            </div>
            <textarea aria-label="Statement CSV" className={`${input} h-28 font-mono text-xs`} placeholder="Or paste the CSV here" value={imp.csv} onChange={(e) => setImp({ ...imp, csv: e.target.value })} required />
            <button type="submit" disabled={busy || !imp.csv.trim()} className={primary}>Import statement</button>
          </form>
        </section>)}

      <section className={card} aria-label="Connections">
        <h3 className="mb-2 text-xs font-semibold text-white">Connections</h3>
        {connections.length === 0 ? <p className="text-sm text-[#86948a]">No accounts connected yet.</p> : (
          <ul className="divide-y divide-[#222a3d] text-xs">{connections.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><strong className="text-white">{c.label}</strong> · {providers.find((p) => p.id === c.provider)?.name ?? c.provider} · {c.status}{c.receivesWebhooks ? ' · receives signed messages' : ' · statements only'}{c.lastEventAt ? ` · last activity ${when(c.lastEventAt)}` : ''}{c.lastError && <span className="ml-1 text-[#f0b44d]">· {c.lastError}</span>}</span>
              {canManage && (
                <span className="flex gap-2">
                  <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/connections/${c.id}`, 'PATCH', { status: c.status === 'active' ? 'disabled' : 'active' }); return c.status === 'active' ? 'Connection disabled.' : 'Connection enabled.' })}>{c.status === 'active' ? 'Disable' : 'Enable'}</button>
                  {c.receivesWebhooks && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { const r = await call<SetupResult>(workspaceId, `/connections/${c.id}/rotate`, 'POST', {}); setSetup(r); return 'New address created. The old one no longer works. Copy the details below now.' })}>Replace address &amp; secret</button>}
                </span>)}
            </li>))}</ul>)}
        {setup && (
          <div className="mt-3 rounded-lg border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3 text-xs" role="status" aria-label="Connection details shown once">
            <p className="font-semibold text-[#f0b44d]">Copy these now. They are shown only once and cannot be looked up later.</p>
            {setup.webhookUrlPath && <p className="mt-1 break-all">Webhook address: <code>{window.location.origin}{setup.webhookUrlPath}</code></p>}
            {setup.signingSecret && <p className="mt-1 break-all">Signing secret: <code>{setup.signingSecret}</code></p>}
            <button type="button" className={`${btn} mt-2`} onClick={() => setSetup(null)}>I have copied them</button>
          </div>)}
        {canManage && (
          <form className="mt-4 space-y-2 border-t border-[#222a3d] pt-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<SetupResult & { connection: Connection }>(workspaceId, '/connections', 'POST', { provider: newConn.provider, label: newConn.label, secret: needsSecret ? newConn.secret : undefined, defaultAccountId: newConn.defaultAccountId || null }); setSetup(r.webhookUrlPath || r.signingSecret ? r : null); setNewConn({ ...newConn, label: '', secret: '' }); return 'Connection added.' }) }}>
            <p className="text-xs font-semibold text-white">Connect an account</p>
            <div className="grid gap-2 md:grid-cols-4">
              <select aria-label="Provider" className={input} value={newConn.provider} onChange={(e) => setNewConn({ ...newConn, provider: e.target.value })}>{providers.filter((p) => p.id !== 'manual').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input aria-label="Connection name" className={input} placeholder="Name (for example Mercury checking)" value={newConn.label} onChange={(e) => setNewConn({ ...newConn, label: e.target.value })} required />
              {needsSecret && <input aria-label="Signing secret" type="password" autoComplete="off" className={input} placeholder="Signing secret from the provider" value={newConn.secret} onChange={(e) => setNewConn({ ...newConn, secret: e.target.value })} required />}
              <select aria-label="Default bank account" className={input} value={newConn.defaultAccountId} onChange={(e) => setNewConn({ ...newConn, defaultAccountId: e.target.value })}><option value="">Default company account (optional)</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}</select>
            </div>
            {provider && <p className="text-[11px] text-[#86948a]">{provider.summary} <em>Status: {provider.status}</em></p>}
            {!storageOk && provider?.webhook && <p className="text-[11px] text-[#f0b44d]">Secure storage for secrets is not set up on this server (INTEGRATION_ENCRYPTION_KEY), so signed messages cannot be connected yet. Statement import still works.</p>}
            <button type="submit" disabled={busy || (!!provider?.webhook && !storageOk)} className={primary}>Add connection</button>
          </form>)}
      </section>

      {canHandle && (
        <section className={card} aria-label="Enter a movement by hand">
          <ManualEntry workspaceId={workspaceId} busy={busy} act={act} />
        </section>)}
    </div>
  )
}

function ManualEntry({ workspaceId, busy, act }: { workspaceId: string; busy: boolean; act: (fn: () => Promise<string>) => Promise<void> }) {
  const [f, setF] = useState({ direction: 'in', amount: '', currency: 'USD', occurredAt: new Date().toISOString().slice(0, 10), method: '', counterparty: '', reference: '' })
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/movements', 'POST', { ...f, method: f.method || undefined, counterparty: f.counterparty || undefined, reference: f.reference || undefined }); setF({ ...f, amount: '', counterparty: '', reference: '' }); return 'Entered. It now waits for finance to record it.' }) }}>
      <p className="text-xs font-semibold text-white">Enter a movement by hand (cash and anything without a feed)</p>
      <div className="grid gap-2 md:grid-cols-4">
        <select aria-label="Manual direction" className={input} value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="in">Money in</option><option value="out">Money out</option></select>
        <div className="flex gap-2"><input aria-label="Manual amount" className={input} placeholder="Amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /><input aria-label="Manual currency" className={`${input} w-24`} maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} required /></div>
        <input aria-label="Manual date" type="date" className={input} value={f.occurredAt} onChange={(e) => setF({ ...f, occurredAt: e.target.value })} required />
        <input aria-label="Manual method" className={input} placeholder="Method (cash, cheque...)" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} />
        <input aria-label="Manual counterparty" className={input} placeholder="Who paid / who was paid" value={f.counterparty} onChange={(e) => setF({ ...f, counterparty: e.target.value })} />
        <input aria-label="Manual reference" className={input} placeholder="Reference" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        <button type="submit" disabled={busy} className={primary}>Add entry</button>
      </div>
    </form>
  )
}
