import React, { useState } from 'react';
import {
  PieChart,
  DollarSign,
  CheckCircle2,
  Calendar,
  X,
  Landmark,
} from 'lucide-react';
import { usePartners, initialsOf } from '../partners/partnerApi';

interface PartnerManagementViewProps {
  /** The company workspace whose partners are shown; without one, nothing is loaded. */
  workspaceId?: string | null;
  onNavigateTab?: (tab: any) => void;
}

const STATUS_TEXT: Record<string, string> = { pending: 'Waiting', approved: 'Approved', paid: 'Paid', rejected: 'Rejected', cancelled: 'Cancelled', needs_revision: 'Sent back' };
const NOT_OWED = ['paid', 'rejected', 'cancelled'];

export const PartnerManagementView: React.FC<PartnerManagementViewProps> = ({ workspaceId = null, onNavigateTab }) => {
  const data = usePartners(workspaceId);
  const dash = data.dashboard;
  const currency = dash?.company.currency ?? 'USD';
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  const money = (value: number) => `${symbol}${Math.round(value).toLocaleString()}`;

  const [isPayoutModalOpen, setIsPayoutModalOpen] = useState(false);
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutCurrency, setPayoutCurrency] = useState('');
  const [payoutNote, setPayoutNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');

  // Profit Distribution Calculator State
  const [distributablePool, setDistributablePool] = useState<number>(0);

  const partners = data.owners;
  const year = String(new Date().getUTCFullYear());
  // Figures are kept per currency and never added across currencies: these use the company's own.
  const sameCurrency = data.distributions.filter((x) => x.currency === currency);
  const lineRows = sameCurrency.flatMap((x) => x.lines.map((l) => ({ x, l })));
  const paidByPartner = (userId: string, onlyThisYear: boolean) =>
    lineRows.filter(({ x, l }) => l.partnerUserId === userId && l.status === 'paid' && (!onlyThisYear || (x.paidAt ?? x.createdAt).startsWith(year))).reduce((sum, { l }) => sum + Number(l.amount), 0);
  const owedByPartner = (userId: string) =>
    lineRows.filter(({ l }) => l.partnerUserId === userId && !NOT_OWED.includes(l.status)).reduce((sum, { l }) => sum + Number(l.amount), 0);
  const valuation = dash?.valuation ?? null;
  const allocatedPercent = partners.reduce((sum, p) => sum + p.ownershipPercent, 0);
  const totalPayoutsYtd = partners.reduce((sum, p) => sum + paidByPartner(p.userId, true), 0);
  const totalOwed = partners.reduce((sum, p) => sum + owedByPartner(p.userId), 0);
  const paidCount = sameCurrency.filter((x) => x.status === 'paid' && (x.paidAt ?? x.createdAt).startsWith(year)).length;

  const openModal = () => { setProblem(''); setMessage(''); setPayoutAmount(''); setPayoutNote(''); setPayoutCurrency(currency); setIsPayoutModalOpen(true); };

  const handlePayoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountNum = parseFloat(payoutAmount);
    if (isNaN(amountNum) || amountNum <= 0 || !payoutNote.trim() || busy) return;
    setBusy(true); setProblem('');
    try {
      await data.propose({ amount: amountNum, currency: (payoutCurrency || currency).toUpperCase(), reason: payoutNote.trim() });
      setIsPayoutModalOpen(false);
      setMessage('Sent for approval. No money moves until it is approved.');
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The distribution could not be submitted');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>GOVERNANCE & EQUITY</span>
            <span>/</span>
            <span>PARTNER MANAGEMENT & PROFIT PAYOUTS</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Partner Management & Distribution Payouts
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Partner equity shares, pro-rata profit distributions that go through approval, and the history of what each partner was paid
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {onNavigateTab && (
            <button
              onClick={() => onNavigateTab('connected-banks')}
              className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#4edea3]/30 rounded-md text-xs font-mono text-[#4edea3] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Landmark className="w-3.5 h-3.5 text-[#4edea3]" />
              <span>Wise, Payoneer &amp; Mercury</span>
            </button>
          )}

          {workspaceId && (
            <button
              onClick={openModal}
              className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <DollarSign className="w-4 h-4 stroke-[2.5]" />
              <span>Propose Partner Payout</span>
            </button>
          )}
        </div>
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its partners.</div>}
      {data.error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{data.error}</div>}
      {message && <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-2 text-xs text-[#4edea3] flex items-center gap-2"><CheckCircle2 className="w-4 h-4" />{message}</div>}
      {workspaceId && data.loading && <div className="text-xs text-[#86948a]">Loading partners…</div>}

      {dash && (
        <>
          {/* 4 Partner Key Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Total Partner Equity Value</div>
              <div className="text-2xl font-bold font-mono text-white">{valuation ? `${valuation.currency === 'USD' ? '$' : `${valuation.currency} `}${Math.round((Number(valuation.amount) * allocatedPercent) / 100).toLocaleString()}` : '—'}</div>
              <div className="text-[11px] text-[#4edea3] mt-2">{valuation ? `${allocatedPercent.toFixed(1)}% of a ${Math.round(Number(valuation.amount)).toLocaleString()} valuation` : 'No valuation recorded yet'}</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Total Distributions Paid YTD</div>
              <div className="text-2xl font-bold font-mono text-[#4edea3]">{money(totalPayoutsYtd)}</div>
              <div className="text-[11px] text-[#86948a] mt-2">Across {paidCount} paid {paidCount === 1 ? 'distribution' : 'distributions'}</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Awaiting Approval or Payment</div>
              <div className="text-2xl font-bold font-mono text-[#ffb4ab]">{money(totalOwed)}</div>
              <div className="text-[11px] text-[#86948a] mt-2">Proposed distributions not yet paid</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Active Equity Partners</div>
              <div className="text-2xl font-bold font-mono text-white">{data.seesOwners ? partners.length : '—'} {data.seesOwners ? (partners.length === 1 ? 'Stakeholder' : 'Stakeholders') : ''}</div>
              <div className="text-[11px] text-[#adc6ff] mt-2">{data.seesOwners ? `${allocatedPercent.toFixed(1)}% of ownership allocated` : 'Only owners and administrators see everyone'}</div>
            </div>
          </div>

          {!data.seesOwners && (
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 text-sm text-[#dae2fd]">
              Your stake: {Number(dash.you.ownershipPercent)}% ownership and {Number(dash.you.profitSharePercent)}% of profit.
            </div>
          )}

          {/* Partners Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {partners.map((partner) => (
              <div key={partner.userId} className="p-5 bg-[#131b2e] border border-[#222a3d] rounded-lg space-y-4 hover:border-[#334155] transition-all">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-[#4edea3]/15 border border-[#4edea3]/30 flex items-center justify-center font-mono font-bold text-sm text-[#4edea3]">
                      {initialsOf(partner.name)}
                    </div>
                    <div>
                      <h3 className="font-bold text-white text-sm flex items-center gap-2">
                        {partner.name}
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20">
                          {partner.ownershipPercent}% Equity
                        </span>
                      </h3>
                      <p className="text-xs text-[#86948a]">{partner.role}</p>
                    </div>
                  </div>

                  <button
                    onClick={openModal}
                    className="px-2.5 py-1 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded text-[11px] font-mono text-[#4edea3] transition-colors cursor-pointer"
                  >
                    Propose Payout
                  </button>
                </div>

                {/* Financial Ledger Data for this Partner */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 bg-[#0b1326] border border-[#222a3d] rounded text-xs">
                  <div>
                    <div className="text-[10px] text-[#86948a]">Profit Share</div>
                    <div className="font-mono font-bold text-white">{partner.profitSharePercent}%</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#86948a]">Equity Value</div>
                    <div className="font-mono font-bold text-white">{valuation ? `${valuation.currency === 'USD' ? '$' : `${valuation.currency} `}${Math.round((Number(valuation.amount) * partner.ownershipPercent) / 100).toLocaleString()}` : '—'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#86948a]">Total Paid YTD</div>
                    <div className="font-mono font-bold text-[#4edea3]">{money(paidByPartner(partner.userId, true))}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#86948a]">Awaiting</div>
                    <div className="font-mono font-bold text-[#ffb4ab]">{money(owedByPartner(partner.userId))}</div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono text-[#86948a] pt-1">
                  <span>{partner.email ?? 'No email on record'}</span>
                  <span>Paid to date: {money(paidByPartner(partner.userId, false))}</span>
                </div>
              </div>
            ))}
            {data.seesOwners && partners.length === 0 && <p className="text-xs text-[#86948a]">No owners have been recorded yet.</p>}
          </div>

          {/* Interactive Live Profit Distribution Simulator */}
          {data.seesOwners && (
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <PieChart className="w-4 h-4 text-[#4edea3]" />
                    Automated Profit Distribution Waterfall Calculator
                  </h3>
                  <p className="text-[11px] text-[#86948a]">
                    Shows how an amount would split between partners by their profit share
                  </p>
                </div>

                <div className="flex items-center gap-2 text-xs font-mono">
                  <span className="text-[#86948a]">Available Distributable Cash:</span>
                  <div className="flex items-center gap-1 bg-[#0b1326] border border-[#222a3d] rounded px-2.5 py-1">
                    <span className="text-[#4edea3] font-bold">{symbol.trim()}</span>
                    <input
                      type="number"
                      step="5000"
                      value={distributablePool}
                      onChange={(e) => setDistributablePool(Math.max(0, parseFloat(e.target.value) || 0))}
                      className="w-24 bg-transparent text-white font-bold focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {partners.map((partner) => {
                  const calculatedPayout = (distributablePool * partner.profitSharePercent) / 100;
                  return (
                    <div key={partner.userId} className="p-3.5 bg-[#0b1326] border border-[#222a3d] rounded-lg">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-semibold text-white">{partner.name}</span>
                        <span className="font-mono text-[#4edea3] font-bold">{partner.profitSharePercent}%</span>
                      </div>
                      <div className="text-xl font-bold font-mono text-[#4edea3] mt-2">{money(calculatedPayout)}</div>
                      <div className="text-[10px] text-[#86948a] mt-1">Share of the amount above</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Historical Payout Ledger Table */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <h3 className="text-sm font-bold text-white mb-1 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#4edea3]" />
              Partner Distribution History
            </h3>
            <p className="text-[11px] text-[#86948a] mb-4">
              Every distribution proposed to partners, with its approval and payment status
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0b1326] text-[#86948a] font-mono border-b border-[#222a3d]">
                  <tr>
                    <th className="py-2.5 px-4">Distribution ID / Date</th>
                    <th className="py-2.5 px-4">Partner Name</th>
                    <th className="py-2.5 px-4">Distribution Status</th>
                    <th className="py-2.5 px-4">Reference / Split</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222a3d]">
                  {data.distributions.length === 0 && (
                    <tr><td colSpan={6} className="py-8 text-center text-[#86948a]">No distributions have been proposed yet.</td></tr>
                  )}
                  {data.distributions.flatMap((x) => x.lines.map((l) => (
                    <tr key={l.id} className="hover:bg-[#171f33]/60 transition-colors">
                      <td className="py-3 px-4 font-mono">
                        <div className="font-semibold text-white">{`DIST-${x.id.slice(0, 8).toUpperCase()}`}</div>
                        <div className="text-[11px] text-[#86948a]">{x.createdAt.slice(0, 10)}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-white">{l.partnerName ?? 'Owner'}</div>
                        <div className="text-[11px] text-[#86948a]">{x.reason}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-[#171f33] text-[#dae2fd] border border-[#2d3449] text-[10px] font-mono">
                          {STATUS_TEXT[x.status] ?? x.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px]">
                        <div className="text-[#dae2fd]">Split by profit share</div>
                        <div className="text-[#86948a]">{Number(l.profitSharePercent)}% of {Number(x.totalAmount).toLocaleString()} {x.currency}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-[#4edea3]">
                        {x.currency === 'USD' ? '$' : `${x.currency} `}{Number(l.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${l.status === 'paid' ? 'bg-[#4edea3]/10 text-[#4edea3] border-[#4edea3]/20' : NOT_OWED.includes(l.status) ? 'bg-[#ffb4ab]/10 text-[#ffb4ab] border-[#ffb4ab]/20' : 'bg-[#f0b44d]/10 text-[#f0d79b] border-[#f0b44d]/30'}`}>
                          {l.status === 'paid' && <CheckCircle2 className="w-2.5 h-2.5" />}
                          {STATUS_TEXT[l.status] ?? l.status}
                        </span>
                      </td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Propose Payout Modal */}
      {isPayoutModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-[#4edea3]/10 text-[#4edea3]">
                  <DollarSign className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Propose Partner Distribution</h3>
                  <p className="text-[11px] text-[#86948a]">Split between partners by profit share, then sent for approval</p>
                </div>
              </div>
              <button onClick={() => setIsPayoutModalOpen(false)} className="p-1 rounded hover:bg-[#171f33] text-[#86948a] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePayoutSubmit} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Total Amount*</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="25000"
                    value={payoutAmount}
                    onChange={(e) => setPayoutAmount(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white font-mono focus:outline-none focus:border-[#4edea3]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#86948a] mb-1">Currency*</label>
                  <input
                    type="text"
                    maxLength={3}
                    required
                    value={payoutCurrency}
                    onChange={(e) => setPayoutCurrency(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white font-mono focus:outline-none focus:border-[#4edea3]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-mono text-[#86948a] mb-1">What is it for?*</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Quarterly profit distribution"
                  value={payoutNote}
                  onChange={(e) => setPayoutNote(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white focus:outline-none focus:border-[#4edea3]"
                />
              </div>

              {partners.length > 0 && Number(payoutAmount) > 0 && (
                <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded space-y-1 font-mono">
                  {partners.map((p) => (
                    <div key={p.userId} className="flex justify-between"><span className="text-[#86948a]">{p.name} ({p.profitSharePercent}%)</span><span className="text-white">{(Number(payoutAmount) * p.profitSharePercent / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span></div>
                  ))}
                </div>
              )}

              <div className="p-3 bg-[#4edea3]/5 border border-[#4edea3]/20 rounded text-[11px] text-[#dae2fd]">
                This goes to Approvals first. <strong>No money moves</strong> until it is approved, and the payment is then recorded in your books.
              </div>

              {problem && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-300">{problem}</div>}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button type="button" onClick={() => setIsPayoutModalOpen(false)} className="px-3 py-1.5 rounded text-[#86948a] hover:text-white transition-colors">Cancel</button>
                <button type="submit" disabled={busy} className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-60">
                  {busy ? 'Sending…' : 'Submit for Approval'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
