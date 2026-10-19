import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let alpha: TestTenant
let beta: TestTenant
let gamma: TestTenant
let groupId: string

const month = new Date().toISOString().slice(0, 7)
const as = (tenant: TestTenant, who: string) => bearer(tenant.users[who])

const overview = (who: ReturnType<typeof bearer>, id = groupId) => request(app).get(`/api/groups/${id}/overview`).set(who)
const audit = async (tenant: TestTenant, query = '') =>
  ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${tenant.id}&limit=100${query}`).set(as(tenant, 'owner'))).body.logs as Array<{ action: string; actorUserId: string }>)

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  // The same person (holder) owns Alpha and Beta; Gamma is an unrelated company.
  alpha = await createTenant('GroupAlpha', { owner: 'OWNER', finance: 'FINANCE', worker: 'EMPLOYEE', hr: 'HR' })
  beta = await createTenant('GroupBeta', { owner: 'OWNER', worker: 'EMPLOYEE' })
  gamma = await createTenant('GroupGamma', { owner: 'OWNER' })
  await createEmployee(alpha, 'worker', { name: 'Alpha Worker', compensation: { month, amount: '2000.00', currency: 'USD' } })
  await createEmployee(beta, 'worker', { name: 'Beta Worker' })

  // Alpha: a USD account with money, an EUR account, an overdue invoice, an income entry.
  const usd = (await request(app).post('/api/finance/company/accounts').set(as(alpha, 'owner')).send({ workspaceId: alpha.id, name: 'USD', openingBalance: 1000 })).body.id
  await request(app).post('/api/finance/company/accounts').set(as(alpha, 'owner')).send({ workspaceId: alpha.id, name: 'EUR', openingBalance: 500, currency: 'EUR' })
  await request(app).post('/api/finance/company/transactions').set(as(alpha, 'owner')).send({ workspaceId: alpha.id, accountId: usd, transactionType: 'income', amount: 200, description: 'sale' })
  await request(app).post('/api/finance/company/invoices').set(as(alpha, 'owner')).send({ workspaceId: alpha.id, invoiceNumber: `GA-${Date.now()}`, issueDate: '2025-01-01', dueDate: '2025-02-01', amount: 300, client: 'C', project: 'P' })
  const payrollRun = await request(app).post('/api/workspace/hr/payroll-runs').set(as(alpha, 'finance')).send({ workspaceId: alpha.id, month, currency: 'USD' })
  expect(payrollRun.status).toBe(201)
  // Beta: one account in USD.
  await request(app).post('/api/finance/company/accounts').set(as(beta, 'owner')).send({ workspaceId: beta.id, name: 'Beta USD', openingBalance: 4000 })
})

describe('creating a group', () => {
  it('requires sign-in; the creator becomes group owner', async () => {
    expect((await request(app).post('/api/groups').send({ name: 'x' })).status).toBe(401)
    expect((await request(app).post('/api/groups').set(as(alpha, 'owner')).send({ name: '  ' })).status).toBe(400)
    const created = await request(app).post('/api/groups').set(as(alpha, 'owner')).send({ name: 'Holdings' })
    expect(created.status).toBe(201)
    groupId = created.body.id
    const mine = await request(app).get('/api/groups').set(as(alpha, 'owner'))
    expect(mine.body.groups).toEqual([{ id: groupId, name: 'Holdings', role: 'group_owner' }])
  })

  it('strangers cannot see or use the group; it looks like it does not exist', async () => {
    expect((await request(app).get(`/api/groups/${groupId}`).set(as(gamma, 'owner'))).status).toBe(404)
    expect((await overview(as(gamma, 'owner'))).status).toBe(404)
    expect((await request(app).post(`/api/groups/${groupId}/companies`).set(as(gamma, 'owner')).send({ workspaceId: gamma.id })).status).toBe(404)
    expect((await request(app).get('/api/groups/not-a-uuid').set(as(alpha, 'owner'))).status).toBe(404)
    expect((await request(app).get('/api/groups').set(as(gamma, 'owner'))).body.groups).toEqual([])
  })
})

describe('consent: a group only sees companies whose owner agreed', () => {
  it('has no companies until they are linked', async () => {
    const empty = await overview(as(alpha, 'owner'))
    expect(empty.status).toBe(200)
    expect(empty.body.companies).toEqual([])
    expect(empty.body.totals.companies).toBe(0)
  })

  it('a company owner links their own company directly; the grant is recorded in that company\'s audit trail', async () => {
    const linked = await request(app).post(`/api/groups/${groupId}/companies`).set(as(alpha, 'owner')).send({ workspaceId: alpha.id })
    expect(linked.status).toBe(201)
    expect(linked.body.status).toBe('active')
    expect((await audit(alpha)).some((l) => l.action === 'group.access_granted')).toBe(true)
    expect((await request(app).post(`/api/groups/${groupId}/companies`).set(as(alpha, 'owner')).send({ workspaceId: alpha.id })).status).toBe(409)
  })

  it('the second company needs its own owner; a non-owner request stays pending and only the owner can approve', async () => {
    const { db } = await import('../db')
    const { users } = await import('../db/app-schema')
    const { eq } = await import('drizzle-orm')
    const [gammaOwner] = await db.select({ email: users.email }).from(users).where(eq(users.id, gamma.users.owner.id))
    const add = await request(app).post(`/api/groups/${groupId}/members`).set(as(alpha, 'owner')).send({ email: gammaOwner.email, role: 'group_admin' })
    expect(add.status).toBe(201)

    // The group admin (Gamma's owner) asks to link Beta, which they do not own.
    const requested = await request(app).post(`/api/groups/${groupId}/companies`).set(as(gamma, 'owner')).send({ workspaceId: beta.id })
    expect(requested.status).toBe(201)
    expect(requested.body.status).toBe('pending')
    const linkId = requested.body.linkId as string

    const before = await overview(as(alpha, 'owner'))
    expect(before.body.companies.map((c: { name: string }) => c.name)).toEqual(['GroupAlpha'])

    // Beta's owner was notified, can see the pending request, and nobody else can approve it.
    const notified = await request(app).get(`/api/comms/notifications?workspaceId=${beta.id}`).set(as(beta, 'owner'))
    expect(notified.body.notifications.some((n: { entityType: string; entityId: string }) => n.entityType === 'group_link' && n.entityId === linkId)).toBe(true)
    expect((await request(app).post(`/api/groups/links/${linkId}/approve`).set(as(beta, 'worker'))).status).toBe(404)
    expect((await request(app).post(`/api/groups/links/${linkId}/approve`).set(as(gamma, 'owner'))).status).toBe(404)
    expect((await request(app).post(`/api/groups/links/${linkId}/approve`).set(as(beta, 'owner'))).status).toBe(200)
    expect((await request(app).post(`/api/groups/links/${linkId}/approve`).set(as(beta, 'owner'))).status).toBe(409)

    const after = await overview(as(alpha, 'owner'))
    expect(after.body.companies.map((c: { name: string }) => c.name).sort()).toEqual(['GroupAlpha', 'GroupBeta'])
    expect((await audit(beta)).some((l) => l.action === 'group.access_requested')).toBe(true)
    expect((await audit(beta)).some((l) => l.action === 'group.access_granted')).toBe(true)
  })

  it('cannot link a company that does not exist', async () => {
    expect((await request(app).post(`/api/groups/${groupId}/companies`).set(as(alpha, 'owner')).send({ workspaceId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404)
  })
})

describe('the overview', () => {
  it('reports each company separately, per currency, and never mixes or converts them', async () => {
    const res = await overview(as(alpha, 'owner'))
    expect(res.status).toBe(200)
    const a = res.body.companies.find((c: { name: string }) => c.name === 'GroupAlpha')
    const b = res.body.companies.find((c: { name: string }) => c.name === 'GroupBeta')
    expect(a.cash).toEqual({ USD: '1200.00', EUR: '500.00' })
    expect(b.cash).toEqual({ USD: '4000.00' })
    expect(a.headcount).toBe(1)
    expect(a.receivables.outstanding).toEqual({ USD: '300.00' })
    expect(a.receivables.overdue).toEqual({ USD: '300.00' })
    expect(a.receivables.overdueCount).toBe(1)
    expect(a.income30d).toEqual({ USD: '200.00' })
    expect(res.body.totals.cash).toEqual({ USD: '5200.00', EUR: '500.00' })
    expect(res.body.totals.companies).toBe(2)
    expect(res.body.totals.headcount).toBe(2)
    expect(res.body.notes.join(' ')).toMatch(/never converted/)
  })

  it('shows payroll totals to owners and admins only, and never names or salaries of people', async () => {
    const res = await overview(as(alpha, 'owner'))
    const a = res.body.companies.find((c: { name: string }) => c.name === 'GroupAlpha')
    expect(a.payroll.openRuns).toBe(1)
    expect(JSON.stringify(res.body)).not.toMatch(/Alpha Worker|Beta Worker|2000/)
  })

  it('a viewer sees the overview without payroll', async () => {
    const { db } = await import('../db')
    const { users } = await import('../db/app-schema')
    const { eq } = await import('drizzle-orm')
    const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, beta.users.worker.id))
    expect((await request(app).post(`/api/groups/${groupId}/members`).set(as(alpha, 'owner')).send({ email: row.email, role: 'group_viewer' })).status).toBe(201)
    const res = await overview(as(beta, 'worker'))
    expect(res.status).toBe(200)
    expect(res.body.companies.every((c: Record<string, unknown>) => c.payroll === undefined)).toBe(true)
    // A viewer cannot manage the group.
    expect((await request(app).post(`/api/groups/${groupId}/companies`).set(as(beta, 'worker')).send({ workspaceId: beta.id })).status).toBe(403)
    expect((await request(app).post(`/api/groups/${groupId}/members`).set(as(beta, 'worker')).send({ email: row.email, role: 'group_owner' })).status).toBe(403)
  })

  it('every view is written to each company\'s own audit trail, once per viewer per 10 minutes', async () => {
    await overview(as(alpha, 'owner'))
    await overview(as(alpha, 'owner'))
    const views = (await audit(alpha)).filter((l) => l.action === 'group.overview_viewed' && l.actorUserId === alpha.users.owner.id)
    expect(views).toHaveLength(1)
    expect((await audit(beta)).some((l) => l.action === 'group.overview_viewed')).toBe(true)
    expect((await audit(gamma)).some((l) => l.action === 'group.overview_viewed')).toBe(false)
  })

  it('group membership grants no access inside the companies themselves', async () => {
    // Gamma's owner is a group admin, but is not a member of Alpha or Beta.
    expect((await request(app).get(`/api/workspace/employees?workspaceId=${alpha.id}`).set(as(gamma, 'owner'))).status).toBe(403)
    expect((await request(app).get(`/api/finance/company/dashboard?workspaceId=${beta.id}`).set(as(gamma, 'owner'))).status).toBe(403)
    expect((await request(app).get(`/api/comms/summary?workspaceId=${alpha.id}`).set(as(gamma, 'owner'))).status).toBe(403)
  })
})

describe('withdrawing consent', () => {
  it('only the company owner (or a group owner) sees and revokes links; companies see who can view them', async () => {
    expect((await request(app).get(`/api/groups/company-links?workspaceId=${beta.id}`).set(as(beta, 'worker'))).status).toBe(403)
    const links = await request(app).get(`/api/groups/company-links?workspaceId=${beta.id}`).set(as(beta, 'owner'))
    expect(links.status).toBe(200)
    expect(links.body.links).toHaveLength(1)
    expect(links.body.links[0].groupName).toBe('Holdings')
    const linkId = links.body.links[0].linkId as string

    expect((await request(app).post(`/api/groups/links/${linkId}/revoke`).set(as(beta, 'worker'))).status).toBe(404)
    expect((await request(app).post(`/api/groups/links/${linkId}/revoke`).set(as(beta, 'owner'))).status).toBe(200)
    expect((await request(app).post(`/api/groups/links/${linkId}/revoke`).set(as(beta, 'owner'))).status).toBe(409)

    const res = await overview(as(alpha, 'owner'))
    expect(res.body.companies.map((c: { name: string }) => c.name)).toEqual(['GroupAlpha'])
    expect((await audit(beta)).some((l) => l.action === 'group.access_revoked')).toBe(true)
  })

  it('after the company withdrew access, a group admin can only send a fresh request; nothing is visible until the owner approves', async () => {
    const again = await request(app).post(`/api/groups/${groupId}/companies`).set(as(gamma, 'owner')).send({ workspaceId: beta.id })
    expect(again.status).toBe(201)
    expect(again.body.status).toBe('pending')
    expect((await overview(as(alpha, 'owner'))).body.companies.map((c: { name: string }) => c.name)).toEqual(['GroupAlpha'])
    expect((await request(app).post(`/api/groups/links/${again.body.linkId}/approve`).set(as(beta, 'owner'))).status).toBe(200)
    expect((await overview(as(alpha, 'owner'))).body.companies.map((c: { name: string }) => c.name).sort()).toEqual(['GroupAlpha', 'GroupBeta'])
  })
})

describe('keeping a group owner', () => {
  it('the last owner cannot be removed', async () => {
    const res = await request(app).delete(`/api/groups/${groupId}/members/${alpha.users.owner.id}`).set(as(alpha, 'owner'))
    expect(res.status).toBe(409)
  })
  it('an owner can remove other members', async () => {
    const res = await request(app).delete(`/api/groups/${groupId}/members/${beta.users.worker.id}`).set(as(alpha, 'owner'))
    expect(res.status).toBe(200)
    expect((await overview(as(beta, 'worker'))).status).toBe(404)
  })
})
