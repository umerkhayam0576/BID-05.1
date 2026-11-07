import { useState, Fragment } from 'react';
import { announceChange, day, dayTime, DIRECTORY_PAGE, downloadDirectory, platformCall, useDirectory, type DirectoryKind, type DirectoryRow } from './platformApi';
import { card, dangerButton, Empty, Field, Heading, input, Loading, Notice, primaryButton, quietButton, TableWrap, td, th } from './ui';

type Action = 'send-password-reset' | 'sign-out' | 'reset-two-step' | 'suspend' | 'reactivate';

const COPY: Record<Action, { button: string; explain: string; needsReason: boolean; done: string }> = {
  'send-password-reset': { button: 'Send password reset link', explain: "Emails the person a link to choose a new password. The link goes only to their own email address and is never shown here, and nobody can see anyone's password. Ask them to check their inbox.", needsReason: false, done: 'Reset link sent to their email.' },
  'sign-out': { button: 'Sign out everywhere', explain: 'Ends every web and phone sign-in this person has. They sign in again with their password.', needsReason: false, done: 'Signed out everywhere.' },
  'reset-two-step': { button: 'Reset two-step sign-in', explain: 'For someone who lost their authenticator and recovery codes. Removes their codes and signs them out; they set it up again after signing in. Check it is really them first.', needsReason: true, done: 'Two-step sign-in was reset.' },
  suspend: { button: 'Suspend account', explain: 'The person cannot sign in anywhere until you reactivate them, and every sign-in they have is ended. Their companies and data are untouched.', needsReason: true, done: 'Account suspended.' },
  reactivate: { button: 'Reactivate account', explain: 'The person can sign in again.', needsReason: false, done: 'Account reactivated.' },
};

const KINDS: Array<{ key: DirectoryKind | ''; label: string }> = [
  { key: '', label: 'Everyone' }, { key: 'staff', label: 'Company staff' }, { key: 'client', label: 'Clients' }, { key: 'platform', label: 'Platform staff' }, { key: 'none', label: 'No company yet' },
];
const KIND_NAME: Record<DirectoryKind, string> = { staff: 'Staff', client: 'Client', platform: 'Platform', none: 'No company' };

/** Phone number as a link that dials on a phone, with a button to copy it. */
function Phone({ value }: { value: string | null }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="text-[#86948a]">No number</span>;
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* the number is still shown to copy by hand */ } };
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <a className="underline-offset-2 hover:underline" href={`tel:${value.replace(/[^\d+]/g, '')}`}>{value}</a>
      <button type="button" className="rounded border border-[#2d3449] px-1.5 py-0.5 text-[10px] text-[#86948a] hover:bg-[#171f33]" aria-label={`Copy ${value}`} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
    </span>
  );
}

