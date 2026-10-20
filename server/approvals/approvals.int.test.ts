import request from 'supertest'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let engine: typeof import('./engine')

const W = () => `workspaceId=${co.id}`
const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const post = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/approvals${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/approvals${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const id = (who: string) => co.users[who].id
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()

let seq = 0
async function policy(body: Record<string, unknown>) {
  const res = await post('owner', '/policies', { name: `P${++seq}`, requestType: 'payment', riskClass: 'standard', currency: 'USD', ...body })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return res.body.policy
}
async function submit(who: string, body: Record<string, unknown> = {}) {
  const res = await post(who, '/requests', { requestType: 'payment', title: 'Pay supplier', amount: 100, currency: 'USD', ...body })
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
  return res.body.request as { id: string; state: string }
}
const decide = (who: string, requestId: string, decision = 'approve', extra: object = {}) => post(who, `/requests/${requestId}/decide`, { decision, comment: decision === 'approve' ? undefined : 'because', ...extra })
const row = async (requestId: string) => (await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, requestId)))[0]
const auditActions = async (requestId: string) => (await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.workspaceId, co.id), eq(schema.auditLogs.correlationId, requestId)))).map((r: { action: string }) => r.action)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  engine = await import('./engine')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ApprovalCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', hr: 'HR', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', dan: 'EMPLOYEE' })
  other = await createTenant('ApprovalOther', { boss: 'OWNER', worker: 'EMPLOYEE' })
})

describe('policies', () => {
  it('cannot submit anything while no policy covers it, and only governance managers write policies', async () => {
    const none = await post('ann', '/requests', { requestType: 'loan', title: 'Loan', amount: 5, currency: 'USD' })
    expect(none.status).toBe(409)
    expect(none.body.error).toMatch(/No approval policy/)
    expect((await post('ann', '/policies', { requestType: 'payment', name: 'x', mode: 'single', eligibleUserIds: [id('owner')] })).status).toBe(403)
    expect((await post('owner', '/policies', { requestType: 'payment', name: 'x', mode: 'single' })).status).toBe(400)
    expect((await post('owner', '/policies', { requestType: 'payment', name: 'x', mode: 'single', eligibleUserIds: [other.users.boss.id] })).status).toBe(400)
  })

  it('refuses silence-as-consent: continuing after a deadline is only for low-risk, pre-authorised policies', async () => {
    const bad = await post('owner', '/policies', { requestType: 'expense', name: 'c', mode: 'single', eligibleUserIds: [id('owner')], deadlineHours: 2, timeoutBehavior: 'continue', riskClass: 'standard' })
    expect(bad.status).toBe(400)
    const noAuth = await post('owner', '/policies', { requestType: 'expense', name: 'c', mode: 'single', eligibleUserIds: [id('owner')], deadlineHours: 2, timeoutBehavior: 'continue', riskClass: 'low' })
    expect(noAuth.status).toBe(400)
    expect((await post('owner', '/policies', { requestType: 'expense', name: 'c', mode: 'single', eligibleUserIds: [id('owner')], deadlineHours: 2, timeoutBehavior: 'continue', riskClass: 'low', preAuthorizedContinue: true })).status).toBe(201)
    await expect(db.insert(schema.approvalPolicies).values({ workspaceId: co.id, requestType: 'expense', name: 'raw', mode: 'single', riskClass: 'high', timeoutBehavior: 'continue', preAuthorizedContinue: true, createdByUserId: id('owner') })).rejects.toThrow()
  })

  it('versions instead of editing, and the most specific policy by amount wins', async () => {
    const v1 = await policy({ requestType: 'budget_change', name: 'Budget', mode: 'single', eligibleUserIds: [id('owner')] })
    const v2 = await policy({ requestType: 'budget_change', name: 'Budget', mode: 'single', eligibleUserIds: [id('admin')] })
    expect([v1.version, v2.version]).toEqual([1, 2])
    const active = (await get('owner', '/policies')).body.policies.filter((p: { name: string }) => p.name === 'Budget')
    expect(active).toHaveLength(1)
    await policy({ requestType: 'charity', name: 'Small', mode: 'single', eligibleUserIds: [id('fin')], amountMax: 500 })
    await policy({ requestType: 'charity', name: 'Large', mode: 'unanimous', eligibleUserIds: [id('owner'), id('admin')], amountMin: 500 })
    expect((await engine.selectPolicy(co.id, 'charity', 499.99, null, 'USD'))?.name).toBe('Small')
    expect((await engine.selectPolicy(co.id, 'charity', 500, null, 'USD'))?.name).toBe('Large')
    expect(await engine.selectPolicy(co.id, 'charity', null, null, 'USD')).toBeNull()
    // Limits written in USD never match a request in another currency.
    expect(await engine.selectPolicy(co.id, 'charity', 100, null, 'PKR')).toBeNull()
    expect(await engine.selectPolicy(co.id, 'charity', 100, null)).toBeNull()
  })
})

