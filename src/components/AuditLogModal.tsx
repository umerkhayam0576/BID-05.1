import React, { useEffect, useState } from 'react';
import { X, ShieldCheck } from 'lucide-react';

interface AuditLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The company whose latest recorded activity is listed; without one the modal says so. */
  workspaceId?: string | null;
}

interface AuditRow { id: string; actorName: string | null; actorRole: string | null; action: string; entityType: string | null; reason: string | null; createdAt: string; source: string | null }

const words = (value: string) => value.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
const sentence = (row: AuditRow) => {
  const what = words(row.action);
  return what.charAt(0).toUpperCase() + what.slice(1);
};
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} hours ago`;
  return `${Math.round(minutes / 1440)} days ago`;
};

export const AuditLogModal: React.FC<AuditLogModalProps> = ({ isOpen, onClose, workspaceId = null }) => {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen || !workspaceId) return;
    let cancelled = false;
    setLoading(true); setError('');
    fetch(`/api/workspace/audit-logs?workspaceId=${encodeURIComponent(workspaceId)}&limit=20`, { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const payload = await response.json().catch(() => null) as { logs?: AuditRow[]; error?: string } | null;
        if (!response.ok) throw new Error(payload?.error ?? `Request failed (${response.status})`);
        if (!cancelled) setRows(payload?.logs ?? []);
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load the activity'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, workspaceId]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-[#131b2e] border border-[#2d3449] w-full max-w-2xl rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#222a3d] flex items-center justify-between bg-[#171f33]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-[#4edea3]/10 border border-[#4edea3]/30 flex items-center justify-center text-[#4edea3]">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#dae2fd]">
                Recent Activity Audit Log
              </h3>
              <p className="text-[11px] text-[#86948a]">
                The latest recorded changes in your company, with who made them
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 rounded hover:bg-[#222a3d] text-[#86948a] hover:text-[#dae2fd] flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Logs */}
        <div className="p-5 space-y-3 overflow-y-auto">
          {!workspaceId && <p className="text-xs text-[#86948a]">Open a company workspace to see its activity.</p>}
          {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error}</div>}
          {loading && <p className="text-xs text-[#86948a]">Loading…</p>}
          {workspaceId && !loading && !error && rows.length === 0 && <p className="text-xs text-[#86948a]">Nothing has been recorded yet.</p>}
          {rows.map((log) => (
            <div
              key={log.id}
              className="p-3.5 rounded-lg bg-[#0b1326] border border-[#222a3d] font-mono text-xs space-y-1"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3]" />
                  <span className="font-bold text-[#dae2fd]">{sentence(log)}</span>
                </div>
                <span className="text-[10px] text-[#86948a]">{ago(log.createdAt)}</span>
              </div>
              <p className="text-[11px] text-[#86948a] pl-3.5 leading-relaxed">
                {log.actorName ?? (log.source === 'automation' ? 'Automation' : 'System')}{log.actorRole ? ` (${log.actorRole})` : ''}{log.entityType ? ` · ${words(log.entityType)}` : ''}{log.reason ? ` · ${log.reason}` : ''}
              </p>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#222a3d] bg-[#171f33] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-[#222a3d] hover:bg-[#2d3449] text-xs font-mono text-[#dae2fd] transition-colors cursor-pointer"
          >
            Close Audit Log
          </button>
        </div>
      </div>
    </div>
  );
};
