import { FormEvent, useEffect, useRef, useState } from 'react';
import { Hash, MessageCircle, Send, ShieldAlert, UserPlus } from 'lucide-react';
import { PEOPLE, chatTitle, chatUnread, chatsFor, markChatRead, sendChatMessage, startDirectChat, usePortalState, personName } from './portalStore';

export function PortalMessages({ focusChatId }: { focusChatId?: string | null }) {
  const { chats, currentUserId, chatReads } = usePortalState();
  const mine = chatsFor(currentUserId, chats);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const threadEnd = useRef<HTMLDivElement>(null);

  useEffect(() => { if (focusChatId && mine.some((chat) => chat.id === focusChatId)) setSelectedId(focusChatId); }, [focusChatId]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = mine.find((chat) => chat.id === selectedId) ?? mine[0];

  useEffect(() => {
    if (selected) markChatRead(currentUserId, selected.id);
    threadEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [selected?.id, selected?.messages.length, currentUserId]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    const result = sendChatMessage(selected.id, currentUserId, draft);
    if (result.ok) { setDraft(''); setError(''); } else setError(result.error ?? 'Message could not be sent.');
  };

  const channels = mine.filter((chat) => chat.kind === 'channel');
  const directs = mine.filter((chat) => chat.kind === 'dm');
  const row = (chat: typeof mine[number]) => {
    const unread = chatUnread(chat, currentUserId, chatReads);
    return (
      <li key={chat.id}>
        <button type="button" onClick={() => { setSelectedId(chat.id); setError(''); }} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs ${selected?.id === chat.id ? 'bg-[#4edea3]/10 text-white ring-1 ring-[#4edea3]/30' : 'text-[#bbcabf] hover:bg-[#131b2e]'}`}>
          <span className="flex min-w-0 items-center gap-2">{chat.kind === 'channel' ? <Hash className="h-3.5 w-3.5 shrink-0 text-[#667085]" /> : <MessageCircle className="h-3.5 w-3.5 shrink-0 text-[#667085]" />}<span className="truncate">{chatTitle(chat, currentUserId)}</span></span>
          {unread > 0 && <span className="rounded-full bg-[#4edea3] px-1.5 text-[9px] font-bold text-[#07101f]">{unread}</span>}
        </button>
      </li>
    );
  };

  return (
    <section id="employee-messages" className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Team communication</p>
      <h2 className="mt-1 text-lg font-semibold text-white">Messages</h2>
      <p className="mt-1 text-[11px] text-[#86948a]">Talk to colleagues inside the company. Direct messages are private to the two people in them. Credentials, payment and identity details are blocked or flagged by company policy.</p>

      <div className="mt-4 grid gap-4 lg:grid-cols-[250px_1fr]">
        <div className="space-y-4">
          <div>
            <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">Channels</p>
            <ul className="space-y-1">{channels.map(row)}</ul>
          </div>
          <div>
            <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">Direct messages</p>
            <ul className="space-y-1">{directs.map(row)}</ul>
            <label className="mt-2 flex items-center gap-2 rounded-lg border border-dashed border-[#2b3851] px-3 py-2 text-xs text-[#7db2ff]">
              <UserPlus className="h-3.5 w-3.5" />
              <select aria-label="Start a direct message" value="" onChange={(event) => { const id = startDirectChat(currentUserId, event.target.value); if (id) setSelectedId(id); }} className="w-full bg-transparent text-xs text-[#7db2ff] outline-none">
                <option value="" className="text-black">New message…</option>
                {PEOPLE.filter((person) => person.id !== currentUserId).map((person) => <option key={person.id} value={person.id} className="text-black">{person.name} — {person.title}</option>)}
              </select>
            </label>
          </div>
        </div>

        {selected ? (
          <div className="flex min-w-0 flex-col rounded-xl border border-[#222a3d] bg-[#0a1220]">
            <header className="border-b border-[#222a3d] p-4">
              <h3 className="text-sm font-semibold text-white">{selected.kind === 'channel' ? '# ' : ''}{chatTitle(selected, currentUserId)}</h3>
              <p className="mt-0.5 text-[10px] text-[#86948a]">{selected.kind === 'channel' ? `${selected.memberIds.length} members` : 'Private conversation'}</p>
            </header>
            <div className="h-72 space-y-2 overflow-y-auto p-4" aria-live="polite">
              {selected.messages.length === 0 && <p className="text-xs text-[#86948a]">No messages yet. Say hello.</p>}
              {selected.messages.map((message) => {
                const own = message.authorId === currentUserId;
                return (
                  <div key={message.id} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs ${own ? 'bg-[#4edea3]/15 text-white' : 'bg-[#131b2e] text-[#dae2fd]'}`}>
                      {!own && <p className="mb-0.5 text-[10px] font-semibold opacity-70">{personName(message.authorId)}</p>}
                      <p>{message.text}</p>
                      <p className="mt-1 text-[9px] opacity-50">{new Date(message.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
                    </div>
                  </div>
                );
              })}
              <div ref={threadEnd} />
            </div>
            <div className="space-y-2 border-t border-[#222a3d] p-4">
              {error && <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-200"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}
              <form onSubmit={send} className="flex gap-2">
                <input value={draft} onChange={(event) => { setDraft(event.target.value); if (error) setError(''); }} maxLength={1000} placeholder={`Message ${chatTitle(selected, currentUserId)}…`} aria-label="Message" className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]" />
                <button type="submit" disabled={!draft.trim()} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Send className="h-3.5 w-3.5" />Send</button>
              </form>
            </div>
          </div>
        ) : <p className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">You are not part of any conversations yet.</p>}
      </div>
    </section>
  );
}
