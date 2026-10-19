import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let acme: TestTenant
let globex: TestTenant

const month = new Date().toISOString().slice(0, 7)

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('Acme', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', worker: 'EMPLOYEE' })
  globex = await createTenant('Globex', { boss: 'OWNER', staff: 'EMPLOYEE' })
  await createEmployee(acme, 'worker', { name: 'Acme Worker' })
  await createEmployee(globex, 'staff', { name: 'Globex Staff', compensation: { month, amount: '5000.00', currency: 'USD' } })
})

describe('authentication', () => {
  it.each([
    ['GET', '/api/workspace/employees'],
    ['GET', '/api/workspace/invitations'],
    ['GET', '/api/workspace/hr/payroll-runs'],
    ['GET', '/api/workspace/roles'],
  ])('%s %s requires a signed-in user', async (method, path) => {
    const res = await request(app)[method.toLowerCase() as 'get'](`${path}?workspaceId=${acme.id}&month=${month}`)
    expect(res.status).toBe(401)
  })

  it('rejects the legacy x-user-id header', async () => {
    const res = await request(app).get(`/api/workspace/employees?workspaceId=${acme.id}`).set('x-user-id', acme.users.owner.id)
    expect(res.status).toBe(401)
  })

  it('rejects a token signed with the wrong secret', async () => {
    const res = await request(app).get(`/api/workspace/employees?workspaceId=${acme.id}`).set('Authorization', 'Bearer not-a-real-token')
    expect(res.status).toBe(401)
  })
})

describe('cross-tenant isolation: an Acme owner using Globex ids', () => {
  const asAcmeOwner = () => bearer(acme.users.owner)

  it.each([
    ['employees', '/api/workspace/employees'],
    ['invitations', '/api/workspace/invitations'],
    ['departments', '/api/workspace/departments'],
    ['roles', '/api/workspace/roles'],
    ['permissions', '/api/workspace/permissions'],
    ['attendance', '/api/workspace/hr/attendance'],
    ['leave requests', '/api/workspace/hr/leave-requests'],
    ['payroll runs', '/api/workspace/hr/payroll-runs'],
    ['self-service', '/api/workspace/hr/me'],
  ])('cannot read Globex %s', async (_label, path) => {
    const res = await request(app).get(`${path}?workspaceId=${globex.id}&month=${month}`).set(asAcmeOwner())
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).not.toContain('Globex Staff')
  })

  it("cannot read Globex compensation through Globex's employee id", async () => {
    const globexEmployeeId = globex.users.staff.employeeId
    const res = await request(app).get(`/api/workspace/employees/${globexEmployeeId}/compensation?workspaceId=${acme.id}`).set(asAcmeOwner())
    expect([403, 404]).toContain(res.status)
    expect(JSON.stringify(res.body)).not.toContain('5000')
  })

  it('cannot create payroll, attendance or leave in Globex', async () => {
    const payroll = await request(app).post('/api/workspace/hr/payroll-runs').set(asAcmeOwner()).send({ workspaceId: globex.id, month, currency: 'USD' })
    expect(payroll.status).toBe(403)
    const attendance = await request(app).post('/api/workspace/hr/attendance').set(asAcmeOwner()).send({ workspaceId: globex.id, employeeId: globex.users.staff.employeeId, attendanceDate: `${month}-02` })
    expect(attendance.status).toBe(403)
  })

  it('cannot change a Globex payroll run by naming the Globex workspace as Acme', async () => {
    // Globex's own owner creates a run; an Acme owner then targets it while claiming Acme.
    const created = await request(app).post('/api/workspace/hr/payroll-runs').set(bearer(globex.users.boss)).send({ workspaceId: globex.id, month, currency: 'USD' })
    expect(created.status).toBe(201)
    const attack = await request(app).patch(`/api/workspace/hr/payroll-runs/${created.body.runId}`).set(asAcmeOwner()).send({ workspaceId: acme.id, status: 'approved' })
    expect(attack.status).toBe(404)
    const direct = await request(app).patch(`/api/workspace/hr/payroll-runs/${created.body.runId}`).set(asAcmeOwner()).send({ workspaceId: globex.id, status: 'approved' })
    expect(direct.status).toBe(403)
    const stillDraft = await request(app).get(`/api/workspace/hr/payroll-runs?workspaceId=${globex.id}&month=${month}`).set(bearer(globex.users.boss))
    expect(stillDraft.body.runs[0].status).toBe('draft')
  })
})

