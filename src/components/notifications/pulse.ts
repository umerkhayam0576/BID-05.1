import { useEffect, useRef } from 'react'

export interface Pulse {
  serverTime: string
  notifications: { unread: number; latestAt: string | null }
  chats: { latestAt: string | null }
  domains: Record<string, string>
}

export const DATA_CHANGED = 'bidexact:data-changed'

/** What moved between two looks at the pulse: the areas whose latest change is newer, whether a new notice arrived, and whether a chat message did. */
export function diffPulse(previous: Pulse | null, next: Pulse): { areas: string[]; newNotice: boolean; newChat: boolean } {
  if (!previous) return { areas: [], newNotice: false, newChat: false }
  const areas = Object.keys(next.domains).filter((a) => !previous.domains[a] || new Date(next.domains[a]).getTime() > new Date(previous.domains[a]).getTime())
  const newNotice = !!next.notifications.latestAt && (!previous.notifications.latestAt || new Date(next.notifications.latestAt).getTime() > new Date(previous.notifications.latestAt).getTime())
  const newChat = !!next.chats.latestAt && (!previous.chats.latestAt || new Date(next.chats.latestAt).getTime() > new Date(previous.chats.latestAt).getTime())
  return { areas, newNotice, newChat }
}

/**
 * Asks the server every few seconds whether anything changed (only while the page is in front), and tells the rest of the page: screens that show the
 * changed area load it again by themselves, and `onNewNotice` fires so a toast can appear. The first look only sets the starting point.
 */
export function useLivePulse(workspaceId: string | null | undefined, handlers: { onPulse?: (pulse: Pulse) => void; onNewNotice?: () => void; intervalMs?: number } = {}) {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  useEffect(() => {
    if (!workspaceId) return
    let previous: Pulse | null = null
    let stopped = false
    let busy = false
    const look = async () => {
      if (stopped || busy || document.hidden) return
      busy = true
      try {
        const response = await fetch(`/api/comms/pulse?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' })
        if (!response.ok) return
        const next = (await response.json()) as Pulse
        const { areas, newNotice, newChat } = diffPulse(previous, next)
        previous = next
        handlersRef.current.onPulse?.(next)
        if (areas.length || newNotice || newChat) window.dispatchEvent(new CustomEvent(DATA_CHANGED, { detail: { workspaceId, areas, newNotice, newChat } }))
        if (newNotice) handlersRef.current.onNewNotice?.()
      } catch { /* offline: try again at the next look */ } finally { busy = false }
    }
    void look()
    const timer = window.setInterval(() => void look(), handlersRef.current.intervalMs ?? 15_000)
    const wake = () => void look()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    return () => { stopped = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake) }
  }, [workspaceId])
}
