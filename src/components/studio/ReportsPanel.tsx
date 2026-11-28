import { useEffect, useState } from 'react'
import { useLive } from '../employee/live/liveApi'
import { MonthlyStatementsPanel } from './MonthlyStatementsPanel'

interface Column { key: string; label: string; money?: boolean }
interface ReportData { title: string; id: string; ranged: boolean; from: string; to: string; columns: Column[]; rows: Array<Record<string, string | number | null>>; totals: Array<{ label: string; value: string }>; truncated: boolean }

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white'
const iso = (d: Date) => d.toISOString().slice(0, 10)
const escapeHtml = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

async function load(workspaceId: string, id: string, from: string, to: string): Promise<ReportData> {
  const response = await fetch(`/api/reports/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}&from=${from}&to=${to}`, { credentials: 'include' })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && payload.error) || `Request failed (${response.status})`)
  return payload as ReportData
}

/** Opens a clean printable page of the report; from the print dialog it can be saved as a PDF. */
function printReport(report: ReportData, companyName: string) {
  const w = window.open('', '_blank')
  if (!w) return false
  const head = report.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')
  const body = report.rows.map((r) => `<tr>${report.columns.map((c) => `<td${c.money ? ' class="n"' : ''}>${escapeHtml(r[c.key])}</td>`).join('')}</tr>`).join('')
  const totals = report.totals.map((t) => `<tr><td colspan="${Math.max(1, report.columns.length - 1)}"><strong>${escapeHtml(t.label)}</strong></td><td class="n"><strong>${escapeHtml(t.value)}</strong></td></tr>`).join('')
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title><style>
    body{font:12px/1.4 system-ui,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0}p{margin:4px 0 14px;color:#555}
    table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f3f4f6}.n{text-align:right}
    @media print{body{margin:0}}</style></head><body><h1>${escapeHtml(companyName)} · ${escapeHtml(report.title)}</h1>
    <p>${report.ranged ? `${escapeHtml(report.from)} to ${escapeHtml(report.to)} · ` : ''}Produced ${escapeHtml(new Date().toLocaleString())}</p>
    <table><thead><tr>${head}</tr></thead><tbody>${body}${totals}</tbody></table></body></html>`)
  w.document.close()
  w.focus()
  w.print()
  return true
}

/** Reports on the company's real records: pick one, pick the dates, read it here, print it, or take it away as a spreadsheet file. */
export function ReportsPanel({ workspaceId, companyName }: { workspaceId: string; companyName: string }) {
  const list = useLive(async () => {
    const r = await fetch(`/api/reports?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' })
    return r.ok ? ((await r.json()) as { reports: Array<{ id: string; label: string; ranged: boolean }> }).reports : []
  }, [workspaceId], 300_000)
  const [kind, setKind] = useState('')
  const [from, setFrom] = useState(iso(new Date(Date.now() - 30 * 86_400_000)))
  const [to, setTo] = useState(iso(new Date()))
  const [report, setReport] = useState<ReportData | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const reports = list.data ?? []
  const current = reports.find((r) => r.id === kind) ?? reports[0]

  useEffect(() => {
    if (!current) return
    let cancelled = false
    setBusy(true)
    load(workspaceId, current.id, from, to)
      .then((data) => { if (!cancelled) { setReport(data); setError('') } })
      .catch((e) => { if (!cancelled) { setReport(null); setError(e instanceof Error ? e.message : 'Could not build the report') } })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [workspaceId, current?.id, from, to])

  if (list.loading && !list.data) return <p className="text-xs text-[#9aa7c0]">Loading…</p>
  if (reports.length === 0) return <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">Your role does not include any reports.</p>
  const csvHref = `/api/reports/${encodeURIComponent(current!.id)}?workspaceId=${encodeURIComponent(workspaceId)}&from=${from}&to=${to}&format=csv`

  return (
    <section className="space-y-4" aria-label="Reports">
      <header><h2 className="text-lg font-semibold text-white">Reports</h2><p className="text-xs text-[#9aa7c0]">Built from the company&apos;s real records. Pick a report, choose the dates, then read it, print it, or download it as a spreadsheet file.</p></header>
      <div className="flex flex-wrap gap-2 text-xs" role="tablist" aria-label="Reports">
        {reports.map((r) => <button key={r.id} type="button" role="tab" aria-selected={current!.id === r.id} onClick={() => setKind(r.id)} className={`rounded-full border px-3 py-1 ${current!.id === r.id ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#2b3851] text-[#9aa7c0]'}`}>{r.label}</button>)}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {current!.ranged ? (
          <>
            <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">From<input aria-label="From date" type="date" className={`${field} mt-1 block`} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">To<input aria-label="To date" type="date" className={`${field} mt-1 block`} value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          </>
        ) : <p className="text-[11px] text-[#9aa7c0]">This report shows the position as of today.</p>}
        <div className="ml-auto flex gap-2">
          <a href={csvHref} download className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-semibold text-[#0b1326]">Download spreadsheet (CSV)</a>
          <button type="button" disabled={!report} onClick={() => { if (report && !printReport(report, companyName)) setError('Your browser blocked the print window. Allow pop-ups for this site and try again.') }} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-[#dae2fd] disabled:opacity-50">Print or save as PDF</button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-[#ffb4ab]/40 bg-[#ffb4ab]/10 p-3 text-xs text-[#ffb4ab]">{error}</p>}
      {busy && !report && <p className="text-xs text-[#9aa7c0]">Building the report…</p>}
      {report && (
        <div className="space-y-3">
          {report.totals.length > 0 && <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-[#2b3851] bg-[#131b2e] p-3 text-xs">{report.totals.map((t) => <span key={t.label} className="text-[#bbcabf]">{t.label}: <strong className="text-white">{t.value}</strong></span>)}</div>}
          {report.truncated && <p role="status" className="text-[11px] text-[#f0b44d]">Only the first 20,000 rows are shown. Choose a shorter period to see the rest.</p>}
          {report.rows.length === 0 ? <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">Nothing to report for this {report.ranged ? 'period' : 'company yet'}.</p> : (
            <div className="max-h-[32rem] overflow-auto rounded-lg border border-[#2b3851]">
              <table className="w-full min-w-max text-left text-xs">
                <thead className="sticky top-0 bg-[#131b2e] text-[10px] uppercase tracking-wider text-[#9aa7c0]"><tr>{report.columns.map((c) => <th key={c.key} className={`px-3 py-2 ${c.money ? 'text-right' : ''}`}>{c.label}</th>)}</tr></thead>
                <tbody className="divide-y divide-[#2b3851]">
                  {report.rows.map((r, i) => <tr key={i}>{report.columns.map((c) => <td key={c.key} className={`px-3 py-1.5 text-[#dae2fd] ${c.money ? 'text-right tabular-nums' : ''}`}>{r[c.key] ?? ''}</td>)}</tr>)}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-[10px] text-[#667085]">{report.rows.length} row{report.rows.length === 1 ? '' : 's'}. Downloading a file is recorded in the audit trail.</p>
        </div>
      )}
      <MonthlyStatementsPanel workspaceId={workspaceId} />
    </section>
  )
}
