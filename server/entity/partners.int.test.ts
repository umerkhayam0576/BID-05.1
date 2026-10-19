import request from 'supertest'
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, tokenFor, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let ownership: typeof import('../approvals/ownership')

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const inv = (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/entities/${t.id}/invitations${path}`).set(as(who, t)).send(body)
const listInv = (who: string, t: TestTenant = co) => request(app).get(`/api/entities/${t.id}/invitations`).set(as(who, t))
const accept = (token: string, bearerHeader: { Authorization: string }) => request(app).post(`/api/entities/invitations/${token}/accept`).set(bearerHeader).send({})
const decline = (token: string, bearerHeader: { Authorization: string }, reason?: string) => request(app).post(`/api/entities/invitations/${token}/decline`).set(bearerHeader).send({ reason })
// Another test file's worker can claim our job first, so after draining wait until none of this company's jobs is still running.
const drain = async (ms = 0) => {
  const summary = await queue.drain(new Date(Date.now() + ms))
  for (let i = 0; i < 40; i++) {
    const busy = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(and(eq(schema.jobs.workspaceId, co.id), eq(schema.jobs.status, 'running'))).limit(1)
    if (!busy.length) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return summary
}
const audit = async (t: TestTenant = co) => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${t.id}&limit=200`).set(as('owner', t))).body.logs as Array<{ action: string; correlationId: string | null }>)

let emailSeq = 0
async function newUser(email: string) {
  const [u] = await db.insert(schema.users).values({ email, displayName: email.split('@')[0] }).returning({ id: schema.users.id })
  return { id: u.id as string, headers: { Authorization: `Bearer ${tokenFor(u.id)}` } }
}
async function invite(body: Record<string, unknown> = {}) {
  const email = `partner${++emailSeq}-${randomBytes(3).toString('hex')}@example.test`
  const res = await inv('owner', '', { email, ...body })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return { email, id: res.body.invitation.id as string, token: res.body.invitation.token as string }
}

