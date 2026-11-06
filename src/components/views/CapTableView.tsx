import React from 'react';
import { Download } from 'lucide-react';
import { usePartners } from '../partners/partnerApi';

const COLORS = ['#4edea3', '#3b82f6', '#9747ff', '#e0b44a', '#ff7886', '#38bdf8', '#a78bfa', '#f59e0b'];

/** Money in a currency: $ for USD, otherwise the code. */
const money = (value: number, currency: string) => `${currency === 'USD' ? '$' : `${currency} `}${Math.round(value).toLocaleString()}`;

export const CapTableView: React.FC<{ workspaceId?: string | null }> = ({ workspaceId = null }) => {
  const partners = usePartners(workspaceId);
  const d = partners.dashboard;
  const owners = partners.owners;
  const valuation = d?.valuation ?? null;
  const valueOf = (percent: number) => (valuation ? money((Number(valuation.amount) * percent) / 100, valuation.currency) : '—');
  const largest = [...owners].sort((a, b) => b.ownershipPercent - a.ownershipPercent)[0];
  const allocated = owners.reduce((sum, o) => sum + o.ownershipPercent, 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>CORPORATE GOVERNANCE</span>
            <span>/</span>
            <span>EQUITY & CAP TABLE</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Capitalization Table & Equity Ledger
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            {d ? `${d.company.name} ownership, profit shares and the latest recorded valuation` : 'Company ownership, profit shares and the latest recorded valuation'}
          </p>
        </div>

        {partners.seesOwners && (
          <button
            onClick={() => {
              const rows = owners.map((o) => ({ owner: o.name, email: o.email, role: o.role, ownershipPercent: o.ownershipPercent, profitSharePercent: o.profitSharePercent, equityValue: valuation ? (Number(valuation.amount) * o.ownershipPercent) / 100 : null, currency: valuation?.currency ?? null }));
              const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(rows, null, 2));
              const downloadAnchor = document.createElement('a');
              downloadAnchor.setAttribute('href', dataStr);
              downloadAnchor.setAttribute('download', 'cap_table.json');
              document.body.appendChild(downloadAnchor);
              downloadAnchor.click();
              downloadAnchor.remove();
            }}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#86948a]" />
            <span>Export Cap Table</span>
          </button>
        )}
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its ownership.</div>}
      {partners.error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{partners.error}</div>}
      {workspaceId && partners.loading && <div className="text-xs text-[#86948a]">Loading ownership…</div>}

      {d && (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Company Valuation</div>
              <div className="text-2xl font-bold font-mono text-white">{valuation ? money(Number(valuation.amount), valuation.currency) : '—'}</div>
              <div className="text-[11px] text-[#4edea3] mt-2">{valuation ? `As of ${valuation.asOf} • ${valuation.method.replace(/_/g, ' ')}` : 'No valuation recorded yet'}</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Owners</div>
              <div className="text-2xl font-bold font-mono text-[#4edea3]">{partners.seesOwners ? owners.length : '—'}</div>
              <div className="text-[11px] text-[#86948a] mt-2">{partners.seesOwners ? `${allocated.toFixed(1)}% of the company is allocated` : 'Only owners and administrators see everyone'}</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">{partners.seesOwners ? 'Largest Owner' : 'Your Ownership'}</div>
              <div className="text-2xl font-bold font-mono text-white">{partners.seesOwners ? (largest ? `${largest.ownershipPercent}%` : '—') : `${Number(d.you.ownershipPercent)}%`}</div>
              <div className="text-[11px] text-[#4edea3] mt-2">{partners.seesOwners ? (largest?.name ?? 'No owners recorded yet') : `${Number(d.you.profitSharePercent)}% of profit`}</div>
            </div>

            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
              <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Not Allocated</div>
              <div className="text-2xl font-bold font-mono text-[#adc6ff]">{partners.seesOwners ? `${partners.unallocatedPercent}%` : '—'}</div>
              <div className="text-[11px] text-[#86948a] mt-2">Ownership not yet given to anyone</div>
            </div>
          </div>

          {partners.seesOwners ? (
            <>
              {/* Visual Ownership Bar */}
              <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 space-y-3">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-white font-semibold uppercase">Equity Allocation Visualizer</span>
                  <span className="text-[#86948a]">{allocated.toFixed(1)}% allocated</span>
                </div>

                <div className="w-full h-4 bg-[#0b1326] rounded-full overflow-hidden flex border border-[#222a3d]">
                  {owners.map((o, i) => (
                    <div key={o.userId} style={{ width: `${Math.max(0, o.ownershipPercent)}%`, backgroundColor: COLORS[i % COLORS.length] }} className="h-full" title={`${o.name} (${o.ownershipPercent}%)`} />
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs font-mono pt-1">
                  {owners.map((o, i) => (
                    <div key={o.userId} className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                      <span className="text-[#dae2fd]">{o.name} ({o.ownershipPercent}%)</span>
                    </div>
                  ))}
                  {owners.length === 0 && <span className="text-[#86948a]">No owners have been recorded yet.</span>}
                </div>
              </div>

              {/* Owner Table */}
              <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
                      <tr>
                        <th className="p-3">Owner</th>
                        <th className="p-3">Role</th>
                        <th className="p-3 text-right">Profit Share</th>
                        <th className="p-3 text-right">Ownership %</th>
                        <th className="p-3 text-right">Current Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
                      {owners.map((o) => (
                        <tr key={o.userId} className="hover:bg-[#171f33]/70 transition-colors">
                          <td className="p-3 font-sans font-semibold text-white">{o.name}<div className="text-[10px] font-normal text-[#86948a]">{o.email}</div></td>
                          <td className="p-3 text-[#bbcabf] font-sans">{o.role}</td>
                          <td className="p-3 text-right font-bold text-[#adc6ff]">{o.profitSharePercent}%</td>
                          <td className="p-3 text-right font-bold text-[#4edea3]">{o.ownershipPercent}%</td>
                          <td className="p-3 text-right font-bold text-white">{valueOf(o.ownershipPercent)}</td>
                        </tr>
                      ))}
                      {owners.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-[#86948a] font-sans">No owners have been recorded yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
              {!valuation && <p className="text-xs text-[#f0b44d]">Equity values need a valuation. Record one in the company workspace overview.</p>}
            </>
          ) : (
            <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5 text-sm text-[#dae2fd]">
              Your stake: {Number(d.you.ownershipPercent)}% ownership and {Number(d.you.profitSharePercent)}% of profit{valuation ? `, worth ${valueOf(Number(d.you.ownershipPercent))}` : ''}.
            </div>
          )}
        </>
      )}
    </div>
  );
};
