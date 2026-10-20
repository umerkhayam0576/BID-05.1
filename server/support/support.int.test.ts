import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, tokenFor, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let svc: typeof import('./service')
let support: { id: string; headers: { Authorization: string } }
let support2: { id: string; headers: { Authorization: string } }

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const sup = {
  get: (path: string, who = support) => request(app).get(`/api/support-access${path}`).set(who.headers),
  post: (path: string, body: object = {}, who = support) => request(app).post(`/api/support-access${path}`).set(who.headers).send(body),
}
const company = {
  get: (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/support-access${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t)),
  post: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/support-access${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
}
const decide = (who: string, requestId: string, decision = 'approve', comment?: string) => request(app).post(`/api/approvals/requests/${requestId}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment })
const settle = async () => {
  await queue.drain(new Date())
  for (let i = 0; i < 40; i++) {
    const busy = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(and(eq(schema.jobs.workspaceId, co.id), eq(schema.jobs.status, 'running'))).limit(1)
    if (!busy.length) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
const grant = async (grantId: string) => (await db.select().from(schema.supportAccessGrants).where(eq(schema.supportAccessGrants.id, grantId)))[0]
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string; source: string }>)

async function newUser(label: string) {
  const [u] = await db.insert(schema.users).values({ email: `${label}-${Math.random().toString(36).slice(2, 8)}@platform.test`, displayName: label }).returning({ id: schema.users.id })
  return { id: u.id as string, headers: { Authorization: `Bearer ${tokenFor(u.id)}` } }
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  svc = await import('./service')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('SupportCo', { owner: 'OWNER', admin: 'ADMIN', ann: 'EMPLOYEE' })
  other = await createTenant('SupportOther', { boss: 'OWNER' })
  support = await newUser('support')
  support2 = await newUser('support-two')
  process.env.PLATFORM_SUPPORT_USER_IDS = `${support.id}, ${support2.id}`
})

describe('who can ask', () => {
  it('only people the operator lists as platform support can use these routes', async () => {
    const nobody = await newUser('nobody')
    expect((await sup.get('/mine', nobody)).status).toBe(403)
    expect((await sup.post('/requests', { workspaceId: co.id, reason: 'x' }, nobody)).status).toBe(403)
    // A company owner is not platform support, in their own company or any other.
    expect((await request(app).post('/api/support-access/requests').set(as('owner')).send({ workspaceId: co.id, reason: 'x' })).status).toBe(403)
    expect((await request(app).get('/api/support-access/mine')).status).toBe(401)
    expect(isListed('')).toBe(false)
  })
  const isListed = (id: string) => (process.env.PLATFORM_SUPPORT_USER_IDS ?? '').split(',').map((s) => s.trim()).includes(id) && id !== ''
})

describe('platform security events', () => {
  it('are readable by platform support only, never by a company owner', async () => {
    await db.insert(schema.securityEvents).values({ userId: co.users.ann.id, workspaceAttempted: null, eventType: 'probing_pattern', method: 'SCAN', route: 'test pattern', status: 403 })
    expect((await request(app).get('/api/support-access/security-events').set(as('owner'))).status).toBe(403)
    const res = await sup.get('/security-events?eventType=probing_pattern', support)
    expect(res.status).toBe(200)
    expect(res.body.events.some((e: { route: string }) => e.route === 'test pattern')).toBe(true)
    expect(res.body.events.every((e: { eventType: string }) => e.eventType === 'probing_pattern')).toBe(true)
  })
})

describe('platform automation settings', () => {
  it('can be read and changed by platform support only, and are validated', async () => {
    expect((await request(app).get('/api/support-access/automation-settings').set(as('owner'))).status).toBe(403)
    const put = (body: object, who = support) => request(app).put('/api/support-access/automation-settings/probing').set(who.headers).send(body)
    expect((await put({ params: { companies: 1 } })).status).toBe(400)
    expect((await put({ params: { companies: 4 } })).status).toBe(200)
    expect((await sup.get('/automation-settings', support)).body.automations[0]).toMatchObject({ key: 'probing', params: { companies: 4 }, customised: true })
    expect((await request(app).delete('/api/support-access/automation-settings/probing').set(support.headers)).status).toBe(200)
    expect((await sup.get('/automation-settings', support)).body.automations[0]).toMatchObject({ params: { companies: 3 }, customised: false })
  })
})

describe('getting in needs the company to say yes', () => {
  it('support cannot get access when the company has no support_access policy', async () => {
    const res = await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 1', hours: 2 })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/No approval policy/)
    expect(await db.select().from(schema.supportAccessGrants).where(eq(schema.supportAccessGrants.workspaceId, co.id))).toHaveLength(0)
  })

  let grantId: string
  let approvalId: string
  it('is requested, can see nothing while pending, and starts the clock only when the company approves', async () => {
    const pol = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'support_access', name: 'Support', mode: 'single', eligibleRoles: ['OWNER'], riskClass: 'critical' })
    expect(pol.status).toBe(201)
    expect((await sup.post('/requests', { workspaceId: co.id, reason: '', hours: 2 })).status).toBe(400)
    expect((await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 1', hours: 0 })).status).toBe(400)
    expect((await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 1', hours: 25 })).status).toBe(400)
    expect((await sup.post('/requests', { workspaceId: '11111111-1111-4111-8111-111111111111', reason: 'Ticket 1', hours: 2 })).status).toBe(404)
    const created = await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 1: emails not sending', hours: 2 })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    grantId = created.body.grant.id; approvalId = created.body.approvalRequestId
    expect(created.body.grant).toMatchObject({ status: 'requested', expiresAt: null })
    expect((await sup.post('/requests', { workspaceId: co.id, reason: 'again', hours: 2 })).status).toBe(409)
    expect((await sup.get(`/grants/${grantId}/diagnostics`)).status).toBe(403)
    // The company sees the request and the limits stated to the approver.
    const [approval] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId))
    expect(approval.justification).toMatch(/Not customer, employee or financial records/)
    expect((await decide('ann', approvalId)).status).toBe(403)
    expect((await decide('owner', approvalId)).body.request.state).toBe('approved')
    await settle()
    const active = await grant(grantId)
    expect(active.status).toBe('active')
    const hours = (active.expiresAt!.getTime() - active.activatedAt!.getTime()) / 3_600_000
    expect(hours).toBeCloseTo(2, 3)
  })

  it('then shows technical diagnostics only, and every use is in the company\'s audit trail as an admin action', async () => {
    expect((await sup.get(`/grants/${grantId}/diagnostics`, support2)).status).toBe(404)
    const res = await sup.get(`/grants/${grantId}/diagnostics`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(Object.keys(res.body.diagnostics)).toEqual(expect.arrayContaining(['jobs', 'failingJobs', 'scheduler', 'activeMembers', 'auditChain', 'excluded']))
    expect(res.body.diagnostics.activeMembers).toBe(3)
    expect(res.body.diagnostics.auditChain.ok).toBe(true)
    const text = JSON.stringify(res.body)
    for (const secret of ['@example.test', 'displayName', 'amount', 'password', 'token']) expect(text).not.toContain(secret)
    await sup.get(`/grants/${grantId}/diagnostics`)
    const events = await audit()
    expect(events.filter((e) => e.action === 'support_access.used')).toHaveLength(2)
    expect(events.find((e) => e.action === 'support_access.used')!.source).toBe('admin')
    expect(events.find((e) => e.action === 'support_access.granted')!.source).toBe('admin')
    const list = (await company.get('owner', '/grants')).body.grants
    expect(list[0]).toMatchObject({ id: grantId, status: 'active', uses: 2 })
    expect(list[0].lastUsedAt).not.toBeNull()
  })

  it('the company alone sees the grants and can end the access at any moment', async () => {
    expect((await company.get('ann', '/grants')).status).toBe(403)
    expect((await request(app).get(`/api/support-access/grants?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await company.get('boss', '/grants', other)).body.grants).toHaveLength(0)
    expect((await company.post('ann', `/grants/${grantId}/revoke`)).status).toBe(403)
    expect((await company.post('boss', `/grants/${grantId}/revoke`, {}, other)).status).toBe(404)
    const revoked = await company.post('owner', `/grants/${grantId}/revoke`, { reason: 'Issue resolved' })
    expect(revoked.status).toBe(200)
    expect(await grant(grantId)).toMatchObject({ status: 'revoked', revokedByUserId: co.users.owner.id })
    const blocked = await sup.get(`/grants/${grantId}/diagnostics`)
    expect(blocked.status).toBe(403)
    expect(blocked.body.error).toMatch(/not active/)
    expect((await audit()).map((e) => e.action)).toContain('support_access.revoked')
    expect((await company.post('owner', `/grants/${grantId}/revoke`)).status).toBe(404)
  })
})

