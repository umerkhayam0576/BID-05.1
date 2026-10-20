import { useCallback, useEffect, useState } from 'react'
import { DoorOpen } from 'lucide-react'

interface Checklist { blockers: string[]; ready: boolean; advance: { id: string; status: string; outstanding: string; currency: string } | null; unusedAnnualLeaveDays: string | null }
interface Offboarding { id: string; employeeId: string; employeeName: string; lastWorkingDay: string; reason: string; status: string; advanceTreatment: string; writeOffReason: string | null; completedAt: string | null; checklist: Checklist | null }
interface Person { id: string; name: string; status: string }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/workspace/hr/offboarding${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const input = 'rounded-md border border-[#334155] bg-[#0b1220] px-3 py-2 text-xs text-[#dae2fd]'
const btn = 'rounded-md border border-[#334155] px-3 py-1.5 text-xs text-[#cbd5e1] disabled:opacity-50'
const primary = 'rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#003824] disabled:opacity-50'
const today = () => new Date().toISOString().slice(0, 10)

/** Starts and finishes an employee's departure. Nothing here moves money; completing it ends their access to the company. */
export function OffboardingPanel({ workspaceId }: { workspaceId: string }) {
  const [items, setItems] = useState<Offboarding[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [canManage, setCanManage] = useState(false)
  const [canWriteOff, setCanWriteOff] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ employeeId: '', lastWorkingDay: today(), reason: '' })
  const [writeOffReason, setWriteOffReason] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      const data = await call<{ canManage: boolean; canWriteOff: boolean; offboardings: Offboarding[] }>(workspaceId, '')
      setItems(data.offboardings); setCanManage(data.canManage); setCanWriteOff(data.canWriteOff); setHidden(false)
      const response = await fetch(`/api/workspace/employees?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } })
      const payload = await response.json().catch(() => null)
      if (response.ok && Array.isArray(payload?.employees)) setPeople((payload.employees as Person[]).filter((p) => p.status === 'active'))
      setError('')
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not load offboardings'
      if (message.startsWith('Permission denied')) setHidden(true)
      else setError(message)
    }
  }, [workspaceId])
  useEffect(() => { if (workspaceId) void load() }, [load, workspaceId])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }

  if (hidden) return null
  const open = items.filter((i) => i.status === 'initiated')
  const past = items.filter((i) => i.status !== 'initiated')

  return (
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a] p-4 text-[#dae2fd]" aria-label="Offboarding">
      <h2 className="flex items-center gap-2 text-lg font-bold"><DoorOpen className="h-4 w-4 text-[#4edea3]" />Offboarding &amp; final settlement</h2>
      <p className="mt-1 text-xs text-[#86948a]">Completing an offboarding marks the person as terminated and ends their access to this company. Pay the final payroll run first: payroll includes only active people. Nothing here moves money. The last month is not pro-rated and unused leave is not paid out; the leave balance is shown for information.</p>
      {error && <div role="alert" className="mt-3 rounded-lg border border-red-400/30 bg-red-950/30 px-3 py-2 text-xs text-red-200">{error}</div>}
      {notice && <div role="status" className="mt-3 rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-3 py-2 text-xs text-[#8ff0bf]">{notice}</div>}

      {canManage && (
        <form className="mt-3 grid gap-2 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '', 'POST', form); setForm({ ...form, employeeId: '', reason: '' }); return 'Offboarding started.' }) }}>
          <select aria-label="Leaving employee" className={input} value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} required>
            <option value="">Who is leaving?</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input aria-label="Last working day" type="date" className={input} value={form.lastWorkingDay} onChange={(e) => setForm({ ...form, lastWorkingDay: e.target.value })} required />
          <input aria-label="Reason for leaving" className={input} placeholder="Reason" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required />
          <button type="submit" disabled={busy} className={primary}>Start offboarding</button>
        </form>)}

      <h3 className="mt-5 text-sm font-semibold">In progress</h3>
      {open.length === 0 ? <p className="mt-2 text-xs text-[#86948a]">Nobody is being offboarded.</p> : (
        <ul className="mt-2 space-y-3">{open.map((o) => (
          <li key={o.id} className="rounded-lg border border-[#222a3d] bg-[#0b1220] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span><strong className="text-white">{o.employeeName}</strong> · last day {o.lastWorkingDay} · {o.reason}</span>
              <span className={`rounded px-1.5 py-0.5 ${o.checklist?.ready ? 'bg-[#4edea3]/20 text-[#4edea3]' : 'bg-[#f0b44d]/20 text-[#f0b44d]'}`}>{o.checklist?.ready ? 'ready to complete' : 'not ready'}</span>
            </div>
            {o.checklist && o.checklist.blockers.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-[#f0b44d]">{o.checklist.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
            {o.checklist?.unusedAnnualLeaveDays && <p className="mt-2 text-[#86948a]">Unused annual leave: {o.checklist.unusedAnnualLeaveDays} working days (information only; no payout is calculated).</p>}
            {o.checklist?.advance && o.checklist.advance.status === 'disbursed' && o.advanceTreatment !== 'write_off' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {canManage && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/${o.id}/advance-treatment`, 'PUT', { treatment: o.advanceTreatment === 'settle_in_final_pay' ? 'none' : 'settle_in_final_pay' }); return o.advanceTreatment === 'settle_in_final_pay' ? 'The advance will no longer be settled from final pay.' : 'The next payroll draft will take the whole advance balance from final pay.' })}>{o.advanceTreatment === 'settle_in_final_pay' ? 'Stop settling from final pay' : 'Settle advance from final pay'}</button>}
                {canWriteOff && (
                  <>
                    <input aria-label="Write-off reason" className={`${input} w-56`} placeholder="Reason for writing off" value={writeOffReason[o.id] ?? ''} onChange={(e) => setWriteOffReason({ ...writeOffReason, [o.id]: e.target.value })} />
                    <button type="button" disabled={busy || !(writeOffReason[o.id] ?? '').trim()} className={btn} onClick={() => void act(async () => { const r = await call<{ writtenOff: string; currency: string }>(workspaceId, `/${o.id}/write-off`, 'POST', { reason: writeOffReason[o.id] }); return `Wrote off ${r.currency} ${r.writtenOff} in the ledger.` })}>Write off balance</button>
                  </>)}
              </div>)}
            {canManage && (
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={busy || !o.checklist?.ready} className={primary} onClick={() => void act(async () => { await call(workspaceId, `/${o.id}/complete`, 'POST', {}); return `${o.employeeName} has been offboarded and no longer has access.` })}>Complete offboarding</button>
                <button type="button" disabled={busy || o.advanceTreatment === 'write_off'} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/${o.id}/cancel`, 'POST', {}); return 'Offboarding cancelled.' })}>Cancel</button>
              </div>)}
          </li>))}</ul>)}

      {past.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold">History</h3>
          <ul className="mt-2 space-y-1 text-xs text-[#cbd5e1]">{past.map((o) => <li key={o.id}>{o.employeeName} · last day {o.lastWorkingDay} · <span className="capitalize">{o.status}</span>{o.advanceTreatment === 'write_off' ? ' · advance written off' : ''}</li>)}</ul>
        </>)}
    </section>
  )
}
