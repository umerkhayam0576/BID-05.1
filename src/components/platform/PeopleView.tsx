import { useState, Fragment } from 'react';
import { announceChange, dayTime, platformCall, usePeople, type PersonRow } from './platformApi';
import { dangerButton, Empty, Heading, input, Loading, Notice, quietButton, TableWrap, td, th } from './ui';

type Action = 'send-password-reset' | 'sign-out' | 'reset-two-step' | 'suspend' | 'reactivate';

const COPY: Record<Action, { button: string; explain: string; needsReason: boolean; done: string }> = {
  'send-password-reset': { button: 'Send password reset link', explain: "Emails the person a link to choose a new password. The link goes only to their own email address and is never shown here, and nobody can see anyone's password. Ask them to check their inbox.", needsReason: false, done: 'Reset link sent to their email.' },
  'sign-out': { button: 'Sign out everywhere', explain: 'Ends every web and phone sign-in this person has. They sign in again with their password.', needsReason: false, done: 'Signed out everywhere.' },
  'reset-two-step': { button: 'Reset two-step sign-in', explain: 'For someone who lost their authenticator and recovery codes. Removes their codes and signs them out; they set it up again after signing in. Check it is really them first.', needsReason: true, done: 'Two-step sign-in was reset.' },
  suspend: { button: 'Suspend account', explain: 'The person cannot sign in anywhere until you reactivate them, and every sign-in they have is ended. Their companies and data are untouched.', needsReason: true, done: 'Account suspended.' },
  reactivate: { button: 'Reactivate account', explain: 'The person can sign in again.', needsReason: false, done: 'Account reactivated.' },
};

function Help({ person, onDone }: { person: PersonRow; onDone: () => void }) {
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  const actions: Action[] = person.status === 'suspended' ? ['reactivate'] : person.twoStepOn ? ['send-password-reset', 'sign-out', 'reset-two-step', 'suspend'] : ['send-password-reset', 'sign-out', 'suspend'];

  const run = async () => {
    if (!action) return;
    setBusy(true); setMessage(null);
    try {
      await platformCall(`/users/${person.id}/${action}`, 'POST', { reason });
      setMessage({ kind: 'good', text: COPY[action].done });
      setAction(null); setReason(''); announceChange(); onDone();
    } catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not do that' }); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <button key={a} type="button" aria-pressed={action === a} className={a === 'suspend' ? dangerButton : quietButton} onClick={() => { setAction(a); setMessage(null); }}>{COPY[a].button}</button>
        ))}
      </div>
      {action && (
        <div className="space-y-2">
          <p className="text-sm text-[#86948a]">{COPY[action].explain}</p>
          <label className="block text-xs text-[#86948a]" htmlFor={`reason-${person.id}`}>{COPY[action].needsReason ? 'Reason (required, kept in the audit trail)' : 'Reason (optional)'}</label>
          <input id={`reason-${person.id}`} className={input} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="flex gap-2">
            <button type="button" className={action === 'suspend' ? dangerButton : quietButton} disabled={busy || (COPY[action].needsReason && !reason.trim())} onClick={() => void run()}>{busy ? 'Saving…' : `Confirm: ${COPY[action].button.toLowerCase()}`}</button>
            <button type="button" className={quietButton} onClick={() => setAction(null)}>Cancel</button>
          </div>
        </div>
      )}
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
    </div>
  );
}

/** Everyone who has an account, with the companies they belong to, whether they use two-step sign-in, and when they last signed in. */
export function PeopleView({ onOpenCompany, canEdit, myUserId }: { onOpenCompany: (id: string) => void; canEdit: boolean; myUserId: string }) {
  const [search, setSearch] = useState('');
  const [typed, setTyped] = useState('');
  const [helping, setHelping] = useState<string | null>(null);
  const { data, error, loading, reload } = usePeople(search);

  return (
    <div>
      <Heading title="People" note="Every registered account. Passwords and anything private are never shown here." />
      <form className="mb-4 flex max-w-md gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(typed.trim()); }}>
        <input className={input} placeholder="Search by name or email" aria-label="Search people" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className={quietButton}>Search</button>
      </form>
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {loading && !data ? <Loading what="people" /> : !data || data.users.length === 0 ? <Empty>{search ? 'Nobody matches that search.' : 'No accounts yet.'}</Empty> : (
        <>
          <p className="mb-2 text-xs text-[#86948a]">Showing {data.users.length} of {data.total}.</p>
          <TableWrap>
            <thead><tr><th className={th}>Person</th><th className={th}>Companies</th><th className={th}>Two-step</th><th className={th}>Last signed in</th><th className={th}>Joined</th>{canEdit && <th className={th}>Help</th>}</tr></thead>
            <tbody>{data.users.map((p) => (
              <Fragment key={p.id}>
                <tr className="border-t border-[#2d3449]">
                  <td className={td}>
                    {p.name}{p.platformRole && <span className="ml-2 rounded-full border border-[#4edea3]/40 px-2 py-0.5 text-[10px] font-mono uppercase text-[#4edea3]">{p.platformRole.replace('platform_', 'platform ')}</span>}
                    {p.status !== 'active' && <span className="ml-2 rounded-full border border-[#ffb4ab]/50 px-2 py-0.5 text-[10px] font-mono uppercase text-[#ffb4ab]">{p.status}</span>}
                    <div className="text-xs text-[#86948a]">{p.email}</div>
                  </td>
                  <td className={td}>{p.companies.length === 0 ? <span className="text-[#86948a]">None</span> : (
                    <ul className="space-y-0.5">{p.companies.map((c) => <li key={c.id}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(c.id)}>{c.name}</button> <span className="text-xs text-[#86948a]">{c.role}</span></li>)}
                      {p.companyCount > p.companies.length && <li className="text-xs text-[#86948a]">and {p.companyCount - p.companies.length} more</li>}</ul>)}</td>
                  <td className={td}>{p.twoStepOn ? <span className="text-[#4edea3]">On</span> : <span className="text-[#86948a]">Off</span>}</td>
                  <td className={td}>{p.lastSignIn ? dayTime(p.lastSignIn) : <span className="text-[#86948a]">Never</span>}</td>
                  <td className={td}>{dayTime(p.createdAt)}</td>
                  {canEdit && <td className={td}>
                    {p.platformRole || p.id === myUserId
                      ? <span className="text-xs text-[#86948a]">{p.id === myUserId ? 'You' : 'Server command only'}</span>
                      : <button type="button" aria-expanded={helping === p.id} className={quietButton} onClick={() => setHelping(helping === p.id ? null : p.id)}>Help…</button>}
                  </td>}
                </tr>
                {canEdit && helping === p.id && (
                  <tr className="border-t border-[#2d3449] bg-[#0f1729]"><td colSpan={6} className="px-4 py-3"><Help person={p} onDone={() => void reload()} /></td></tr>
                )}
              </Fragment>))}
            </tbody>
          </TableWrap>
        </>
      )}
    </div>
  );
}