describe('time limits, refusal and cancellation', () => {
  it('access ends by itself at the approved time, even if nobody revokes it', async () => {
    const created = await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 2', hours: 1 })
    await decide('owner', created.body.approvalRequestId)
    await settle()
    const id = created.body.grant.id as string
    expect((await sup.get(`/grants/${id}/diagnostics`)).status).toBe(200)
    await db.update(schema.supportAccessGrants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.supportAccessGrants.id, id))
    expect((await sup.get(`/grants/${id}/diagnostics`)).status).toBe(403)
    expect(await svc.expireSupportGrants(new Date())).toBe(1)
    expect(await svc.expireSupportGrants(new Date())).toBe(0)
    expect((await grant(id)).status).toBe('expired')
    expect((await audit()).map((e) => e.action)).toContain('support_access.expired')
  })

  it('a refused request never becomes access, and support can withdraw a pending one', async () => {
    const a = await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 3', hours: 4 })
    expect((await decide('owner', a.body.approvalRequestId, 'reject', 'Not needed')).body.request.state).toBe('rejected')
    expect((await grant(a.body.grant.id)).status).toBe('rejected')
    expect((await sup.get(`/grants/${a.body.grant.id}/diagnostics`)).status).toBe(403)
    const b = await sup.post('/requests', { workspaceId: co.id, reason: 'Ticket 4', hours: 4 })
    expect((await sup.post(`/grants/${b.body.grant.id}/cancel`, {}, support2)).status).toBe(404)
    expect((await sup.post(`/grants/${b.body.grant.id}/cancel`)).status).toBe(200)
    expect((await grant(b.body.grant.id)).status).toBe('cancelled')
    expect((await decide('owner', b.body.approvalRequestId)).status).toBe(409)
    const mine = (await sup.get('/mine')).body.grants as Array<{ status: string }>
    expect(mine.map((g) => g.status)).toEqual(expect.arrayContaining(['rejected', 'cancelled', 'revoked', 'expired']))
  })

  it('support has no standing access to a company that never approved: another company is unreachable', async () => {
    const created = await sup.post('/requests', { workspaceId: other.id, reason: 'Ticket 5', hours: 2 })
    expect(created.status).toBe(409)
    expect((await sup.get('/grants/11111111-1111-4111-8111-111111111111/diagnostics')).status).toBe(404)
  })
})