describe('voting modes', () => {
  it('single: one approval from an eligible person decides it; nobody else can vote', async () => {
    await policy({ mode: 'single', eligibleUserIds: [id('fin'), id('admin')] })
    const r = await submit('ann')
    expect((await decide('bob', r.id)).status).toBe(403)
    expect((await decide('fin', r.id)).body.request.state).toBe('approved')
    expect((await decide('admin', r.id)).status).toBe(409)
    expect(await auditActions(r.id)).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved_by', 'approval.approved']))
  })

  it('n_of_m needs distinct approvers and is not satisfied by one person twice', async () => {
    await policy({ requestType: 'hiring', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('fin'), id('admin'), id('hr')] })
    const r = await submit('ann', { requestType: 'hiring', amount: undefined, currency: undefined })
    expect((await decide('fin', r.id)).body.request.state).toBe('pending')
    expect((await decide('fin', r.id)).status).toBe(409)
    expect((await decide('hr', r.id)).body.request.state).toBe('approved')
  })

  it('majority and unanimous', async () => {
    await policy({ requestType: 'partner_distribution', name: 'maj', mode: 'majority', eligibleUserIds: [id('fin'), id('admin'), id('hr')] })
    const m = await submit('ann', { requestType: 'partner_distribution' })
    await decide('fin', m.id); expect((await row(m.id)).state).toBe('pending')
    await decide('admin', m.id); expect((await row(m.id)).state).toBe('approved')

    await policy({ requestType: 'other', name: 'una', mode: 'unanimous', eligibleUserIds: [id('fin'), id('admin')] })
    const u = await submit('ann', { requestType: 'other', amount: undefined, currency: undefined })
    await decide('fin', u.id); expect((await row(u.id)).state).toBe('pending')
    expect((await decide('admin', u.id, 'reject')).body.request.state).toBe('rejected')
  })

  it('rejection and revision requests need a reason; a rejection ends it as soon as approval is impossible', async () => {
    await policy({ requestType: 'policy_exception', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('fin'), id('admin')] })
    const r = await submit('ann', { requestType: 'policy_exception' })
    expect((await post('fin', `/requests/${r.id}/decide`, { decision: 'reject' })).status).toBe(400)
    expect((await decide('fin', r.id, 'request_revision')).body.request.state).toBe('needs_revision')
    expect((await decide('admin', r.id)).status).toBe(409)
  })

  it('sequential stages run in order and only the current stage can vote', async () => {
    await policy({ requestType: 'ownership_change', mode: 'sequential', stages: [{ name: 'Finance', userIds: [id('fin')], required: 1 }, { name: 'Owners', userIds: [id('owner'), id('admin')], required: 'all' }] })
    const r = await submit('ann', { requestType: 'ownership_change', amount: undefined, currency: undefined })
    expect((await decide('owner', r.id)).status).toBe(403)
    expect((await decide('fin', r.id)).body.request.currentStage).toBe(1)
    expect((await decide('fin', r.id)).status).toBe(403)
    await decide('owner', r.id); expect((await row(r.id)).state).toBe('pending')
    expect((await decide('admin', r.id)).body.request.state).toBe('approved')
  })
})

