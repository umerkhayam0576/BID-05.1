import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { sanitizeServerErrors } from './safeErrors'

function appReturning(status: number, error: string) {
  const app = express()
  app.use(sanitizeServerErrors)
  app.get('/x', (_req, res) => res.status(status).json({ error, keep: 'me' }))
  return app
}

describe('sanitizeServerErrors', () => {
  it('replaces the message of any 5xx response and keeps other fields', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(appReturning(500, 'Failed query: select * from "secret_table"')).get('/x')
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Internal server error', keep: 'me' })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
  it('replaces raw database errors even on a 400', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(appReturning(400, 'Failed query: insert into "x" params: 1,2')).get('/x')
    expect(res.status).toBe(400)
    expect(res.body.error).not.toMatch(/insert|params/i)
    spy.mockRestore()
  })
  it('leaves ordinary client errors untouched', async () => {
    const res = await request(appReturning(403, 'Permission denied: people.manage')).get('/x')
    expect(res.body.error).toBe('Permission denied: people.manage')
  })
})
