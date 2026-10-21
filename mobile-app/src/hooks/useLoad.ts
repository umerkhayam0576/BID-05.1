import { useCallback, useEffect, useRef, useState } from 'react'

/** Loads something from the server, keeps the last good answer while refreshing, and says plainly when it failed. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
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
  return { data, error, loading, reload }
}
