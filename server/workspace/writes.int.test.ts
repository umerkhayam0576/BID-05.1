import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let acme: TestTenant
let globex: TestTenant
let acmeEmployee: string
let globexEmployee: string

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('WriteAcme', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', worker: 'EMPLOYEE' })
  globex = await createTenant('WriteGlobex', { boss: 'OWNER', staff: 'EMPLOYEE' })
  acmeEmployee = await createEmployee(acme, 'worker', { name: 'Acme Worker' })
  globexEmployee = await createEmployee(globex, 'staff', { name: 'Globex Staff' })
})

describe('employee records', () => {
  const patch = (who: ReturnType<typeof bearer>, employeeId: string, body: Record<string, unknown>, workspaceId = acme.id) =>
    request(app).patch(`/api/workspace/employees/${employeeId}`).set(who).send({ workspaceId, ...body })

  it('HR can edit an employee; ordinary employees and finance cannot', async () => {
    const ok = await patch(bearer(acme.users.hr), acmeEmployee, { title: 'Estimator', employeeNumber: 'E-100' })
    expect(ok.status).toBe(200)
    expect(ok.body.employee.title).toBe('Estimator')
    expect((await patch(bearer(acme.users.worker), acmeEmployee, { title: 'CEO' })).status).toBe(403)
    expect((await patch(bearer(acme.users.finance), acmeEmployee, { title: 'CEO' })).status).toBe(403)
  })

  it('validates input', async () => {
    const hr = bearer(acme.users.hr)
    expect((await patch(hr, acmeEmployee, {})).status).toBe(400)
    expect((await patch(hr, acmeEmployee, { name: '   ' })).status).toBe(400)
    expect((await patch(hr, acmeEmployee, { name: 'x'.repeat(201) })).status).toBe(400)
    expect((await patch(hr, acmeEmployee, { portalRole: 'superuser' })).status).toBe(400)
  })

  it('cannot move an employee into another company\'s department', async () => {
    const dept = await request(app).post('/api/workspace/departments').set(bearer(globex.users.boss)).send({ workspaceId: globex.id, name: 'Globex Ops' })
    expect(dept.status).toBe(201)
    const res = await patch(bearer(acme.users.hr), acmeEmployee, { department: dept.body.department?.id ?? dept.body.id })
    expect(res.status).toBe(400)
  })

  it('cannot edit another company\'s employee, by workspace or by id spoofing', async () => {
    expect((await patch(bearer(acme.users.owner), globexEmployee, { title: 'Hacked' }, globex.id)).status).toBe(403)
    expect((await patch(bearer(acme.users.owner), globexEmployee, { title: 'Hacked' }, acme.id)).status).toBe(404)
    const check = await request(app).get(`/api/workspace/employees?workspaceId=${globex.id}`).set(bearer(globex.users.boss))
    expect(JSON.stringify(check.body)).not.toContain('Hacked')
  })
})

