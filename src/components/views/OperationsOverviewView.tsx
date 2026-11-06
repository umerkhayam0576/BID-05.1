import React from 'react';
import {
  TrendingUp,
  FileQuestion,
  FileSpreadsheet,
  Users,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Building2,
  Layers,
  Sparkles,
  ArrowUpRight,
  AlertTriangle,
  CalendarClock,
  ArrowRight,
} from 'lucide-react';
import { NavTabId } from '../Sidebar';

/** Figures for the cockpit, taken from the company's real records by the screens that own them. */
export interface OverviewData {
  hasWorkspace: boolean;
  companyName: string;
  pipeline: { currency: string; total: number }[];
  bidsTracked: number;
  openRfis: number;
  overdueRfis: number;
  averageRfiTurnHours: number | null;
  winRatePercent: number | null;
  pipelineMomPercent: number | null;
  people: number;
  activePeople: number;
  clients: number;
  overdueInvoices: number;
  openReminders: number;
  /** Open RFIs marked critical, and bids that cannot go out because of an RFI. */
  holdPoints: Array<{ id: string; title: string; detail: string; tab: NavTabId }>;
}

interface OperationsOverviewViewProps {
  onNavigateTab: (tab: NavTabId) => void;
  onOpenNewRfi: () => void;
  onOpenNewBid: () => void;
  onOpenNewClient: () => void;
  data: OverviewData;
}

