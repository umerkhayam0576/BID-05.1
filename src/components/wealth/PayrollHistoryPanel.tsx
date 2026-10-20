import { useEffect, useState } from 'react'

interface HistoryRun { id: string; period: string; currency: string; status: string; totalGross: string; employees: number; approvedAt: string | null; paidAt: string | null }
interface History { year: number; note: string; runs: HistoryRun[]; paidByCurrency: Array<{ currency: string; totalGross: string }> }

const money = (value: string) => Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Every payroll run of a year, with the total paid per currency. Shown only to people allowed to view payroll; others see nothing. */
export function PayrollHistoryPanel({ workspaceId }: { workspaceId: string }) {
  const [year, setYear] = useState(new Date().getUTCFullYear())
  const [history, setHistory] = useState<History | null>(null)
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState('')
  const [reloads, setReloads] = useState(0)

  // The payroll section above announces every change, so this history never shows a stale picture.
  useEffect(() => {
    const reload = () => setReloads((n) => n + 1)
    window.addEventListener('payroll-changed', reload)
    return () => window.removeEventListener('payroll-changed', reload)
  }, [])

  useEffect(() => {
    if (!workspaceId) return
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`/api/workspace/hr/payroll-history?workspaceId=${encodeURIComponent(workspaceId)}&year=${year}`, { credentials: 'include', headers: { Accept: 'application/json' } })
        const payload: unknown = await response.json().catch(() => null)
        if (cancelled) return
        if (response.status === 403) { setHidden(true); return }
        if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
        setHistory(payload as History); setHidden(false); setError('')
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load payroll history') }
    })()
    return () => { cancelled = true }
  }, [workspaceId, year, reloads])

  if (hidden) return null
  return (
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a] p-4 text-[#dae2fd]" aria-label="Payroll history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">Payroll history</h2>
        <div className="flex items-center gap-2 text-xs">
          <button type="button" aria-label="Previous year" className="rounded border border-[#334155] px-2 py-1" onClick={() => setYear(year - 1)}>&lsaquo;</button>
          <span>{year}</span>
          <button type="button" aria-label="Next year" className="rounded border border-[#334155] px-2 py-1" onClick={() => setYear(year + 1)}>&rsaquo;</button>
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      {history && (
        <>
          <p className="mt-1 text-xs text-[#86948a]">{history.note}</p>
          {history.runs.length === 0 ? <p className="mt-3 text-sm text-[#94a3b8]">No payroll runs in {history.year}.</p> : (
            <table className="mt-3 w-full text-left text-xs">
              <thead className="text-[#94a3b8]"><tr><th className="p-2">Month</th><th className="p-2">Currency</th><th className="p-2">Status</th><th className="p-2">People</th><th className="p-2">Gross total</th><th className="p-2">Paid</th></tr></thead>
              <tbody className="divide-y divide-[#222a3d]">{history.runs.map((run) => (
                <tr key={run.id} className="text-[#cbd5e1]"><td className="p-2">{run.period}</td><td className="p-2">{run.currency}</td><td className="p-2 capitalize">{run.status}</td><td className="p-2">{run.employees}</td><td className="p-2">{money(run.totalGross)}</td><td className="p-2">{run.paidAt ? new Date(run.paidAt).toLocaleDateString() : '—'}</td></tr>))}</tbody>
            </table>)}
          {history.paidByCurrency.length > 0 && (
            <p className="mt-3 text-xs text-[#cbd5e1]">Paid in {history.year}: {history.paidByCurrency.map((t) => `${t.currency} ${money(t.totalGross)}`).join(' · ')}</p>)}
        </>)}
    </section>
  )
}
