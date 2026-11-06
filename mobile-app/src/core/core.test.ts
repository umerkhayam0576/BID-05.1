import { describe, expect, it, vi } from 'vitest'
import { ApiError, StepUpRequired, createApi, signIn } from './api'
import { LockController, compareVersions } from './lock'
import { parsePins } from './pins'
import { todayStatus } from './people'
import { announceAreas, changedAreas, onAreasChanged } from './pulse'
import type { Pulse } from './pulse'
import { isDate, projectProblem, safeUploadName } from './validate'
import { barHeights, fmtMoney, monthLabel, share, shortMoney, trendText } from './home'
import { Session, SessionEndedError } from './session'
import type { StoredSession, TokenStore } from './session'

const BASE = 'https://api.example.test'
const iso = (ms: number) => new Date(ms).toISOString()
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function memoryStore(initial: StoredSession | null = null): TokenStore & { saved: StoredSession | null; cleared: number } {
  const store = { saved: initial, cleared: 0, load: async () => store.saved, save: async (s: StoredSession) => { store.saved = s }, clear: async () => { store.saved = null; store.cleared++ } }
  return store
}
const tokens = (now: number, accessLeftMs = 15 * 60_000): StoredSession => ({ accessToken: 'bxm_old', accessExpiresAt: iso(now + accessLeftMs), refreshToken: 'bxr_old', refreshExpiresAt: iso(now + 30 * 86_400_000) })

describe('the session', () => {
  it('uses the saved token while it is good and renews it shortly before it runs out', async () => {
    const now = 1_000_000_000_000
    const store = memoryStore(tokens(now))
    const fetchImpl = vi.fn(async () => json(200, { accessToken: 'bxm_new', accessExpiresAt: iso(now + 900_000), refreshToken: 'bxr_new', refreshExpiresAt: iso(now + 30 * 86_400_000) }))
    const session = new Session({ baseUrl: BASE, store, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now })
    expect(await session.restore()).toBe(true)
    expect(await session.accessToken()).toBe('bxm_old')
    expect(fetchImpl).not.toHaveBeenCalled()
    const soon = new Session({ baseUrl: BASE, store: memoryStore(tokens(now, 30_000)), fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now })
    expect(await soon.accessToken()).toBe('bxm_new')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('shares one renewal between requests that need it at the same moment (a refresh token works only once)', async () => {
    const now = 1_000_000_000_000
    let calls = 0
    const fetchImpl = vi.fn(async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return json(200, { accessToken: `bxm_${calls}`, accessExpiresAt: iso(now + 900_000), refreshToken: `bxr_${calls}`, refreshExpiresAt: iso(now + 86_400_000) }) })
    const session = new Session({ baseUrl: BASE, store: memoryStore(tokens(now, 1000)), fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now })
    const results = await Promise.all([session.accessToken(), session.accessToken(), session.accessToken()])
    expect(new Set(results).size).toBe(1)
    expect(calls).toBe(1)
  })

  it('keeps the sign-in when the network is down, but ends it when the server says it is over', async () => {
    const now = 1_000_000_000_000
    const offline = new Session({ baseUrl: BASE, store: memoryStore(tokens(now, 1000)), fetchImpl: (async () => { throw new TypeError('network') }) as unknown as typeof fetch, now: () => now })
    await expect(offline.accessToken()).rejects.toThrow('offline')
    expect(offline.signedIn).toBe(true)

    const store = memoryStore(tokens(now, 1000))
    const onEnded = vi.fn()
    const revoked = new Session({ baseUrl: BASE, store, fetchImpl: (async () => json(401, { error: 'This device was removed from your account', code: 'device_revoked' })) as unknown as typeof fetch, now: () => now, onEnded })
    await expect(revoked.accessToken()).rejects.toBeInstanceOf(SessionEndedError)
    expect(store.saved).toBeNull()
    expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ reason: 'device_revoked' }))
    expect(revoked.signedIn).toBe(false)
  })

  it('signing out tells the server and clears the saved tokens even if the server cannot be reached', async () => {
    const now = 1_000_000_000_000
    const store = memoryStore(tokens(now))
    const onEnded = vi.fn()
    const fetchImpl = vi.fn(async () => { throw new TypeError('offline') })
    const session = new Session({ baseUrl: BASE, store, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now, onEnded })
    await session.restore()
    await session.signOut()
    expect(fetchImpl).toHaveBeenCalledWith(`${BASE}/api/mobile/auth/logout`, expect.objectContaining({ method: 'POST' }))
    expect(store.saved).toBeNull()
    expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ reason: 'signed_out' }))
  })

  it('does not treat an expired refresh token as signed in', async () => {
    const now = 1_000_000_000_000
    const session = new Session({ baseUrl: BASE, store: memoryStore({ ...tokens(now), refreshExpiresAt: iso(now - 1) }), now: () => now })
    expect(await session.restore()).toBe(false)
  })
})

