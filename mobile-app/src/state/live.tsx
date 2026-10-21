import { useEffect } from 'react'
import { AppState } from 'react-native'
import { announceAreas, changedAreas } from '../core/pulse'
import type { Pulse } from '../core/pulse'
import { useAuth } from './auth'
import { useLock } from './lock'
import { useWorkspace } from './workspace'

const EVERY_MS = 15_000

/**
 * While signed in, unlocked and in front, asks the server every few seconds whether anything changed in the current company, and tells the
 * open screens which areas moved so they load again by themselves. Costs one small request each time; stops the moment the app leaves the front.
 */
export function LivePulse() {
  const { api, status } = useAuth()
  const { locked } = useLock()
  const { current } = useWorkspace()
  const id = current?.id
  const active = status === 'signedIn' && !locked && !!id

  useEffect(() => {
    if (!active || !id) return
    let previous: Pulse | null = null
    let stopped = false
    let busy = false
    const look = async () => {
      if (stopped || busy || AppState.currentState !== 'active') return
      busy = true
      try {
        const next = await api.get<Pulse>('/api/comms/pulse', { workspaceId: id })
        announceAreas(changedAreas(previous, next))
        previous = next
      } catch { /* offline or signed out: try again at the next look */ } finally { busy = false }
    }
    void look()
    const timer = setInterval(() => void look(), EVERY_MS)
    // Coming back to the front: look at once, but from the last known point, so changes made while away are caught.
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void look() })
    return () => { stopped = true; clearInterval(timer); sub.remove() }
  }, [active, id, api])
  return null
}
