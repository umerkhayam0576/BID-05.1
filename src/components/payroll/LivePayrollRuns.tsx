import React, { useState } from 'react';
import { CheckCircle2, CreditCard, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { usePayrollMonth, type PayrollRun } from './payrollApi';

const symbolOf = (currency: string) => (currency === 'USD' ? '$' : `${currency} `);
const money = (value: string | number, currency: string) => `${symbolOf(currency)}${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthOf = (offset: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); };
const TONE: Record<PayrollRun['status'], string> = {
  paid: 'bg-[#4edea3]/10 text-[#4edea3] border-[#4edea3]/20',
  approved: 'bg-[#adc6ff]/10 text-[#adc6ff] border-[#adc6ff]/20',
  draft: 'bg-[#f0b44d]/10 text-[#f0d79b] border-[#f0b44d]/30',
  cancelled: 'bg-[#ffb4ab]/10 text-[#ffb4ab] border-[#ffb4ab]/20',
};

/** The company's real payroll for one month: draft a run per currency, approve it, then pay it from a company account, which records the payment in the ledger. */
export const LivePayrollRuns: React.FC<{ workspaceId: string | null }> = ({ workspaceId }) => {
  const [offset, setOffset] = useState(0);
  const month = monthOf(offset);
  const payroll = usePayrollMonth(workspaceId, month);
  const [payFrom, setPayFrom] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const d = payroll.data;

  const act = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(''); setMessage('');
    try { await run(); setMessage(done); setConfirming(null); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(false); }
  };
  const missing = (d?.currencies ?? []).filter((c) => !d?.runs.some((r) => r.currency === c));

  return (
    <div id="real-payroll-runs" className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#4edea3]" />
            Payroll for the Month
          </h3>
          <p className="text-[11px] text-[#86948a]">The real run on your company records: draft it from each person&apos;s monthly pay, approve it, then pay it from a company account.</p>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs">
          <button type="button" aria-label="Previous month" onClick={() => setOffset(offset - 1)} className="p-1.5 rounded bg-[#171f33] border border-[#2d3449] text-[#dae2fd] hover:bg-[#222a3d]"><ChevronLeft className="w-4 h-4" /></button>
          <span className="text-white font-bold w-20 text-center">{month}</span>
          <button type="button" aria-label="Next month" disabled={offset >= 1} onClick={() => setOffset(offset + 1)} className="p-1.5 rounded bg-[#171f33] border border-[#2d3449] text-[#dae2fd] hover:bg-[#222a3d] disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
        </div>
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#0b1326] p-3 text-xs text-[#86948a]">Open a company workspace to run its payroll.</div>}
      {(error || payroll.error) && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error || payroll.error}</div>}
      {message && <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-2 text-xs text-[#4edea3] flex items-center gap-2"><CheckCircle2 className="w-4 h-4" />{message}</div>}
      {workspaceId && payroll.loading && <div className="text-xs text-[#86948a]">Loading payroll…</div>}
      {d && d.runs.length === 0 && missing.length === 0 && <p className="rounded-lg border border-dashed border-[#222a3d] p-4 text-center text-xs text-[#86948a]">No monthly pay is set for {month}. Add pay for your people in the Workforce Directory.</p>}

      {d?.canManage && missing.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {missing.map((c) => (
            <button key={c} type="button" disabled={busy} onClick={() => void act(() => payroll.createDraft(c), `${c} payroll draft created for ${month}.`)} className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded-md text-xs font-semibold disabled:opacity-60">
              Create {c} draft for {month}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-3">
        {d?.runs.map((r) => {
          const accounts = d.accounts.filter((a) => a.currency === r.currency);
          const deductions = r.items.reduce((sum, i) => sum + Number(i.deductionAmount), 0);
          return (
            <div key={r.id} className="p-4 bg-[#0b1326] border border-[#222a3d] rounded-lg space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-white">{r.currency} payroll</span>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${TONE[r.status]}`}>{r.status}</span>
                </div>
                <div className="text-right font-mono">
                  <div className="text-lg font-bold text-white">{money(r.totalGross, r.currency)}</div>
                  <div className="text-[10px] text-[#86948a]">{r.items.length} {r.items.length === 1 ? 'person' : 'people'}, before deductions{deductions > 0 ? ` • ${money(deductions, r.currency)} advance repayments` : ''}</div>
                </div>
              </div>

              <div className="divide-y divide-[#1a2337] text-xs">
                {r.items.map((i) => (
                  <div key={i.id} className="py-1.5 flex items-center justify-between">
                    <span className="text-[#dae2fd]">{i.employeeName}{i.employeeNumber ? <span className="text-[#86948a] font-mono"> • {i.employeeNumber}</span> : null}</span>
                    <span className="font-mono text-white">
                      {money(i.grossAmount, i.currency)}
                      {Number(i.deductionAmount) > 0 && <span className="text-[#ffb4ab]"> − {money(i.deductionAmount, i.currency)} advance</span>}
                    </span>
                  </div>
                ))}
              </div>

              {d.canManage && r.status === 'draft' && (
                <button type="button" disabled={busy} onClick={() => void act(() => payroll.change(r.id, 'approved'), `${r.currency} payroll approved.`)} className="h-8 px-3 bg-[#adc6ff]/15 border border-[#adc6ff]/30 text-[#adc6ff] rounded text-xs font-semibold disabled:opacity-60">Approve payroll</button>
              )}
              {d.canManage && r.status === 'approved' && (
                accounts.length === 0 ? (
                  <p className="text-[11px] text-[#86948a]">To pay this you need an active {r.currency} company account and finance access.</p>
                ) : (
                  <div className="space-y-2">
                    <div className="text-[11px] text-[#86948a]">Pay from</div>
                    <div className="flex flex-wrap gap-2">
                      {accounts.map((a) => (
                        <button key={a.id} type="button" onClick={() => setPayFrom({ ...payFrom, [r.id]: a.id })} className={`h-8 px-3 rounded text-xs font-mono border ${payFrom[r.id] === a.id ? 'bg-[#4edea3] text-[#003824] border-[#4edea3]' : 'bg-[#171f33] text-[#dae2fd] border-[#2d3449]'}`}>{a.name}</button>
                      ))}
                    </div>
                    {confirming === r.id ? (
                      <button type="button" disabled={busy} onClick={() => void act(() => payroll.change(r.id, 'paid', payFrom[r.id]), `${r.currency} payroll paid and recorded in the ledger.`)} className="h-8 px-3 bg-[#ff7886] text-[#4a000d] rounded text-xs font-bold disabled:opacity-60">Yes, pay now. This cannot be undone</button>
                    ) : (
                      <button type="button" disabled={!payFrom[r.id]} onClick={() => setConfirming(r.id)} className="h-8 px-3 bg-[#4edea3] text-[#003824] rounded text-xs font-semibold disabled:opacity-50">Mark as paid</button>
                    )}
                  </div>
                )
              )}
              {d.canManage && (r.status === 'draft' || r.status === 'approved') && (
                <button type="button" disabled={busy} onClick={() => void act(() => payroll.change(r.id, 'cancelled'), `${r.currency} payroll cancelled.`)} className="ml-2 h-8 px-3 bg-[#171f33] border border-[#2d3449] text-[#86948a] hover:text-white rounded text-xs disabled:opacity-60">Cancel payroll</button>
              )}
              {r.status === 'paid' && r.paidAt && <p className="text-[11px] text-[#86948a] flex items-center gap-1"><Clock className="w-3 h-3" /> Paid on {r.paidAt.slice(0, 10)}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
};