beforeAll(async () => {
  assertTestDatabase()
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  ownership = await import('../approvals/ownership')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('PartnerCo', { owner: 'OWNER', admin: 'ADMIN', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('PartnerOther', { boss: 'OWNER' })
})

describe('partner invitations', () => {
  it('only owners and admins can invite, and input is validated', async () => {
    const body = { email: 'x@example.test' }
    expect((await inv('ann', '', body)).status).toBe(403)
    expect((await inv('client1', '', body)).status).toBe(403)
    expect((await request(app).post(`/api/entities/${co.id}/invitations`).set(bearer(other.users.boss)).send(body)).status).toBe(403)
    expect((await inv('owner', '', { email: 'not-an-email' })).status).toBe(400)
    expect((await inv('owner', '', { email: 'a@example.test', role: 'owner' })).status).toBe(400)
    expect((await inv('owner', '', { email: 'a@example.test', ownershipPercent: 101 })).status).toBe(400)
    expect((await inv('owner', '', { email: 'a@example.test', ownershipPercent: 'lots' })).status).toBe(400)
    expect((await inv('owner', '', { email: 'a@example.test', ownershipPercent: '10.12345' })).status).toBe(400)
    expect((await listInv('ann')).status).toBe(403)
    expect((await request(app).get(`/api/entities/${co.id}/invitations`).set(bearer(other.users.boss))).status).toBe(403)
  })

  it('creates one pending invitation per address, refuses existing members, queues an email without storing the link in clear', async () => {
    const a = await invite({ ownershipPercent: 10, message: 'Welcome' })
    const dup = await inv('owner', '', { email: a.email.toUpperCase() })
    expect(dup.status).toBe(409)
    expect((await inv('owner', '', { email: (await db.select().from(schema.users).where(eq(schema.users.id, co.users.ann.id)))[0].email })).status).toBe(409)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `partner-invite-email:${a.id}:0`))
    expect(job).toBeTruthy()
    expect(JSON.stringify(job.payload)).not.toContain(a.token)
    const row = (await db.select().from(schema.entityInvitations).where(eq(schema.entityInvitations.id, a.id)))[0]
    expect(row.tokenHash).not.toBe(a.token)
    expect((await audit()).map((l) => l.action)).toContain('partner_invitation.created')
    expect((await listInv('admin')).body.invitations.map((i: { id: string }) => i.id)).toContain(a.id)
  })

  it('acceptance gives membership only: ownership stays at zero until an approved change', async () => {
    const a = await invite({ ownershipPercent: 25, profitSharePercent: 25 })
    const me = await newUser(a.email)
    const wrong = await newUser(`wrong-${randomBytes(3).toString('hex')}@example.test`)
    expect((await accept(a.token, wrong.headers)).status).toBe(403)
    const res = await accept(a.token, me.headers)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ accepted: true, ownershipPending: true })
    const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, me.id)))
    expect(m).toMatchObject({ status: 'active', role: 'member' })
    const [o] = await db.select().from(schema.entityOwnerships).where(and(eq(schema.entityOwnerships.workspaceId, co.id), eq(schema.entityOwnerships.userId, me.id)))
    expect(Number(o.ownershipPercent)).toBe(0)
    expect((await accept(a.token, me.headers)).status).toBe(409)
    expect((await listInv('owner')).body.invitations.find((i: { id: string }) => i.id === a.id).status).toBe('accepted')
    expect((await audit()).map((l) => l.action)).toContain('partner_invitation.accepted')
    expect((await request(app).get(`/api/workspace/context/${co.id}`).set(me.headers)).status).toBe(200)
  })

  it('only one of several simultaneous acceptances succeeds', async () => {
    const a = await invite()
    const me = await newUser(a.email)
    const results = await Promise.all(Array.from({ length: 5 }, () => accept(a.token, me.headers)))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    const members = await db.select().from(schema.memberships).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, me.id)))
    expect(members).toHaveLength(1)
  })

  it('the invitee can decline, and a declined invitation cannot then be accepted', async () => {
    const a = await invite()
    const me = await newUser(a.email)
    const wrong = await newUser(`nope-${randomBytes(3).toString('hex')}@example.test`)
    expect((await decline(a.token, wrong.headers)).status).toBe(403)
    expect((await decline(a.token, me.headers, 'Not interested')).status).toBe(200)
    expect((await accept(a.token, me.headers)).status).toBe(409)
    expect((await decline(a.token, me.headers)).status).toBe(409)
    const row = (await listInv('owner')).body.invitations.find((i: { id: string }) => i.id === a.id)
    expect(row).toMatchObject({ status: 'declined', declineReason: 'Not interested' })
    const note = ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as('owner'))).body.notifications as Array<{ title: string }>).map((n) => n.title)
    expect(note).toContain('A partner invitation was declined')
  })

  it('revoking stops it working; resending replaces the link and the old one dies', async () => {
    const a = await invite()
    const me = await newUser(a.email)
    expect((await inv('ann', `/${a.id}/revoke`)).status).toBe(403)
    expect((await inv('boss', `/${a.id}/revoke`, {}, other)).status).toBe(404)
    expect((await inv('owner', `/${a.id}/revoke`)).status).toBe(200)
    expect((await accept(a.token, me.headers)).status).toBe(409)
    expect((await inv('owner', `/${a.id}/revoke`)).status).toBe(404)
    expect((await inv('owner', `/${a.id}/resend`)).status).toBe(404)

    const b = await invite()
    const bob = await newUser(b.email)
    const again = await inv('owner', `/${b.id}/resend`)
    expect(again.status).toBe(200)
    expect(again.body.invitation.resendCount).toBe(1)
    expect(again.body.invitation.token).not.toBe(b.token)
    expect((await accept(b.token, bob.headers)).status).toBe(400)
    expect((await accept(again.body.invitation.token, bob.headers)).status).toBe(200)
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `partner-invite-email:${b.id}:1`))
    expect(jobs).toHaveLength(1)
  })

  it('an expired invitation cannot be accepted, shows as expired, and can be sent again', async () => {
    const a = await invite()
    const me = await newUser(a.email)
    await db.update(schema.entityInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.entityInvitations.id, a.id))
    expect((await listInv('owner')).body.invitations.find((i: { id: string }) => i.id === a.id).status).toBe('expired')
    expect((await accept(a.token, me.headers)).status).toBe(410)
    const again = await inv('owner', `/${a.id}/resend`)
    expect(again.status).toBe(200)
    expect((await accept(again.body.invitation.token, me.headers)).status).toBe(200)
  })

  it('an expired pending invitation does not block a new one to the same address', async () => {
    const a = await invite()
    await db.update(schema.entityInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.entityInvitations.id, a.id))
    const fresh = await inv('owner', '', { email: a.email })
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201)
  })
})