describe('separation of duties', () => {
  it('the requester and the beneficiary cannot approve, and a request nobody else could approve is refused up front', async () => {
    await policy({ requestType: 'charity', name: 'sod', mode: 'single', eligibleUserIds: [id('ann'), id('fin'), id('owner')], amountMin: 1000 })
    const r = await submit('ann', { requestType: 'charity', amount: 2000, beneficiaryUserId: id('fin') })
    expect((await row(r.id)).state).toBe('pending')
    expect((await decide('ann', r.id)).status).toBe(403)
    expect((await decide('fin', r.id)).status).toBe(403)
    expect((await decide('owner', r.id)).body.request.state).toBe('approved')
    await policy({ requestType: 'loan', name: 'solo', mode: 'single', eligibleUserIds: [id('owner')] })
    const refused = await post('owner', '/requests', { requestType: 'loan', title: 'Own loan', amount: 5, currency: 'USD' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatch(/nobody is eligible/)
  })

  it('the owner cannot bypass a multi-party rule', async () => {
    await policy({ requestType: 'payment', name: 'twoparty', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('owner'), id('admin')], amountMin: 10000 })
    const own = await post('owner', '/requests', { requestType: 'payment', title: 'Owner pays self', amount: 20000, currency: 'USD' })
    expect(own.status).toBe(409)
    const r = await submit('ann', { amount: 20000 })
    expect((await decide('owner', r.id)).body.request.state).toBe('pending')
    expect((await post('owner', `/requests/${r.id}/retry-execution`)).status).toBe(409)
    expect((await decide('owner', r.id)).status).toBe(409)
    expect((await decide('admin', r.id)).body.request.state).toBe('approved')
  })

  it('requests cannot be filed in someone else\'s name', async () => {
    const r = await submit('bob', { requesterUserId: id('ann') })
    expect((await row(r.id)).requesterUserId).toBe(id('bob'))
  })
})

describe('races, idempotency and policy snapshots', () => {
  it('simultaneous approvals by the same person count once; simultaneous different approvers all count', async () => {
    await policy({ requestType: 'expense', name: 'race', mode: 'n_of_m', requiredCount: 3, eligibleUserIds: [id('fin'), id('admin'), id('hr'), id('owner')], amountMin: 600 })
    const r = await submit('ann', { requestType: 'expense', amount: 700 })
    const same = await Promise.all([decide('fin', r.id), decide('fin', r.id), decide('fin', r.id)])
    expect(same.filter((x) => x.status === 200)).toHaveLength(1)
    await Promise.all([decide('admin', r.id), decide('hr', r.id)])
    const votes = await db.select().from(schema.approvalDecisions).where(eq(schema.approvalDecisions.requestId, r.id))
    expect(votes).toHaveLength(3)
    expect((await row(r.id)).state).toBe('approved')
  })

  it('a repeated submission with the same idempotency key is the same request', async () => {
    const a = await post('ann', '/requests', { requestType: 'expense', title: 'Once', amount: 5, currency: 'USD', idempotencyKey: 'k-1' })
    const b = await post('ann', '/requests', { requestType: 'expense', title: 'Once', amount: 5, currency: 'USD', idempotencyKey: 'k-1' })
    expect(a.status).toBe(201); expect(b.status).toBe(200)
    expect(b.body.request.id).toBe(a.body.request.id)
    expect(b.body.replayed).toBe(true)
  })

  it('the policy in force at submission governs, even if the policy changes afterwards', async () => {
    await policy({ requestType: 'hiring', name: 'Snap', mode: 'single', eligibleUserIds: [id('fin')], amountMin: 1 })
    const r = await submit('ann', { requestType: 'hiring', amount: 50 })
    await policy({ requestType: 'hiring', name: 'Snap', mode: 'single', eligibleUserIds: [id('admin')], amountMin: 1 })
    expect((await decide('admin', r.id)).status).toBe(403)
    expect((await decide('fin', r.id)).body.request.state).toBe('approved')
    const fresh = await submit('ann', { requestType: 'hiring', amount: 50 })
    expect((await decide('fin', fresh.id)).status).toBe(403)
  })

  it('an approver who has lost the role since submission can no longer decide', async () => {
    await policy({ requestType: 'other', name: 'byrole', mode: 'single', eligibleRoles: ['HR'], amountMin: 7 })
    const r = await submit('ann', { requestType: 'other', amount: 9 })
    const [hrRole] = await db.select().from(schema.roles).where(and(eq(schema.roles.workspaceId, co.id), eq(schema.roles.code, 'HR')))
    await db.update(schema.userRoles).set({ status: 'inactive' }).where(and(eq(schema.userRoles.workspaceId, co.id), eq(schema.userRoles.userId, id('hr')), eq(schema.userRoles.roleId, hrRole.id)))
    expect((await decide('hr', r.id)).status).toBe(403)
    await db.update(schema.userRoles).set({ status: 'active' }).where(and(eq(schema.userRoles.workspaceId, co.id), eq(schema.userRoles.userId, id('hr'))))
  })
})

describe('delegation and absence', () => {
  let rid: string
  it('a delegate cannot act until they accept, acts under their own identity, and gets one vote', async () => {
    await policy({ requestType: 'budget_change', name: 'deleg', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('fin'), id('admin')], amountMin: 3 })
    rid = (await submit('ann', { requestType: 'budget_change', amount: 4 })).id
    const offer = await post('fin', '/delegations', { delegateUserId: id('bob'), startsAt: hours(-1), endsAt: hours(48), requestTypes: ['budget_change'], maxAmount: 1000 })
    expect(offer.status).toBe(201)
    expect((await decide('bob', rid)).status).toBe(403)
    expect((await post('cat', `/delegations/${offer.body.delegation.id}/accept`)).status).toBe(404)
    expect((await post('bob', `/delegations/${offer.body.delegation.id}/accept`)).status).toBe(200)
    const inbox = (await get('bob', '/requests?scope=inbox')).body.requests
    expect(inbox.map((x: { id: string }) => x.id)).toContain(rid)
    const detail = (await get('bob', `/requests/${rid}`)).body
    expect(detail.youCanDecide.onBehalfOf).toBe(id('fin'))
    const voted = await decide('bob', rid)
    expect(voted.status).toBe(200)
    const [vote] = await db.select().from(schema.approvalDecisions).where(eq(schema.approvalDecisions.requestId, rid))
    expect(vote).toMatchObject({ actorUserId: id('bob'), slotUserId: id('fin') })
    expect((await decide('fin', rid)).status).toBe(409)
    expect((await decide('bob', rid)).status).toBe(409)
    expect((await get('owner', `/requests/${rid}`)).body.decisions[0]).toMatchObject({ byName: 'bob', onBehalfOfName: 'fin', viaDelegation: true })
  })

  it('respects scope, window and revocation', async () => {
    const big = (await submit('ann', { requestType: 'budget_change', amount: 5000 })).id
    expect((await decide('bob', big)).status).toBe(403)
    const d = (await get('fin', '/delegations')).body.given[0]
    expect((await post('ann', `/delegations/${d.id}/revoke`)).status).toBe(403)
    expect((await post('fin', `/delegations/${d.id}/revoke`)).status).toBe(200)
    const small = (await submit('ann', { requestType: 'budget_change', amount: 4 })).id
    expect((await decide('bob', small)).status).toBe(403)
    const past = await post('admin', '/delegations', { delegateUserId: id('cat'), startsAt: hours(-5), endsAt: hours(-1) })
    await post('cat', `/delegations/${past.body.delegation.id}/accept`)
    expect((await decide('cat', small)).status).toBe(403)
    expect((await post('admin', '/delegations', { delegateUserId: id('admin'), startsAt: hours(1), endsAt: hours(2) })).status).toBe(400)
    expect((await post('admin', '/delegations', { delegateUserId: id('cat'), startsAt: hours(1), endsAt: hours(24 * 100) })).status).toBe(400)
  })

  it('an absence does not lower the number of approvals needed', async () => {
    await post('admin', '/absences', { startsAt: hours(-1), endsAt: hours(24) })
    const r = (await submit('ann', { requestType: 'budget_change', amount: 4 })).id
    await decide('fin', r)
    expect((await row(r)).state).toBe('pending')
    const detail = (await get('fin', `/requests/${r}`)).body
    expect(detail.stages[0].approvers.find((a: { userId: string }) => a.userId === id('admin')).unavailable).toBe(true)
    const mine = (await get('admin', '/absences')).body.absences
    expect((await request(app).delete(`/api/approvals/absences/${mine[0].id}?${W()}`).set(as('ann'))).status).toBe(404)
  })
})

