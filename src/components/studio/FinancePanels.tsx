import { FormEvent, useState } from 'react'
import { useLive } from '../employee/live/liveApi'

async function api<T>(url: string, workspaceId: string, body?: Record<string, unknown>, method = body ? 'POST' : 'GET'): Promise<T> {
  const full = method === 'GET' ? `${url}${url.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : url
  const response = await fetch(full, {
    method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
const card = 'rounded-lg border border-[#2b3851] bg-[#131b2e] p-4'
const fmt = (value: string | number, currency: string) => `${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
const bandTone: Record<string, string> = { healthy: 'bg-[#4edea3]/20 text-[#4edea3]', low: 'bg-[#f0b44d]/20 text-[#f0b44d]', critical: 'bg-[#ffb4ab]/20 text-[#ffb4ab]', unknown: 'bg-[#334155] text-[#cbd5e1]' }
const bandText: Record<string, string> = { healthy: 'At or above target', low: 'Below target', critical: 'Below the minimum', unknown: 'No spending recorded yet' }

interface CurrencyBlock {
  currency: string; cash: string; months: Array<{ month: string; moneyIn: string; moneyOut: string }>; clientsOwe: string; clientsOweOverdue: string
  agreedToPay: string; loansOutstanding: string; averageMonthlyOut: string; runwayMonths: number | null
}
interface Overview { currencies: CurrencyBlock[]; reserve: { band: string; balance: string; currency: string; name: string; coverageMonths: number | null } | null }

/** Where the company's money stands, one block per currency (currencies are never added together). */
export function FinanceOverviewPanel({ workspaceId, onOpenReserve }: { workspaceId: string; onOpenReserve?: () => void }) {
  const data = useLive(() => api<Overview>('/api/finance-overview', workspaceId), [workspaceId], 60_000)
  const blocks = data.data?.currencies ?? []
  return (
    <section className="space-y-4" aria-label="Cash and runway">
      <header>
        <h2 className="text-lg font-semibold text-white">Cash &amp; runway</h2>
        <p className="text-xs text-[#9aa7c0]">Where the company&apos;s money stands right now, from its real accounts, invoices, agreed payments and loans. Each currency is shown on its own.</p>
      </header>
      {data.error && <p role="alert" className="text-xs text-[#ffb4ab]">{data.error}</p>}
      {data.loading && !data.data && <p className="text-xs text-[#9aa7c0]">Loading…</p>}
      {data.data && blocks.length === 0 && <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">No accounts yet. Add a company account under Budgets &amp; ledger or Payments &amp; bank feeds.</p>}
      {data.data?.reserve && (
        <button type="button" onClick={onOpenReserve} className={`${card} flex w-full items-center justify-between text-left hover:border-[#4edea3]/60`}>
          <span><span className="block text-[10px] uppercase tracking-wider text-[#9aa7c0]">Emergency fund</span><span className="text-sm font-semibold text-white">{fmt(data.data.reserve.balance, data.data.reserve.currency)}{data.data.reserve.coverageMonths !== null ? ` · about ${data.data.reserve.coverageMonths} months of running cost` : ''}</span></span>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${bandTone[data.data.reserve.band]}`}>{bandText[data.data.reserve.band]}</span>
        </button>
      )}
      {blocks.map((b) => {
        const peak = Math.max(1, ...b.months.flatMap((m) => [Number(m.moneyIn), Number(m.moneyOut)]))
        return (
          <div key={b.currency} className={`${card} space-y-4`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">{b.currency}</h3>
              <span className="text-xs text-[#9aa7c0]">{b.runwayMonths === null ? 'No spending in the last three months, so no runway to show' : `Cash lasts about ${b.runwayMonths} months at the recent rate of ${fmt(b.averageMonthlyOut, b.currency)} a month`}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {([['Cash in accounts', b.cash, false], ['Clients owe you', b.clientsOwe, false], ['…of which overdue', b.clientsOweOverdue, Number(b.clientsOweOverdue) > 0], ['Agreed to pay out', b.agreedToPay, false], ['Loans outstanding', b.loansOutstanding, false]] as const).map(([label, value, warn]) => (
                <div key={label}><div className={`text-lg font-bold ${warn ? 'text-[#ffb4ab]' : 'text-white'}`}>{fmt(value, b.currency)}</div><div className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">{label}</div></div>
              ))}
            </div>
            <div>
              <div className="mb-1 text-[10px] uppercase tracking-wider text-[#9aa7c0]">Money in and out, by month</div>
              <ul className="space-y-1.5">
                {b.months.map((m) => (
                  <li key={m.month} className="grid grid-cols-[4.5rem_1fr_9rem] items-center gap-2 text-[11px]">
                    <span className="text-[#9aa7c0]">{m.month}</span>
                    <span className="space-y-0.5">
                      <span className="block h-1.5 rounded bg-[#4edea3]" style={{ width: `${(Number(m.moneyIn) / peak) * 100}%` }} aria-label={`In ${m.moneyIn}`} />
                      <span className="block h-1.5 rounded bg-[#ffb4ab]" style={{ width: `${(Number(m.moneyOut) / peak) * 100}%` }} aria-label={`Out ${m.moneyOut}`} />
                    </span>
                    <span className="text-right text-[#bbcabf]">+{Number(m.moneyIn).toLocaleString()} / −{Number(m.moneyOut).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-[10px] text-[#667085]">Green is money in, red is money out. Moves between your own accounts are not counted.</p>
            </div>
          </div>
        )
      })}
    </section>
  )
}

interface Account { id: string; name: string; currency: string; currentBalance: string }
interface Reserve {
  configured: boolean; canManage: boolean; accounts: Account[]; band?: string
  account?: { id: string; name: string; currency: string; balance: string } | null; targetMonths?: string; minimumMonths?: string; monthlyCostOverride?: string | null
  monthlyCost?: string; costSource?: string; targetAmount?: string; minimumAmount?: string; shortfall?: string; coverageMonths?: number | null
  drawdowns?: Array<{ id: string; amount: string; currency: string; reason: string; status: string; createdAt: string }>
  movements?: Array<{ id: string; date: string; description: string; amount: string; category: string | null }>
}

/** The emergency fund: a real account set aside, measured in months of running cost. Money goes in at once; coming out needs an approval. */
export function ReservePanel({ workspaceId }: { workspaceId: string }) {
  const data = useLive(() => api<Reserve>('/api/reserve', workspaceId), [workspaceId], 30_000)
  const r = data.data
  const [setup, setSetup] = useState({ accountId: '', targetMonths: '6', minimumMonths: '3', monthlyCostOverride: '' })
  const [editing, setEditing] = useState(false)
  const [deposit, setDeposit] = useState({ fromAccountId: '', amount: '', memo: '' })
  const [draw, setDraw] = useState({ toAccountId: '', amount: '', reason: '' })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try { await work(); setError(''); setMessage(done); await data.reload() } catch (e) { setMessage(''); setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(false) }
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => { await api('/api/reserve', workspaceId, { ...setup, accountId: setup.accountId || r?.accounts[0]?.id, monthlyCostOverride: setup.monthlyCostOverride === '' ? null : Number(setup.monthlyCostOverride) }, 'PUT'); setEditing(false) }, 'Saved.')
  }

  if (data.loading && !r) return <p className="text-xs text-[#9aa7c0]">Loading…</p>
  if (!r) return <p role="alert" className="text-xs text-[#ffb4ab]">{data.error || 'Could not load the emergency fund'}</p>

  const setupForm = (
    <form onSubmit={save} className="grid gap-2 rounded-lg border border-[#2b3851] bg-[#0f1830] p-4 sm:grid-cols-2">
      <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0] sm:col-span-2">Account that holds the fund
        <select aria-label="Reserve account" className={`${field} mt-1 block w-full`} value={setup.accountId || r.accounts[0]?.id || ''} onChange={(e) => setSetup({ ...setup, accountId: e.target.value })}>
          {r.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmt(a.currentBalance, a.currency)}</option>)}
        </select>
      </label>
      <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Target (months of running cost)<input aria-label="Target months" type="number" min="0.5" step="0.5" className={`${field} mt-1 block w-full`} value={setup.targetMonths} onChange={(e) => setSetup({ ...setup, targetMonths: e.target.value })} /></label>
      <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">Never below (months)<input aria-label="Minimum months" type="number" min="0.5" step="0.5" className={`${field} mt-1 block w-full`} value={setup.minimumMonths} onChange={(e) => setSetup({ ...setup, minimumMonths: e.target.value })} /></label>
      <label className="text-[10px] uppercase tracking-wider text-[#9aa7c0] sm:col-span-2">Monthly running cost (leave empty to work it out from the last 90 days of money paid out)<input aria-label="Monthly running cost" type="number" min="0" step="0.01" className={`${field} mt-1 block w-full`} value={setup.monthlyCostOverride} onChange={(e) => setSetup({ ...setup, monthlyCostOverride: e.target.value })} /></label>
      <div className="flex justify-end gap-2 sm:col-span-2">
        {editing && <button type="button" onClick={() => setEditing(false)} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-[#dae2fd]">Cancel</button>}
        <button disabled={busy || r.accounts.length === 0} type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#0b1326] disabled:opacity-50">Save emergency fund</button>
      </div>
    </form>
  )

  if (!r.configured) {
    return (
      <section className="space-y-4" aria-label="Emergency fund">
        <header><h2 className="text-lg font-semibold text-white">Emergency fund</h2><p className="text-xs text-[#9aa7c0]">Set aside an account as the company&apos;s safety net, and say how many months of running cost it should cover. The balance is that account&apos;s real balance.</p></header>
        {r.canManage ? (r.accounts.length ? setupForm : <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">Add a company account first, then choose it here.</p>) : <p className="rounded-lg border border-dashed border-[#2b3851] p-6 text-center text-xs text-[#9aa7c0]">The emergency fund has not been set up yet. Someone who manages finance can do that.</p>}
        {error && <p role="alert" className="text-xs text-[#ffb4ab]">{error}</p>}
        {message && <p role="status" className="text-xs text-[#4edea3]">{message}</p>}
      </section>
    )
  }

  const balance = Number(r.account?.balance ?? 0)
  const target = Number(r.targetAmount ?? 0)
  const scale = Math.max(target, balance, 1)
  const others = r.accounts.filter((a) => a.id !== r.account?.id && a.currency === r.account?.currency)
  return (
    <section className="space-y-4" aria-label="Emergency fund">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-lg font-semibold text-white">Emergency fund</h2><p className="text-xs text-[#9aa7c0]">Held in <strong>{r.account?.name}</strong>. Money goes in at once; taking money out needs approval.</p></div>
        {r.canManage && <button type="button" onClick={() => { setSetup({ accountId: r.account?.id ?? '', targetMonths: String(Number(r.targetMonths)), minimumMonths: String(Number(r.minimumMonths)), monthlyCostOverride: r.monthlyCostOverride ?? '' }); setEditing((v) => !v) }} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-[#dae2fd]">{editing ? 'Close settings' : 'Settings'}</button>}
      </header>
      {editing && setupForm}
      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div><div className="text-2xl font-bold text-white">{fmt(balance, r.account?.currency ?? '')}</div><div className="text-[11px] text-[#9aa7c0]">{r.coverageMonths === null || r.coverageMonths === undefined ? 'No spending recorded yet, so there is nothing to measure against' : `About ${r.coverageMonths} months of running cost (${fmt(r.monthlyCost ?? 0, r.account?.currency ?? '')} a month, ${r.costSource})`}</div></div>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${bandTone[r.band ?? 'unknown']}`}>{bandText[r.band ?? 'unknown']}</span>
        </div>
        <div className="relative h-3 rounded bg-[#0b1326]" role="img" aria-label={`Fund ${balance} of target ${target}`}>
          <div className={`h-3 rounded ${r.band === 'critical' ? 'bg-[#ffb4ab]' : r.band === 'low' ? 'bg-[#f0b44d]' : 'bg-[#4edea3]'}`} style={{ width: `${Math.min(100, (balance / scale) * 100)}%` }} />
          {target > 0 && <span className="absolute top-[-3px] h-[18px] w-px bg-white" style={{ left: `${(target / scale) * 100}%` }} title="Target" />}
          {Number(r.minimumAmount) > 0 && <span className="absolute top-[-3px] h-[18px] w-px bg-[#ffb4ab]" style={{ left: `${(Number(r.minimumAmount) / scale) * 100}%` }} title="Minimum" />}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-[#bbcabf]">
          <span>Target ({Number(r.targetMonths)} months): <strong>{fmt(r.targetAmount ?? 0, r.account?.currency ?? '')}</strong></span>
          <span>Never below ({Number(r.minimumMonths)} months): <strong>{fmt(r.minimumAmount ?? 0, r.account?.currency ?? '')}</strong></span>
          {Number(r.shortfall) > 0 && <span className="text-[#f0b44d]">Still to set aside: <strong>{fmt(r.shortfall ?? 0, r.account?.currency ?? '')}</strong></span>}
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg border border-[#ffb4ab]/40 bg-[#ffb4ab]/10 p-3 text-xs text-[#ffb4ab]">{error}</p>}
      {message && <p role="status" className="rounded-lg border border-[#4edea3]/40 bg-[#4edea3]/10 p-3 text-xs text-[#4edea3]">{message}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        {r.canManage && (
          <form className={`${card} space-y-2`} onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/reserve/deposit', workspaceId, { ...deposit, fromAccountId: deposit.fromAccountId || others[0]?.id, amount: Number(deposit.amount) }); setDeposit({ fromAccountId: '', amount: '', memo: '' }) }, 'Added to the emergency fund.') }}>
            <h3 className="text-sm font-semibold text-white">Add money</h3>
            <select aria-label="Take from" className={`${field} w-full`} value={deposit.fromAccountId || others[0]?.id || ''} onChange={(e) => setDeposit({ ...deposit, fromAccountId: e.target.value })}>
              {others.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmt(a.currentBalance, a.currency)}</option>)}
            </select>
            <input aria-label="Amount to add" required type="number" min="0.01" step="0.01" className={`${field} w-full`} placeholder="Amount" value={deposit.amount} onChange={(e) => setDeposit({ ...deposit, amount: e.target.value })} />
            <input aria-label="Note" className={`${field} w-full`} placeholder="Note (optional)" value={deposit.memo} onChange={(e) => setDeposit({ ...deposit, memo: e.target.value })} />
            <button disabled={busy || others.length === 0} type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#0b1326] disabled:opacity-50">Move into the fund</button>
            {others.length === 0 && <p className="text-[11px] text-[#9aa7c0]">You need another account in {r.account?.currency} to move money from.</p>}
          </form>
        )}
        <form className={`${card} space-y-2`} onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/reserve/drawdowns', workspaceId, { ...draw, toAccountId: draw.toAccountId || others[0]?.id, amount: Number(draw.amount) }); setDraw({ toAccountId: '', amount: '', reason: '' }) }, 'Sent for approval. Nothing moves until it is approved.') }}>
          <h3 className="text-sm font-semibold text-white">Use the fund (needs approval)</h3>
          <select aria-label="Send to" className={`${field} w-full`} value={draw.toAccountId || others[0]?.id || ''} onChange={(e) => setDraw({ ...draw, toAccountId: e.target.value })}>
            {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input aria-label="Amount needed" required type="number" min="0.01" step="0.01" className={`${field} w-full`} placeholder="Amount" value={draw.amount} onChange={(e) => setDraw({ ...draw, amount: e.target.value })} />
          <textarea aria-label="Why it is needed" required rows={2} className={`${field} w-full`} placeholder="Why is the emergency fund needed?" value={draw.reason} onChange={(e) => setDraw({ ...draw, reason: e.target.value })} />
          <button disabled={busy || others.length === 0} type="submit" className="rounded-lg border border-[#4edea3] px-4 py-2 text-xs font-semibold text-[#4edea3] disabled:opacity-50">Ask for approval</button>
        </form>
      </div>

      {(r.drawdowns?.length ?? 0) > 0 && (
        <div className={card}>
          <h3 className="mb-2 text-sm font-semibold text-white">Requests to use the fund</h3>
          <ul className="space-y-1.5 text-xs">
            {r.drawdowns!.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2"><span className="text-[#dae2fd]">{fmt(d.amount, d.currency)} · {d.reason}</span><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${d.status === 'completed' ? bandTone.healthy : d.status === 'pending' ? bandTone.low : bandTone.unknown}`}>{d.status === 'pending' ? 'waiting for approval' : d.status.replace('_', ' ')}</span></li>
            ))}
          </ul>
          <p className="mt-2 text-[10px] text-[#667085]">Approvers decide these under Approvals &amp; audit.</p>
        </div>
      )}
      {(r.movements?.length ?? 0) > 0 && (
        <div className={card}>
          <h3 className="mb-2 text-sm font-semibold text-white">History of the fund&apos;s account</h3>
          <ul className="divide-y divide-[#2b3851] text-xs">
            {r.movements!.map((m) => (
              <li key={m.id} className="flex justify-between gap-3 py-1.5"><span className="text-[#bbcabf]">{m.date} · {m.description}</span><span className={Number(m.amount) < 0 ? 'text-[#ffb4ab]' : 'text-[#4edea3]'}>{Number(m.amount) > 0 ? '+' : ''}{Number(m.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