describe('the server client', () => {
  const setup = (responses: Response[], now = 1_000_000_000_000) => {
    const calls: Array<{ url: string; auth: string; body?: string }> = []
    const queue = [...responses]
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>
      calls.push({ url, auth: headers.Authorization, body: init.body as string | undefined })
      const next = queue.shift()
      if (!next) throw new Error('unexpected call')
      return next
    }) as unknown as typeof fetch
    const session = new Session({ baseUrl: BASE, store: memoryStore(tokens(now)), fetchImpl, now: () => now })
    return { calls, api: createApi({ baseUrl: BASE, session, fetchImpl }) }
  }

  it('sends the sign-in token and the query, and returns the answer', async () => {
    const { api, calls } = setup([json(200, { ok: true })])
    expect(await api.get('/api/comms/summary', { workspaceId: 'w1', skip: undefined })).toEqual({ ok: true })
    expect(calls[0].url).toBe(`${BASE}/api/comms/summary?workspaceId=w1`)
    expect(calls[0].auth).toBe('Bearer bxm_old')
  })

  it('turns failures into messages a person can read', async () => {
    const { api } = setup([json(403, { error: 'Permission denied: finance.view' })])
    await expect(api.get('/api/x')).rejects.toMatchObject({ status: 403, message: 'Permission denied: finance.view' })
    const offline = createApi({ baseUrl: BASE, session: new Session({ baseUrl: BASE, store: memoryStore(tokens(1_000_000_000_000)), now: () => 1_000_000_000_000 }), fetchImpl: (async () => { throw new TypeError('x') }) as unknown as typeof fetch })
    await expect(offline.get('/api/x')).rejects.toMatchObject({ code: 'offline' })
  })

  it('gives up on a request that takes too long', async () => {
    const hang = (async (_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as unknown as typeof fetch
    const now = 1_000_000_000_000
    const api = createApi({ baseUrl: BASE, session: new Session({ baseUrl: BASE, store: memoryStore(tokens(now)), now: () => now }), fetchImpl: hang, timeoutMs: 20 })
    await expect(api.get('/api/slow')).rejects.toMatchObject({ code: 'timeout' })
  })

  it('renews once and repeats the request when the server says the token expired', async () => {
    const now = 1_000_000_000_000
    const { api, calls } = setup([
      json(401, { error: 'Authentication required', code: 'token_expired' }),
      json(200, { accessToken: 'bxm_new', accessExpiresAt: iso(now + 900_000), refreshToken: 'bxr_new', refreshExpiresAt: iso(now + 86_400_000) }),
      json(200, { data: 1 }),
    ])
    expect(await api.get('/api/thing')).toEqual({ data: 1 })
    expect(calls.map((c) => c.auth)).toEqual(['Bearer bxm_old', undefined, 'Bearer bxm_new'])
    expect(calls[1].url).toContain('/api/mobile/auth/refresh')
  })

  it('asks for the password again when the server requires it, and can repeat the action afterwards', async () => {
    const { api } = setup([json(401, { error: 'Please confirm your password to continue', code: 'step_up_required' }), json(200, { done: true })])
    const error = await api.post('/api/approvals/requests/1/decide', { decision: 'approve' }).catch((e) => e)
    expect(error).toBeInstanceOf(StepUpRequired)
    expect(await (error as StepUpRequired).retry()).toEqual({ done: true })
  })
})

describe('uploading a file', () => {
  it('sends the bytes as they are, with the file headers, and the sign-in token', async () => {
    const now = 1_000_000_000_000
    let seen: { auth?: string; type?: string; name?: string; body?: unknown } = {}
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>
      seen = { auth: h.Authorization, type: h['Content-Type'], name: h['X-File-Name'], body: init.body }
      return json(201, { receipt: { id: 'r1' } })
    }) as unknown as typeof fetch
    const session = new Session({ baseUrl: BASE, store: memoryStore(tokens(now)), fetchImpl, now: () => now })
    const api = createApi({ baseUrl: BASE, session, fetchImpl })
    const bytes = new Uint8Array([1, 2, 3])
    expect(await api.upload('/api/expenses/claims/1/receipts', bytes, { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'receipt.jpg' }, { workspaceId: 'w' })).toEqual({ receipt: { id: 'r1' } })
    expect(seen).toMatchObject({ auth: 'Bearer bxm_old', type: 'application/octet-stream', name: 'receipt.jpg' })
    expect(seen.body).toBe(bytes)
  })
})

