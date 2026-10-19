import { FormEvent, useEffect, useRef, useState } from 'react';
import { Flag, FileUp, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { CLIENT_ID, Job, JobStatus, MessageKind, canOversee, getPerson, jobsFor, personName, postJobMessage, reviewJob, uploadJobFile, usePortalState } from './portalStore';

const statusStyles: Record<JobStatus, { label: string; className: string }> = {
  in_progress: { label: 'In progress', className: 'bg-[#7db2ff]/15 text-[#7db2ff]' },
  submitted: { label: 'Awaiting approval', className: 'bg-[#f0b44d]/15 text-[#f0b44d]' },
  change_requested: { label: 'Changes requested', className: 'bg-red-500/15 text-red-300' },
  approved: { label: 'Approved', className: 'bg-[#4edea3]/15 text-[#4edea3]' },
};

const kindStyles: Record<MessageKind, string> = {
  message: 'bg-[#131b2e] text-[#dae2fd]',
  change_request: 'border border-red-400/30 bg-red-500/10 text-red-100',
  addendum: 'border border-[#f0b44d]/30 bg-[#f0b44d]/10 text-[#f6dca0]',
  approval: 'border border-[#4edea3]/30 bg-[#4edea3]/10 text-[#b9f5d9]',
  system: 'bg-transparent text-[#86948a] italic',
};

const kindLabel: Partial<Record<MessageKind, string>> = { change_request: 'Change request', addendum: 'Addendum', approval: 'Approval' };

export function PortalJobs({ focusJobId, readOnlyPreview = false }: { focusJobId?: string | null; readOnlyPreview?: boolean }) {
  const { jobs, currentUserId, policy, alerts } = usePortalState();
  const mine = jobsFor(currentUserId, jobs, policy);
  const overseer = canOversee(getPerson(currentUserId), policy);
  const [sendError, setSendError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const threadEnd = useRef<HTMLDivElement>(null);

  useEffect(() => { if (focusJobId && mine.some((job) => job.id === focusJobId)) setSelectedId(focusJobId); }, [focusJobId]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected: Job | undefined = mine.find((job) => job.id === selectedId) ?? mine[0];
  useEffect(() => { threadEnd.current?.scrollIntoView({ block: 'nearest' }); }, [selected?.messages.length, selected?.id]);

  const isAssignee = selected?.assigneeId === currentUserId;
  const isApprover = selected?.approverId === currentUserId;

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !draft.trim()) return;
    const result = postJobMessage(selected.id, currentUserId, 'message', draft);
    if (result.ok) { setDraft(''); setSendError(''); } else setSendError(result.error ?? 'Message could not be sent.');
  };

  const onFile = (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (selected && file) uploadJobFile(selected.id, file.name, currentUserId);
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <section id="employee-jobs" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex items-center gap-2"><MessageSquare className="h-4 w-4 text-[#7db2ff]" /><h2 className="text-lg font-semibold text-white">Jobs & client messages</h2></div>
      <p className="mt-1 text-[11px] text-[#86948a]">Upload your work, discuss it with your approver, and respond to client change requests and addenda in one thread per job.</p>

      {mine.length === 0 ? <p className="mt-4 rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">No jobs are assigned to you.</p> : (
        <div className="mt-4 grid gap-4 lg:grid-cols-[260px_1fr]">
          <ul className="space-y-2">
            {mine.map((job) => (
              <li key={job.id}>
                <button type="button" onClick={() => setSelectedId(job.id)} className={`w-full rounded-xl p-3 text-left ${selected?.id === job.id ? 'bg-[#4edea3]/10 ring-1 ring-[#4edea3]/30' : 'bg-[#0a1220] hover:bg-[#131b2e]'}`}>
                  <span className="block text-xs font-semibold text-white">{job.name}</span>
                  <span className="mt-0.5 block text-[10px] text-[#86948a]">{job.client} · due {new Date(job.dueAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                  <span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${statusStyles[job.status].className}`}>{statusStyles[job.status].label}</span>
                </button>
              </li>
            ))}
          </ul>

          {selected && (
            <div className="flex min-w-0 flex-col rounded-xl border border-[#222a3d] bg-[#0a1220]">
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#222a3d] p-4">
                <div>
                  <h3 className="text-sm font-semibold text-white">{selected.name}</h3>
                  <p className="mt-0.5 text-[10px] text-[#86948a]">Client: {selected.client} · Assigned to {personName(selected.assigneeId)} · Approver {personName(selected.approverId)}</p>
                  {selected.files.length > 0 && <p className="mt-1 text-[10px] text-[#7db2ff]">Files: {selected.files.map((file) => file.name).join(', ')}</p>}
                </div>
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider ${statusStyles[selected.status].className}`}>{statusStyles[selected.status].label}</span>
              </header>

              <div className="max-h-72 space-y-2 overflow-y-auto p-4" aria-live="polite">
                {selected.messages.map((message) => {
                  const mineMessage = message.authorId === currentUserId;
                  return (
                    <div key={message.id} className={`flex ${message.kind === 'system' ? 'justify-center' : mineMessage ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs ${kindStyles[message.kind]}`}>
                        {message.kind !== 'system' && <p className="mb-0.5 text-[10px] font-semibold opacity-70">{message.authorName}{kindLabel[message.kind] ? ` · ${kindLabel[message.kind]}` : ''}</p>}
                        <p>{message.text}</p>
                        {overseer && alerts.some((alert) => alert.messageId === message.id) && <p className="mt-1 inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-red-300"><Flag className="h-3 w-3" />Flagged by policy</p>}
                        <p className="mt-1 text-[9px] opacity-50">{new Date(message.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
                      </div>
                    </div>
                  );
                })}
                <div ref={threadEnd} />
              </div>

              <div className="space-y-3 border-t border-[#222a3d] p-4">
                {sendError && <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-200"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{sendError}</p>}
                <form onSubmit={send} className="flex gap-2">
                  <input value={draft} onChange={(event) => { setDraft(event.target.value); if (sendError) setSendError(''); }} maxLength={1000} placeholder="Write a message…" aria-label="Message" className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]" />
                  <button type="submit" disabled={!draft.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Send className="h-3.5 w-3.5" />Send</button>
                </form>

                <p className="text-[10px] text-[#667085]">Client messages are monitored by company policy. Do not share personal phone numbers, emails, social handles, credentials or payment details.</p>
                <div className="flex flex-wrap items-center gap-2">
                  {isAssignee && selected.status !== 'approved' && selected.status !== 'submitted' && (
                    <>
                      <input ref={fileInput} type="file" className="hidden" onChange={(event) => onFile(event.target.files)} aria-label="Upload job file" />
                      <button type="button" onClick={() => fileInput.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#7db2ff] px-3 py-2 text-xs font-bold text-[#07101f]"><FileUp className="h-3.5 w-3.5" />{selected.status === 'change_requested' ? 'Upload revision & resubmit' : 'Upload & submit for approval'}</button>
                    </>
                  )}
                  {isApprover && selected.status === 'submitted' && (
                    <>
                      <input value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} placeholder="Review note (optional)" aria-label="Review note" className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]" />
                      <button type="button" onClick={() => { reviewJob(selected.id, currentUserId, 'approved', reviewNote); setReviewNote(''); }} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Approve</button>
                      <button type="button" onClick={() => { reviewJob(selected.id, currentUserId, 'change_requested', reviewNote); setReviewNote(''); }} className="rounded-lg border border-red-400/40 px-3 py-2 text-xs font-semibold text-red-300">Request changes</button>
                    </>
                  )}
                </div>

                {!readOnlyPreview && (
                  <div className="rounded-lg border border-dashed border-[#2b3851] p-3">
                    <p className="text-[10px] uppercase tracking-wider text-[#667085]">Demo tools · simulate the client</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => postJobMessage(selected.id, CLIENT_ID, 'change_request', 'Please update the scope on this deliverable and re-issue the numbers.')} className="rounded-md border border-[#2b3851] px-2.5 py-1.5 text-[11px] text-[#bbcabf]">Client requests a change</button>
                      <button type="button" onClick={() => postJobMessage(selected.id, CLIENT_ID, 'addendum', 'Addendum 2 issued: revised drawings attached, please incorporate.')} className="rounded-md border border-[#2b3851] px-2.5 py-1.5 text-[11px] text-[#bbcabf]">Client sends an addendum</button>
                      <button type="button" onClick={() => postJobMessage(selected.id, CLIENT_ID, 'message', 'Thanks, could you confirm the delivery date?')} className="rounded-md border border-[#2b3851] px-2.5 py-1.5 text-[11px] text-[#bbcabf]">Client sends a message</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
