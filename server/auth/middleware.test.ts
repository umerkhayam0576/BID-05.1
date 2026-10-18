import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../db', () => ({ db: {} }))
vi.mock('./routes', () => ({ readCookie: () => undefined }))

import { requireAuthentication } from './middleware'

function app() {
  const server = express()
  server.get('/me', requireAuthentication, (req, res) => res.json({ userId: req.auth?.userId }))
  return server
}

describe('requireAuthentication: legacy x-user-id header', () => {
  const original = { ...process.env }
  afterEach(() => { process.env = { ...original } })

  it('is rejected by default', async () => {
    process.env.NODE_ENV = 'development'
    delete process.env.ALLOW_DEV_HEADER_AUTH
    const res = await request(app()).get('/me').set('x-user-id', 'someone')
    expect(res.status).toBe(401)
  })

  it('is rejected when explicitly disabled', async () => {
    process.env.NODE_ENV = 'development'
    process.env.ALLOW_DEV_HEADER_AUTH = 'false'
    expect((await request(app()).get('/me').set('x-user-id', 'someone')).status).toBe(401)
  })

  it('works only when explicitly enabled outside production', async () => {
    process.env.NODE_ENV = 'development'
    process.env.ALLOW_DEV_HEADER_AUTH = 'true'
    const res = await request(app()).get('/me').set('x-user-id', 'someone')
    expect(res.status).toBe(200)
    expect(res.body.userId).toBe('someone')
  })

  it('is never honoured in production', async () => {
    process.env.NODE_ENV = 'production'
    process.env.ALLOW_DEV_HEADER_AUTH = 'true'
    expect((await request(app()).get('/me').set('x-user-id', 'someone')).status).toBe(401)
  })

  it('rejects requests without any credentials', async () => {
    expect((await request(app()).get('/me')).status).toBe(401)
  })
})
