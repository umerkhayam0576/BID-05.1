import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase } from '../testing/fixtures'

let app: import('express').Express

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
})

describe('health checks', () => {
  it('liveness answers without signing in and says nothing about the database', async () => {
    const res = await request(app).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, service: 'bid-exact-erp', status: 'online' })
  })

  it('readiness answers 200 only when the database responds, without signing in', async () => {
    const res = await request(app).get('/api/health/ready')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, database: 'up' })
  })
})
