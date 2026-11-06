import React, { useState } from 'react';
import {
  ShieldAlert,
  Plus,
  ArrowDownLeft,
  CheckCircle2,
  AlertTriangle,
  Clock,
  PiggyBank,
  X,
} from 'lucide-react';
import { useReserve, type ReserveBand } from '../reserve/reserveApi';

const BAND_TEXT: Record<ReserveBand, string> = { healthy: 'Healthy', low: 'Below target', critical: 'Below minimum', unknown: 'Not enough data' };
const BAND_COLOR: Record<ReserveBand, string> = { healthy: 'text-[#4edea3]', low: 'text-[#f0d79b]', critical: 'text-[#ffb4ab]', unknown: 'text-[#86948a]' };
const DRAWDOWN_TEXT: Record<string, string> = { pending: 'Waiting for approval', completed: 'Approved and moved', rejected: 'Rejected', cancelled: 'Cancelled', needs_revision: 'Sent back' };

const inputClass = 'w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]';

export const EmergencyFundView: React.FC<{ workspaceId?: string | null }> = ({ workspaceId = null }) => {
  const reserve = useReserve(workspaceId);
  const r = reserve.data;
  const [isDepositModalOpen, setIsDepositModalOpen] = useState(false);
  const [isDrawdownModalOpen, setIsDrawdownModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');

  // Form states
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const [otherAccountId, setOtherAccountId] = useState('');
  const [setup, setSetup] = useState({ accountId: '', targetMonths: '6', minimumMonths: '3', monthlyCostOverride: '' });

  // Stress test state: what-ifs on the real balance and running cost
  const [stressScenario, setStressScenario] = useState<'none' | 'zero_revenue_3mo' | 'market_drop_40' | 'delayed_receivables'>('none');

  const currency = r?.account?.currency ?? 'USD';
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  const fmt = (value: number | string) => `${symbol}${Math.round(Number(value)).toLocaleString()}`;
  const balance = Number(r?.account?.balance ?? 0);
  const target = Number(r?.targetAmount ?? 0);
  const monthlyCost = Number(r?.monthlyCost ?? 0);
  const minimumMonths = Number(r?.minimumMonths ?? 0);
  const targetMonths = Number(r?.targetMonths ?? 0);
  const fundingPercentage = target > 0 ? Math.min(100, (balance / target) * 100) : 0;
  const coverage = r?.coverageMonths ?? null;
  const band: ReserveBand = r?.band ?? 'unknown';
  const otherAccounts = (r?.accounts ?? []).filter((a) => a.currency === currency && a.id !== r?.account?.id);
  const pickedOther = otherAccounts.find((a) => a.id === otherAccountId) ?? otherAccounts[0];

  // Stress test: the assumptions are stated in the text so the result can be checked by hand.
  let simulatedRunway = coverage ?? 0;
  let stressDescription = coverage === null ? 'There is not enough spending history to work out a running cost yet.' : `Normal operating state. ${coverage.toFixed(1)} months of running cost covered.`;
  if (coverage !== null && monthlyCost > 0) {
    if (stressScenario === 'zero_revenue_3mo') {
      simulatedRunway = Math.max(0, coverage - 3);
      stressDescription = `Three full months of zero billing: the fund pays about ${fmt(monthlyCost * 3)} of running cost.`;
    } else if (stressScenario === 'market_drop_40') {
      simulatedRunway = balance / (monthlyCost * 1.25);
      stressDescription = `Spending rises 25% to ${fmt(monthlyCost * 1.25)} a month while income falls: the same balance lasts less time.`;
    } else if (stressScenario === 'delayed_receivables') {
      simulatedRunway = Math.max(0, coverage - 1.5);
      stressDescription = `Assumes about one and a half months of running cost (${fmt(monthlyCost * 1.5)}) is waiting on client payments that arrive 90 days late.`;
    }
  }
  const verdict = coverage === null ? 'Not enough data to judge' : simulatedRunway >= minimumMonths ? 'Stays above the minimum reserve' : simulatedRunway > 0 ? 'Falls below the minimum reserve' : 'Reserve would run out';

  const act = async (run: () => Promise<unknown>, done: string, close?: () => void) => {
    setBusy(true); setProblem(''); setMessage('');
    try { await run(); setMessage(done); close?.(); } catch (e) { setProblem(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(false); }
  };

  const handleDepositSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amountNum = parseFloat(amount);
    if (isNaN(amountNum) || amountNum <= 0 || !pickedOther) return;
    void act(() => reserve.deposit({ fromAccountId: pickedOther.id, amount: amountNum, memo }), 'Added to the emergency fund.', () => { setIsDepositModalOpen(false); setAmount(''); setMemo(''); });
  };

  const handleDrawdownSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amountNum = parseFloat(amount);
    if (isNaN(amountNum) || amountNum <= 0 || !pickedOther || !memo.trim()) return;
    void act(() => reserve.requestDrawdown({ toAccountId: pickedOther.id, amount: amountNum, reason: memo.trim() }), 'Sent for approval. Nothing moves until it is approved.', () => { setIsDrawdownModalOpen(false); setAmount(''); setMemo(''); });
  };

  const handleSetup = (e: React.FormEvent) => {
    e.preventDefault();
    const accountId = setup.accountId || r?.accounts[0]?.id;
    if (!accountId) return;
    void act(() => reserve.configure({
      accountId, targetMonths: Number(setup.targetMonths), minimumMonths: Number(setup.minimumMonths),
      monthlyCostOverride: setup.monthlyCostOverride === '' ? null : Number(setup.monthlyCostOverride),
    }), 'Emergency fund set up.');
  };

  const openDeposit = () => { setProblem(''); setAmount(''); setMemo(''); setOtherAccountId(''); setIsDepositModalOpen(true); };
  const openDrawdown = () => { setProblem(''); setAmount(''); setMemo(''); setOtherAccountId(''); setIsDrawdownModalOpen(true); };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>TREASURY & RISK MANAGEMENT</span>
            <span>/</span>
            <span>CORPORATE EMERGENCY RESERVE & RUNWAY</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Emergency Fund & Capital Reserves
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            The money you keep aside, how many months of running cost it covers, and what-if simulations on your own numbers
          </p>
        </div>

        {r?.configured && (
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              onClick={openDrawdown}
              className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#ffb4ab]/40 text-[#ffb4ab] rounded-md text-xs font-mono font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ArrowDownLeft className="w-3.5 h-3.5" />
              <span>Drawdown Reserve</span>
            </button>
            {r.canManage && (
              <button
                onClick={openDeposit}
                className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
              >
                <Plus className="w-4 h-4 stroke-[2.5]" />
                <span>Allocate to Emergency Fund</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its emergency fund.</div>}
      {(reserve.error || (problem && !isDepositModalOpen && !isDrawdownModalOpen)) && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{reserve.error || problem}</div>}
      {message && <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-2 text-xs text-[#4edea3] flex items-center gap-2"><CheckCircle2 className="w-4 h-4" />{message}</div>}
      {workspaceId && reserve.loading && <div className="text-xs text-[#86948a]">Loading the emergency fund…</div>}

      {/* Not set up yet: choose which account holds the reserve */}
      {r && !r.configured && (
        <form onSubmit={handleSetup} className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 space-y-3 text-xs">
          <h3 className="text-sm font-bold text-white flex items-center gap-2"><PiggyBank className="w-4 h-4 text-[#4edea3]" />Set up the emergency fund</h3>
          {!r.canManage ? <p className="text-[#86948a]">The emergency fund has not been set up yet. Someone with finance access needs to choose the account that holds it.</p>
            : r.accounts.length === 0 ? <p className="text-[#86948a]">Add a company account in Finance first, then choose it here as the reserve.</p> : (
              <>
                <p className="text-[#86948a]">Pick the company account that holds the reserve, and how many months of running cost you want to keep in it.</p>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <label className="block"><span className="block text-[11px] font-mono text-[#86948a] mb-1">Reserve account</span>
                    <select aria-label="Reserve account" className={inputClass} value={setup.accountId || r.accounts[0]?.id || ''} onChange={(e) => setSetup({ ...setup, accountId: e.target.value })}>
                      {r.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
                    </select></label>
                  <label className="block"><span className="block text-[11px] font-mono text-[#86948a] mb-1">Target months</span>
                    <input type="number" min="0.5" step="0.5" className={inputClass} value={setup.targetMonths} onChange={(e) => setSetup({ ...setup, targetMonths: e.target.value })} /></label>
                  <label className="block"><span className="block text-[11px] font-mono text-[#86948a] mb-1">Minimum months</span>
                    <input type="number" min="0.5" step="0.5" className={inputClass} value={setup.minimumMonths} onChange={(e) => setSetup({ ...setup, minimumMonths: e.target.value })} /></label>
                  <label className="block"><span className="block text-[11px] font-mono text-[#86948a] mb-1">Monthly cost (optional)</span>
                    <input type="number" min="0" step="100" placeholder="Worked out for you" className={inputClass} value={setup.monthlyCostOverride} onChange={(e) => setSetup({ ...setup, monthlyCostOverride: e.target.value })} /></label>
                </div>
                <button type="submit" disabled={busy} className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold shadow-sm disabled:opacity-60">{busy ? 'Saving…' : 'Set up emergency fund'}</button>
              </>
            )}
        </form>
      )}

      {r?.configured && (
        <>
          {/* 4 Key Treasury Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
                Total Liquid Reserve Balance
              </div>
              <div className="text-2xl font-bold font-mono text-white">
                {fmt(balance)}
              </div>
              <div className="text-[11px] text-[#4edea3] mt-2">
                {target > 0 ? `Target: ${fmt(target)} (${fundingPercentage.toFixed(1)}% funded)` : 'No target yet: spending history is needed'}
              </div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
                Operating Runway (Zero Revenue)
              </div>
              <div className="text-2xl font-bold font-mono text-[#4edea3]">
                {coverage === null ? '—' : `${coverage.toFixed(1)} Months`}
              </div>
              <div className="text-[11px] text-[#86948a] mt-2">
                {monthlyCost > 0 ? `At ${fmt(monthlyCost)} a month (${r.costSource})` : 'Needs spending history, or a monthly cost you set'}
              </div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
                Minimum Reserve
              </div>
              <div className="text-2xl font-bold font-mono text-white">
                {Number(r.minimumAmount ?? 0) > 0 ? fmt(r.minimumAmount ?? 0) : '—'}
              </div>
              <div className="text-[11px] text-[#86948a] mt-2">
                {minimumMonths} months of running cost
              </div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
                Fund Health
              </div>
              <div className={`text-2xl font-bold font-mono ${BAND_COLOR[band]}`}>
                {BAND_TEXT[band]}
              </div>
              <div className="text-[11px] text-[#86948a] mt-2">
                Held in {r.account?.name ?? 'an account that is no longer available'}
              </div>
            </div>
          </div>

          {/* Progress towards the target reserve */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <PiggyBank className="w-4 h-4 text-[#4edea3]" />
                  Capital Reserve Target Progression ({targetMonths}-Month Runway Goal)
                </h3>
                <p className="text-[11px] text-[#86948a]">
                  {target > 0 ? `${fmt(r.shortfall ?? 0)} remaining to reach the ${fmt(target)} target` : 'The target is worked out from your running cost'}
                </p>
              </div>
              <div className="text-right font-mono">
                <span className="text-lg font-bold text-[#4edea3]">{fundingPercentage.toFixed(1)}%</span>
                <span className="text-xs text-[#86948a]"> of {target > 0 ? fmt(target) : 'target'}</span>
              </div>
            </div>

            <div className="w-full h-3 bg-[#0b1326] rounded-full overflow-hidden p-0.5 border border-[#222a3d] my-3">
              <div
                className="h-full bg-linear-to-r from-[#4edea3] to-[#25a26f] rounded-full transition-all duration-500"
                style={{ width: `${fundingPercentage}%` }}
              />
            </div>
          </div>

          {/* Drawdown requests */}
          {(r.drawdowns?.length ?? 0) > 0 && (
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
              <h3 className="text-sm font-bold text-white mb-1 flex items-center gap-2"><ArrowDownLeft className="w-4 h-4 text-[#ffb4ab]" />Drawdown Requests</h3>
              <p className="text-[11px] text-[#86948a] mb-3">Money only leaves the reserve once the request is approved.</p>
              <div className="divide-y divide-[#222a3d] text-xs">
                {r.drawdowns?.map((d) => (
                  <div key={d.id} className="py-2 flex items-center justify-between gap-3">
                    <div><div className="text-[#dae2fd]">{d.reason}</div><div className="text-[11px] text-[#86948a]">{d.createdAt.slice(0, 10)} • {DRAWDOWN_TEXT[d.status] ?? d.status}</div></div>
                    <div className="font-mono font-bold text-[#ffb4ab]">{fmt(d.amount)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Interactive Stress-Test Scenario Simulator */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <div className="flex items-center gap-2 mb-2">
              <ShieldAlert className="w-4 h-4 text-[#ffb4ab]" />
              <h3 className="text-sm font-bold text-white">Stress-Testing & Shock Simulator</h3>
            </div>
            <p className="text-[11px] text-[#86948a] mb-4">
              What-if scenarios on your real balance and running cost. The assumptions are stated under each result.
            </p>

            {/* Scenario Select Buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-4">
              {([
                ['none', 'Base Case Scenario', 'Standard steady growth', 'bg-[#4edea3]/15 border border-[#4edea3] text-white'],
                ['zero_revenue_3mo', 'Zero Revenue (3 Months)', 'Sudden commercial halt', 'bg-[#ffb4ab]/15 border border-[#ffb4ab] text-white'],
                ['market_drop_40', '-40% Market Downturn', 'Protracted bidding freeze', 'bg-[#ffb4ab]/15 border border-[#ffb4ab] text-white'],
                ['delayed_receivables', 'Receivables Delay (90 Days)', 'Enterprise payment stalls', 'bg-[#adc6ff]/15 border border-[#adc6ff] text-white'],
              ] as const).map(([id, title, sub, active]) => (
                <button
                  key={id}
                  onClick={() => setStressScenario(id)}
                  className={`p-2.5 rounded text-left text-xs transition-all cursor-pointer ${stressScenario === id ? active : 'bg-[#0b1326] border border-[#222a3d] text-[#86948a] hover:text-white'}`}
                >
                  <div className="font-bold">{title}</div>
                  <div className="text-[10px] mt-0.5">{sub}</div>
                </button>
              ))}
            </div>

            {/* Simulation Output Box */}
            <div className="p-4 bg-[#0b1326] border border-[#222a3d] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  {simulatedRunway >= minimumMonths && coverage !== null ? <CheckCircle2 className="w-4 h-4 text-[#4edea3]" /> : <AlertTriangle className="w-4 h-4 text-[#ffb4ab]" />}
                  <span>Verdict: {verdict}</span>
                </div>
                <p className="text-xs text-[#86948a] mt-1">{stressDescription}</p>
              </div>

              <div className="flex items-center gap-6 font-mono text-xs">
                <div>
                  <div className="text-[10px] text-[#86948a]">Remaining Runway</div>
                  <div className="text-xl font-bold text-[#4edea3]">{coverage === null ? '—' : `${simulatedRunway.toFixed(1)} Months`}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#86948a]">Fund Status</div>
                  <div className="text-xl font-bold text-white">{BAND_TEXT[band]}</div>
                </div>
              </div>
            </div>
          </div>

          {/* Historical Reserve Transaction Ledger */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <h3 className="text-sm font-bold text-white mb-1 flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#4edea3]" />
              Reserve Allocations & Movement History
            </h3>
            <p className="text-[11px] text-[#86948a] mb-4">
              The latest posted movements of the reserve account, with the balance after each
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0b1326] text-[#86948a] font-mono border-b border-[#222a3d]">
                  <tr>
                    <th className="py-2.5 px-4">Record ID / Date</th>
                    <th className="py-2.5 px-4">Action Type</th>
                    <th className="py-2.5 px-4">Description</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4 text-right">Balance After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222a3d]">
                  {reserve.movements.length === 0 && (
                    <tr><td colSpan={5} className="py-8 text-center text-[#86948a]">Nothing has moved in or out of the reserve account yet.</td></tr>
                  )}
                  {reserve.movements.map((record) => (
                    <tr key={record.id} className="hover:bg-[#171f33]/60 transition-colors">
                      <td className="py-3 px-4 font-mono">
                        <div className="font-semibold text-white">{`RSV-${record.id.slice(0, 8).toUpperCase()}`}</div>
                        <div className="text-[11px] text-[#86948a]">{record.date}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold ${
                            record.amount >= 0
                              ? 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20'
                              : 'bg-[#ffb4ab]/10 text-[#ffb4ab] border border-[#ffb4ab]/20'
                          }`}
                        >
                          {record.kind}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[#dae2fd]">{record.description}</td>
                      <td className={`py-3 px-4 text-right font-mono font-bold ${record.amount < 0 ? 'text-[#ffb4ab]' : 'text-[#4edea3]'}`}>
                        {record.amount < 0 ? '-' : '+'}{fmt(Math.abs(record.amount))}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-white">{fmt(record.balanceAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Allocate / Deposit Modal */}
      {isDepositModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-[#4edea3]/10 text-[#4edea3]">
                  <PiggyBank className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Allocate to Emergency Fund</h3>
                  <p className="text-[11px] text-[#86948a]">Move money from another company account into the reserve</p>
                </div>
              </div>
              <button onClick={() => setIsDepositModalOpen(false)} className="p-1 rounded hover:bg-[#171f33] text-[#86948a] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDepositSubmit} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">From account*</label>
                <select required className={inputClass} value={pickedOther?.id ?? ''} onChange={(e) => setOtherAccountId(e.target.value)}>
                  {otherAccounts.length === 0 && <option value="">No other {currency} account</option>}
                  {otherAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmt(a.currentBalance)})</option>)}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">Allocation Amount ({currency})*</label>
                <input type="number" step="0.01" min="0.01" required placeholder="25000" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputClass} font-mono`} />
              </div>

              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">Allocation Description / Note</label>
                <input type="text" value={memo} placeholder="Transfer to the reserve fund" onChange={(e) => setMemo(e.target.value)} className={inputClass} />
              </div>

              <div className="p-3 bg-[#4edea3]/5 border border-[#4edea3]/20 rounded text-[11px] text-[#dae2fd]">
                Moves the money at once and records it in your ledger.{monthlyCost > 0 && Number(amount) > 0 ? ` It adds about ${(Number(amount) / monthlyCost).toFixed(1)} months of runway.` : ''}
              </div>

              {problem && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-300">{problem}</div>}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button type="button" onClick={() => setIsDepositModalOpen(false)} className="px-3 py-1.5 rounded text-[#86948a] hover:text-white transition-colors">Cancel</button>
                <button type="submit" disabled={busy || !pickedOther} className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-60">
                  {busy ? 'Saving…' : 'Execute Deposit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Drawdown Modal */}
      {isDrawdownModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-[#ffb4ab]/10 text-[#ffb4ab]">
                  <ArrowDownLeft className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Emergency Fund Drawdown</h3>
                  <p className="text-[11px] text-[#86948a]">Ask to move reserve money into an operating account</p>
                </div>
              </div>
              <button onClick={() => setIsDrawdownModalOpen(false)} className="p-1 rounded hover:bg-[#171f33] text-[#86948a] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDrawdownSubmit} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">Into account*</label>
                <select required className={inputClass} value={pickedOther?.id ?? ''} onChange={(e) => setOtherAccountId(e.target.value)}>
                  {otherAccounts.length === 0 && <option value="">No other {currency} account</option>}
                  {otherAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">Drawdown Amount ({currency})*</label>
                <input type="number" step="0.01" min="0.01" required placeholder="15000" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputClass} font-mono focus:border-[#ffb4ab]`} />
              </div>

              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">Purpose / Justification*</label>
                <input type="text" required value={memo} placeholder="Why the reserve is being used" onChange={(e) => setMemo(e.target.value)} className={inputClass} />
              </div>

              <div className="p-3 bg-[#ffb4ab]/10 border border-[#ffb4ab]/30 rounded text-[11px] text-[#dae2fd]">
                This is sent for approval. <strong>Nothing moves</strong> until the request is approved.
              </div>

              {problem && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-300">{problem}</div>}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button type="button" onClick={() => setIsDrawdownModalOpen(false)} className="px-3 py-1.5 rounded text-[#86948a] hover:text-white transition-colors">Cancel</button>
                <button type="submit" disabled={busy || !pickedOther} className="px-4 py-1.5 bg-[#ffb4ab] hover:bg-[#ff897d] text-[#690005] rounded font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-60">
                  {busy ? 'Sending…' : 'Request Drawdown'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