describe('signing in', () => {
  it('returns the tokens and the company\'s rules, and passes on the reason when refused', async () => {
    const ok = await signIn(BASE, { email: 'a@b.test', password: 'x', device: {} }, (async () => json(200, { user: { id: '1', email: 'a@b.test', displayName: 'A' }, accessToken: 'bxm_1', accessExpiresAt: 'x', refreshToken: 'bxr_1', refreshExpiresAt: 'y', policy: { idleLockSeconds: 120, minAppVersion: '1.0.0', stepUpMinutes: 5 } })) as unknown as typeof fetch)
    expect(ok.policy.idleLockSeconds).toBe(120)
    await expect(signIn(BASE, { email: 'a', password: 'b', device: {} }, (async () => json(426, { error: 'Please update the app', code: 'upgrade_required' })) as unknown as typeof fetch)).rejects.toMatchObject({ status: 426, code: 'upgrade_required' })
    let sent: any = null
    await expect(signIn(BASE, { email: 'a', password: 'b', device: {}, mfaCode: '123456' }, (async (_u: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return json(401, { error: 'Enter the code', code: 'mfa_required' }) }) as unknown as typeof fetch)).rejects.toMatchObject({ status: 401, code: 'mfa_required' })
    expect(sent.mfaCode).toBe('123456')
    await expect(signIn(BASE, { email: 'a', password: 'b', device: {} }, (async () => { throw new TypeError('x') }) as unknown as typeof fetch)).rejects.toBeInstanceOf(ApiError)
  })
})

describe('the app lock', () => {
  it('starts locked, stays unlocked for a short trip away, and locks after the limit', () => {
    let now = 0
    const lock = new LockController(() => 120_000, () => now)
    expect(lock.isLocked).toBe(true)
    lock.unlock()
    lock.background(); now += 30_000
    expect(lock.foreground()).toBe(false)
    lock.background(); now += 120_000
    expect(lock.foreground()).toBe(true)
    expect(lock.isLocked).toBe(true)
  })

  it('does not restart the clock if the app is told twice that it went to the background', () => {
    let now = 0
    const lock = new LockController(() => 60_000, () => now)
    lock.unlock()
    lock.background(); now += 50_000
    lock.background(); now += 20_000
    expect(lock.foreground()).toBe(true)
  })

  it('can be locked on demand and unlocking clears it', () => {
    const lock = new LockController(() => 60_000)
    lock.unlock(); lock.lockNow()
    expect(lock.isLocked).toBe(true)
    expect(lock.foreground()).toBe(true)
    lock.unlock()
    expect(lock.isLocked).toBe(false)
  })
})

