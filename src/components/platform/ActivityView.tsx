import { useEffect, useRef, useState } from 'react';
import { announceChange, dayTime, platformCall, useFeed, type FeedEvent, type FeedKind } from './platformApi';
import { card, Empty, Heading, Loading, Notice, quietButton } from './ui';

const KIND: Record<FeedKind, { label: string; tone: string }> = {
  company_registered: { label: 'New company', tone: 'border-[#ffb95f]/60 text-[#ffb95f]' },
  person_joined: { label: 'Joined', tone: 'border-[#4edea3]/50 text-[#4edea3]' },
  client_joined: { label: 'Client', tone: 'border-[#7bd0ff]/50 text-[#7bd0ff]' },
  employee_added: { label: 'Hired', tone: 'border-[#4edea3]/50 text-[#4edea3]' },
  employee_left: { label: 'Left', tone: 'border-[#ffb4ab]/50 text-[#ffb4ab]' },
};

export function FeedRow({ event, onOpenCompany }: { event: FeedEvent; onOpenCompany?: (id: string) => void }) {
  const kind = KIND[event.kind] ?? { label: event.kind, tone: 'border-[#2d3449] text-[#dae2fd]' };
  return (
    <li className={`flex gap-3 px-4 py-3 ${event.unread ? 'bg-[#4edea3]/5' : ''}`}>
      <span className={`mt-0.5 h-fit shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase ${kind.tone}`}>{kind.label}</span>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-[#dae2fd]">
          {event.unread && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[#4edea3] align-middle" aria-label="New" />}
          {event.title}
        </div>
        {event.body && <div className="mt-0.5 text-xs text-[#86948a]">{event.body}</div>}
        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[#86948a]">
          <span>{dayTime(event.createdAt)}</span>
          {event.workspaceId && onOpenCompany && <button type="button" className="underline-offset-2 hover:underline" onClick={() => onOpenCompany(event.workspaceId!)}>Open {event.companyName ?? 'company'}</button>}
        </div>
      </div>
    </li>
  );
}

/** What is happening across companies: new registrations, people joining, being hired or leaving. */
export function ActivityView({ onOpenCompany }: { onOpenCompany: (id: string) => void }) {
  const { data, error, loading, reload } = useFeed();
  const [busy, setBusy] = useState(false);
  const opened = useRef(false);

  const markRead = async () => {
    setBusy(true);
    try { await platformCall('/feed/seen', 'POST', {}); announceChange(); await reload(); } finally { setBusy(false); }
  };
  // Leaving the screen counts as having read it, so the badge in the menu clears. What was new stays marked while you are here.
  useEffect(() => {
    opened.current = true;
    return () => { if (opened.current) void platformCall('/feed/seen', 'POST', {}).then(announceChange).catch(() => undefined); };
  }, []);

  if (loading && !data) return <Loading what="the activity" />;
  return (
    <div>
      <Heading title="Activity" note="New companies, and people joining, being hired or leaving, across every company. Names and roles only; pay and other HR details are never shown here."
        actions={data && data.unread > 0 ? <button type="button" className={quietButton} disabled={busy} onClick={() => void markRead()}>Mark all as read ({data.unread})</button> : undefined} />
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      {!data || data.events.length === 0 ? <Empty>Nothing yet. New companies and people appear here as they happen.</Empty> : (
        <ul className={`${card} divide-y divide-[#2d3449] overflow-hidden`}>{data.events.map((e) => <FeedRow key={e.id} event={e} onOpenCompany={onOpenCompany} />)}</ul>
      )}
    </div>
  );
}
