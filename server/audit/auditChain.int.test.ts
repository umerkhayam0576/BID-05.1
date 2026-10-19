import request from 'supertest'
import { eq, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let audit: typeof import('./auditLog')
let pool: import('pg').Pool

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const verify = (who: string, tenant: TestTenant = co) => request(app).get(`/api/workspace/audit-logs/verify?workspaceId=${tenant.id}`).set(as(who, tenant))
const fakeReq = (userId: string) => ({ auth: { userId } }) as unknown as import('express').Request
const rows = (tenant: TestTenant) => db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, tenant.id)).orderBy(schema.auditLogs.sequence)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  audit = await import('./auditLog')
  ;({ pool } = await import('../db') as unknown as { pool: import('pg').Pool })
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ChainCo', { owner: 'OWNER', hr: 'HR', ann: 'EMPLOYEE' })
  other = await createTenant('ChainOther', { boss: 'OWNER' })
})

describe('canonical hashing', () => {
  it('does not depend on key order', () => {
    expect(audit.canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(audit.canonicalJson({ a: { c: null, d: [3, { y: 2, z: 1 }] }, b: 1 }))
    expect(audit.canonicalJson(undefined)).toBe('null')
  })
  it('changes when any field changes', () => {
    const base = { workspaceId: 'w', sequence: 1, prevHash: null, createdAt: new Date('2026-01-01T00:00:00Z'), actorUserId: 'u', actorRole: 'OWNER', action: 'a', entityType: 'e', entityId: null, beforeData: null, afterData: { x: 1 }, reason: null, correlationId: null, source: 'human' }
    const h = audit.computeEventHash(base)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    for (const change of [{ sequence: 2 }, { prevHash: 'abc' }, { actorUserId: 'v' }, { action: 'b' }, { afterData: { x: 2 } }, { reason: 'why' }, { source: 'admin' }, { createdAt: new Date('2026-01-01T00:00:01Z') }]) {
      expect(audit.computeEventHash({ ...base, ...change } as never)).not.toBe(h)
    }
  })
})

describe('the chain', () => {
  it('starts empty and valid, and every recorded event gets the next position with a link to the previous one', async () => {
    expect((await verify('owner')).body).toMatchObject({ ok: true, checked: 0 })
    for (let i = 0; i < 4; i++) await audit.recordAudit(fakeReq(co.users.owner.id), { workspaceId: co.id, action: `chain.test_${i}`, entityType: 'test', after: { i }, reason: 'testing', correlationId: 'corr-1', actorRole: 'OWNER' })
    const list = await rows(co)
    expect(list.map((r: { sequence: number }) => r.sequence)).toEqual([...Array(list.length).keys()].map((n) => n + 1))
    list.forEach((r: { prevHash: string | null; eventHash: string }, i: number) => { expect(r.prevHash).toBe(i === 0 ? null : list[i - 1].eventHash); expect(r.eventHash).toMatch(/^[0-9a-f]{64}$/) })
    expect(list[1]).toMatchObject({ reason: 'testing', correlationId: 'corr-1', actorRole: 'OWNER', source: 'human' })
    expect((await verify('owner')).body).toMatchObject({ ok: true, firstBadSequence: null })
  })

  it('stays intact when many events are recorded at the same moment, and companies have independent chains', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => audit.recordAudit(fakeReq(co.users.owner.id), { workspaceId: co.id, action: `chain.parallel_${i}`, entityType: 'test' })))
    await audit.recordAudit(fakeReq(other.users.boss.id), { workspaceId: other.id, action: 'chain.other', entityType: 'test' })
    const mine = await rows(co)
    const seqs = mine.map((r: { sequence: number }) => r.sequence)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(seqs).toEqual([...Array(seqs.length).keys()].map((n) => n + 1))
    expect((await verify('owner')).body.ok).toBe(true)
    expect((await rows(other))[0].sequence).toBe(1)
    expect((await verify('boss', other)).body).toMatchObject({ ok: true, checked: 1 })
  })

  it('records automated and administrative actions as such, with the policy named as the reason', async () => {
    await audit.recordSystemAudit({ workspaceId: co.id, action: 'chain.system_decision', entityType: 'approval_request', reason: 'Policy P-7 v2: deadline reached without quorum', correlationId: 'req-9' })
    await audit.recordSystemAudit({ workspaceId: co.id, action: 'chain.admin_access', entityType: 'support', source: 'admin', reason: 'Support ticket 123' })
    const [system] = (await rows(co)).filter((r: { action: string }) => r.action === 'chain.system_decision')
    expect(system).toMatchObject({ actorUserId: null, source: 'automation', correlationId: 'req-9' })
    const filtered = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&source=automation`).set(as('owner'))).body.logs as Array<{ action: string; source: string; reason: string }>
    expect(filtered.every((l) => l.source === 'automation')).toBe(true)
    expect(filtered[0].reason).toMatch(/Policy P-7/)
    expect((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=req-9`).set(as('owner'))).body.logs).toHaveLength(1)
  })

  it('hashes what the database keeps: undefined fields and dates in a payload do not break verification', async () => {
    await audit.recordAudit(fakeReq(co.users.owner.id), { workspaceId: co.id, action: 'chain.undefined_and_dates', entityType: 'test', after: { status: 'active', reason: undefined, when: new Date('2026-03-04T05:06:07Z'), nested: { gone: undefined, list: [1, undefined] } } })
    const [stored] = (await rows(co)).filter((r: { action: string }) => r.action === 'chain.undefined_and_dates')
    expect(stored.afterData).toMatchObject({ status: 'active', when: '2026-03-04T05:06:07.000Z' })
    expect('reason' in (stored.afterData as object)).toBe(false)
    expect((await verify('owner')).body.ok).toBe(true)
  })

  it('never stores credentials, however they are labelled', async () => {
    await audit.recordAudit(fakeReq(co.users.owner.id), { workspaceId: co.id, action: 'chain.secret', entityType: 'test', after: { password: 'hunter2', apiKey: 'sk_live_1', nested: { token: 'abc', fine: 'ok' } } })
    const [row] = (await rows(co)).filter((r: { action: string }) => r.action === 'chain.secret')
    expect(JSON.stringify(row.afterData)).not.toMatch(/hunter2|sk_live_1|abc/)
    expect(JSON.stringify(row.afterData)).toMatch(/ok/)
    expect((await verify('owner')).body.ok).toBe(true)
  })
})

