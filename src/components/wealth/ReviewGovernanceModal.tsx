import React from 'react';
import { GovernanceChangeRequest } from '../../types/wealth';

interface ReviewGovernanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  request: GovernanceChangeRequest | null;
  onOpenWorkspace: (request: GovernanceChangeRequest) => void;
}

export const ReviewGovernanceModal: React.FC<ReviewGovernanceModalProps> = ({
  isOpen,
  onClose,
  request,
  onOpenWorkspace,
}) => {
  if (!isOpen || !request) return null;

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-[#131b2e] border border-[#ff7886]/40 rounded-xl max-w-xl w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 bg-[#060e20] border-b border-[#222a3d] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-[#ff7886]/20 text-[#ffb2b7] rounded">
              <span className="material-symbols-outlined text-lg">gavel</span>
            </div>
            <div>
              <h2 className="font-['Manrope'] font-bold text-base text-[#dae2fd]">
                {request.title}
              </h2>
              <span className="font-mono text-[10px] text-[#ffb2b7] uppercase font-bold tracking-wider">
                {request.entityName} · {request.status}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#bbcabf] hover:text-[#dae2fd] p-1 rounded hover:bg-[#171f33] transition-colors"
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {/* Proposal Summary */}
          <div className="bg-[#171f33] border border-[#2d3449] p-4 rounded-lg space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[#bbcabf] uppercase font-semibold">
                Proposed Reallocation
              </span>
              <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#ff7886]/20 text-[#ffb2b7] font-bold">
                {request.proposedChange}
              </span>
            </div>
            <p className="text-xs text-[#dae2fd] leading-relaxed">
              {request.summary}
            </p>
            <div className="flex items-center gap-2 pt-1 text-[11px] font-mono text-[#bbcabf]">
              <span>Effective Date:</span>
              <strong className="text-[#dae2fd]">{request.effectiveDate}</strong>
            </div>
          </div>

          {/* Comparison Matrix */}
          <div className="space-y-2">
            <span className="font-mono text-xs font-semibold text-[#dae2fd] uppercase tracking-wider block">
              Cap Table Delta Analysis
            </span>
            <div className="grid grid-cols-2 gap-3">
              {/* Prior */}
              <div className="bg-[#0b1326] border border-[#222a3d] p-3 rounded-lg space-y-2">
                <span className="font-mono text-[10px] text-[#bbcabf] uppercase font-bold block">
                  Current ownership
                </span>
                <div className="space-y-1 text-xs font-mono">
                  {request.priorOwnership.map((owner) => <div key={owner.name} className="flex justify-between text-[#dae2fd]"><span>{owner.name}</span><span>{owner.percent}%</span></div>)}
                </div>
              </div>

              {/* Proposed */}
              <div className="bg-[#0b1326] border border-[#ff7886]/30 p-3 rounded-lg space-y-2">
                <span className="font-mono text-[10px] text-[#ffb2b7] uppercase font-bold block">
                  Proposed ownership
                </span>
                <div className="space-y-1 text-xs font-mono">
                  {request.proposedOwnership.map((owner) => <div key={owner.name} className="flex justify-between text-[#dae2fd]"><span>{owner.name}</span><span>{owner.percent}%</span></div>)}
                </div>
              </div>
            </div>
          </div>

          <p className="text-xs text-[#86948a]">Review and decide this request in the company workspace, where the approval policy and full audit history are enforced.</p>
        </div>

        {/* Modal Actions */}
        <div className="px-6 py-4 bg-[#060e20] border-t border-[#222a3d] flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 bg-[#171f33] hover:bg-[#222a3d] text-[#dae2fd] rounded text-xs font-mono font-semibold transition-colors">Close</button>
          <button type="button" onClick={() => onOpenWorkspace(request)} className="px-5 py-2 bg-[#10b981] hover:bg-[#059669] text-[#003824] rounded text-xs font-mono font-bold transition-colors">Open company workspace</button>
        </div>
      </div>
    </div>
  );
};