describe('ownership changes go through approval', () => {
  const today = () => new Date().toISOString().slice(0, 10)
  const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  const ownershipUrl = (t: TestTenant = co) => `/api/ownership-legal/${t.id}/ownership`
  const propose = (who: string, body: object, t: TestTenant = co) => request(app).post(`${ownershipUrl(t)}/change-requests`).set(as(who, t)).send(body)
  const split = (a: number | string, b: number | string) => [{ userId: co.users.owner.id, ownershipPercent: a }, { userId: co.users.admin.id, ownershipPercent: b }]
  const valid = (extra: object = {}) => ({ proposedOwnership: split(60, 40), effectiveDate: today(), reason: 'Admin joins as partner', ...extra })
  const view = async () => (await request(app).get(ownershipUrl()).set(as('owner'))).body
  const decide = (who: string, id: string, decision = 'approve', comment?: string) => request(app).post(`/api/approvals/requests/${id}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment })
  const state = async (id: string) => (await db.select().from(schema.ownershipChangeRequests).where(eq(schema.ownershipChangeRequests.id, id)))[0]

  it('is refused until a policy exists, and nothing is recorded', async () => {
    await db.insert(schema.entityOwnerships).values({ workspaceId: co.id, userId: co.users.owner.id, ownershipPercent: '100', profitSharePercent: '100', entityRole: 'owner', status: 'active' }).onConflictDoUpdate({ target: [schema.entityOwnerships.workspaceId, schema.entityOwnerships.userId], set: { ownershipPercent: '100', profitSharePercent: '100' } })
    const res = await propose('admin', valid())
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/No approval policy/)
    expect((await view()).changeRequests).toHaveLength(0)
    const pol = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'ownership_change', name: 'Ownership', mode: 'single', eligibleRoles: ['OWNER'], riskClass: 'critical' })
    expect(pol.status).toBe(201)
  })

  it('validates the split exactly, with no rounding tricks', async () => {
    const bad = async (body: object) => (await propose('admin', body)).status
    expect(await bad(valid({ proposedOwnership: split(60, 39.99) }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: split(60.01, 40) }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: [{ userId: co.users.owner.id, ownershipPercent: 33.33 }, { userId: co.users.admin.id, ownershipPercent: 33.33 }, { userId: co.users.ann.id, ownershipPercent: 33.33 }] }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: [...split(60, 40), { userId: co.users.owner.id, ownershipPercent: 0 }] }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: [{ userId: other.users.boss.id, ownershipPercent: 50 }, { userId: co.users.owner.id, ownershipPercent: 50 }] }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: [{ userId: co.users.client1.id, ownershipPercent: 50 }, { userId: co.users.owner.id, ownershipPercent: 50 }] }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: split(-10, 110) }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: split('abc', 100) }))).toBe(400)
    expect(await bad(valid({ proposedOwnership: [] }))).toBe(400)
    expect(await bad(valid({ effectiveDate: '2020-01-01' }))).toBe(400)
    expect(await bad(valid({ effectiveDate: 'soon' }))).toBe(400)
    expect(await bad(valid({ effectiveDate: undefined }))).toBe(400)
    expect(await bad(valid({ reason: '' }))).toBe(400)
    expect((await propose('ann', valid())).status).toBe(403)
    expect((await request(app).post(`${ownershipUrl()}/change-requests`).set(bearer(other.users.boss)).send(valid())).status).toBe(403)
    // Thirds that really do add to 100 are accepted: 33.3333 + 33.3333 + 33.3334.
    const thirds = await propose('admin', valid({ proposedOwnership: [{ userId: co.users.owner.id, ownershipPercent: '33.3333' }, { userId: co.users.admin.id, ownershipPercent: '33.3333' }, { userId: co.users.ann.id, ownershipPercent: '33.3334' }] }))
    expect(thirds.status, JSON.stringify(thirds.body)).toBe(201)
    expect((await decide('owner', thirds.body.approvalRequestId, 'reject', 'No')).status).toBe(200)
    expect((await state(thirds.body.changeRequest.id)).status).toBe('rejected')
  })

  it('changes nothing until approved; the proposer cannot approve; then it is applied once, with history and audit', async () => {
    const res = await propose('admin', valid())
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const { changeRequest, approvalRequestId } = res.body
    expect(changeRequest.status).toBe('pending')
    expect((await propose('admin', valid())).status).toBe(409)
    let v = await view()
    expect(v.owners.find((o: { userId: string }) => o.userId === co.users.owner.id).ownershipPercent).toMatch(/^100/)
    expect((await decide('admin', approvalRequestId)).status).toBe(403)
    expect((await decide('ann', approvalRequestId)).status).toBe(403)
    expect((await decide('owner', approvalRequestId)).body.request.state).toBe('approved')
    // Approved is not applied: the executor runs as a job.
    expect((await state(changeRequest.id)).status).toBe('pending')
    await drain()
    const after = await state(changeRequest.id)
    expect(after.status).toBe('applied')
    expect(after.appliedAt).not.toBeNull()
    v = await view()
    const pct = (id: string) => Number(v.owners.find((o: { userId: string }) => o.userId === id).ownershipPercent)
    expect([pct(co.users.owner.id), pct(co.users.admin.id)]).toEqual([60, 40])
    const history = v.history as Array<{ ownerUserId: string; status: string; effectiveTo: string | null; ownershipPercent: string }>
    expect(history.filter((h) => h.status === 'active')).toHaveLength(2)
    expect(history.filter((h) => h.status === 'superseded').length).toBeGreaterThanOrEqual(1)
    expect(await ownership.applyOwnershipChange(changeRequest.id)).toBe(false)
    const trail = await audit()
    expect(trail.filter((l) => l.correlationId === approvalRequestId).map((l) => l.action)).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved', 'approval.executed', 'ownership.change_applied']))
    const [approval] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalRequestId))
    expect(approval).toMatchObject({ state: 'approved', executionState: 'completed' })
  })

  it('a future-dated change is approved now and takes effect on its date, not before', async () => {
    const res = await propose('admin', valid({ proposedOwnership: split(50, 50), effectiveDate: plusDays(3) }))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    await decide('owner', res.body.approvalRequestId)
    await drain()
    expect((await state(res.body.changeRequest.id)).status).toBe('approved')
    expect(await ownership.applyDueOwnershipChanges(new Date())).toBe(0)
    let v = await view()
    expect(Number(v.owners.find((o: { userId: string }) => o.userId === co.users.owner.id).ownershipPercent)).toBe(60)
    expect((await propose('admin', valid({ proposedOwnership: split(70, 30) }))).status).toBe(409)
    expect(await ownership.applyDueOwnershipChanges(new Date(Date.now() + 4 * 86_400_000))).toBe(1)
    expect(await ownership.applyDueOwnershipChanges(new Date(Date.now() + 4 * 86_400_000))).toBe(0)
    v = await view()
    expect(Number(v.owners.find((o: { userId: string }) => o.userId === co.users.owner.id).ownershipPercent)).toBe(50)
    expect((await state(res.body.changeRequest.id)).status).toBe('applied')
  })

  it('a rejected or cancelled change records that and leaves ownership alone', async () => {
    const a = await propose('admin', valid({ proposedOwnership: split(10, 90) }))
    expect((await decide('owner', a.body.approvalRequestId, 'reject', 'Not agreed')).status).toBe(200)
    expect((await state(a.body.changeRequest.id)).status).toBe('rejected')
    const b = await propose('admin', valid({ proposedOwnership: split(10, 90) }))
    expect((await request(app).post(`${ownershipUrl()}/change-requests/${b.body.changeRequest.id}/cancel`).set(as('ann')).send({})).status).toBe(403)
    expect((await request(app).post(`${ownershipUrl()}/change-requests/${b.body.changeRequest.id}/cancel`).set(as('admin')).send({ reason: 'Changed my mind' })).status).toBe(200)
    expect((await state(b.body.changeRequest.id)).status).toBe('cancelled')
    expect((await request(app).post(`${ownershipUrl()}/change-requests/${b.body.changeRequest.id}/cancel`).set(as('admin')).send({})).status).toBe(409)
    const v = await view()
    expect(Number(v.owners.find((o: { userId: string }) => o.userId === co.users.owner.id).ownershipPercent)).toBe(50)
  })

  it('applying re-checks the split: someone who has left the company can no longer hold a share', async () => {
    const res = await propose('admin', valid({ proposedOwnership: split(80, 20), effectiveDate: plusDays(1) }))
    await decide('owner', res.body.approvalRequestId)
    await drain()
    await db.update(schema.memberships).set({ status: 'inactive' }).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, co.users.admin.id)))
    expect(await ownership.applyDueOwnershipChanges(new Date(Date.now() + 2 * 86_400_000))).toBe(0)
    expect((await state(res.body.changeRequest.id)).status).toBe('approved')
    await db.update(schema.memberships).set({ status: 'active' }).where(and(eq(schema.memberships.workspaceId, co.id), eq(schema.memberships.userId, co.users.admin.id)))
    expect(await ownership.applyDueOwnershipChanges(new Date(Date.now() + 2 * 86_400_000))).toBe(1)
  })
})
