import { useState } from 'react';
import { announceChange, day, platformCall, useCompanies, type CompanyRow } from './platformApi';
import { card, dangerButton, Empty, Heading, input, Loading, Notice, primaryButton, quietButton } from './ui';

/** The queue of companies that registered and are waiting for the platform to let them go live. */
export function ApprovalsView({ canDecide, onOpenCompany }: { canDecide: boolean; onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useCompanies('pending');
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);

  const decide = async (company: CompanyRow, action: 'approve' | 'reject') => {
    setBusy(company.id);
    setMessage(null);
    try {
      const result = await platformCall<{ releasedJobs?: number }>(`/companies/${company.id}/${action}`, 'POST', action === 'reject' ? { reason } : {});
      setMessage({ kind: 'good', text: action === 'approve'
        ? `${company.name} is approved and can now invite clients, send email and connect banks.${result.releasedJobs ? ` ${result.releasedJobs} held message${result.releasedJobs === 1 ? '' : 's'} released.` : ''}`
        : `${company.name} was not approved. The owner has been told why.` });
      setRejecting(null);
      setReason('');
      announceChange();
      await reload();
    } catch (failure) {
      setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not save the decision' });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) return <Loading what="the approval queue" />;
  const waiting = data?.companies ?? [];

  return (
    <div>
      <Heading title="Waiting for approval" note="Companies that registered and cannot yet invite clients, send email or connect a bank. Approving releases anything held. A rejection needs a reason, which the owner sees." />
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {message && <div className="mb-3"><Notice kind={message.kind}>{message.text}</Notice></div>}
      {!canDecide && <div className="mb-3"><Notice>You can look at this queue, but only a platform administrator can approve or reject.</Notice></div>}
      {waiting.length === 0 ? <Empty>Nothing is waiting. New registrations appear here.</Empty> : (
        <ul className="space-y-3">
          {waiting.map((company) => (
            <li key={company.id} className={`${card} p-4`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <button type="button" onClick={() => onOpenCompany(company.id)} className="text-left text-base font-semibold text-white underline-offset-2 hover:underline">{company.name}</button>
                  <div className="mt-1 text-sm text-[#86948a]">
                    {company.country ?? 'No country'} · {company.currency} · registered {day(company.createdAt)} · {company.members} {company.members === 1 ? 'person' : 'people'}
                  </div>
                  <div className="mt-1 text-sm text-[#dae2fd]">{company.owner ? <>Owner: {company.owner.name} <span className="text-[#86948a]">({company.owner.email})</span></> : 'No owner found'}</div>
                </div>
                {canDecide && rejecting !== company.id && (
                  <div className="flex gap-2">
                    <button type="button" className={primaryButton} disabled={busy === company.id} onClick={() => void decide(company, 'approve')}>{busy === company.id ? 'Saving…' : 'Approve'}</button>
                    <button type="button" className={dangerButton} disabled={busy === company.id} onClick={() => { setRejecting(company.id); setReason(''); setMessage(null); }}>Reject…</button>
                  </div>
                )}
              </div>
              {canDecide && rejecting === company.id && (
                <div className="mt-3 space-y-2 border-t border-[#2d3449] pt-3">
                  <label className="block text-xs text-[#86948a]" htmlFor={`why-${company.id}`}>Why is it not approved? The owner will read this.</label>
                  <textarea id={`why-${company.id}`} className={`${input} min-h-20`} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} placeholder="For example: we could not verify the business" />
                  <div className="flex gap-2">
                    <button type="button" className={dangerButton} disabled={!reason.trim() || busy === company.id} onClick={() => void decide(company, 'reject')}>{busy === company.id ? 'Saving…' : 'Confirm rejection'}</button>
                    <button type="button" className={quietButton} onClick={() => setRejecting(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
