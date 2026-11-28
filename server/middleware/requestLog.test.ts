import { describe, expect, it } from 'vitest'
import { requestLog, requestLogEnabled, safePath } from './requestLog'

describe('request log', () => {
  it('hides ids and secret-looking pieces, and drops the query string', () => {
    expect(safePath('/api/projects/6b1485bb-b84e-4d01-beb3-f34ab43d6018/files?token=abc&x=1')).toBe('/api/projects/:id/files')
    expect(safePath('/api/entity/invitations/Zk3pQ9wLm2Xa8Rt5Yb7VcN1d0HfGe4Js/accept')).toBe('/api/entity/invitations/:token/accept')
    expect(safePath('/api/auth/login')).toBe('/api/auth/login')
    expect(safePath('/?invite=SECRETSECRETSECRET12345678')).toBe('/')
  })

  it('is off unless asked for', () => {
    const before = process.env.REQUEST_LOG
    delete process.env.REQUEST_LOG
    expect(requestLogEnabled()).toBe(false)
    process.env.REQUEST_LOG = 'on'
    expect(requestLogEnabled()).toBe(true)
    if (before === undefined) delete process.env.REQUEST_LOG; else process.env.REQUEST_LOG = before
  })

  it('writes one line per API request without a body, and skips static files', () => {
    const lines: string[] = []
    const middleware = requestLog((l) => lines.push(l))
    const run = (url: string, status: number) => {
      let onFinish = () => {}
      const res = { statusCode: status, on: (_e: string, cb: () => void) => { onFinish = cb } } as never
      middleware({ method: 'POST', url, originalUrl: url, ip: '127.0.0.1', body: { password: 'hunter2' } } as never, res, () => {})
      onFinish()
    }
    run('/api/auth/register?x=1', 201)
    run('/assets/app-abc123.js', 200)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('POST /api/auth/register -> 201')
    expect(lines[0]).not.toContain('hunter2')
    expect(lines[0]).not.toContain('x=1')
  })
})
