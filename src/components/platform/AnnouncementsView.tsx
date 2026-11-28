import { useEffect, useState } from 'react';
import { useLive } from '../employee/live/liveApi';
import { announceChange, dayTime, platformCall, type CompanyList } from './platformApi';
import { card, Empty, Field, Heading, input, Loading, Notice, primaryButton, quietButton, TableWrap, td, th } from './ui';

interface Sent { id: string; title: string; body: string; scope: 'all' | 'company'; company: string | null; audience: 'owners' | 'staff'; sendEmail: boolean; sentBy: string; companies: number; people: number; emailed: number; createdAt: string }
interface Reach { companies: number; people: number; tooMany: boolean }

/** Notices to companies (planned maintenance, a new feature): each person gets an ordinary notification in their company, and optionally an email. */
export function AnnouncementsView({ canSend }: { canSend: boolean }) {
  const history = useLive(() => platformCall<{ announcements: Sent[] }>('/announcements'), [], 60_000);
  const companies = useLive(() => (canSend ? platformCall<CompanyList>('/companies?status=active&limit=200') : Promise.resolve(null)), [canSend], 300_000);
  const [scope, setScope] = useState<'all' | 'company'>('all');
  const [companyId, setCompanyId] = useState('');
  const [audience, setAudience] = useState<'owners' | 'staff'>('owners');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sendEmail, setSendEmail] = useState(false);
  const [reach, setReach] = useState<Reach | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');

  const ready = scope === 'all' || Boolean(companyId);
  // The number of people it will reach is shown before it is sent, and again whenever the group changes.
  useEffect(() => {
    setReach(null); setConfirming(false);
    if (!canSend || !ready) return;
    let cancelled = false;
    platformCall<Reach>('/announcements/preview', 'POST', { scope, companyId: companyId || undefined, audience })
      .then((r) => { if (!cancelled) setReach(r); }).catch(() => { if (!cancelled) setReach(null); });
    return () => { cancelled = true; };
  }, [canSend, ready, scope, companyId, audience]);

  const send = async () => {
    setBusy(true); setFailure(''); setNote('');
    try {
      const r = await platformCall<{ companies: number; people: number; emailed: number }>('/announcements', 'POST', { title, body, scope, companyId: companyId || undefined, audience, sendEmail });
      setNote(`Sent to ${r.people} ${r.people === 1 ? 'person' : 'people'} in ${r.companies} ${r.companies === 1 ? 'company' : 'companies'}${r.emailed ? `, and emailed to ${r.emailed}` : ''}.`);
      setTitle(''); setBody(''); setConfirming(false); announceChange(); await history.reload();
    } catch (e) { setFailure(e instanceof Error ? e.message : 'Could not send'); setConfirming(false); } finally { setBusy(false); }
  };

  const sendable = title.trim().length >= 3 && body.trim().length >= 1 && ready && (reach?.people ?? 0) > 0 && !reach?.tooMany;
  const sentList = history.data?.announcements ?? [];
  return (
    <div className="space-y-6">
      <Heading title="Announcements" note="Send a notice to companies, such as planned maintenance or a new feature. Each person gets it in their notification bell, and by email if you choose. Only active companies are included, and clients never receive it." />
      {failure && <Notice kind="error">{failure}</Notice>}
      {note && <Notice kind="good">{note}</Notice>}

      {canSend ? (
        <section className={`${card} space-y-4 p-4`}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Who gets it">
              <select className={input} value={scope} onChange={(e) => setScope(e.target.value as 'all' | 'company')} aria-label="Who gets it">
                <option value="all">Every active company</option>
                <option value="company">One company</option>
              </select>
            </Field>
            {scope === 'company' ? (
              <Field label="Company">
                <select className={input} value={companyId} onChange={(e) => setCompanyId(e.target.value)} aria-label="Company">
                  <option value="">Choose a company…</option>
                  {(companies.data?.companies ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
            ) : <div />}
            <Field label="Which people">
              <select className={input} value={audience} onChange={(e) => setAudience(e.target.value as 'owners' | 'staff')} aria-label="Which people">
                <option value="owners">Owners and admins</option>
                <option value="staff">All staff (not clients)</option>
              </select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm text-[#dae2fd]"><input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />Also send it by email</label>
          </div>
          <Field label="Headline" hint="3 to 120 characters">
            <input className={input} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Planned maintenance on Saturday" />
          </Field>
          <Field label="Message" hint="Plain text, up to 2,000 characters. The notification bell shows the first 500.">
            <textarea className={`${input} min-h-28`} value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} placeholder="Refay Management will be unavailable from 02:00 to 03:00 UTC. Nothing will be lost." />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            {!ready ? <span className="text-sm text-[#86948a]">Choose a company.</span>
              : reach === null ? <span className="text-sm text-[#86948a]">Counting who it reaches…</span>
              : reach.tooMany ? <span className="text-sm text-[#ffb4ab]">That is too many people for one notice; send it to one company at a time.</span>
              : reach.people === 0 ? <span className="text-sm text-[#ffb95f]">Nobody matches: there is no active person in that group.</span>
              : <span className="text-sm text-[#dae2fd]">Reaches <strong>{reach.people}</strong> {reach.people === 1 ? 'person' : 'people'} in <strong>{reach.companies}</strong> {reach.companies === 1 ? 'company' : 'companies'}.</span>}
            {!confirming
              ? <button type="button" className={primaryButton} disabled={!sendable || busy} onClick={() => setConfirming(true)}>Review and send</button>
              : <>
                  <button type="button" className={primaryButton} disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : `Yes, send to ${reach?.people ?? 0}`}</button>
                  <button type="button" className={quietButton} disabled={busy} onClick={() => setConfirming(false)}>Not yet</button>
                </>}
          </div>
          {confirming && <p className="text-xs text-[#ffb95f]">A notice cannot be taken back once sent. Check the headline and message above.</p>}
        </section>
      ) : <Notice>Only an administrator can send announcements. You can read what has been sent below.</Notice>}

      <section>
        <h2 className="mb-2 text-sm font-semibold text-white">Sent</h2>
        {history.loading && !history.data ? <Loading what="the announcements" /> : sentList.length === 0 ? <Empty>Nothing has been sent yet.</Empty> : (
          <TableWrap>
            <thead><tr><th className={th}>When</th><th className={th}>Notice</th><th className={th}>To</th><th className={th}>Reached</th><th className={th}>By</th></tr></thead>
            <tbody className="divide-y divide-[#2d3449]">
              {sentList.map((a) => (
                <tr key={a.id}>
                  <td className={`${td} whitespace-nowrap text-xs text-[#86948a]`}>{dayTime(a.createdAt)}</td>
                  <td className={td}><div className="font-medium text-white">{a.title}</div><div className="mt-0.5 max-w-md truncate text-xs text-[#86948a]" title={a.body}>{a.body}</div></td>
                  <td className={`${td} text-xs`}>{a.scope === 'all' ? 'Every active company' : a.company ?? 'One company'}<div className="text-[#86948a]">{a.audience === 'owners' ? 'Owners and admins' : 'All staff'}</div></td>
                  <td className={`${td} text-xs`}>{a.people} {a.people === 1 ? 'person' : 'people'}, {a.companies} {a.companies === 1 ? 'company' : 'companies'}{a.sendEmail ? <div className="text-[#86948a]">{a.emailed} emailed</div> : null}</td>
                  <td className={`${td} text-xs`}>{a.sentBy}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>
    </div>
  );
}
