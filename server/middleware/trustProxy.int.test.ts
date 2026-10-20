import request from 'supertest'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase } from '../testing/fixtures'

/** The sign-in rate limit counts per visitor address. Behind a proxy that is only possible when the server is told to trust it. */
let createApp: () => import('express').Express
const saved = process.env.TRUST_PROXY

beforeAll(async () => {
  assertTestDatabase()
  ;({ createApp } = await import('../../server'))
})
afterEach(() => { if (saved === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = saved })

const attempts = async (app: import('express').Express, forwardedFor: string, email: string) => {
  const statuses: number[] = []
  for (let i = 0; i < 12; i += 1) statuses.push((await request(app).post('/api/auth/login').set('X-Forwarded-For', forwardedFor).send({ email, password: 'wrong-password' })).status)
  return statuses
}

describe('TRUST_PROXY', () => {
  it('without it, every visitor behind a proxy shares the proxy address, so a forwarded address changes nothing', async () => {
    delete process.env.TRUST_PROXY
    const app = createApp()
    const email = `shared-${Date.now()}@example.test`
    expect((await attempts(app, '203.0.113.10', email)).includes(429)).toBe(true)
    // Another visitor, as far as the proxy says, but the server cannot tell: still blocked.
    const other = await request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.11').send({ email, password: 'wrong-password' })
    expect(other.status).toBe(429)
  })

  it('with it, the visitor\'s own address from X-Forwarded-For is used', async () => {
    process.env.TRUST_PROXY = '1'
    const app = createApp()
    const email = `same-email-${Date.now()}@example.test`
    const first = await attempts(app, '198.51.100.1', email)
    expect(first.includes(429)).toBe(true)
    // The same email from a different visitor address is counted separately, so it is not locked out by the first visitor.
    const second = await request(app).post('/api/auth/login').set('X-Forwarded-For', '198.51.100.2').send({ email, password: 'wrong-password' })
    expect(second.status).toBe(401)
  })
})
