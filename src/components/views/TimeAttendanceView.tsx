import React, { useMemo, useState } from 'react';
import {
  Download,
  Check
} from 'lucide-react';
import { useTimesheets, type Timesheet } from '../time/timeApi';

interface TimeAttendanceViewProps {
  /** The company workspace whose tracked time is shown; without one, nothing is loaded. */
  workspaceId?: string | null;
  myUserId?: string;
  /** Whether the signed-in person may approve or send back other people's time. */
  canReview?: boolean;
}

const STATUS_STYLE: Record<Timesheet['status'], string> = {
  Approved: 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20',
  Submitted: 'bg-[#e0b44a]/10 text-[#e0b44a] border border-[#e0b44a]/20',
  Returned: 'bg-[#ffb4ab]/10 text-[#ffb4ab] border border-[#ffb4ab]/20',
  Open: 'bg-[#86948a]/10 text-[#86948a] border border-[#86948a]/20',
};

export const TimeAttendanceView: React.FC<TimeAttendanceViewProps> = ({ workspaceId = null, myUserId = '', canReview = false }) => {
  const time = useTimesheets(workspaceId, myUserId);
  const [week, setWeek] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const weeks = useMemo(() => [...new Set(time.sheets.map((s) => s.weekStart))].sort().reverse(), [time.sheets]);
  const timesheets = week === 'all' ? time.sheets : time.sheets.filter((s) => s.weekStart === week);

  const totalHours = timesheets.reduce((sum, t) => sum + t.total, 0);
  const billableHours = timesheets.filter((t) => t.billable).reduce((sum, t) => sum + t.total, 0);
  const billablePercentage = totalHours > 0 ? Math.round((billableHours / totalHours) * 100) : null;
  const people = new Set(timesheets.map((t) => t.userId)).size;
  // Hours over 40 for one person in one week, added up.
  const overtime = useMemo(() => {
    const perPersonWeek = new Map<string, number>();
    for (const t of timesheets) perPersonWeek.set(`${t.userId}|${t.weekStart}`, (perPersonWeek.get(`${t.userId}|${t.weekStart}`) ?? 0) + t.total);
    return [...perPersonWeek.values()].reduce((sum, h) => sum + Math.max(0, h - 40), 0);
  }, [timesheets]);
  const approved = timesheets.filter((t) => t.status === 'Approved').length;
  const waiting = timesheets.filter((t) => t.status === 'Submitted');
  const allApproved = timesheets.length > 0 && approved === timesheets.length;

  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(''); setMessage('');
    try { setMessage(await work()); await time.reload(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(false); }
  };

  const handleApproveAll = () => act(async () => {
    let done = 0;
    let refused = '';
    for (const sheet of waiting) {
      for (const id of sheet.submittedIds) {
        try { await time.review(id, 'approved'); done++; } catch (e) { refused = e instanceof Error ? e.message : 'Some time could not be approved'; }
      }
    }
    return `${done} ${done === 1 ? 'entry' : 'entries'} approved.${refused ? ` Some were skipped: ${refused}` : ''}`;
  });

  const approveSheet = (sheet: Timesheet) => act(async () => {
    for (const id of sheet.submittedIds) await time.review(id, 'approved');
    return `${sheet.person === 'You' ? 'Your' : `${sheet.person}'s`} time approved.`;
  });

  const returnSheet = (sheet: Timesheet) => {
    const reason = window.prompt('Why is this time sent back?');
    if (!reason?.trim()) return;
    void act(async () => {
      for (const id of sheet.submittedIds) await time.review(id, 'rejected', reason.trim());
      return 'Sent back to the person.';
    });
  };

  const fmtHours = (h: number) => (Math.round(h * 10) / 10).toString();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>WORKFORCE</span>
            <span>/</span>
            <span>TIME & BILLABLE HOURS</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Time & Attendance Tracker
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Time tracked on projects, billable utilization, and weekly approval {time.everyone ? 'for the whole team' : 'for your own time'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {weeks.length > 0 && (
            <select aria-label="Week" value={week} onChange={(e) => setWeek(e.target.value)} className="h-9 px-2 bg-[#171f33] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd]">
              <option value="all">All weeks</option>
              {weeks.map((w) => <option key={w} value={w}>Week of {w}</option>)}
            </select>
          )}
          <button
            onClick={() => {
              const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(timesheets, null, 2));
              const downloadAnchor = document.createElement('a');
              downloadAnchor.setAttribute('href', dataStr);
              downloadAnchor.setAttribute('download', 'timesheets.json');
              document.body.appendChild(downloadAnchor);
              downloadAnchor.click();
              downloadAnchor.remove();
            }}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#86948a]" />
            <span>Export Timesheets</span>
          </button>
          {canReview && (
            <button
              onClick={() => void handleApproveAll()}
              disabled={busy || waiting.length === 0}
              className={`h-9 px-4 rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer ${
                waiting.length === 0
                  ? 'bg-[#171f33] text-[#86948a] border border-[#2d3449] cursor-not-allowed'
                  : 'bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824]'
              }`}
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>{allApproved ? 'All Timesheets Approved' : waiting.length === 0 ? 'Nothing Waiting' : `Approve All Timesheets (${waiting.length})`}</span>
            </button>
          )}
        </div>
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its tracked time.</div>}
      {(error || time.error) && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error || time.error}</div>}
      {message && <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-2 text-xs text-[#4edea3]">{message}</div>}
      {workspaceId && time.loading && <div className="text-xs text-[#86948a]">Loading time…</div>}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Total Logged ({week === 'all' ? 'All Weeks' : `Week of ${week}`})
          </div>
          <div className="text-2xl font-bold font-mono text-white">{fmtHours(totalHours)} Hours</div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            Across {people} {people === 1 ? 'person' : 'people'}
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Billable Utilization
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">{billablePercentage === null ? '—' : `${billablePercentage}%`}</div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {fmtHours(billableHours)}h billable of {fmtHours(totalHours)}h
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Overtime Variance
          </div>
          <div className="text-2xl font-bold font-mono text-white">{fmtHours(overtime)} Hours</div>
          <div className="text-[11px] text-[#adc6ff] mt-2">
            Hours over 40 for one person in a week
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Approval Clearance
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">
            {approved} / {timesheets.length}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {allApproved ? '100% Signed Off' : `${waiting.length} waiting for manager sign-off`}
          </div>
        </div>
      </div>

      {/* Timesheet Table */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Estimator</th>
                <th className="p-3">Assigned Scope / Project</th>
                <th className="p-3 text-center">Mon</th>
                <th className="p-3 text-center">Tue</th>
                <th className="p-3 text-center">Wed</th>
                <th className="p-3 text-center">Thu</th>
                <th className="p-3 text-center">Fri</th>
                <th className="p-3 text-right">Total</th>
                <th className="p-3 text-center">Type</th>
                <th className="p-3 text-center">Status</th>
                {canReview && <th className="p-3 text-center">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {timesheets.length === 0 && (
                <tr><td colSpan={canReview ? 11 : 10} className="p-6 text-center text-[#86948a] font-sans">No stopped time has been tracked yet. Time appears here once someone stops a timer on a project.</td></tr>
              )}
              {timesheets.map((ts) => (
                <tr key={ts.key} className="hover:bg-[#171f33]/70 transition-colors">
                  <td className="p-3 font-sans font-semibold text-white">{ts.person}<div className="text-[10px] font-normal text-[#86948a]">Week of {ts.weekStart}</div></td>
                  <td className="p-3 font-sans text-xs text-[#bbcabf]">{ts.project}</td>
                  {ts.days.map((h, i) => <td key={i} className="p-3 text-center text-[#86948a]">{h || '·'}</td>)}
                  <td className="p-3 text-right font-bold text-white">{fmtHours(ts.total)}h</td>
                  <td className="p-3 text-center">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${ts.billable ? 'bg-[#4edea3]/10 text-[#4edea3]' : 'bg-[#86948a]/10 text-[#86948a]'}`}>
                      {ts.billable ? 'Billable' : 'Overhead'}
                    </span>
                  </td>
                  <td className="p-3 text-center">
                    <span className={`px-2 py-0.5 rounded text-[10px] ${STATUS_STYLE[ts.status]}`}>{ts.status}</span>
                  </td>
                  {canReview && (
                    <td className="p-3 text-center">
                      {ts.status === 'Submitted' ? (
                        <div className="flex items-center justify-center gap-1.5">
                          <button type="button" disabled={busy} onClick={() => void approveSheet(ts)} className="px-2 py-1 rounded bg-[#4edea3]/15 border border-[#4edea3]/30 text-[#4edea3] text-[10px] disabled:opacity-60">Approve</button>
                          <button type="button" disabled={busy} onClick={() => returnSheet(ts)} className="px-2 py-1 rounded bg-[#171f33] border border-[#2d3449] text-[#dae2fd] text-[10px] disabled:opacity-60">Send back</button>
                        </div>
                      ) : <span className="text-[#86948a]">—</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
