import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { API_URL } from '../config'
import { ApiError, createApi, signIn as signInRequest } from '../core/api'
import type { Api } from '../core/api'
import { compareVersions } from '../core/lock'
import { Session, SessionEndedError } from '../core/session'
import { describeDevice } from '../platform/device'
import { pinningReady } from '../platform/pinning'
import { forgetPush, registerForPush } from '../platform/push'
import { secureTokenStore } from '../platform/secureTokenStore'

interface User { id: string; email: string; displayName: string }
export interface Policy { idleLockSeconds: number; minAppVersion: string; stepUpMinutes: number }
type Status = 'loading' | 'signedOut' | 'signedIn'

interface AuthState {
  status: Status
  user: User | null
  policy: Policy
  api: Api
  /** Why the last sign-in ended, shown on the sign-in screen (for example "this device was removed"). */
  endedMessage: string | null
  signIn(email: string, password: string, secondStep?: { mfaCode?: string; recoveryCode?: string }): Promise<void>
  signOut(): Promise<void>
}

const DEFAULT_POLICY: Policy = { idleLockSeconds: 120, minAppVersion: '1.0.0', stepUpMinutes: 5 }
const Ctx = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const value = useContext(Ctx)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [user, setUser] = useState<User | null>(null)
  const [policy, setPolicy] = useState<Policy>(DEFAULT_POLICY)
  const [endedMessage, setEndedMessage] = useState<string | null>(null)
  const ended = useRef<(e: SessionEndedError) => void>(() => undefined)

  const session = useMemo(() => new Session({ baseUrl: API_URL, store: secureTokenStore, onEnded: (e) => ended.current(e) }), [])
  const api = useMemo(() => createApi({ baseUrl: API_URL, session }), [session])

  ended.current = (e) => {
    setUser(null)
    setStatus('signedOut')
    setEndedMessage(e.reason === 'signed_out' ? null : e.reason === 'device_revoked' ? 'This device was removed from your account. Sign in again to use it.' : 'Your sign-in ended. Please sign in again.')
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      await pinningReady
      const has = await session.restore()
      if (cancelled) return
      if (!has) { await secureTokenStore.clear(); setStatus('signedOut'); return }
      try {
        const me = await api.get<{ me: { userId: string; name: string } }>('/api/comms/summary', { workspaceId: await firstWorkspace(api) }).catch(() => null)
        if (cancelled) return
        setUser((previous) => previous ?? { id: me?.me.userId ?? '', email: '', displayName: me?.me.name ?? '' })
        setStatus('signedIn')
        void registerForPush(api)
      } catch {
        if (!cancelled) setStatus('signedOut')
      }
    })()
    return () => { cancelled = true }
  }, [api, session])

  const signIn = useCallback(async (email: string, password: string, secondStep?: { mfaCode?: string; recoveryCode?: string }) => {
    setEndedMessage(null)
    await pinningReady
    const device = await describeDevice()
    const result = await signInRequest(API_URL, { email: email.trim(), password, device, ...(secondStep?.mfaCode ? { mfaCode: secondStep.mfaCode.trim() } : {}), ...(secondStep?.recoveryCode ? { recoveryCode: secondStep.recoveryCode.trim() } : {}) })
    if (compareVersions(device.appVersion, result.policy.minAppVersion) < 0) throw new ApiError(426, `Please update the app (version ${result.policy.minAppVersion} or newer is required)`, 'upgrade_required')
    await session.start({ accessToken: result.accessToken, accessExpiresAt: result.accessExpiresAt, refreshToken: result.refreshToken, refreshExpiresAt: result.refreshExpiresAt })
    setUser(result.user)
    setPolicy(result.policy)
    setStatus('signedIn')
    void registerForPush(api)
  }, [api, session])

  const signOut = useCallback(async () => {
    await forgetPush(api)
    await session.signOut()
  }, [api, session])

  const value = useMemo<AuthState>(() => ({ status, user, policy, api, endedMessage, signIn, signOut }), [status, user, policy, api, endedMessage, signIn, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Any company the person belongs to; used only to confirm the saved sign-in still works when the app starts. */
async function firstWorkspace(api: Api): Promise<string> {
  const m = await api.get<{ memberships: Array<{ workspaceId: string }> }>('/api/workspace/memberships')
  if (!m.memberships.length) throw new Error('No company')
  return m.memberships[0].workspaceId
}
