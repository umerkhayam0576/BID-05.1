import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A plain function is used instead of vi.fn(): vitest 5's call tracking leaves rejected promises unhandled.
type Behaviour = (workspaceId: string) => Promise<unknown>
let behaviour: Behaviour = async () => ({})
const calls: string[] = []
const resolveAuthorizationContext = {
  resolved: (value: unknown) => { behaviour = async () => value },
  rejected: (message: string) => { behaviour = async () => { throw new Error(message) } },
  reset: () => { behaviour = async () => ({}); calls.length = 0 },
}
vi.mock('../auth/authorization', () => ({
  resolveAuthorizationContext: (_req: unknown, workspaceId: string) => { calls.push(workspaceId); return behaviour(workspaceId) },
  assertPermission: (context: { permissions: string[] }, permission: string) => {
    if (!context.permissions.includes(permission)) throw new Error(`Permission denied: ${permission}`)
  },
}))

import { requireWorkspaceAccess, type TenantRequest } from './tenantAuth'

function appWith(permission?: string) {
  const app = express()
  app.use(express.json())
  app.post('/probe', requireWorkspaceAccess(permission), (req: TenantRequest, res) => res.json({ ctx: req.tenantContext }))
  return app
}

const context = (permissions: string[] = []) => ({ userId: 'real-user', workspaceId: 'ws-1', role: { id: 'role-1' }, permissions })

describe('requireWorkspaceAccess', () => {
  beforeEach(() => resolveAuthorizationContext.reset())

  it('never trusts a user id sent by the client', async () => {
    resolveAuthorizationContext.resolved(context())
    const res = await request(appWith()).post('/probe').set('x-user-id', 'attacker').send({ workspaceId: 'ws-1', userId: 'attacker' })
    expect(res.status).toBe(200)
    expect(res.body.ctx.userId).toBe('real-user')
  })

  it('verifies membership of the requested workspace', async () => {
    resolveAuthorizationContext.resolved(context())
    await request(appWith()).post('/probe').set('x-workspace-id', 'ws-header').send({})
    expect(calls).toEqual(['ws-header'])
  })

  it('returns 403 for non-members', async () => {
    resolveAuthorizationContext.rejected('Active workspace membership required')
    const res = await request(appWith()).post('/probe').send({ workspaceId: 'ws-other' })
    expect(res.status).toBe(403)
  })

  it('returns 401 when unauthenticated', async () => {
    resolveAuthorizationContext.rejected('Authentication required')
    const res = await request(appWith()).post('/probe').send({ workspaceId: 'ws-1' })
    expect(res.status).toBe(401)
  })

  it('returns 400 when no workspace is given', async () => {
    resolveAuthorizationContext.rejected('Workspace is required')
    const res = await request(appWith()).post('/probe').send({})
    expect(res.status).toBe(400)
  })

  it('enforces the required permission', async () => {
    resolveAuthorizationContext.resolved(context(['people.view']))
    const denied = await request(appWith('people.manage')).post('/probe').send({ workspaceId: 'ws-1' })
    expect(denied.status).toBe(403)
    resolveAuthorizationContext.resolved(context(['people.manage']))
    const allowed = await request(appWith('people.manage')).post('/probe').send({ workspaceId: 'ws-1' })
    expect(allowed.status).toBe(200)
  })

  it('does not leak internal errors', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    resolveAuthorizationContext.rejected('connection string postgres://secret')
    const res = await request(appWith()).post('/probe').send({ workspaceId: 'ws-1' })
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain('secret')
    spy.mockRestore()
  })
})
