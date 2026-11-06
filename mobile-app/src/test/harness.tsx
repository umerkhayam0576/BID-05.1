import type { Api } from '../core/api'

/** A stand-in for the server client: answers each address from a table, and remembers what the screen asked for. */
export function fakeApi(routes: Record<string, (body?: Record<string, unknown>, query?: Record<string, unknown>) => unknown>) {
  const calls: Array<{ method: string; path: string; body?: Record<string, unknown>; query?: Record<string, unknown> }> = []
  const find = (method: string, path: string) => routes[`${method} ${path}`] ?? Object.entries(routes).find(([k]) => { const [m, p] = k.split(' '); return m === method && p.endsWith('*') && path.startsWith(p.slice(0, -1)) })?.[1]
  const run = async (method: string, path: string, body?: Record<string, unknown>, query?: Record<string, unknown>) => {
    calls.push({ method, path, body, query })
    const handler = find(method, path)
    if (!handler) throw new Error(`unexpected ${method} ${path}`)
    return handler(body, query)
  }
  const api = {
    request: (path: string, req?: { method?: string; body?: Record<string, unknown> }) => run(req?.method ?? 'GET', path, req?.body),
    get: (path: string, query?: Record<string, unknown>) => run('GET', path, undefined, query),
    post: (path: string, body?: Record<string, unknown>) => run('POST', path, body),
    put: (path: string, body?: Record<string, unknown>) => run('PUT', path, body),
    upload: (path: string) => run('POST', path),
  } as unknown as Api
  return { api, calls }
}

export const workspace = (over: Record<string, unknown> = {}) => ({
  loading: false, error: null, workspaces: [{ id: 'w1', name: 'Test Co', role: 'owner' }], current: { id: 'w1', name: 'Test Co', role: 'owner' },
  permissions: ['finance.view', 'finance.manage', 'projects.manage', 'reports.view', 'integrations.manage'], isClient: false,
  can: (...p: string[]) => p.some((x) => ['finance.view', 'finance.manage', 'projects.manage', 'reports.view', 'integrations.manage'].includes(x)),
  select: jest.fn(), reload: jest.fn(async () => undefined), ...over,
})