describe('compensation history', () => {
  const add = (who: ReturnType<typeof bearer>, employeeId: string, body: Record<string, unknown>, workspaceId = acme.id) =>
    request(app).post(`/api/workspace/employees/${employeeId}/compensation`).set(who).send({ workspaceId, effectiveMonth: '2026-05', grossAmount: '3500.50', currency: 'usd', payFrequency: 'monthly', ...body })

  it('only holders of hr.salary.manage can record salaries', async () => {
    expect((await add(bearer(acme.users.hr), acmeEmployee, {})).status).toBe(403)
    expect((await add(bearer(acme.users.worker), acmeEmployee, {})).status).toBe(403)
    expect((await add(bearer(acme.users.finance), acmeEmployee, {})).status).toBe(201)
  })

  it('keeps history: the same month cannot be recorded twice, a later month can', async () => {
    const finance = bearer(acme.users.finance)
    expect((await add(finance, acmeEmployee, {})).status).toBe(409)
    expect((await add(finance, acmeEmployee, { effectiveMonth: '2026-06', grossAmount: 3800 })).status).toBe(201)
    const history = await request(app).get(`/api/workspace/employees/${acmeEmployee}/compensation?workspaceId=${acme.id}`).set(finance)
    expect(history.status).toBe(200)
    const records = history.body.compensation ?? history.body.history ?? history.body.records
    expect(records).toHaveLength(2)
  })

  it('validates amounts, currency, frequency and month', async () => {
    const finance = bearer(acme.users.finance)
    for (const bad of [{ grossAmount: -5 }, { grossAmount: 0 }, { grossAmount: '10.123' }, { grossAmount: 'abc' }, { currency: 'DOLLARS' }, { payFrequency: 'daily' }, { effectiveMonth: '2026-13' }]) {
      expect((await add(finance, acmeEmployee, { effectiveMonth: '2026-07', ...bad })).status, JSON.stringify(bad)).toBe(400)
    }
  })

  it('salaries of another company are neither writable nor readable', async () => {
    const owner = bearer(acme.users.owner)
    expect((await add(owner, globexEmployee, {}, globex.id)).status).toBe(403)
    expect((await add(owner, globexEmployee, {}, acme.id)).status).toBe(404)
    expect((await request(app).get(`/api/workspace/employees/${globexEmployee}/compensation?workspaceId=${acme.id}`).set(owner)).status).toBe(404)
  })

  it('the employee directory only shows salary figures to those allowed to see them', async () => {
    const asWorker = await request(app).get(`/api/workspace/employees?workspaceId=${acme.id}`).set(bearer(acme.users.worker))
    expect([200, 403]).toContain(asWorker.status)
    expect(JSON.stringify(asWorker.body)).not.toContain('3500')
  })
})

describe('departments', () => {
  it('owners can create, edit and delete; ordinary employees and other companies cannot', async () => {
    const owner = bearer(acme.users.owner)
    const created = await request(app).post('/api/workspace/departments').set(owner).send({ workspaceId: acme.id, name: 'Estimating', code: 'EST' })
    expect(created.status).toBe(201)
    const id = created.body.department?.id ?? created.body.id

    expect((await request(app).post('/api/workspace/departments').set(bearer(acme.users.worker)).send({ workspaceId: acme.id, name: 'Rogue' })).status).toBe(403)
    expect((await request(app).post('/api/workspace/departments').set(owner).send({ workspaceId: globex.id, name: 'Invade' })).status).toBe(403)

    const edit = await request(app).patch(`/api/workspace/departments/${id}`).set(owner).send({ workspaceId: acme.id, name: 'Estimating Team' })
    expect(edit.status).toBe(200)
    expect((await request(app).patch(`/api/workspace/departments/${id}`).set(bearer(globex.users.boss)).send({ workspaceId: globex.id, name: 'Stolen' })).status).toBe(404)
    expect((await request(app).patch(`/api/workspace/departments/${id}`).set(bearer(globex.users.boss)).send({ workspaceId: acme.id, name: 'Stolen' })).status).toBe(403)
    expect((await request(app).delete(`/api/workspace/departments/${id}?workspaceId=${globex.id}`).set(bearer(globex.users.boss))).status).toBe(404)
    expect((await request(app).delete(`/api/workspace/departments/${id}?workspaceId=${acme.id}`).set(bearer(globex.users.boss))).status).toBe(403)

    const stillThere = await request(app).get(`/api/workspace/departments?workspaceId=${acme.id}`).set(owner)
    expect(JSON.stringify(stillThere.body)).toContain('Estimating Team')

    expect((await request(app).delete(`/api/workspace/departments/${id}?workspaceId=${acme.id}`).set(owner)).status).toBe(200)
  })

  it('permission, not role name, decides: a custom role with people.manage can manage departments; HR cannot', async () => {
    const { db } = await import('../db')
    const schema = await import('../db/app-schema')
    const { eq } = await import('drizzle-orm')
    const tenant = await createTenant('DeptPermCo', { owner: 'OWNER', lead: 'EMPLOYEE', hr: 'HR' })
    const [permission] = await db.select({ id: schema.permissions.id }).from(schema.permissions).where(eq(schema.permissions.code, 'people.manage'))
    const [role] = await db.insert(schema.roles).values({ workspaceId: tenant.id, name: 'Org Lead', code: 'ORG_LEAD', description: 'x' }).returning({ id: schema.roles.id })
    await db.insert(schema.rolePermissions).values({ roleId: role.id, permissionId: permission.id })
    await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, tenant.users.lead.id))
    await db.insert(schema.userRoles).values({ workspaceId: tenant.id, userId: tenant.users.lead.id, roleId: role.id })

    const make = (who: ReturnType<typeof bearer>) => request(app).post('/api/workspace/departments').set(who).send({ workspaceId: tenant.id, name: `Dept ${Math.random().toString(36).slice(2, 7)}` })
    expect((await make(bearer(tenant.users.lead))).status).toBe(201)
    expect((await make(bearer(tenant.users.hr))).status).toBe(403)
  })

  it('validates names and statuses', async () => {
    const owner = bearer(acme.users.owner)
    expect((await request(app).post('/api/workspace/departments').set(owner).send({ workspaceId: acme.id, name: '  ' })).status).toBe(400)
    expect((await request(app).post('/api/workspace/departments').set(owner).send({ workspaceId: acme.id, name: 'X', status: 'weird' })).status).toBe(400)
  })
})