describe('versions', () => {
  it('compares dotted numbers properly', () => {
    expect(compareVersions('1.2.10', '1.2.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('0.9.9', '1.0.0')).toBeLessThan(0)
  })
})

describe('certificate pins', () => {
  it('keeps only well-formed fingerprints', () => {
    const good = 'CLOmM1/OXvSPjw5UOYbAf9GKOxImEp9hhku9W90fHMk='
    expect(parsePins(` ${good}, nonsense ,${good} `)).toEqual([good, good])
    expect(parsePins(undefined)).toEqual([])
    expect(parsePins('short=')).toEqual([])
  })
})

describe('live updates', () => {
  const pulse = (over: Partial<Pulse> = {}): Pulse => ({ serverTime: 'x', notifications: { unread: 0, latestAt: null }, chats: { latestAt: null }, domains: {}, ...over })
  it('reports nothing on the first look', () => {
    expect(changedAreas(null, pulse({ domains: { finance: '2026-10-21T10:00:00Z' } }))).toEqual([])
  })
  it('names the areas that moved, a new notice and a new message', () => {
    const before = pulse({ domains: { finance: '2026-10-21T10:00:00Z', projects: '2026-10-21T09:00:00Z' }, notifications: { unread: 1, latestAt: '2026-10-21T09:30:00Z' } })
    const after = pulse({ domains: { finance: '2026-10-21T10:05:00Z', projects: '2026-10-21T09:00:00Z', people: '2026-10-21T10:01:00Z' }, notifications: { unread: 2, latestAt: '2026-10-21T10:06:00Z' }, chats: { latestAt: '2026-10-21T10:07:00Z' } })
    expect(changedAreas(before, after).sort()).toEqual(['chats', 'finance', 'notifications', 'people'])
  })
  it('notices notices being read elsewhere, and stays quiet when nothing moved', () => {
    const a = pulse({ notifications: { unread: 3, latestAt: '2026-10-21T10:00:00Z' } })
    expect(changedAreas(a, pulse({ notifications: { unread: 2, latestAt: '2026-10-21T10:00:00Z' } }))).toEqual(['notifications'])
    expect(changedAreas(a, { ...a })).toEqual([])
  })
  it('tells listeners until they stop listening, and says nothing for no change', () => {
    const heard: string[][] = []
    const stop = onAreasChanged((areas) => heard.push(areas))
    announceAreas(['finance']); announceAreas([])
    stop(); announceAreas(['projects'])
    expect(heard).toEqual([['finance']])
  })
})

describe('form checks', () => {
  it('accepts real dates only', () => {
    expect(isDate('2026-12-31')).toBe(true)
    expect(isDate('2026-02-30')).toBe(false)
    expect(isDate('31/12/2026')).toBe(false)
  })
  it('explains why a project cannot be sent yet', () => {
    expect(projectProblem({ name: ' ' })).toMatch(/name/)
    expect(projectProblem({ name: 'A', dueDate: 'soon' })).toMatch(/due date/)
    expect(projectProblem({ name: 'A', startDate: '2026-05-01', dueDate: '2026-04-01' })).toMatch(/before the start/)
    expect(projectProblem({ name: 'A', budget: '12,5' })).toMatch(/budget/)
    expect(projectProblem({ name: 'A', startDate: '2026-05-01', dueDate: '2026-06-01', budget: '5000.50' })).toBeNull()
  })
  it('makes upload names safe', () => {
    expect(safeUploadName('C:\\folder\\..\\plan v2.pdf')).toBe('plan v2.pdf')
    expect(safeUploadName('../../etc/pass wd')).toBe('pass wd')
    expect(safeUploadName('???')).toBe('_')
    expect(safeUploadName('', 'file')).toBe('file')
  })
})

describe('home page helpers', () => {
  it('writes money and short amounts', () => {
    expect(fmtMoney('1234.5', 'USD')).toBe('1,234.50 USD')
    expect(shortMoney('12400')).toBe('12k')
    expect(shortMoney(2_500_000)).toBe('2.5M')
    expect(shortMoney(-1500)).toBe('−1.5k')
    expect(shortMoney(80)).toBe('80')
    expect(monthLabel('2026-10')).toBe('Oct')
  })
  it('scales bars so the biggest fills the space and small ones still show', () => {
    expect(barHeights([0, 50, 100], 100)).toEqual([0, 50, 100])
    expect(barHeights([1, 1000], 100)).toEqual([3, 100])
    expect(barHeights([0, 0], 100)).toEqual([0, 0])
    expect(share(25, 100)).toBe(25)
    expect(share(500, 100)).toBe(100)
    expect(share(5, 0)).toBe(0)
  })
  it('describes the change from last month, and whether it is good', () => {
    expect(trendText('150', '100', true)).toEqual({ text: '▲ 50% vs last month', good: true })
    expect(trendText('150', '100', false)).toEqual({ text: '▲ 50% vs last month', good: false })
    expect(trendText('50', '100', false)).toEqual({ text: '▼ 50% vs last month', good: true })
    expect(trendText('10', '0', true)).toEqual({ text: 'new this month', good: null })
    expect(trendText('0', '0', true)).toEqual({ text: 'same as last month', good: null })
  })
})

describe('people today', () => {
  const person = (id: string, status = 'active') => ({ id, name: id, department: null, title: null, status })
  it('puts approved leave first, then the recorded mark, otherwise not in yet; skips inactive staff', () => {
    const rows = todayStatus(
      [person('a'), person('b'), person('c'), person('d'), person('e', 'inactive')],
      [{ employeeId: 'a', attendanceDate: '2026-10-28', status: 'present', clockIn: null, clockOut: null }, { employeeId: 'b', attendanceDate: '2026-10-28', status: 'absent', clockIn: null, clockOut: null }, { employeeId: 'c', attendanceDate: '2026-10-27', status: 'present', clockIn: null, clockOut: null }],
      [{ id: 'l1', employeeId: 'a', employeeName: 'a', leaveType: 'annual', startDate: '2026-10-28', endDate: '2026-10-30', reason: null, status: 'approved' }, { id: 'l2', employeeId: 'd', employeeName: 'd', leaveType: 'annual', startDate: '2026-10-28', endDate: '2026-10-28', reason: null, status: 'pending' }],
      '2026-10-28',
    )
    expect(rows.map((r: { id: string; today: string }) => [r.id, r.today])).toEqual([['a', 'on_leave'], ['b', 'absent'], ['c', 'not_in_yet'], ['d', 'not_in_yet']])
  })
})