/** Fix a person's name or phone. Their email can never be changed from here: the person changes their own. */
function EditPerson({ person, onDone }: { person: DirectoryRow; onDone: (saved: string) => void }) {
  const [name, setName] = useState(person.name);
  const [phone, setPhone] = useState(person.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'error'; text: string } | null>(null);
  const changed = name.trim() !== person.name || phone.trim() !== (person.phone ?? '');

  const save = async () => {
    setBusy(true); setMessage(null);
    try {
      await platformCall(`/users/${person.id}`, 'PATCH', { ...(name.trim() !== person.name ? { name } : {}), ...(phone.trim() !== (person.phone ?? '') ? { phone } : {}) });
      announceChange(); onDone(`Saved. ${name.trim()}'s details were updated, and the change is in the audit trail.`);
    } catch (failure) { setMessage({ kind: 'error', text: failure instanceof Error ? failure.message : 'Could not save' }); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name"><input className={input} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Phone" hint="Leave empty to remove it."><input className={input} inputMode="tel" maxLength={24} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 555 010 1234" /></Field>
      </div>
      <p className="text-xs text-[#86948a]">The email address ({person.email}) cannot be changed from here. If it is wrong, the person changes it themselves; that keeps anyone from taking over an account by changing its email.</p>
      <div className="flex items-center gap-3">
        <button type="button" className={primaryButton} disabled={busy || !changed || !name.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</button>
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
      </div>
    </div>
  );
}

function Help({ person, onDone }: { person: DirectoryRow; onDone: () => void }) {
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

function Count({ label, value, on, onClick }: { label: string; value: number | undefined; on?: boolean; onClick?: () => void }) {
  return (
    <button type="button" aria-pressed={on} disabled={!onClick} onClick={onClick}
      className={`${card} min-w-[8.5rem] flex-1 p-3 text-left ${on ? 'border-[#4edea3]' : ''} ${onClick ? 'hover:bg-[#171f33]' : ''}`}>
      <div className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">{label}</div>
      <div className="mt-0.5 text-xl font-semibold text-white">{value ?? '—'}</div>
    </button>
  );
}

/**
 * Everyone with an account, as a phone directory: who they are, their phone and email, which companies and roles, whether they use
 * two-step sign-in, and when they last signed in. Administrators can correct a name or phone, export the list, and help with accounts.
 */
export function PeopleView({ onOpenCompany, canEdit, myUserId }: { onOpenCompany: (id: string) => void; canEdit: boolean; myUserId: string }) {
  const [search, setSearch] = useState('');
  const [typed, setTyped] = useState('');
  const [kind, setKind] = useState<DirectoryKind | ''>('');
  const [offset, setOffset] = useState(0);
  const [panel, setPanel] = useState<{ id: string; mode: 'edit' | 'help' } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  // Shown at the top of the page, not inside the row: after a correction the person may no longer match the search (a changed phone number) and the row would take its message with it.
  const [saved, setSaved] = useState('');
  const { data, error, loading, reload } = useDirectory(search, kind, offset);
  const counts = data?.counts;
  const pick = (next: DirectoryKind | '') => { setKind(next); setOffset(0); setPanel(null); };

  const exportCsv = async () => {
    setExporting(true); setExportError('');
    try { await downloadDirectory(search, kind); } catch (failure) { setExportError(failure instanceof Error ? failure.message : 'Could not export'); } finally { setExporting(false); }
  };

  return (
    <div>
      <Heading title="People & phone directory" note="Everyone with an account: phone, email, companies and roles. Passwords and anything private are never shown here."
        actions={canEdit ? <button type="button" className={quietButton} disabled={exporting} onClick={() => void exportCsv()}>{exporting ? 'Preparing…' : 'Export to spreadsheet'}</button> : undefined} />
      {exportError && <div className="mb-3"><Notice kind="error">{exportError}</Notice></div>}
      {saved && <div className="mb-3"><Notice kind="good">{saved}</Notice></div>}

      <div className="mb-4 flex flex-wrap gap-2">
        <Count label="People" value={counts?.people} on={kind === ''} onClick={() => pick('')} />
        <Count label="Company staff" value={counts?.staff} on={kind === 'staff'} onClick={() => pick('staff')} />
        <Count label="Clients" value={counts?.client} on={kind === 'client'} onClick={() => pick('client')} />
        <Count label="Platform staff" value={counts?.platform} on={kind === 'platform'} onClick={() => pick('platform')} />
        <Count label="No company yet" value={counts?.none} on={kind === 'none'} onClick={() => pick('none')} />
        <Count label="With a phone number" value={counts?.withPhone} />
      </div>

      <form className="mb-3 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(typed.trim()); setOffset(0); setPanel(null); }}>
        <input className={input} placeholder="Search name, email, phone number or company" aria-label="Search people" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className={quietButton}>Search</button>
        {search && <button type="button" className={quietButton} onClick={() => { setTyped(''); setSearch(''); setOffset(0); }}>Clear</button>}
      </form>
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Show">
        {KINDS.map((k) => (
          <button key={k.label} type="button" aria-pressed={kind === k.key} onClick={() => pick(k.key)}
            className={`rounded-full border px-3 py-1 text-xs ${kind === k.key ? 'border-[#4edea3] bg-[#4edea3]/15 text-[#4edea3]' : 'border-[#2d3449] text-[#dae2fd] hover:bg-[#171f33]'}`}>{k.label}</button>
        ))}
      </div>

      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {loading && !data ? <Loading what="people" /> : !data || data.rows.length === 0 ? <Empty>{search || kind ? 'Nobody matches that.' : 'No accounts yet.'}</Empty> : (
        <>
          <p className="mb-2 text-xs text-[#86948a]">Showing {offset + 1}–{offset + data.rows.length} of {data.total}.</p>
          <TableWrap>
            <thead><tr><th className={th}>Person</th><th className={th}>Phone</th><th className={th}>Companies</th><th className={th}>Two-step</th><th className={th}>Last signed in</th><th className={th}>Joined</th>{canEdit && <th className={th}>Actions</th>}</tr></thead>
            <tbody>{data.rows.map((p) => (
              <Fragment key={p.id}>
                <tr className="border-t border-[#2d3449]">
                  <td className={td}>
                    {p.name}
                    <span className="ml-2 rounded-full border border-[#2d3449] px-2 py-0.5 text-[10px] font-mono uppercase text-[#86948a]">{p.platformRole ? p.platformRole.replace('platform_', 'platform ') : KIND_NAME[p.kind]}</span>
                    {p.status !== 'active' && <span className="ml-2 rounded-full border border-[#ffb4ab]/50 px-2 py-0.5 text-[10px] font-mono uppercase text-[#ffb4ab]">{p.status}</span>}
                    <div className="text-xs text-[#86948a]"><a className="hover:underline" href={`mailto:${p.email}`}>{p.email}</a></div>
                  </td>
                  <td className={td}><Phone value={p.phone} /></td>
                  <td className={td}>{p.companies.length === 0 ? <span className="text-[#86948a]">None</span> : (
                    <ul className="space-y-0.5">{p.companies.slice(0, 3).map((c) => <li key={c.id}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(c.id)}>{c.name}</button> <span className="text-xs text-[#86948a]">{c.role}</span></li>)}
                      {p.companies.length > 3 && <li className="text-xs text-[#86948a]">and {p.companies.length - 3} more</li>}</ul>)}</td>
                  <td className={td}>{p.twoStepOn ? <span className="text-[#4edea3]">On</span> : <span className="text-[#86948a]">Off</span>}</td>
                  <td className={td}>{p.lastSignIn ? dayTime(p.lastSignIn) : <span className="text-[#86948a]">Never</span>}</td>
                  <td className={td}>{day(p.createdAt)}</td>
                  {canEdit && <td className={td}>
                    {p.platformRole || p.id === myUserId
                      ? <span className="text-xs text-[#86948a]">{p.id === myUserId ? 'You' : 'Server command only'}</span>
                      : <div className="flex gap-2">
                        <button type="button" aria-expanded={panel?.id === p.id && panel.mode === 'edit'} className={quietButton} onClick={() => setPanel(panel?.id === p.id && panel.mode === 'edit' ? null : { id: p.id, mode: 'edit' })}>Edit</button>
                        <button type="button" aria-expanded={panel?.id === p.id && panel.mode === 'help'} className={quietButton} onClick={() => setPanel(panel?.id === p.id && panel.mode === 'help' ? null : { id: p.id, mode: 'help' })}>Help…</button>
                      </div>}
                  </td>}
                </tr>
                {canEdit && panel?.id === p.id && (
                  <tr className="border-t border-[#2d3449] bg-[#0f1729]"><td colSpan={7} className="px-4 py-3">
                    {panel.mode === 'edit' ? <EditPerson person={p} onDone={(text) => { setSaved(text); setPanel(null); void reload(); }} /> : <Help person={p} onDone={() => void reload()} />}
                  </td></tr>
                )}
              </Fragment>))}
            </tbody>
          </TableWrap>
          <div className="mt-3 flex gap-2">
            <button type="button" className={quietButton} disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - DIRECTORY_PAGE)); setPanel(null); }}>← Previous</button>
            <button type="button" className={quietButton} disabled={offset + data.rows.length >= data.total} onClick={() => { setOffset(offset + DIRECTORY_PAGE); setPanel(null); }}>Next →</button>
          </div>
        </>
      )}
    </div>
  );
}