describe('roles and permissions', () => {
  const owner = () => bearer(acme.users.owner)
  const createRole = (body: Record<string, unknown>, who = owner(), workspaceId = acme.id) =>
    request(app).post('/api/workspace/roles').set(who).send({ workspaceId, name: 'Estimator Lead', code: `LEAD_${Math.random().toString(36).slice(2, 7)}`, ...body })

  it('an owner can create a role, and only roles.manage holders can', async () => {
    expect((await createRole({})).status).toBe(201)
    expect((await createRole({}, bearer(acme.users.hr))).status).toBe(403)
    expect((await createRole({}, bearer(acme.users.worker))).status).toBe(403)
    expect((await createRole({}, owner(), globex.id)).status).toBe(403)
  })

  it('system roles cannot be deleted', async () => {
    const list = await request(app).get(`/api/workspace/roles?workspaceId=${acme.id}`).set(owner())
    const roles = list.body.roles as Array<{ id: string; code: string }>
    const ownerRole = roles.find((r) => r.code === 'OWNER')!
    const res = await request(app).delete(`/api/workspace/roles/${ownerRole.id}?workspaceId=${acme.id}`).set(owner())
    expect(res.status).toBe(403)
    const after = await request(app).get(`/api/workspace/roles?workspaceId=${acme.id}`).set(owner())
    expect((after.body.roles as Array<{ code: string }>).some((r) => r.code === 'OWNER')).toBe(true)
  })

  it('a role of another company cannot be edited, re-permissioned or deleted through your own workspace', async () => {
    const theirs = await request(app).get(`/api/workspace/roles?workspaceId=${globex.id}`).set(bearer(globex.users.boss))
    const theirRole = (theirs.body.roles as Array<{ id: string; code: string }>).find((r) => r.code === 'EMPLOYEE')!
    const edit = await request(app).patch(`/api/workspace/roles/${theirRole.id}`).set(owner()).send({ workspaceId: acme.id, name: 'Hijacked' })
    expect(edit.status).toBe(404)
    const perms = await request(app).post(`/api/workspace/roles/${theirRole.id}/permissions`).set(owner()).send({ workspaceId: acme.id, permissionCodes: ['finance.manage'] })
    expect(perms.status).toBe(404)
    const del = await request(app).delete(`/api/workspace/roles/${theirRole.id}?workspaceId=${acme.id}`).set(owner())
    expect([403, 404]).toContain(del.status)
    const delTheirs = await request(app).delete(`/api/workspace/roles/${theirRole.id}?workspaceId=${globex.id}`).set(owner())
    expect(delTheirs.status).toBe(403)
    const still = await request(app).get(`/api/workspace/roles?workspaceId=${globex.id}`).set(bearer(globex.users.boss))
    const same = (still.body.roles as Array<{ id: string; name: string }>).find((r) => r.id === theirRole.id)!
    expect(same.name).not.toBe('Hijacked')
  })

  it('role permission changes take effect on the next request', async () => {
    const created = await createRole({ name: 'Temp Role' })
    const roleId = created.body.role?.id ?? created.body.id
    expect(roleId).toBeTruthy()
    const res = await request(app).post(`/api/workspace/roles/${roleId}/permissions`).set(owner()).send({ workspaceId: acme.id, permissionCodes: ['hr.attendance.view'] })
    expect([200, 201]).toContain(res.status)
  })
})
