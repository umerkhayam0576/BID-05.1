import { useCallback, useEffect, useState } from 'react'

interface LeaveType { key: string; label: string; active: boolean }
interface Policy { leaveType: string; label: string; active: boolean; tracked: boolean; annualAllowanceDays: string | null; carryOverMaxDays: string }
interface Balance { leaveType: string; tracked: boolean; allowance: string | null; carriedOver: string; used: string; pending: string; available: string | null }
interface PersonBalances { employeeId: string; name: string; balances: Balance[] }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/workspace/hr/leave${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const input = 'w-24 rounded border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-xs text-white'
const btn = 'rounded-lg border border-[#2b3851] px-3 py-1 text-xs text-white disabled:opacity-50'
/** Leave policies (HR editor) and every employee's balances for a year. Balances are computed from approved and pending requests. */
export function LeavePoliciesPanel({ workspaceId }: { workspaceId: string }) {
  const year = new Date().getUTCFullYear()
  const [policies, setPolicies] = useState<Policy[]>([])
  const [typeDraft, setTypeDraft] = useState<LeaveType[]>([])
  const [newTypeLabel, setNewTypeLabel] = useState('')
  const [canManage, setCanManage] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, { allowance: string; carry: string }>>({})
  const [people, setPeople] = useState<PersonBalances[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [p, configured] = await Promise.all([
        call<{ canManage: boolean; policies: Policy[] }>(workspaceId, '/policies'),
        call<{ types: LeaveType[] }>(workspaceId, '/types'),
      ])
      setPolicies(p.policies); setCanManage(p.canManage)
      setTypeDraft(configured.types)
      setDrafts(Object.fromEntries(p.policies.map((x) => [x.leaveType, { allowance: x.annualAllowanceDays ? String(Number(x.annualAllowanceDays)) : '', carry: String(Number(x.carryOverMaxDays)) }])))
      setPeople((await call<{ employees: PersonBalances[] }>(workspaceId, `/balances?year=${year}`)).employees)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load leave policies') }
  }, [workspaceId, year])
  useEffect(() => { void load() }, [load])

  const save = async (leaveType: string) => {
    const draft = drafts[leaveType]
    setBusy(true); setError(''); setNotice('')
    try {
      await call(workspaceId, `/policies/${leaveType}`, 'PUT', { annualAllowanceDays: draft.allowance.trim() === '' ? null : draft.allowance.trim(), carryOverMaxDays: draft.carry.trim() || '0' })
      setNotice(`${policies.find((p) => p.leaveType === leaveType)?.label ?? leaveType} leave policy saved.`)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the policy') } finally { setBusy(false); await load() }
  }

  const saveTypes = async () => {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await call<{ types: LeaveType[] }>(workspaceId, '/types', 'PUT', { types: typeDraft })
      setTypeDraft(result.types)
      setNotice('Leave types saved.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save leave types') } finally { setBusy(false); await load() }
  }

  const addType = () => {
    const label = newTypeLabel.trim()
    if (!label) return
    const baseKey = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'leave'
    let key = baseKey
    let suffix = 2
    while (typeDraft.some((type) => type.key === key)) key = `${baseKey.slice(0, 36)}_${suffix++}`
    setTypeDraft([...typeDraft, { key, label, active: true }])
    setNewTypeLabel('')
  }

  const tracked = policies.filter((p) => p.active && p.tracked).map((p) => p.leaveType)
  const labelOf = (key: string) => policies.find((p) => p.leaveType === key)?.label ?? key

