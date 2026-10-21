import { useCallback, useEffect, useRef, useState } from 'react'
import { onAreasChanged } from '../core/pulse'

/**
 * Loads something from the server, keeps the last good answer while refreshing, and says plainly when it failed. When `refreshOn` names areas
 * (projects, finance, people, sales, approvals, notifications, chats), it loads again by itself, quietly, as soon as the server says one of them changed.
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], refreshOn: string[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const loadRef = useRef(load)
  loadRef.current = load
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const reload = useCallback(async () => {
    try {
      const result = await loadRef.current()
      if (alive.current) { setData(result); setError(null) }
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Could not load')
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setLoading(true); void reload() }, deps)
  const watched = refreshOn.join(',')
  useEffect(() => {
    if (!watched) return
    const mine = watched.split(',')
    return onAreasChanged((areas) => { if (areas.some((a) => mine.includes(a))) void reload() })
  }, [watched, reload])
  return { data, error, loading, reload }
}