describe('deadlines never turn silence into approval', () => {
  const past = async (requestId: string, h = 1) => db.update(schema.approvalRequests).set({ deadlineAt: new Date(Date.now() - h * 3_600_000) }).where(eq(schema.approvalRequests.id, requestId))

  it('reminds, escalates to backups once, and then expires without approving or executing', async () => {
    await policy({ requestType: 'payment', name: 'timed', mode: 'single', eligibleUserIds: [id('fin')], backupUserIds: [id('hr')], escalationUserIds: [id('owner')], deadlineHours: 4, reminderHoursBefore: [2], timeoutBehavior: 'escalate', amountMin: 777 })
    const r = (await submit('ann', { amount: 800 })).id
    const [req0] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, r))
    const soon = new Date(req0.deadlineAt!.getTime() - 3_600_000)
    await engine.processDeadlines(soon)
    expect((await row(r)).policySnapshot).toMatchObject({ remindersSent: [2], escalated: false })
    expect((await row(r)).state).toBe('pending')
    const again = await engine.processDeadlines(soon)
    expect((await row(r)).policySnapshot).toMatchObject({ remindersSent: [2] })
    expect(again.reminded).toBe(0)
    const after = new Date(req0.deadlineAt!.getTime() + 60_000)
    await engine.processDeadlines(after)
    expect((await row(r)).policySnapshot).toMatchObject({ escalated: true })
    const escalated = await row(r)
    expect(escalated.state).toBe('pending')
    expect(escalated.escalatedAt).not.toBeNull()
    expect(await db.select().from(schema.approvalDecisions).where(eq(schema.approvalDecisions.requestId, r))).toHaveLength(0)
    // The backup can now decide; but here the deadline passes again first.
    const later = new Date(escalated.deadlineAt!.getTime() + 60_000)
    await engine.processDeadlines(later)
    const done = await row(r)
    expect(done).toMatchObject({ state: 'expired', executionState: 'not_started', approvalBasis: null })
    expect((await decide('hr', r)).status).toBe(409)
    expect(await auditActions(r)).toEqual(expect.arrayContaining(['approval.escalated', 'approval.expired']))
    const trail = (await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.correlationId, r), eq(schema.auditLogs.action, 'approval.expired'))))[0]
    expect(trail).toMatchObject({ source: 'automation', actorUserId: null })
    expect(trail.reason).toMatch(/timed/)
  })

  it('a backup added by escalation can approve', async () => {
    const r = (await submit('ann', { amount: 800 })).id
    await past(r)
    await engine.processDeadlines()
    expect((await decide('hr', r)).body.request.state).toBe('approved')
  })

  it('a low-risk pre-authorised policy continues as "policy continuation", never as a vote', async () => {
    await policy({ requestType: 'expense', name: 'routine', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('fin'), id('admin'), id('hr')], deadlineHours: 2, timeoutBehavior: 'continue', riskClass: 'low', preAuthorizedContinue: true, continueMinApprovals: 1, amountMin: 0.5, amountMax: 50 })
    const none = (await submit('ann', { requestType: 'expense', amount: 10 })).id
    await past(none)
    expect(await engine.processDeadlines()).toMatchObject({ continued: 0 })
    expect((await row(none)).state).toBe('pending')
    const one = (await submit('ann', { requestType: 'expense', amount: 10 })).id
    await decide('fin', one)
    await past(one)
    await engine.processDeadlines()
    const done = await row(one)
    expect(done).toMatchObject({ state: 'approved', approvalBasis: 'policy_continuation' })
    expect(await db.select().from(schema.approvalDecisions).where(eq(schema.approvalDecisions.requestId, one))).toHaveLength(1)
    expect(await auditActions(one)).toContain('approval.policy_continuation')
  })
})

