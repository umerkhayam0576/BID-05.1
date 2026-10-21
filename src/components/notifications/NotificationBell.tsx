import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, Settings, X } from 'lucide-react'
import { comms, timeAgo, useLive } from '../employee/live/liveApi'
import { categoryOf } from '../employee/live/notificationCategories'
import { showDesktopAlert } from './desktopAlerts'
import { NotificationSettings } from './NotificationSettings'
import { useLivePulse } from './pulse'

interface Notice { id: string; type: string; title: string; body: string; entityType: string | null; entityId: string | null; readAt: string | null; createdAt: string }

/**
 * The bell in the top bar. It shows how many notices are unread, lists the latest ones, lets the person open the inbox or change their settings,
 * and pops a short toast (and, if chosen, a browser alert) when something new arrives while the page is open. It also keeps the rest of the page
 * up to date: when the pulse says something changed, screens showing that area load it again.
 */
export function NotificationBell({ workspaceId, onOpenInbox, onOpen }: { workspaceId: string; onOpenInbox?: () => void; onOpen?: (notice: Notice) => void }) {
  const list = useLive(() => comms<{ notifications: Notice[]; unreadCount: number }>(workspaceId, '/notifications?limit=8'), [workspaceId], 60_000)
  const [open, setOpen] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [toasts, setToasts] = useState<Notice[]>([])
  const seen = useRef<Set<string>>(new Set())
  const primed = useRef(false)
  const box = useRef<HTMLDivElement>(null)

  const announce = useCallback(async () => {
    try {
      const fresh = await comms<{ notifications: Notice[]; unreadCount: number }>(workspaceId, '/notifications?limit=5&unread=1')
      const add = fresh.notifications.filter((n) => !seen.current.has(n.id))
      fresh.notifications.forEach((n) => seen.current.add(n.id))
      if (add.length) {
        setToasts((current) => [...add.slice(0, 3), ...current].slice(0, 4))
        add.slice(0, 3).forEach((n) => showDesktopAlert(n.title, n.body, n.id))
        for (const n of add.slice(0, 3)) window.setTimeout(() => setToasts((current) => current.filter((t) => t.id !== n.id)), 8000)
      }
    } catch { /* the bell still updates on its own schedule */ }
  }, [workspaceId])

  // What is already there when the page opens is not "new": remember it, so only later arrivals pop up.
  useEffect(() => {
    primed.current = false
    comms<{ notifications: Notice[] }>(workspaceId, '/notifications?limit=50&unread=1').then((r) => { r.notifications.forEach((n) => seen.current.add(n.id)); primed.current = true }).catch(() => { primed.current = true })
  }, [workspaceId])

  useLivePulse(workspaceId, { onNewNotice: () => { if (primed.current) void announce(); void list.reload() } })

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const unread = list.data?.unreadCount ?? 0
  const items = list.data?.notifications ?? []
  const readAll = async () => { try { await comms(workspaceId, '/notifications/read-all', { method: 'POST' }); await list.reload() } catch { /* shown on the next load */ } }
  const openNotice = async (n: Notice) => {
    if (!n.readAt) { try { await comms(workspaceId, `/notifications/${n.id}/read`, { method: 'POST' }); await list.reload() } catch { /* still open it */ } }
    setOpen(false)
    onOpen?.(n)
  }

  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#2b3851] bg-[#131b2e] text-[#dae2fd] hover:border-[#4edea3]/60">
        <Bell className="h-4 w-4" />
        {unread > 0 && <span aria-hidden className="absolute -right-1 -top-1 min-w-[1.1rem] rounded-full bg-[#4edea3] px-1 text-center text-[10px] font-bold leading-[1.1rem] text-[#07101f]">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 z-50 mt-2 w-[22rem] max-w-[92vw] rounded-xl border border-[#2b3851] bg-[#0d1728] p-3 shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Notifications</h3>
            <div className="flex items-center gap-2">
              {unread > 0 && <button type="button" onClick={() => void readAll()} className="text-[10px] font-semibold text-[#7db2ff]">Mark all read</button>}
              <button type="button" aria-label="Notification settings" onClick={() => { setShowSettings(true); setOpen(false) }} className="text-[#86948a] hover:text-white"><Settings className="h-4 w-4" /></button>
            </div>
          </div>
          <ul className="max-h-80 space-y-1.5 overflow-y-auto">
            {items.length === 0 && <li className="rounded-lg bg-[#0a1220] p-3 text-xs text-[#86948a]">Nothing yet. You will see new notices here as they arrive.</li>}
            {items.map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => void openNotice(n)} className={`w-full rounded-lg p-2.5 text-left ${n.readAt ? 'bg-[#0a1220]' : 'border border-[#4edea3]/25 bg-[#4edea3]/5'}`}>
                  <div className="flex items-center justify-between gap-2"><span className="text-[9px] uppercase tracking-wider text-[#667085]">{categoryOf(n.type).label}</span><span className="text-[10px] text-[#667085]">{timeAgo(n.createdAt)}</span></div>
                  <div className={`text-xs ${n.readAt ? 'text-[#aeb8c8]' : 'font-semibold text-white'}`}>{n.title}</div>
                  {n.body && <div className="truncate text-[10px] text-[#86948a]">{n.body}</div>}
                </button>
              </li>
            ))}
          </ul>
          {onOpenInbox && <button type="button" onClick={() => { setOpen(false); onOpenInbox() }} className="mt-2 w-full rounded-lg border border-[#2b3851] py-1.5 text-xs text-[#dae2fd] hover:border-[#4edea3]/60">Open the inbox</button>}
        </div>
      )}

      {showSettings && (
        <div role="dialog" aria-modal="true" aria-label="Notification settings" className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-black/60 p-4">
          <div className="mt-10 w-full max-w-2xl rounded-2xl border border-[#2b3851] bg-[#0b1326] p-5">
            <div className="mb-3 flex justify-end"><button type="button" aria-label="Close settings" onClick={() => setShowSettings(false)} className="text-[#86948a] hover:text-white"><X className="h-4 w-4" /></button></div>
            <NotificationSettings workspaceId={workspaceId} />
          </div>
        </div>
      )}

      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-80 max-w-[92vw] flex-col gap-2">
        {toasts.map((n) => (
          <div key={n.id} role="status" className="pointer-events-auto rounded-xl border border-[#4edea3]/40 bg-[#0d1728] p-3 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <button type="button" className="text-left" onClick={() => { setToasts((c) => c.filter((t) => t.id !== n.id)); onOpen?.(n) }}>
                <div className="text-[9px] uppercase tracking-wider text-[#4edea3]">{categoryOf(n.type).label}</div>
                <div className="text-xs font-semibold text-white">{n.title}</div>
                {n.body && <div className="mt-0.5 text-[11px] text-[#aeb8c8]">{n.body}</div>}
              </button>
              <button type="button" aria-label="Dismiss" onClick={() => setToasts((c) => c.filter((t) => t.id !== n.id))} className="text-[#86948a] hover:text-white"><X className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
