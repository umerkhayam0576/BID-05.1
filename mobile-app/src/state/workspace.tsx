import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { getPref, setPref } from '../platform/secureTokenStore'
import { useAuth } from './auth'

/** status: pending = waiting for Refay Management to approve it; rejected / suspended = stopped by Refay Management (statusReason says why); active = normal. */
export interface Workspace { id: string; name: string; role: string; status: 'pending' | 'active' | 'suspended' | 'rejected'; statusReason: string | null }
interface WorkspaceState {
  loading: boolean
  error: string | null
  workspaces: Workspace[]
  current: Workspace | null
  /** What the person may do in the current company (permission codes from the server). */
  permissions: string[]
  /** True when the permission list could not be loaded, so screens must not read an empty list as "may do nothing". */
  permissionsFailed: boolean
  isClient: boolean
  can(...anyOf: string[]): boolean
  select(id: string): void
  reload(): Promise<void>
}

const Ctx = createContext<WorkspaceState | null>(null)
export function useWorkspace(): WorkspaceState {
  const value = useContext(Ctx)
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return value
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { api, status } = useAuth()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [permissions, setPermissions] = useState<string[]>([])
  const [permissionsFailed, setPermissionsFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setAttempt((n) => n + 1)
    try {
      const { memberships } = await api.get<{ memberships: Array<{ workspaceId: string; role: string; companyName?: string; companyStatus?: Workspace['status']; companyStatusReason?: string | null }> }>('/api/workspace/memberships')
      const named = await Promise.all(memberships.map(async (m) => {
        const s = await api.get<{ workspace: { name: string } }>('/api/comms/summary', { workspaceId: m.workspaceId }).catch(() => null)
        return { id: m.workspaceId, name: s?.workspace.name ?? m.companyName ?? 'Company', role: m.role, status: m.companyStatus ?? 'active', statusReason: m.companyStatusReason ?? null }
      }))
      setWorkspaces(named)
      const saved = await getPref('workspace')
      setCurrentId((prev) => prev && named.some((w) => w.id === prev) ? prev : named.find((w) => w.id === saved)?.id ?? named[0]?.id ?? null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your companies')
    } finally { setLoading(false) }
  }, [api])

  useEffect(() => { if (status === 'signedIn') void reload(); else { setWorkspaces([]); setCurrentId(null); setPermissions([]) } }, [status, reload])

  useEffect(() => {
    if (!currentId) return
    let cancelled = false
    api.get<{ permissions?: string[] }>(`/api/workspace/context/${currentId}`).then((r) => { if (!cancelled) { setPermissions(r.permissions ?? []); setPermissionsFailed(false) } }).catch(() => { if (!cancelled) { setPermissions([]); setPermissionsFailed(true) } })
    return () => { cancelled = true }
  }, [api, currentId, attempt])

  const current = workspaces.find((w) => w.id === currentId) ?? null
  const value = useMemo<WorkspaceState>(() => ({
    loading, error, workspaces, current, permissions, permissionsFailed, isClient: current?.role === 'client',
    can: (...anyOf) => anyOf.some((p) => permissions.includes(p)),
    select: (id) => { setCurrentId(id); void setPref('workspace', id) },
    reload,
  }), [loading, error, workspaces, current, permissions, permissionsFailed, reload])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
