import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let mask: typeof import('./denials').maskPath

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const wait = async <T>(fn: () => Promise<T[]>, tries = 40) => { for (let i = 0; i < tries; i++) { const r = await fn(); if (r.length) return r; await new Promise((resolve) => setTimeout(resolve, 50)) } return [] as T[] }
const denials = async (userId?: string) => (await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.workspaceId, co.id), eq(schema.auditLogs.action, 'security.access_denied')))).filter((r: { actorUserId: string | null }) => !userId || r.actorUserId === userId)
const events = async (userId: string) => db.select().from(schema.securityEvents).where(eq(schema.securityEvents.userId, userId))

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  ;({ maskPath: mask } = await import('./denials'))
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('DenialCo', { owner: 'OWNER', ann: 'EMPLOYEE', bob: 'EMPLOYEE' })
  other = await createTenant('DenialOther', { boss: 'OWNER' })
})

describe('refused requests are recorded', () => {
  it('a member who is refused is recorded in their own company audit trail, once per minute per action', async () => {
    const url = `/api/ledger/trial-balance?workspaceId=${co.id}`
    expect((await request(app).get(url).set(as('ann'))).status).toBe(403)
    const first = await wait(() => denials(co.users.ann.id))
    expect(first).toHaveLength(1)
    const entry = first[0] as { source: string; entityType: string; afterData: unknown; reason: string }
    expect(entry).toMatchObject({ source: 'human', entityType: 'http_request' })
    expect(entry.afterData).toMatchObject({ method: 'GET', route: '/api/ledger/trial-balance', status: 403 })
    expect(entry.reason).toMatch(/lack the permission/)
    await request(app).get(url).set(as('ann'))
    await request(app).get(url).set(as('ann'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await denials(co.users.ann.id)).toHaveLength(1)
    // A different forbidden action is a separate record, and another person's denial is theirs.
    await request(app).get(`/api/ledger/accounts?workspaceId=${co.id}`).set(as('ann'))
    await request(app).get(url).set(as('bob'))
    await wait(async () => ((await denials(co.users.ann.id)).length === 2 && (await denials(co.users.bob.id)).length === 1 ? [1] : []))
    expect(await denials(co.users.ann.id)).toHaveLength(2)
    expect(await denials(co.users.bob.id)).toHaveLength(1)
    // The owner can find them in the audit trail, and they are part of the tamper-evident chain.
    const logs = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>
    expect(logs.filter((l) => l.action === 'security.access_denied').length).toBeGreaterThanOrEqual(3)
    expect((await request(app).get(`/api/workspace/audit-logs/verify?workspaceId=${co.id}`).set(as('owner'))).body.ok).toBe(true)
  })

  it('an outsider probing another company is never written into that company\'s log, only the platform-level record', async () => {
    const before = (await denials()).length
    expect((await request(app).get(`/api/ledger/trial-balance?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    const rows = await wait(() => events(other.users.boss.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ workspaceAttempted: co.id, eventType: 'access_denied', method: 'GET', route: '/api/ledger/trial-balance', status: 403 })
    expect((await denials()).length).toBe(before)
    expect((await denials(other.users.boss.id))).toHaveLength(0)
    const theirs = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.workspaceId, other.id), eq(schema.auditLogs.action, 'security.access_denied')))
    expect(theirs).toHaveLength(0)
  })

  it('does not record successes, bad requests, not-found or signed-out requests', async () => {
    const before = (await denials()).length
    await request(app).get(`/api/ledger/accounts?workspaceId=${co.id}`).set(as('owner'))
    await request(app).get('/api/ledger/accounts').set(as('owner'))
    await request(app).get(`/api/ledger/entries/not-a-uuid?workspaceId=${co.id}`).set(as('owner'))
    await request(app).get(`/api/ledger/accounts?workspaceId=${co.id}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect((await denials()).length).toBe(before)
  })

  it('stores nothing sensitive: secret-looking route parts are masked, and no request body or query is kept', async () => {
    expect(mask('/api/entities/invitations/AbCdEfGhIjKlMnOpQrStUvWxYz012345/accept?x=1')).toBe('/api/entities/invitations/[masked]/accept')
    expect(mask('/api/loans/11111111-1111-4111-8111-111111111111/schedule')).toBe('/api/loans/11111111-1111-4111-8111-111111111111/schedule')
    expect(mask('/api/a/' + 'x'.repeat(60))).toBe('/api/a/[masked]')
    await request(app).post(`/api/charity/requests`).set(as('ann')).send({ workspaceId: co.id, recipientName: 'SecretCharity', amount: 5, currency: 'USD', purpose: 'p', password: 'hunter2' })
    await request(app).get(`/api/payments/budgets?workspaceId=${co.id}&secret=hunter2`).set(as('ann'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    const text = JSON.stringify(await denials())
    expect(text).not.toMatch(/hunter2|SecretCharity/)
  })
})
