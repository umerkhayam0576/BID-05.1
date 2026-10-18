import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

const deleted: unknown[] = []
vi.mock('../db', () => ({ db: { delete: () => ({ where: async (clause: unknown) => { deleted.push(clause) } }) } }))
vi.mock('../db/schema', () => ({ portalEntities: { userId: 'userId' }, portalAuditEvents: {} }))
vi.mock('../auth/middleware', () => ({ getAuthenticatedUserId: () => 'user-1' }))

import { portalRoutes } from './routes'

const app = () => {
  const server = express()
  server.use('/api/portal', portalRoutes)
  return server
}

describe('POST /api/portal/demo/reset', () => {
  const original = { ...process.env }
  afterEach(() => { process.env = { ...original }; deleted.length = 0 })

  it('is refused in production and deletes nothing', async () => {
    process.env.NODE_ENV = 'production'
    const res = await request(app()).post('/api/portal/demo/reset')
    expect(res.status).toBe(403)
    expect(deleted).toHaveLength(0)
  })

  it('works outside production', async () => {
    process.env.NODE_ENV = 'development'
    const res = await request(app()).post('/api/portal/demo/reset')
    expect(res.status).toBe(200)
    expect(deleted).toHaveLength(1)
  })
})
