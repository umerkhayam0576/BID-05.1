/** What the server's "has anything changed?" check returns: only times and counts, never details. */
export interface Pulse {
  serverTime: string
  notifications: { unread: number; latestAt: string | null }
  chats: { latestAt: string | null }
  domains: Record<string, string>
}

const newer = (next: string | null | undefined, previous: string | null | undefined) =>
  !!next && (!previous || new Date(next).getTime() > new Date(previous).getTime())

/**
 * The areas that moved between two looks: each data area (projects, finance, people, sales, approvals) whose latest change is newer, plus
 * `notifications` for a new notice and `chats` for a new message. The first look only sets the starting point, so it reports nothing.
 */
export function changedAreas(previous: Pulse | null, next: Pulse): string[] {
  if (!previous) return []
  const areas = Object.keys(next.domains).filter((a) => newer(next.domains[a], previous.domains[a]))
  if (newer(next.notifications.latestAt, previous.notifications.latestAt) || next.notifications.unread !== previous.notifications.unread) areas.push('notifications')
  if (newer(next.chats.latestAt, previous.chats.latestAt)) areas.push('chats')
  return areas
}

type Listener = (areas: string[]) => void
const listeners = new Set<Listener>()

/** Screens listen here; the live check announces. A screen reloads when an area it shows is named. Returns the way to stop listening. */
export function onAreasChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function announceAreas(areas: string[]) {
  if (areas.length) for (const l of Array.from(listeners)) l(areas)
}
