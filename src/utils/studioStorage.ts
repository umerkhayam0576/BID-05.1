import { useEffect, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

/**
 * The Studio is a preview that runs on sample data in the browser. This keeps what a person adds to it across a page reload, in THIS browser only.
 * It is not shared with anyone and it is not the company's real records. It is wiped on sign-out so the next person on the same computer starts
 * from the sample data, and it can be reset at any time from the notice at the top of the Studio.
 */
const PREFIX = 'bid_exact_studio:'
// Raise this when the shape of the sample data changes, so old saved copies are ignored instead of breaking a screen.
const VERSION = 1

export function usePersistedState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const key = `${PREFIX}${name}`
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw) {
        const saved = JSON.parse(raw) as { v?: number; data?: T }
        if (saved && saved.v === VERSION && saved.data !== undefined) return saved.data
      }
    } catch { /* unreadable or blocked storage: start from the sample data */ }
    return initial
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify({ v: VERSION, data: value })) } catch { /* storage full or blocked: keep working in memory */ }
  }, [key, value])
  return [value, setValue]
}

/** Forgets everything the Studio saved in this browser. */
export function clearStudioData() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key)
  } catch { /* nothing to clear */ }
}
