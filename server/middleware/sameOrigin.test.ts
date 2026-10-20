import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { rejectCrossSiteWrites } from './sameOrigin'

const app = express()
app.use(rejectCrossSiteWrites(['https://app.example.test/']))
app.all('/x', (_req, res) => res.json({ ok: true }))

const cookie = 'bid_exact_session=abc123'

describe('rejectCrossSiteWrites', () => {
  it('refuses a cookie-authenticated write from a foreign origin', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(app)[method]('/x').set('Cookie', cookie).set('Origin', 'https://evil.example.test')
      expect(res.status).toBe(403)
    }
  })

  it('allows the configured origin, with or without a trailing slash, and the server\'s own host', async () => {
    expect((await request(app).post('/x').set('Cookie', cookie).set('Origin', 'https://app.example.test')).status).toBe(200)
    const own = await request(app).post('/x').set('Cookie', cookie).set('Host', 'portal.example.test').set('Origin', 'https://portal.example.test')
    expect(own.status).toBe(200)
  })

  it('does not affect reads, requests without an Origin, Bearer-token calls, or requests without the session cookie', async () => {
    expect((await request(app).get('/x').set('Cookie', cookie).set('Origin', 'https://evil.example.test')).status).toBe(200)
    expect((await request(app).post('/x').set('Cookie', cookie)).status).toBe(200)
    expect((await request(app).post('/x').set('Authorization', 'Bearer t').set('Origin', 'https://evil.example.test')).status).toBe(200)
    expect((await request(app).post('/x').set('Cookie', 'other=1').set('Origin', 'https://evil.example.test')).status).toBe(200)
  })

  it('treats an unparseable Origin as foreign', async () => {
    expect((await request(app).post('/x').set('Cookie', cookie).set('Origin', 'null')).status).toBe(403)
  })

  it('does not accept an origin that merely starts with an allowed one', async () => {
    expect((await request(app).post('/x').set('Cookie', cookie).set('Origin', 'https://app.example.test.evil.test')).status).toBe(403)
  })
})
