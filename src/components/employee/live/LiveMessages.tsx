import { FormEvent, useEffect, useRef, useState } from 'react'
import { Hash, MessageCircle, Send, ShieldAlert, UserPlus } from 'lucide-react'
import { comms, useLive } from './liveApi'

interface Chat { id: string; kind: 'channel' | 'dm'; title: string; isDefault: boolean; unread: number; lastMessage: { body: string; at: string; authorName: string } | null }
interface Message { id: string; authorName: string; body: string; createdAt: string; mine: boolean }
interface Person { userId: string; name: string; role: string }

export function LiveMessages({ workspaceId, myUserId, focusChatId, onChanged }: { workspaceId: string; myUserId: string; focusChatId?: string | null; onChanged?: () => void }) {
  const chatList = useLive(() => comms<{ chats: Chat[] }>(workspaceId, '/chats'), [workspaceId], 10_000)
  const [people, setPeople] = useState<Person[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  const chats = chatList.data?.chats ?? []
  const selected = chats.find((c) => c.id === selectedId) ?? chats[0]

  const thread = useLive(
    () => (selected ? comms<{ messages: Message[] }>(workspaceId, `/chats/${selected.id}/messages?limit=100`) : Promise.resolve({ messages: [] as Message[] })),
    [workspaceId, selected?.id],
    5_000,
  )
  const messages = thread.data?.messages ?? []

  useEffect(() => { comms<{ people: Person[] }>(workspaceId, '/directory').then((r) => setPeople(r.people)).catch(() => undefined) }, [workspaceId])
  useEffect(() => { if (focusChatId) setSelectedId(focusChatId) }, [focusChatId])
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [messages.length, selected?.id])
  useEffect(() => {
    if (selected && selected.unread > 0) {
      comms(workspaceId, `/chats/${selected.id}/read`, { method: 'POST' }).then(() => { void chatList.reload(); onChanged?.() }).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.unread, messages.length])

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (!selected || !draft.trim()) return
    setSending(true)
    try {
      await comms(workspaceId, `/chats/${selected.id}/messages`, { method: 'POST', body: { body: draft } })
      setDraft(''); setError('')
      await Promise.all([thread.reload(), chatList.reload()])
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : 'Message could not be sent.')
    } finally {
      setSending(false)
    }
  }

  const startDm = async (userId: string) => {
    if (!userId) return
    try {
      const { id } = await comms<{ id: string }>(workspaceId, '/chats/dm', { method: 'POST', body: { userId } })
      await chatList.reload()
      setSelectedId(id); setError('')
    } catch (dmError) {
      setError(dmError instanceof Error ? dmError.message : 'Could not open the conversation.')
    }
  }

  const row = (chat: Chat) => (
    <li key={chat.id}>
      <button type="button" onClick={() => { setSelectedId(chat.id); setError('') }} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs ${selected?.id === chat.id ? 'bg-[#4edea3]/10 text-white ring-1 ring-[#4edea3]/30' : 'text-[#bbcabf] hover:bg-[#131b2e]'}`}>
        <span className="flex min-w-0 items-center gap-2">{chat.kind === 'channel' ? <Hash className="h-3.5 w-3.5 shrink-0 text-[#667085]" /> : <MessageCircle className="h-3.5 w-3.5 shrink-0 text-[#667085]" />}<span className="truncate">{chat.title}</span></span>
        {chat.unread > 0 && <span className="rounded-full bg-[#4edea3] px-1.5 text-[9px] font-bold text-[#07101f]">{chat.unread}</span>}
      </button>
    </li>
  )

  return (
    <section id="employee-messages" className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Team communication</p>
      <h2 className="mt-1 text-lg font-semibold text-white">Messages</h2>
      <p className="mt-1 text-[11px] text-[#86948a]">Talk to colleagues inside the company. Direct messages are private to the two people in them. Credentials, payment and identity details are blocked or flagged by company policy.</p>
      {chatList.error && <p role="alert" className="mt-3 text-xs text-red-300">{chatList.error}</p>}

      <div className="mt-4 grid gap-4 lg:grid-cols-[250px_1fr]">
        <div className="space-y-4">
          <div>
            <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">Channels</p>
            <ul className="space-y-1">{chats.filter((c) => c.kind === 'channel').map(row)}</ul>
          </div>
          <div>
            <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">Direct messages</p>
            <ul className="space-y-1">{chats.filter((c) => c.kind === 'dm').map(row)}</ul>
            <label className="mt-2 flex items-center gap-2 rounded-lg border border-dashed border-[#2b3851] px-3 py-2 text-xs text-[#7db2ff]">
              <UserPlus className="h-3.5 w-3.5" />
              <select aria-label="Start a direct message" value="" onChange={(e) => void startDm(e.target.value)} className="w-full bg-transparent text-xs text-[#7db2ff] outline-none">
                <option value="" className="text-black">New message…</option>
                {people.filter((p) => p.userId !== myUserId).map((p) => <option key={p.userId} value={p.userId} className="text-black">{p.name}</option>)}
              </select>
            </label>
          </div>
        </div>

        {selected ? (
          <div className="flex min-w-0 flex-col rounded-xl border border-[#222a3d] bg-[#0a1220]">
            <header className="border-b border-[#222a3d] p-4">
              <h3 className="text-sm font-semibold text-white">{selected.kind === 'channel' ? '# ' : ''}{selected.title}</h3>
              <p className="mt-0.5 text-[10px] text-[#86948a]">{selected.kind === 'channel' ? 'Channel' : 'Private conversation'}</p>
            </header>
            <div className="h-72 space-y-2 overflow-y-auto p-4" aria-live="polite">
              {!thread.loading && messages.length === 0 && <p className="text-xs text-[#86948a]">No messages yet. Say hello.</p>}
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs ${m.mine ? 'bg-[#4edea3]/15 text-white' : 'bg-[#131b2e] text-[#dae2fd]'}`}>
                    {!m.mine && <p className="mb-0.5 text-[10px] font-semibold opacity-70">{m.authorName}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className="mt-1 text-[9px] opacity-50">{new Date(m.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
                  </div>
                </div>
              ))}
              <div ref={end} />
            </div>
            <div className="space-y-2 border-t border-[#222a3d] p-4">
              {error && <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-200"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}
              <form onSubmit={send} className="flex gap-2">
                <input value={draft} onChange={(e) => { setDraft(e.target.value); if (error) setError('') }} maxLength={2000} placeholder={`Message ${selected.title}…`} aria-label="Message" className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]" />
                <button type="submit" disabled={!draft.trim() || sending} className="inline-flex items-center gap-1 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-40"><Send className="h-3.5 w-3.5" />Send</button>
              </form>
            </div>
          </div>
        ) : <p className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">{chatList.loading ? 'Loading…' : 'You are not part of any conversations yet.'}</p>}
      </div>
    </section>
  )
}
