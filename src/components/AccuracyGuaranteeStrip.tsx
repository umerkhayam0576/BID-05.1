import React, { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw } from 'lucide-react';

interface AccuracyGuaranteeStripProps {
  onOpenAuditLog: () => void;
  /** Loads the latest bids and RFIs again. */
  onRefresh?: () => Promise<unknown> | void;
}

export const AccuracyGuaranteeStrip: React.FC<AccuracyGuaranteeStripProps> = ({
  onOpenAuditLog,
  onRefresh,
}) => {
  const [lastCheckedAt, setLastCheckedAt] = useState<number>(() => Date.now());
  const [secondsAgo, setSecondsAgo] = useState<number>(0);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // Second-by-second ticker: updates the "Xs ago" counter
  useEffect(() => {
    const ticker = setInterval(() => setSecondsAgo(Math.max(0, Math.floor((Date.now() - lastCheckedAt) / 1000))), 1000);
    return () => clearInterval(ticker);
  }, [lastCheckedAt]);

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try { await onRefresh?.(); } finally {
      setLastCheckedAt(Date.now());
      setSecondsAgo(0);
      setIsRefreshing(false);
    }
  };

  const ago = isRefreshing ? 'Refreshing...' : secondsAgo < 5 ? 'Just now' : secondsAgo < 60 ? `${secondsAgo}s ago` : `${Math.floor(secondsAgo / 60)}m ago`;

  return (
    <div
      id="accuracy-guarantee-strip"
      className="bg-[#171f33] border border-[#222a3d] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all"
    >
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-md bg-[#4edea3]/10 border border-[#4edea3]/30 flex items-center justify-center text-[#4edea3] shrink-0">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <div>
          <h4 className="text-xs font-bold text-[#dae2fd]">
            Records &amp; Activity
          </h4>
          <p className="text-[11px] text-[#86948a] leading-relaxed">
            Bids, RFIs and client questions are shown as recorded. Every change is kept in the audit trail, with who made it and when.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0 self-start sm:self-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-[#222a3d]">
        <div className="flex items-center gap-2 font-mono text-[11px] text-[#bbcabf] bg-[#0b1326] px-2.5 py-1.5 rounded border border-[#222a3d]">
          <div className="flex flex-col sm:flex-row sm:items-center sm:gap-1.5 text-[10px] sm:text-[11px]">
            <span className="text-[#86948a]">Checked:</span>
            <strong className="text-[#4edea3] font-medium min-w-[55px]">{ago}</strong>
          </div>

          <button
            id="btn-sync-accuracy-engine"
            title="Load the latest records now"
            onClick={() => void handleRefresh()}
            disabled={isRefreshing}
            className="p-1 hover:bg-[#1f2b44] rounded text-[#86948a] hover:text-[#4edea3] transition-colors cursor-pointer disabled:opacity-50 ml-1"
          >
            <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin text-[#4edea3]' : ''}`} />
          </button>
        </div>

        <button
          id="btn-open-audit-log"
          onClick={onOpenAuditLog}
          className="px-3 py-1.5 rounded bg-[#131b2e] hover:bg-[#222a3d] border border-[#2d3449] text-xs font-mono text-[#dae2fd] font-medium transition-colors cursor-pointer"
        >
          Audit Log
        </button>
      </div>
    </div>
  );
};