describe('approval is not execution', () => {
  it('runs the registered action once after approval, even if it is triggered repeatedly or fails first', async () => {
    let calls = 0; let failNext = true
    engine.registerExecutor('donation_test', async () => { calls++ })
    engine.registerExecutor('other', async () => { calls++; if (failNext) { failNext = false; throw new Error('bank unavailable') } return { note: 'done' } })
    await policy({ requestType: 'other', name: 'exec', mode: 'single', eligibleUserIds: [id('fin')], amountMin: 12345 })
    const r = (await submit('ann', { requestType: 'other', amount: 20000 })).id
    expect(calls).toBe(0)
    expect((await row(r)).executionState).toBe('not_started')
    await decide('fin', r)
    expect((await row(r))).toMatchObject({ state: 'approved', executionState: 'not_started' })
    const { claimNextJob } = await import('../jobs/queue').catch(() => ({ claimNextJob: undefined })) as { claimNextJob?: unknown }
    void claimNextJob
    await expect(engine.runExecution(r)).rejects.toThrow('bank unavailable')
    expect((await row(r))).toMatchObject({ executionState: 'failed', executionNote: 'bank unavailable' })
    expect((await post('ann', `/requests/${r}/retry-execution`)).status).toBe(403)
    const retry = await post('owner', `/requests/${r}/retry-execution`)
    expect(retry.status).toBe(200)
    expect(retry.body.request).toMatchObject({ executionState: 'completed', executionNote: 'done' })
    expect(await engine.runExecution(r)).toBeNull()
    await Promise.all([engine.runExecution(r), engine.runExecution(r)])
    expect(calls).toBe(2)
    expect(await auditActions(r)).toEqual(expect.arrayContaining(['approval.execution_failed', 'approval.executed']))
  })

  it('a pending, rejected or cancelled request can never execute, and the database forbids it', async () => {
    await policy({ requestType: 'other', name: 'never', mode: 'single', eligibleUserIds: [id('fin')], amountMin: 1, amountMax: 12345 })
    const r = (await submit('ann', { requestType: 'other', amount: 5 })).id
    expect(await engine.runExecution(r)).toBeNull()
    await expect(db.update(schema.approvalRequests).set({ executionState: 'completed' }).where(eq(schema.approvalRequests.id, r))).rejects.toThrow()
    expect((await post('bob', `/requests/${r}/cancel`)).status).toBe(403)
    expect((await post('ann', `/requests/${r}/cancel`, { reason: 'changed my mind' })).status).toBe(200)
    expect((await decide('fin', r)).status).toBe(409)
    expect((await post('ann', `/requests/${r}/cancel`)).status).toBe(409)
  })
})

