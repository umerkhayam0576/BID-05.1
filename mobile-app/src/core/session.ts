/**
 * The phone's sign-in: holds the two tokens, renews the short one before it runs out, and signs out cleanly when the server says the sign-in is over.
 * Pure logic with its parts handed in (where tokens are kept, how to call the network, what time it is), so it can be tested without a phone.
 */
export interface StoredSession {
  accessToken: string
  accessExpiresAt: string
  refreshToken: string
  refreshExpiresAt: string
}

export interface TokenStore {
  load(): Promise<StoredSession | null>
  save(session: StoredSession): Promise<void>
  clear(): Promise<void>
}

export class SessionEndedError extends Error {
  constructor(message: string, public reason: 'reauth_required' | 'device_revoked' | 'upgrade_required' | 'signed_out') { super(message) }
}

type Fetch = typeof fetch

export interface SessionOptions {
  baseUrl: string
  store: TokenStore
  fetchImpl?: Fetch
  now?: () => number
  /** Called when the sign-in is over (revoked, expired for good, or the person signed out) so the app can return to the sign-in screen. */
  onEnded?: (error: SessionEndedError) => void
  /** Renew when fewer than this many milliseconds remain. */
  renewBeforeMs?: number
}

export class Session {
  private current: StoredSession | null = null
  private loaded = false
  private renewing: Promise<StoredSession> | null = null
  private readonly fetchImpl: Fetch
  private readonly now: () => number
  private readonly renewBeforeMs: number

  constructor(private readonly options: SessionOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.renewBeforeMs = options.renewBeforeMs ?? 60_000
  }

  /** Reads the saved sign-in (once). Returns whether someone is signed in. */
  async restore(): Promise<boolean> {
    if (!this.loaded) { this.current = await this.options.store.load(); this.loaded = true }
    if (!this.current) return false
    return new Date(this.current.refreshExpiresAt).getTime() > this.now()
  }

  async start(session: StoredSession) {
    this.current = session
    this.loaded = true
    await this.options.store.save(session)
  }

  get signedIn() { return this.current !== null }

  /** A token that is good for the next request, renewing first if it is about to run out. */
  async accessToken(): Promise<string> {
    if (!this.loaded) await this.restore()
    if (!this.current) throw new SessionEndedError('Please sign in', 'reauth_required')
    if (new Date(this.current.accessExpiresAt).getTime() - this.now() > this.renewBeforeMs) return this.current.accessToken
    return (await this.renew()).accessToken
  }

  /** Called after the server answered "token expired" even though the clock said it was fine. */
  async forceRenew(): Promise<string> { return (await this.renew()).accessToken }

  /** Several requests finding the token expired at once share ONE renewal: the refresh token can only be used once. */
  private renew(): Promise<StoredSession> {
    if (!this.renewing) {
      this.renewing = this.doRenew().finally(() => { this.renewing = null })
    }
    return this.renewing
  }

  private async doRenew(): Promise<StoredSession> {
    const current = this.current
    if (!current) throw new SessionEndedError('Please sign in', 'reauth_required')
    let response: Response
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}/api/mobile/auth/refresh`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ refreshToken: current.refreshToken }),
      })
    } catch {
      // No network is not the same as being signed out: keep the sign-in and let the caller retry later.
      throw new Error('You appear to be offline')
    }
    const payload = await response.json().catch(() => ({})) as Record<string, string>
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await this.end(new SessionEndedError(payload.error || 'Please sign in again', payload.code === 'device_revoked' ? 'device_revoked' : 'reauth_required'))
        throw new SessionEndedError(payload.error || 'Please sign in again', 'reauth_required')
      }
      throw new Error(payload.error || 'Could not renew the sign-in')
    }
    const next: StoredSession = { accessToken: payload.accessToken, accessExpiresAt: payload.accessExpiresAt, refreshToken: payload.refreshToken, refreshExpiresAt: payload.refreshExpiresAt }
    this.current = next
    await this.options.store.save(next)
    return next
  }

  /** Signs out here and tells the server to end this sign-in (best effort). */
  async signOut() {
    const token = this.current?.accessToken
    if (token) {
      try { await this.fetchImpl(`${this.options.baseUrl}/api/mobile/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }) } catch { /* the tokens are removed here regardless */ }
    }
    await this.end(new SessionEndedError('Signed out', 'signed_out'))
  }

  private async end(error: SessionEndedError) {
    this.current = null
    this.loaded = true
    await this.options.store.clear()
    this.options.onEnded?.(error)
  }
}