describe('tampering', () => {
  it('the database itself refuses to change or delete an event, or empty the log', async () => {
    const [victim] = await rows(co)
    await expect(db.update(schema.auditLogs).set({ action: 'forged' }).where(eq(schema.auditLogs.id, victim.id))).rejects.toThrow()
    await expect(db.delete(schema.auditLogs).where(eq(schema.auditLogs.id, victim.id))).rejects.toThrow()
    await expect(pool.query('update app_audit_logs set after_data = null')).rejects.toThrow(/append-only/)
    await expect(pool.query('truncate app_audit_logs')).rejects.toThrow(/append-only/)
    expect((await rows(co))[0].action).toBe(victim.action)
  })

  it('and if someone with full database control bypasses that, the change is detected', async () => {
    const client = await pool.connect()
    try {
      await client.query('alter table app_audit_logs disable trigger app_audit_logs_no_change')
      const target = (await rows(co))[2]
      await client.query('update app_audit_logs set after_data = $1 where id = $2', [JSON.stringify({ i: 999 }), target.id])
      const report = (await verify('owner')).body
      expect(report.ok).toBe(false)
      expect(report.firstBadSequence).toBe(3)
      expect(report.problem).toMatch(/no longer matches/)
      // The other company's chain is unaffected.
      expect((await verify('boss', other)).body.ok).toBe(true)
      // Removing an event is detected too (a gap in the sequence).
      await client.query('update app_audit_logs set after_data = $1 where id = $2', [JSON.stringify(target.afterData), target.id])
      expect((await verify('owner')).body.ok).toBe(true)
      await client.query('delete from app_audit_logs where workspace_id = $1 and sequence = 5', [co.id])
      const gap = (await verify('owner')).body
      expect(gap).toMatchObject({ ok: false, firstBadSequence: 6 })
      expect(gap.problem).toMatch(/missing/)
    } finally {
      await client.query('alter table app_audit_logs enable trigger app_audit_logs_no_change')
      client.release()
    }
  })
})

describe('legacy and access', () => {
  it('events written before the chain existed are reported as unchained, not trusted', async () => {
    const client = await pool.connect()
    try {
      await client.query('alter table app_audit_logs disable trigger app_audit_logs_no_change')
      await client.query(`insert into app_audit_logs (workspace_id, action, entity_type) values ($1, 'legacy.event', 'x')`, [other.id])
    } finally {
      await client.query('alter table app_audit_logs enable trigger app_audit_logs_no_change')
      client.release()
    }
    const report = (await verify('boss', other)).body
    expect(report).toMatchObject({ ok: true, unchained: 1 })
  })
  it('only people who may read the audit trail can verify it, and only for their own company', async () => {
    expect((await verify('hr')).status).toBe(403)
    expect((await verify('ann')).status).toBe(403)
    expect((await request(app).get(`/api/workspace/audit-logs/verify?workspaceId=${co.id}`)).status).toBe(401)
    expect((await request(app).get(`/api/workspace/audit-logs/verify?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get('/api/workspace/audit-logs/verify')).status).toBe(401)
  })
  it('verifying is itself recorded', async () => {
    const mine = (await rows(other)).map((r: { action: string }) => r.action)
    expect(mine).toContain('audit.chain_verified')
    void sql
  })
})
