import { useCallback, useEffect, useRef, useState } from 'react'

/** Calls /api/comms for one workspace. Throws an Error carrying the server's message. */
export async function comms<T>(workspaceId: string, path: string, init: { method?: string; body?: Record<string, unknown> } = {}): Promise<T> {
  const method = init.method ?? 'GET'
  const separator = path.includes('?') ? '&' : '?'
  const url = method === 'GET' || method === 'DELETE'
    ? `/api/comms${path}${separator}workspaceId=${encodeURIComponent(workspaceId)}`
    : `/api/comms${path}`
  const response = await fetch(url, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body || method === 'POST' || method === 'PUT' ? JSON.stringify({ workspaceId, ...(init.body ?? {}) }) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

export interface LiveState<T> { data: T | null; error: string; loading: boolean; reload: () => Promise<void> }

/** Loads data now and then every `intervalMs`; keeps the last good data if a refresh fails. */
export function useLive<T>(load: () => Promise<T>, deps: unknown[], intervalMs = 20_000): LiveState<T> {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const loadRef = useRef(load)
  loadRef.current = load

  const reload = useCallback(async () => {
    try {
      setData(await loadRef.current())
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    void reload()
    const timer = window.setInterval(() => { if (!document.hidden) void reload() }, intervalMs)
    // When the change pulse says something changed (on the website or the phone), load again straight away instead of waiting for the next tick.
    let pending: number | undefined
    const changed = () => { window.clearTimeout(pending); pending = window.setTimeout(() => void reload(), 300) }
    window.addEventListener('bidexact:data-changed', changed)
    return () => { window.clearInterval(timer); window.clearTimeout(pending); window.removeEventListener('bidexact:data-changed', changed) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return { data, error, loading, reload }
}

export interface Summary {
  me: { userId: string; name: string; role: string }
  workspace?: { id: string; name: string }
  unreadNotifications: number
  openReminders: number
  unreadChats: number
  openAlerts: number
  canAudit: boolean
  canEditPolicy: boolean
  canManageProjects: boolean
  canBroadcast: boolean
  internal: boolean
}

/** Pass no workspace to stay idle (demo mode); the hook is still called so hook order never changes. */
export function useSummary(workspaceId: string | null | undefined): LiveState<Summary | null> {
  return useLive<Summary | null>(() => (workspaceId ? comms<Summary>(workspaceId, '/summary') : Promise.resolve(null)), [workspaceId], 15_000)
}

export const timeAgo = (iso: string): string => {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`
  return `${Math.round(minutes / 1440)}d ago`
}