const symbolOf = (currency: string) => (currency === 'USD' ? '$' : `${currency} `);
const money = (n: number, currency: string) => `${symbolOf(currency)}${Math.round(n).toLocaleString()}`;
const quarter = () => { const d = new Date(); return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`; };

export const OperationsOverviewView: React.FC<OperationsOverviewViewProps> = ({
  onNavigateTab,
  onOpenNewBid,
  data,
}) => {
  const main = [...data.pipeline].sort((a, b) => b.total - a.total)[0];
  const alerts: Array<{ key: string; tag: string; title: string; detail: string; tab: NavTabId; action: string; urgent?: boolean }> = [];
  if (data.openReminders > 0) alerts.push({ key: 'reminders', tag: 'REMINDERS DUE', title: `${data.openReminders} open ${data.openReminders === 1 ? 'reminder' : 'reminders'}`, detail: 'Reminders you set, or that were shared with you, that are not marked done yet.', tab: 'company-reminders', action: 'Manage Reminders →', urgent: true });
  for (const hold of data.holdPoints.slice(0, 2)) alerts.push({ key: hold.id, tag: 'RFI HOLD POINT', title: hold.title, detail: hold.detail, tab: hold.tab, action: 'View Matrix →' });
  if (data.overdueInvoices > 0) alerts.push({ key: 'invoices', tag: 'OVERDUE INVOICES', title: `${data.overdueInvoices} overdue ${data.overdueInvoices === 1 ? 'invoice' : 'invoices'}`, detail: 'Clients who are past the due date on an invoice.', tab: 'invoices', action: 'Open Invoices →' });

  return (
    <div className="space-y-6">
      {/* Header & Status Banner */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>OPERATIONS CORE</span>
            <span>/</span>
            <span>EXECUTIVE COCKPIT</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Operations Command Center
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Bid pipeline, RFI clearance and what needs attention, from your company's records
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => onNavigateTab('projects')}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-[#4edea3]" />
            <span>Open Project Tracking</span>
          </button>
          <button
            onClick={onOpenNewBid}
            className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
          >
            <span>+ New Takeoff / Proposal</span>
          </button>
        </div>
      </div>

      {!data.hasWorkspace && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its figures.</div>}

      {/* Top 4 Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4 relative overflow-hidden">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-mono text-[#86948a] uppercase font-semibold">Active Bid Pipeline</span>
            <div className="p-1.5 rounded bg-[#4edea3]/10 text-[#4edea3]">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold font-mono text-white">{main ? money(main.total, main.currency) : '—'}</div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px] text-[#4edea3]">
            {data.pipelineMomPercent !== null && <span>{data.pipelineMomPercent >= 0 ? '↑' : '↓'} {Math.abs(data.pipelineMomPercent)}% vs last month</span>}
            <span className="text-[#86948a]">{data.pipelineMomPercent !== null ? '• ' : ''}{data.bidsTracked} {data.bidsTracked === 1 ? 'bid' : 'bids'} tracked{data.pipeline.length > 1 ? ` • ${data.pipeline.length} currencies` : ''}</span>
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4 relative overflow-hidden">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-mono text-[#86948a] uppercase font-semibold">Open Pre-Con RFIs</span>
            <div className="p-1.5 rounded bg-[#ff7886]/10 text-[#ffb4ab]">
              <FileQuestion className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold font-mono text-[#ffb4ab]">{data.openRfis} Pending</div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px] text-[#86948a]">
            <span className={`${data.overdueRfis > 0 ? 'text-[#ff7886]' : 'text-[#4edea3]'} font-semibold`}>{data.overdueRfis} Overdue</span>
            <span>• {data.averageRfiTurnHours === null ? 'no turnaround yet' : `${data.averageRfiTurnHours}h avg turnaround`}</span>
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4 relative overflow-hidden">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-mono text-[#86948a] uppercase font-semibold">Historical Win Rate</span>
            <div className="p-1.5 rounded bg-[#3b82f6]/10 text-[#adc6ff]">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold font-mono text-white">{data.winRatePercent === null ? '—' : `${data.winRatePercent}%`}</div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px] text-[#adc6ff]">
            <span>Awarded bids against lost bids</span>
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4 relative overflow-hidden">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-mono text-[#86948a] uppercase font-semibold">Team</span>
            <div className="p-1.5 rounded bg-[#9747ff]/10 text-[#d0bcff]">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold font-mono text-white">{data.people} {data.people === 1 ? 'Person' : 'People'}</div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px] text-[#86948a]">
            <span>{data.activePeople} active on the staff list</span>
          </div>
        </div>
      </div>

      {/* Main Operations Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left 8 Cols: Quick Action Hub & Active Projects Pulse */}
        <div className="xl:col-span-8 space-y-6">
          {/* Quick Nav Launchpad */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#4edea3]" />
                Direct Module Launchpad
              </h2>
              <span className="text-xs text-[#86948a]">Jump to any module</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {([
                ['rfis-bids', <FileQuestion key="i" className="w-4 h-4 text-[#ff7886]" />, 'RFIs & Bids', `${data.openRfis} open ${data.openRfis === 1 ? 'RFI' : 'RFIs'}`],
                ['projects', <Layers key="i" className="w-4 h-4 text-[#4edea3]" />, 'Project Tracking', 'Deliveries and projects'],
                ['proposals', <FileSpreadsheet key="i" className="w-4 h-4 text-[#adc6ff]" />, 'Proposals', main ? `${money(main.total, main.currency)} in bids` : 'No bids yet'],
                ['payroll', <Users key="i" className="w-4 h-4 text-[#d0bcff]" />, 'Staff Payroll', 'Monthly runs'],
                ['clients', <Building2 key="i" className="w-4 h-4 text-[#4edea3]" />, 'Clients & GCs', `${data.clients} ${data.clients === 1 ? 'account' : 'accounts'}`],
              ] as Array<[NavTabId, React.ReactNode, string, string]>).map(([tab, icon, title, sub]) => (
                <button
                  key={tab}
                  onClick={() => onNavigateTab(tab)}
                  className="p-3 bg-[#0b1326] hover:bg-[#171f33] border border-[#222a3d] hover:border-[#4edea3]/40 rounded-lg text-left transition-all group cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    {icon}
                    <ArrowUpRight className="w-3.5 h-3.5 text-[#86948a] group-hover:text-[#4edea3] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </div>
                  <div className="text-xs font-semibold text-white">{title}</div>
                  <div className="text-[10px] text-[#86948a] mt-0.5">{sub}</div>
                </button>
              ))}

              <button
                onClick={() => onNavigateTab('company-reminders')}
                className="p-3 bg-[#131b2e] hover:bg-[#1a253d] border border-[#4edea3]/40 rounded-lg text-left transition-all group cursor-pointer shadow-sm"
              >
                <div className="flex items-center justify-between mb-2">
                  <CalendarClock className="w-4 h-4 text-[#4edea3]" />
                  {data.openReminders > 0 && (
                    <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-[#f43f5e]/20 text-[#f43f5e] font-bold border border-[#f43f5e]/30">
                      {data.openReminders} OPEN
                    </span>
                  )}
                </div>
                <div className="text-xs font-semibold text-white">Company Reminders</div>
                <div className="text-[10px] text-[#4edea3] mt-0.5">{data.openReminders === 0 ? 'Nothing waiting' : 'Reminders waiting for you'}</div>
              </button>

              <button
                onClick={() => onNavigateTab('invoices')}
                className="p-3 bg-[#0b1326] hover:bg-[#171f33] border border-[#222a3d] hover:border-[#4edea3]/40 rounded-lg text-left transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between mb-2">
                  <Clock className="w-4 h-4 text-[#e0b44a]" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-[#86948a] group-hover:text-[#4edea3] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </div>
                <div className="text-xs font-semibold text-white">Invoices & AR</div>
                <div className="text-[10px] text-[#86948a] mt-0.5">{data.overdueInvoices} overdue {data.overdueInvoices === 1 ? 'invoice' : 'invoices'}</div>
              </button>

              <button
                onClick={() => onNavigateTab('cap-table')}
                className="p-3 bg-[#0b1326] hover:bg-[#171f33] border border-[#222a3d] hover:border-[#4edea3]/40 rounded-lg text-left transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between mb-2">
                  <ShieldCheck className="w-4 h-4 text-[#ffb4ab]" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-[#86948a] group-hover:text-[#4edea3] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </div>
                <div className="text-xs font-semibold text-white">Cap Table</div>
                <div className="text-[10px] text-[#86948a] mt-0.5">Ownership breakdown</div>
              </button>

              <button
                onClick={() => onNavigateTab('audit')}
                className="p-3 bg-[#0b1326] hover:bg-[#171f33] border border-[#222a3d] hover:border-[#4edea3]/40 rounded-lg text-left transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between mb-2">
                  <ShieldCheck className="w-4 h-4 text-[#4edea3]" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-[#86948a] group-hover:text-[#4edea3] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </div>
                <div className="text-xs font-semibold text-white">Audit Trail</div>
                <div className="text-[10px] text-[#86948a] mt-0.5">Who did what, and when</div>
              </button>
            </div>
          </div>

          {/* Active Priorities Feed */}
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#e0b44a]" />
                Operations Radar & Live Alerts
              </h2>
              <span className={`font-mono text-xs px-2 py-0.5 rounded border ${alerts.length === 0 ? 'text-[#4edea3] bg-[#4edea3]/10 border-[#4edea3]/20' : 'text-[#e0b44a] bg-[#e0b44a]/10 border-[#e0b44a]/30'}`}>
                {alerts.length === 0 ? 'ALL CLEAR' : `${alerts.length} NEED ATTENTION`}
              </span>
            </div>

            <div className="space-y-3">
              {alerts.length === 0 && <p className="text-xs text-[#86948a]">Nothing needs attention right now: no open reminders, no RFI holding up a bid, and no overdue invoices.</p>}
              {alerts.map((alert) => (
                <div key={alert.key} className={`p-3.5 rounded-lg flex items-start justify-between gap-4 ${alert.urgent ? 'bg-[#131b2e] border border-[#f43f5e]/40 shadow-sm' : 'bg-[#0b1326] border border-[#222a3d]'}`}>
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border ${alert.urgent ? 'bg-[#f43f5e]/20 text-[#f43f5e] border-[#f43f5e]/30' : 'bg-[#ff7886]/15 text-[#ffb4ab] border-[#ff7886]/30'}`}>
                        {alert.tag}
                      </span>
                      <span className="text-xs font-semibold text-white">{alert.title}</span>
                    </div>
                    <p className="text-xs text-[#86948a]">{alert.detail}</p>
                  </div>
                  <button
                    onClick={() => onNavigateTab(alert.tab)}
                    className="px-3 py-1.5 bg-[#171f33] hover:bg-[#222a3d] text-xs font-mono text-[#dae2fd] rounded border border-[#2d3449] shrink-0 cursor-pointer"
                  >
                    {alert.action}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right 4 Cols: Company Snapshot & Quick Stats */}
        <div className="xl:col-span-4 space-y-6">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
            <h3 className="text-xs font-mono uppercase tracking-wider text-[#86948a] font-semibold mb-3">
              Corporate Snapshot
            </h3>
            <div className="space-y-3 font-mono text-xs">
              <div className="flex justify-between py-2 border-b border-[#222a3d]">
                <span className="text-[#86948a]">Company:</span>
                <span className="text-white font-semibold">{data.companyName || '—'}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-[#222a3d]">
                <span className="text-[#86948a]">Client Accounts:</span>
                <span className="text-[#4edea3] font-semibold">{data.clients}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-[#222a3d]">
                <span className="text-[#86948a]">Bids Tracked:</span>
                <span className="text-white font-semibold">{data.bidsTracked}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-[#222a3d]">
                <span className="text-[#86948a]">People:</span>
                <span className="text-white font-semibold">{data.people}</span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-[#86948a]">Fiscal Quarter:</span>
                <span className="text-[#4edea3] font-semibold">{quarter()}</span>
              </div>
            </div>

            <div className="mt-5 pt-4 border-t border-[#222a3d] space-y-2">
              <button
                onClick={() => onNavigateTab('finance')}
                className="w-full h-9 px-3 bg-[#171f33] hover:bg-[#222a3d] text-xs font-medium text-[#dae2fd] rounded border border-[#2d3449] flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span>View Company Financial GL</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onNavigateTab('audit')}
                className="w-full h-9 px-3 bg-transparent hover:bg-[#171f33] text-xs font-medium text-[#86948a] hover:text-[#dae2fd] rounded flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#4edea3]" />
                <span>Security & Audit Logs</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
