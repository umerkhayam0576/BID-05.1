import { useState } from 'react';
import { useLive } from '../employee/live/liveApi';

interface MyCompany { id: string; name: string; status: string; statusReason: string | null; membershipRole: string }

const dismissed = (key: string) => { try { return sessionStorage.getItem(key) === '1'; } catch { return false; } };
const remember = (key: string) => { try { sessionStorage.setItem(key, '1'); } catch { /* it just comes back next time */ } };

const WORDS: Record<string, { title: string; body: string; tone: string }> = {
  pending: { title: 'waiting for approval', body: 'You can set everything up now. Inviting clients, sending email and connecting a bank start once Refay Management approves it.', tone: 'border-[#ffb95f]/60 text-[#ffb95f]' },
  rejected: { title: 'was not approved', body: 'Inviting clients, sending email and connecting a bank stay switched off.', tone: 'border-[#ffb4ab]/60 text-[#ffb4ab]' },
  suspended: { title: 'is suspended', body: 'Nothing in it can be opened until Refay Management reactivates it.', tone: 'border-[#ffb4ab]/60 text-[#ffb4ab]' },
};

/**
 * Tells the people of a company that is not yet live (or has been stopped) what is going on, instead of leaving them with errors.
 * Shown in the company portal only; a company that is live shows nothing. Each notice can be dismissed for the session.
 */
export function CompanyStatusBanner() {
  const { data } = useLive<MyCompany[]>(
    () => fetch('/api/entities', { credentials: 'include' }).then((r) => (r.ok ? r.json() : { entities: [] })).then((b: { entities?: MyCompany[] }) => b.entities ?? []),
    [], 60_000,
  );
  const [, bump] = useState(0);
  const shown = (data ?? []).filter((c) => WORDS[c.status] && !dismissed(`bidexact_status_${c.id}_${c.status}`));
  if (shown.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[60] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2" role="region" aria-label="Company status">
      {shown.map((c) => {
        const words = WORDS[c.status];
        return (
          <div key={c.id} className={`rounded-xl border bg-[#0b1326] p-3 text-sm shadow-lg ${words.tone}`}>
            <div className="font-semibold">{c.name} {words.title}</div>
            {c.statusReason && c.status !== 'pending' && <div className="mt-1 text-[#dae2fd]">“{c.statusReason}”</div>}
            <div className="mt-1 text-[#c4c9d8]">{words.body}</div>
            <button type="button" className="mt-2 text-xs text-[#86948a] underline" onClick={() => { remember(`bidexact_status_${c.id}_${c.status}`); bump((n) => n + 1); }}>Dismiss</button>
          </div>
        );
      })}
    </div>
  );
}
