import { Bell, BellRing, CheckCheck, MessageSquare, ShieldAlert } from 'lucide-react'
import { comms, timeAgo, useLive } from './liveApi'

export interface LiveNotification { id: string; type: string; title: string; body: string; entityType: string | null; entityId: string | null; readAt: string | null; createdAt: string }

const icons: Record<string, typeof Bell> = { reminder: BellRing, message: MessageSquare, security: ShieldAlert }

export function LiveNotifications({ workspaceId, onOpen, onChanged }: { workspaceId: string; onOpen?: (notification: LiveNotification) => void; onChanged?: () => void }) {
  const list = useLive(() => comms<{ notifications: LiveNotification[]; unreadCount: number }>(workspaceId, '/notifications?limit=50'), [workspaceId], 15_000)
  const items = list.data?.notifications ?? []
  const unread = list.data?.unreadCount ?? 0

  const markRead = async (n: LiveNotification) => {
    if (!n.readAt) {
      try { await comms(workspaceId, `/notifications/${n.id}/read`, { method: 'POST' }); await list.reload(); onChanged?.() } catch { /* the open action still runs */ }
    }
    onOpen?.(n)
  }
  const markAll = async () => {
    try { await comms(workspaceId, '/notifications/read-all', { method: 'POST' }); await list.reload(); onChanged?.() } catch { /* shown by reload error */ }
  }

  return (
    <section id="employee-notifications" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Inbox</p>
          <h2 className="mt-1 text-lg font-semibold text-white">Notifications {unread > 0 && <span className="ml-1 rounded-full bg-[#4edea3] px-2 py-0.5 align-middle text-[10px] font-bold text-[#07101f]">{unread}</span>}</h2>
        </div>
        {unread > 0 && <button type="button" onClick={() => void markAll()} className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#7db2ff]"><CheckCheck className="h-3.5 w-3.5" />Mark all read</button>}
      </div>
      {list.error && <p role="alert" className="mt-3 text-xs text-red-300">{list.error}</p>}
      <ul className="mt-4 max-h-96 space-y-2 overflow-y-auto">
        {list.loading && !list.data && <li className="rounded-xl bg-[#0a1220] p-3 text-xs text-[#86948a]">Loading…</li>}
        {!list.loading && items.length === 0 && <li className="rounded-xl bg-[#0a1220] p-3 text-xs text-[#86948a]">No notifications yet.</li>}
        {items.map((n) => {
          const Icon = icons[n.type] ?? Bell
          const read = !!n.readAt
          return (
            <li key={n.id}>
              <button type="button" onClick={() => void markRead(n)} className={`flex w-full items-start gap-3 rounded-xl p-3 text-left ${read ? 'bg-[#0a1220]' : 'border border-[#4edea3]/20 bg-[#4edea3]/5'}`}>
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${read ? 'text-[#667085]' : n.type === 'security' ? 'text-red-300' : 'text-[#4edea3]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-xs ${read ? 'text-[#aeb8c8]' : 'font-semibold text-white'}`}>{n.title}</span>
                  <span className="mt-0.5 block text-[10px] text-[#86948a]">{n.body}</span>
                </span>
                <span className="shrink-0 text-[10px] text-[#667085]">{timeAgo(n.createdAt)}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