  return (
    <section className="mb-6 rounded-xl border border-[#222a3d] bg-[#0f172a] p-4 text-[#dae2fd]" aria-label="Leave policies and balances">
      <h2 className="text-lg font-bold">Leave policies &amp; balances</h2>
      <p className="mt-1 text-xs text-[#86948a]">Allowances are in working days (Monday to Friday) per calendar year; public holidays are not excluded. A type with no allowance is not tracked and never blocks a request. Carry-over is the unused part of last year&apos;s allowance, up to the cap.</p>
      {error && <div role="alert" className="mt-3 rounded-lg border border-red-400/30 bg-red-950/30 px-3 py-2 text-xs text-red-200">{error}</div>}
      {notice && <div role="status" className="mt-3 rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-3 py-2 text-xs text-[#8ff0bf]">{notice}</div>}

      {canManage && <div className="mt-4 rounded-lg border border-[#222a3d] bg-[#0b1220] p-3">
        <h3 className="text-sm font-semibold">Company leave types</h3>
        <p className="mt-1 text-xs text-[#86948a]">Rename, add, or deactivate types. Existing requests remain in history; deactivated types cannot be requested.</p>
        <div className="mt-3 space-y-2">
          {typeDraft.map((type) => <div key={type.key} className="flex flex-wrap items-center gap-2">
            <input aria-label={`Name for ${type.key}`} maxLength={60} value={type.label} onChange={(event) => setTypeDraft((current) => current.map((row) => row.key === type.key ? { ...row, label: event.target.value } : row))} className="min-w-0 flex-1 rounded border border-[#2b3851] bg-[#080d18] px-2 py-1.5 text-xs text-white" />
            <span className="text-[10px] text-[#86948a]">{type.active ? 'Active' : 'Archived'} · {type.key}</span>
            <button type="button" disabled={busy} onClick={() => setTypeDraft((current) => current.map((row) => row.key === type.key ? { ...row, active: !row.active } : row))} className={btn}>{type.active ? 'Deactivate' : 'Reactivate'}</button>
          </div>)}
        </div>
        <form onSubmit={(event) => { event.preventDefault(); addType() }} className="mt-3 flex gap-2">
          <input aria-label="New leave type" maxLength={60} value={newTypeLabel} onChange={(event) => setNewTypeLabel(event.target.value)} placeholder="Add a company-specific type" className="min-w-0 flex-1 rounded border border-[#2b3851] bg-[#080d18] px-2 py-1.5 text-xs text-white" />
          <button type="submit" disabled={!newTypeLabel.trim() || typeDraft.length >= 30} className={btn}>Add type</button>
          <button type="button" disabled={busy} onClick={() => void saveTypes()} className={btn}>Save types</button>
        </form>
      </div>}

      <table className="mt-3 w-full text-left text-xs">
        <thead className="text-[#94a3b8]"><tr><th className="p-2">Leave type</th><th className="p-2">Allowance (days/year)</th><th className="p-2">Carry-over cap (days)</th>{canManage && <th className="p-2" />}</tr></thead>
        <tbody className="divide-y divide-[#222a3d]">{policies.map((p) => (
          <tr key={p.leaveType}>
            <td className="p-2">{p.label}{!p.active && <span className="ml-2 text-[10px] text-[#86948a]">archived</span>}{p.active && !p.tracked && <span className="ml-2 text-[10px] text-[#86948a]">not tracked</span>}</td>
            <td className="p-2">{canManage ? <input aria-label={`${p.label} allowance`} disabled={!p.active} className={input} inputMode="decimal" placeholder="none" value={drafts[p.leaveType]?.allowance ?? ''} onChange={(e) => setDrafts({ ...drafts, [p.leaveType]: { ...drafts[p.leaveType], allowance: e.target.value } })} /> : (p.annualAllowanceDays ? Number(p.annualAllowanceDays) : '—')}</td>
            <td className="p-2">{canManage ? <input aria-label={`${p.label} carry-over cap`} disabled={!p.active} className={input} inputMode="decimal" value={drafts[p.leaveType]?.carry ?? '0'} onChange={(e) => setDrafts({ ...drafts, [p.leaveType]: { ...drafts[p.leaveType], carry: e.target.value } })} /> : Number(p.carryOverMaxDays)}</td>
            {canManage && <td className="p-2"><button type="button" disabled={busy} className={btn} onClick={() => void save(p.leaveType)}>Save</button></td>}
          </tr>))}</tbody>
      </table>

      <h3 className="mt-5 text-sm font-semibold">Balances for {year}</h3>
      {tracked.length === 0 ? <p className="mt-2 text-xs text-[#86948a]">No leave type has an allowance yet, so there are no balances to show.</p> : (
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#131b2e] text-[#94a3b8]"><tr><th className="p-2">Employee</th>{tracked.map((t) => <th key={t} className="p-2">{labelOf(t)}: used / pending / available</th>)}</tr></thead>
            <tbody className="divide-y divide-[#222a3d]">{people.map((person) => (
              <tr key={person.employeeId} className="text-[#cbd5e1]">
                <td className="p-2">{person.name}</td>
                {tracked.map((t) => { const b = person.balances.find((x) => x.leaveType === t); return <td key={t} className="p-2 whitespace-nowrap">{b?.tracked ? `${b.used} / ${b.pending} / ${b.available}` : '—'}</td> })}
              </tr>))}</tbody>
          </table>
        </div>)}
    </section>
  )
}
