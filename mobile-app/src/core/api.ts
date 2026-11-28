import { Session, SessionEndedError } from './session'

/** An answer from the server that was not a success, in words a person can be shown. */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

/** The server wants the password again before it will do this. The screen asks for it and then calls `retry`. */
export class StepUpRequired extends Error {
  constructor(public retry: () => Promise<unknown>) { super('Please confirm your password to continue') }
}

export interface ApiOptions {
  baseUrl: string
  session: Session
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: Record<string, string | number | undefined>
  body?: Record<string, unknown>
  /** A file or other raw content (a receipt photo). Sent as it is, with the headers given. */
  raw?: Blob | Uint8Array
  headers?: Record<string, string>
}

/**
 * Talks to the Refay Management server. Sends the sign-in token, renews it once if it has just expired, never keeps a request waiting for more than
 * `timeoutMs`, and turns failures into errors the screens can show. Tokens are never written to logs.
 */
export function createApi(options: ApiOptions) {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 20_000

  async function once(path: string, req: RequestOptions, token: string): Promise<Response> {
    const url = new URL(path, options.baseUrl)
    for (const [key, value] of Object.entries(req.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetchImpl(url.toString(), {
        method: req.method ?? 'GET', signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...req.headers },
        body: (req.raw ?? (req.body ? JSON.stringify(req.body) : undefined)) as BodyInit | undefined,
      })
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw new ApiError(0, 'The server took too long to answer. Check your connection and try again.', 'timeout')
      throw new ApiError(0, 'Could not reach the server. Check your connection and try again.', 'offline')
    } finally { clearTimeout(timer) }
  }

  async function request<T>(path: string, req: RequestOptions = {}): Promise<T> {
    let response = await once(path, req, await options.session.accessToken())
    let payload = await response.json().catch(() => null) as Record<string, unknown> | null
    if (response.status === 401 && payload?.code === 'token_expired') {
      // The clock and the server disagreed: renew once and repeat the request. If that fails the sign-in is over.
      response = await once(path, req, await options.session.forceRenew())
      payload = await response.json().catch(() => null) as Record<string, unknown> | null
    }
    if (response.status === 401 && payload?.code === 'step_up_required') throw new StepUpRequired(() => request<T>(path, req))
    if (!response.ok) throw new ApiError(response.status, typeof payload?.error === 'string' ? payload.error : `Something went wrong (${response.status})`, typeof payload?.code === 'string' ? payload.code : undefined)
    return payload as T
  }

  /** Fetches a file (not JSON) with the sign-in token, renewing it once if needed. Used for downloads. */
  async function download(path: string, query?: RequestOptions['query']): Promise<Uint8Array> {
    let response = await once(path, { query }, await options.session.accessToken())
    if (response.status === 401) response = await once(path, { query }, await options.session.forceRenew())
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as Record<string, unknown> | null
      throw new ApiError(response.status, typeof payload?.error === 'string' ? payload.error : `Could not download the file (${response.status})`)
    }
    return new Uint8Array(await response.arrayBuffer())
  }

  return {
    request, download,
    get: <T>(path: string, query?: RequestOptions['query']) => request<T>(path, { query }),
    post: <T>(path: string, body: Record<string, unknown> = {}) => request<T>(path, { method: 'POST', body }),
    put: <T>(path: string, body: Record<string, unknown> = {}) => request<T>(path, { method: 'PUT', body }),
    upload: <T>(path: string, raw: Blob | Uint8Array, headers: Record<string, string>, query?: RequestOptions['query']) => request<T>(path, { method: 'POST', raw, headers, query }),
  }
}

export type Api = ReturnType<typeof createApi>
export { SessionEndedError }

/** Signing in does not use a stored token, so it lives apart from the client above. */
export async function signIn(baseUrl: string, input: { email: string; password: string; device: Record<string, unknown>; mfaCode?: string; recoveryCode?: string }, fetchImpl: typeof fetch = fetch) {
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/api/mobile/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(input) })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.', 'offline')
  }
  const payload = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) throw new ApiError(response.status, payload.error || 'Could not sign in', payload.code)
  return payload as { user: { id: string; email: string; displayName: string }; accessToken: string; accessExpiresAt: string; refreshToken: string; refreshExpiresAt: string; policy: { idleLockSeconds: number; minAppVersion: string; stepUpMinutes: number } }
}
