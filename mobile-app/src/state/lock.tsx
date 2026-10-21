import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AppState } from 'react-native'
import { LockController } from '../core/lock'
import { canUnlockWithDevice, unlockWithDevice } from '../platform/biometrics'
import type { UnlockResult } from '../platform/biometrics'
import { useAuth } from './auth'

interface LockState {
  locked: boolean
  /** True while the app is not in front (switching apps, or the phone is locked): the screen must be covered so it does not show in the app switcher. */
  covered: boolean
  deviceCanLock: boolean | null
  unlock(): Promise<UnlockResult>
  /** Unlocks without asking the phone: used right after the password was typed, which proves identity just as well. */
  markUnlocked(): void
  lockNow(): void
}

const Ctx = createContext<LockState | null>(null)
export function useLock(): LockState {
  const value = useContext(Ctx)
  if (!value) throw new Error('useLock must be used inside LockProvider')
  return value
}

/** Locks the app when it has been away longer than the company allows, and covers the screen whenever the app is not in front. */
export function LockProvider({ children }: { children: ReactNode }) {
  const { policy, status } = useAuth()
  const policyRef = useRef(policy)
  policyRef.current = policy
  const controller = useMemo(() => new LockController(() => policyRef.current.idleLockSeconds * 1000), [])
  const [locked, setLocked] = useState(true)
  const [covered, setCovered] = useState(false)
  const [deviceCanLock, setDeviceCanLock] = useState<boolean | null>(null)

  useEffect(() => { void canUnlockWithDevice().then(setDeviceCanLock) }, [])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        setCovered(false)
        setLocked(controller.foreground())
      } else {
        setCovered(true)
        controller.background()
      }
    })
    return () => sub.remove()
  }, [controller])

  // A new sign-in starts unlocked (the password was just typed); signing out locks again for the next person.
  useEffect(() => {
    if (status === 'signedOut') { controller.lockNow(); setLocked(true) }
  }, [status, controller])

  const unlock = useCallback(async () => {
    const result = await unlockWithDevice()
    // A phone with no screen lock at all cannot prove anything. The app then stays usable but the Security screen says so.
    if (result === 'ok' || result === 'unavailable') { controller.unlock(); setLocked(false) }
    return result
  }, [controller])

  const markUnlocked = useCallback(() => { controller.unlock(); setLocked(false) }, [controller])

  const lockNow = useCallback(() => { controller.lockNow(); setLocked(true) }, [controller])

  const value = useMemo<LockState>(() => ({ locked, covered, deviceCanLock, unlock, markUnlocked, lockNow }), [locked, covered, deviceCanLock, unlock, markUnlocked, lockNow])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