describe('visibility and tenant isolation', () => {
  it('people see only requests they are involved in; governance managers see all; other companies see nothing', async () => {
    await policy({ requestType: 'hiring', name: 'vis', mode: 'single', eligibleUserIds: [id('fin')], amountMin: 99999 })
    const r = (await submit('ann', { requestType: 'hiring', amount: 100000 })).id
    expect((await get('ann', `/requests/${r}`)).status).toBe(200)
    expect((await get('fin', `/requests/${r}`)).status).toBe(200)
    expect((await get('owner', `/requests/${r}`)).status).toBe(200)
    expect((await get('cat', `/requests/${r}`)).status).toBe(404)
    expect((await get('boss', `/requests/${r}`, other)).status).toBe(404)
    expect((await request(app).get(`/api/approvals/requests/${r}?workspaceId=${other.id}`).set(as('boss', other))).status).toBe(404)
    expect((await request(app).get(`/api/approvals/requests/${r}?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await get('cat', '/requests?scope=all')).status).toBe(403)
    const all = (await get('owner', '/requests?scope=all&limit=200')).body.requests
    expect(all.length).toBeGreaterThan(5)
    expect(all.every((x: { workspaceId: string }) => x.workspaceId === co.id)).toBe(true)
    expect((await get('boss', '/requests?scope=all', other)).body.requests).toHaveLength(0)
    expect((await post('boss', `/requests/${r}/decide`, { decision: 'approve' }, other)).status).toBe(404)
    expect((await request(app).get('/api/approvals/requests')).status).toBe(401)
    const mine = (await get('ann', '/requests')).body.requests
    expect(mine.every((x: { requesterUserId: string }) => x.requesterUserId === id('ann'))).toBe(true)
  })

  it('clients cannot use the approval screens', async () => {
    const t = await createTenant('ApprovalClientCo', { owner: 'OWNER', client: 'CLIENT' })
    expect((await get('client', '/requests', t)).status).toBe(403)
  })
})

describe('a requester who the policy allows to decide', () => {
  it('sees the request in their inbox and can decide it', async () => {
    const t = await createTenant('SelfApproveCo', { owner: 'OWNER' })
    const owner = t.users.owner.id
    expect((await post('owner', '/policies', { name: 'Self', requestType: 'expense', riskClass: 'standard', currency: 'USD', mode: 'single', eligibleUserIds: [owner], allowRequesterApprove: true }, t)).status).toBe(201)
    const own = (await post('owner', '/requests', { requestType: 'expense', title: 'Own expense', amount: 10, currency: 'USD' }, t)).body.request as { id: string }
    const inbox = (await get('owner', '/requests?scope=inbox', t)).body.requests as Array<{ id: string }>
    expect(inbox.some((r) => r.id === own.id)).toBe(true)
    expect((await get('owner', `/requests/${own.id}`, t)).body.youCanDecide).toBeTruthy()
    expect((await post('owner', `/requests/${own.id}/decide`, { decision: 'approve' }, t)).status).toBe(200)
  })
})
