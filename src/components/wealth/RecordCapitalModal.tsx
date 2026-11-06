import React, { useEffect, useState } from 'react';
import { CompanyEntity } from '../../types/wealth';

interface PersonalAccount { id: string; name: string; currency: string; balance: string }
interface RecordWealthEvent {
  classification: 'Capital Contribution' | 'Loan Repayment';
  workspaceId: string;
  amount: string;
  eventDate: string;
  accountId: string;
  notes: string;
}

interface RecordCapitalModalProps {
  isOpen: boolean;
  onClose: () => void;
  companies: CompanyEntity[];
  accounts: PersonalAccount[];
  activeEntityId?: string | null;
  onRecordEvent?: (event: RecordWealthEvent) => Promise<void>;
}

export const RecordCapitalModal: React.FC<RecordCapitalModalProps> = ({
  isOpen,
  onClose,
  companies,
  accounts,
  activeEntityId,
  onRecordEvent,
}) => {
  const [classification, setClassification] = useState<RecordWealthEvent['classification']>('Capital Contribution');
  const [entityId, setEntityId] = useState(activeEntityId || companies[0]?.id || '');
  const [amount, setAmount] = useState('10000.00');
  const [scopeDetails, setScopeDetails] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [accountId, setAccountId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const company = companies.find((item) => item.id === entityId);
  const matchingAccounts = accounts.filter((account) => !company?.currency || account.currency === company.currency);

  useEffect(() => {
    if (!companies.some((item) => item.id === entityId)) setEntityId(activeEntityId || companies[0]?.id || '');
  }, [activeEntityId, companies, entityId]);

  useEffect(() => {
    if (!matchingAccounts.some((account) => account.id === accountId)) setAccountId(matchingAccounts[0]?.id || '');
  }, [accountId, matchingAccounts]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company?.workspaceId || !accountId || !onRecordEvent) {
      setError('Choose a registered company and a personal account in the same currency.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onRecordEvent({ classification, workspaceId: company.workspaceId, amount, eventDate: date, accountId, notes: scopeDetails });
      onClose();
    } catch (recordError) {
      setError(recordError instanceof Error ? recordError.message : 'Could not record this transaction.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-[#131b2e] border border-[#2d3449] rounded-xl max-w-lg w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 bg-[#060e20] border-b border-[#222a3d] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-[#4edea3] text-xl">payments</span>
            <div>
              <h2 className="font-['Manrope'] font-bold text-base text-[#dae2fd]">
                Record a Company Transaction
              </h2>
              <p className="text-xs text-[#bbcabf]">
                Record a capital contribution or loan repayment against your real personal account.
              </p>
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

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Classification */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Action Classification *
            </label>
            <select
              value={classification}
              onChange={(e) => setClassification(e.target.value as RecordWealthEvent['classification'])}
              className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
            >
              <option value="Capital Contribution">Capital Contribution (- Cash Outflow from Personal)</option>
              <option value="Loan Repayment">Loan Repayment (+ Principal Return to Personal)</option>
            </select>
          </div>

          {/* Connected Entity */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Connected Company Entity *
            </label>
            <select
              value={entityId}
              onChange={(e) => setEntityId(e.target.value)}
              className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
            >
              {companies.filter((c) => c.workspaceId).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.roleBadge})
                </option>
              ))}
            </select>
          </div>

          {/* Amount */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Amount ({company?.currency || matchingAccounts[0]?.currency || 'USD'}) *
            </label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none font-mono"
            />
          </div>

          {/* Personal account */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Personal account *
            </label>
            {matchingAccounts.length > 0 ? <select required value={accountId} onChange={(e) => setAccountId(e.target.value)} className="w-full bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-[#dae2fd]">
              {matchingAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency} {account.balance}</option>)}
            </select> : <p className="text-xs text-[#ffb2b7]">Add a personal account in {company?.currency || 'the company currency'} before recording this transaction.</p>}
          </div>

          {/* Notes / Details */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Ledger Scope & Notes
            </label>
            <textarea
              rows={2}
              value={scopeDetails}
              onChange={(e) => setScopeDetails(e.target.value)}
              placeholder="e.g. Q3 Member distribution approved by board resolution #BR-2026-04"
              className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none resize-none"
            />
          </div>

          {/* Accounting Date */}
          <div className="space-y-1">
            <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
              Accounting Date
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none font-mono"
            />
          </div>

          {error && <p role="alert" className="text-xs text-[#ffb2b7]">{error}</p>}
          {/* Actions */}
          <div className="pt-3 border-t border-[#222a3d] flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-[#171f33] hover:bg-[#222a3d] text-[#dae2fd] rounded text-xs font-mono font-semibold transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !matchingAccounts.length || !company?.workspaceId}
              className="px-5 py-2 bg-[#10b981] hover:bg-[#059669] text-[#003824] rounded text-xs font-mono font-bold transition-colors flex items-center gap-1.5 shadow-sm"
            >
              <span className="material-symbols-outlined text-sm">save</span>
              <span>{saving ? 'Saving…' : 'Record Transaction'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