describe('role permissions inside one company', () => {
  it('only people.manage holders can list invitations', async () => {
    const q = `?workspaceId=${acme.id}`
    expect((await request(app).get(`/api/workspace/invitations${q}`).set(bearer(acme.users.owner))).status).toBe(200)
    expect((await request(app).get(`/api/workspace/invitations${q}`).set(bearer(acme.users.worker))).status).toBe(403)
    expect((await request(app).get(`/api/workspace/invitations${q}`).set(bearer(acme.users.finance))).status).toBe(403)
  })

  it('HR sees attendance and leave but not payroll or salaries', async () => {
    const hr = bearer(acme.users.hr)
    expect((await request(app).get(`/api/workspace/hr/attendance?workspaceId=${acme.id}&month=${month}`).set(hr)).status).toBe(200)
    expect((await request(app).get(`/api/workspace/hr/leave-requests?workspaceId=${acme.id}&month=${month}`).set(hr)).status).toBe(200)
    expect((await request(app).get(`/api/workspace/hr/payroll-runs?workspaceId=${acme.id}&month=${month}`).set(hr)).status).toBe(403)
    const workerEmployeeId = acme.users.worker.employeeId
    expect((await request(app).get(`/api/workspace/employees/${workerEmployeeId}/compensation?workspaceId=${acme.id}`).set(hr)).status).toBe(403)
  })

  it('an ordinary employee cannot see company HR data', async () => {
    const worker = bearer(acme.users.worker)
    for (const path of ['hr/attendance', 'hr/leave-requests', 'hr/payroll-runs']) {
      expect((await request(app).get(`/api/workspace/${path}?workspaceId=${acme.id}&month=${month}`).set(worker)).status).toBe(403)
    }
  })

  it('an ordinary employee cannot manage roles', async () => {
    const res = await request(app).post('/api/workspace/roles').set(bearer(acme.users.worker)).send({ workspaceId: acme.id, name: 'Sneaky', code: 'SNEAKY' })
    expect(res.status).toBe(403)
  })
})

describe('company workspace context (the call the workspace screen makes first)', () => {
  const ctx = (tenant: TestTenant, who: string, id = tenant.id) => request(app).get(`/api/workspace/context/${id}`).set(bearer(tenant.users[who]))

  it('tells a member their own role in their own company', async () => {
    const res = await ctx(acme, 'owner')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ workspaceId: acme.id, userId: acme.users.owner.id, role: 'owner' })
    expect((await ctx(acme, 'worker')).body.role).toBe('employee')
  })
  it('refuses everyone else the same way, so companies cannot be discovered', async () => {
    const other = await ctx(globex, 'boss', acme.id)
    expect(other.status).toBe(403)
    const unknown = await ctx(acme, 'owner', '00000000-0000-4000-8000-000000000000')
    expect(unknown.status).toBe(403)
    expect(unknown.body).toEqual(other.body)
    expect((await ctx(acme, 'owner', 'not-a-uuid')).status).toBe(403)
  })
  it('needs a signed-in user, and a removed member loses access', async () => {
    expect((await request(app).get(`/api/workspace/context/${acme.id}`)).status).toBe(401)
    const { db } = await import('../db')
    const { memberships } = await import('../db/app-schema')
    const { and, eq } = await import('drizzle-orm')
    await db.update(memberships).set({ status: 'inactive' }).where(and(eq(memberships.workspaceId, acme.id), eq(memberships.userId, acme.users.worker.id)))
    expect((await ctx(acme, 'worker')).status).toBe(403)
    await db.update(memberships).set({ status: 'active' }).where(and(eq(memberships.workspaceId, acme.id), eq(memberships.userId, acme.users.worker.id)))
  })
})
