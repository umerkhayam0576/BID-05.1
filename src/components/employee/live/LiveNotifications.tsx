import { useState } from 'react'
import { Bell, BellRing, CheckCheck, MessageSquare, ShieldAlert } from 'lucide-react'
import { comms, timeAgo, useLive } from './liveApi'
import { NOTICE_CATEGORIES, categoryOf, dayHeading } from './notificationCategories'
import { NotificationSettings } from '../../notifications/NotificationSettings'

export interface LiveNotification { id: string; type: string; title: string; body: string; entityType: string | null; entityId: string | null; readAt: string | null; createdAt: string }

const icons: Record<string, typeof Bell> = { reminder: BellRing, message: MessageSquare, security: ShieldAlert }
const DAY_ORDER = ['Today', 'Yesterday', 'Earlier this week', 'Older']

/**
 * The inbox: newest first under Today / Yesterday / Earlier, with one chip per kind of notice (and how many are unread), an "unread only" switch,
 * and a mark-as-read that works on everything or on just the heading being looked at. Everything in it was addressed to the signed-in person.
 */
export function LiveNotifications({ workspaceId, onOpen, onChanged }: { workspaceId: string; onOpen?: (notification: LiveNotification) => void; onChanged?: () => void }) {
  const list = useLive(() => comms<{ notifications: LiveNotification[]; unreadCount: number }>(workspaceId, '/notifications?limit=200'), [workspaceId], 15_000)
  const [category, setCategory] = useState<string>('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const all = list.data?.notifications ?? []
  const unread = list.data?.unreadCount ?? 0

  const present = [...NOTICE_CATEGORIES, { id: 'other', label: 'Other', types: [] as string[] }].filter((c) => all.some((n) => categoryOf(n.type).id === c.id))
  const unreadIn = (id: string) => all.filter((n) => !n.readAt && (id === 'all' || categoryOf(n.type).id === id)).length
  const shown = all.filter((n) => (category === 'all' || categoryOf(n.type).id === category) && (!unreadOnly || !n.readAt))
  const groups = DAY_ORDER.map((heading) => ({ heading, items: shown.filter((n) => dayHeading(n.createdAt) === heading) })).filter((g) => g.items.length)
  const current = category === 'all' ? null : [...NOTICE_CATEGORIES].find((c) => c.id === category)

  const markRead = async (n: LiveNotification) => {
    if (!n.readAt) {
      try { await comms(workspaceId, `/notifications/${n.id}/read`, { method: 'POST' }); await list.reload(); onChanged?.() } catch { /* the open action still runs */ }
    }
    onOpen?.(n)
  }
  const markAll = async (types?: string[]) => {
    try { await comms(workspaceId, '/notifications/read-all', { method: 'POST', body: types ? { types } : undefined }); await list.reload(); onChanged?.() } catch { /* shown by reload error */ }
  }

  return (
    <section id="employee-notifications" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5" aria-label="Inbox">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Inbox</p>
          <h2 className="mt-1 text-lg font-semibold text-white">Notifications {unread > 0 && <span className="ml-1 rounded-full bg-[#4edea3] px-2 py-0.5 align-middle text-[10px] font-bold text-[#07101f]">{unread}</span>}</h2>
        </div>
        <div className="flex flex-col items-end gap-1">
          {unreadIn(category) > 0 && (
            <button type="button" onClick={() => void markAll(current?.types)} className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#7db2ff]">
              <CheckCheck className="h-3.5 w-3.5" />{current ? `Mark ${current.label} read` : 'Mark all read'}
            </button>
          )}
          <label className="inline-flex items-center gap-1 text-[10px] text-[#86948a]"><input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />Unread only</label>
          <button type="button" aria-expanded={showSettings} onClick={() => setShowSettings((v) => !v)} className="text-[10px] font-semibold text-[#7db2ff]">{showSettings ? 'Hide settings' : 'Notification settings'}</button>
        </div>
      </div>

      {showSettings && <div className="mt-4 rounded-xl border border-[#222a3d] bg-[#0a1220] p-4"><NotificationSettings workspaceId={workspaceId} /></div>}

      {present.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Kinds of notice">
          {[{ id: 'all', label: 'All' }, ...present].map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={category === c.id} onClick={() => setCategory(c.id)}
              className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${category === c.id ? 'border-[#4edea3] text-[#4edea3]' : 'border-[#222a3d] text-[#86948a]'}`}>
              {c.label}{unreadIn(c.id) > 0 && <span className="ml-1 rounded-full bg-[#4edea3] px-1.5 text-[9px] text-[#07101f]">{unreadIn(c.id)}</span>}
            </button>
          ))}
        </div>
      )}

      {list.error && <p role="alert" className="mt-3 text-xs text-red-300">{list.error}</p>}
      <div className="mt-4 max-h-[28rem] space-y-4 overflow-y-auto">
        {list.loading && !list.data && <p className="rounded-xl bg-[#0a1220] p-3 text-xs text-[#86948a]">Loading…</p>}
        {!list.loading && groups.length === 0 && (
          <p className="rounded-xl bg-[#0a1220] p-3 text-xs text-[#86948a]">{all.length === 0 ? 'No notifications yet.' : unreadOnly ? 'Nothing unread here.' : 'Nothing under this heading.'}</p>
        )}
        {groups.map((g) => (
          <div key={g.heading}>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#667085]">{g.heading}</p>
            <ul className="space-y-2">
              {g.items.map((n) => {
                const Icon = icons[n.type] ?? Bell
                const read = !!n.readAt
                return (
                  <li key={n.id}>
                    <button type="button" onClick={() => void markRead(n)} className={`flex w-full items-start gap-3 rounded-xl p-3 text-left ${read ? 'bg-[#0a1220]' : 'border border-[#4edea3]/20 bg-[#4edea3]/5'}`}>
                      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${read ? 'text-[#667085]' : n.type === 'security' ? 'text-red-300' : 'text-[#4edea3]'}`} />
                      <span className="min-w-0 flex-1">
                        <span className={`block text-xs ${read ? 'text-[#aeb8c8]' : 'font-semibold text-white'}`}>{n.title}</span>
                        <span className="mt-0.5 block text-[10px] text-[#86948a]">{n.body}</span>
                        <span className="mt-1 block text-[9px] uppercase tracking-wider text-[#667085]">{categoryOf(n.type).label}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[#667085]">{timeAgo(n.createdAt)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}
