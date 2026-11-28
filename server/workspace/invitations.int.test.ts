import request from 'supertest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, tokenFor, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let acme: TestTenant
let globex: TestTenant

async function newUser(email: string) {
  const [user] = await db.insert(schema.users).values({ email, displayName: email.split('@')[0] }).returning({ id: schema.users.id })
  return { id: user.id as string, token: tokenFor(user.id as string) }
}

const invite = (tenant: TestTenant, who: { token: string }, body: Record<string, unknown>) =>
  request(app).post('/api/workspace/invitations').set('Authorization', `Bearer ${who.token}`).send({ workspaceId: tenant.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('InviteAcme', { owner: 'OWNER', worker: 'EMPLOYEE' })
  globex = await createTenant('InviteGlobex', { boss: 'OWNER' })
})

describe('creating invitations', () => {
  it('an owner can invite an employee and receives a one-time token', async () => {
    const res = await invite(acme, acme.users.owner, { email: 'New.Hire@Example.com', role: 'employee', name: 'New Hire' })
    expect(res.status).toBe(201)
    expect(res.body.inviteToken).toBeTruthy()
    expect(res.body.invitation.email).toBe('new.hire@example.com')
  })
  it('an ordinary employee cannot invite anyone', async () => {
    expect((await invite(acme, acme.users.worker, { email: 'x@example.com', role: 'employee' })).status).toBe(403)
  })
  it("an Acme owner cannot invite people into Globex", async () => {
    expect((await invite(globex, acme.users.owner, { email: 'x@example.com', role: 'employee' })).status).toBe(403)
  })
  it('rejects privileged roles and missing emails', async () => {
    expect((await invite(acme, acme.users.owner, { email: 'a@example.com', role: 'owner' })).status).toBe(400)
    expect((await invite(acme, acme.users.owner, { email: 'a@example.com', role: 'admin' })).status).toBe(400)
    expect((await invite(acme, acme.users.owner, { role: 'employee' })).status).toBe(400)
  })
  it('the invitation list never exposes token hashes', async () => {
    const res = await request(app).get(`/api/workspace/invitations?workspaceId=${acme.id}`).set(bearer(acme.users.owner))
    expect(res.status).toBe(200)
    expect(res.body.invitations.length).toBeGreaterThan(0)
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|token_hash/i)
  })
})

describe('accepting invitations', () => {
  const accept = (id: string, token: string, who: { token: string }) =>
    request(app).post(`/api/workspace/invitations/${id}/accept`).set('Authorization', `Bearer ${who.token}`).send({ token })

  it('only the invited email can accept, once, and gets the Employee role', async () => {
    const created = await invite(acme, acme.users.owner, { email: 'joiner@example.com', role: 'employee' })
    const { id } = created.body.invitation
    const token = created.body.inviteToken as string

    const stranger = await newUser('stranger@example.com')
    expect((await accept(id, token, stranger)).status).toBe(403)

    expect((await accept(id, 'wrong-token', await newUser('joiner-wrong@example.com'))).status).toBe(400)

    const joiner = await newUser('joiner@example.com')
    const ok = await accept(id, token, joiner)
    expect(ok.status).toBe(200)

    const members = await db.select().from(schema.memberships).where(eq(schema.memberships.userId, joiner.id))
    expect(members).toHaveLength(1)
    expect(members[0].workspaceId).toBe(acme.id)
    expect(members[0].role).toBe('employee')

    expect((await accept(id, token, joiner)).status).toBe(409)

    const list = await request(app).get(`/api/workspace/invitations?workspaceId=${acme.id}`).set('Authorization', `Bearer ${joiner.token}`)
    expect(list.status).toBe(403)
    const other = await request(app).get(`/api/workspace/employees?workspaceId=${globex.id}`).set('Authorization', `Bearer ${joiner.token}`)
    expect(other.status).toBe(403)
  })

  it('an expired invitation cannot be accepted', async () => {
    const created = await invite(acme, acme.users.owner, { email: 'late@example.com', role: 'employee' })
    await db.update(schema.workspaceInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.workspaceInvitations.id, created.body.invitation.id))
    const late = await newUser('late@example.com')
    expect((await accept(created.body.invitation.id, created.body.inviteToken, late)).status).toBe(410)
  })

  it('requires authentication', async () => {
    const res = await request(app).post('/api/workspace/invitations/00000000-0000-0000-0000-000000000000/accept').send({ token: 'x' })
    expect(res.status).toBe(401)
  })
})

describe('invitation permissions and revocation', () => {
  it('a custom role holding people.manage can invite; permissions, not legacy role names, decide', async () => {
    const tenant = await createTenant('CustomRoleCo', { owner: 'OWNER', clerk: 'EMPLOYEE' })
    const [permission] = await db.select({ id: schema.permissions.id }).from(schema.permissions).where(eq(schema.permissions.code, 'people.manage'))
    const [role] = await db.insert(schema.roles).values({ workspaceId: tenant.id, name: 'Onboarding Lead', code: 'ONBOARDING_LEAD', description: 'Can invite people' }).returning({ id: schema.roles.id })
    await db.insert(schema.rolePermissions).values({ roleId: role.id, permissionId: permission.id })
    await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, tenant.users.clerk.id))
    await db.insert(schema.userRoles).values({ workspaceId: tenant.id, userId: tenant.users.clerk.id, roleId: role.id })
    expect((await invite(tenant, tenant.users.clerk, { email: 'custom@example.com', role: 'employee' })).status).toBe(201)
  })

  it('revoking a pending invitation makes it unusable, and it can only be revoked once', async () => {
    const created = await invite(acme, acme.users.owner, { email: 'revoked@example.com', role: 'employee' })
    const id = created.body.invitation.id as string
    const revoke = (who: { token: string }, tenant: TestTenant = acme) =>
      request(app).post(`/api/workspace/invitations/${id}/revoke`).set('Authorization', `Bearer ${who.token}`).send({ workspaceId: tenant.id })

    expect((await revoke(acme.users.worker)).status).toBe(403)
    expect((await revoke(globex.users.boss, globex)).status).toBe(404)
    expect((await revoke(acme.users.owner, globex)).status).toBe(403)
    expect((await revoke(acme.users.owner)).status).toBe(200)
    expect((await revoke(acme.users.owner)).status).toBe(404)

    const invitee = await newUser('revoked@example.com')
    const accepted = await request(app).post(`/api/workspace/invitations/${id}/accept`).set('Authorization', `Bearer ${invitee.token}`).send({ token: created.body.inviteToken })
    expect(accepted.status).toBe(409)
    const members = await db.select().from(schema.memberships).where(eq(schema.memberships.userId, invitee.id))
    expect(members).toHaveLength(0)
  })
})

describe('the role the owner picks when inviting', () => {
  const accept = (id: string, token: string, who: { token: string }) =>
    request(app).post(`/api/workspace/invitations/${id}/accept`).set('Authorization', `Bearer ${who.token}`).send({ token })
  const roleCodeOf = async (tenant: TestTenant, userId: string) => {
    const rows = await db.select({ code: schema.roles.code }).from(schema.userRoles).innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId)).where(eq(schema.userRoles.userId, userId))
    expect(rows.length).toBe(1)
    return rows[0].code as string
  }
  const joinAs = async (tenant: TestTenant, sender: { token: string }, email: string, portalRole?: string) => {
    const created = await invite(tenant, sender, { email, role: 'employee', ...(portalRole ? { portalRole } : {}) })
    expect(created.status).toBe(201)
    const person = await newUser(email)
    expect((await accept(created.body.invitation.id, created.body.inviteToken, person)).status).toBe(200)
    return person
  }

  it('is granted when the owner sends the invitation, so the person can work on first sign-in', async () => {
    const t = await createTenant('RolePickCo', { owner: 'OWNER' })
    const sales = await joinAs(t, t.users.owner, 'rp-sales@example.com', 'Sales')
    expect(await roleCodeOf(t, sales.id)).toBe('SALES')
    expect((await request(app).get(`/api/sales/stages?workspaceId=${t.id}`).set('Authorization', `Bearer ${sales.token}`)).status).toBe(200)
    const plain = await joinAs(t, t.users.owner, 'rp-plain@example.com')
    expect((await request(app).get(`/api/sales/stages?workspaceId=${t.id}`).set('Authorization', `Bearer ${plain.token}`)).status).toBe(403)
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rp-hr@example.com', 'hr')).id)).toBe('HR')
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rp-fin@example.com', 'FINANCE')).id)).toBe('FINANCE')
  })

  it('stays Employee for functions with no matching role, or none at all', async () => {
    const t = await createTenant('RolePickPlainCo', { owner: 'OWNER' })
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rpp-svc@example.com', 'services')).id)).toBe('EMPLOYEE')
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rpp-none@example.com')).id)).toBe('EMPLOYEE')
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rpp-odd@example.com', 'OWNER')).id)).toBe('EMPLOYEE')
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rpp-adm@example.com', 'admin')).id)).toBe('EMPLOYEE')
  })

  it('is never more than the sender holds: someone who can only invite cannot hand out Finance or Sales rights', async () => {
    const t = await createTenant('RolePickLimitCo', { owner: 'OWNER', clerk: 'EMPLOYEE' })
    const [permission] = await db.select({ id: schema.permissions.id }).from(schema.permissions).where(eq(schema.permissions.code, 'people.manage'))
    const [role] = await db.insert(schema.roles).values({ workspaceId: t.id, name: 'Onboarding Lead', code: 'ONBOARDING_LEAD', description: 'Can invite people' }).returning({ id: schema.roles.id })
    await db.insert(schema.rolePermissions).values({ roleId: role.id, permissionId: permission.id })
    await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, t.users.clerk.id))
    await db.insert(schema.userRoles).values({ workspaceId: t.id, userId: t.users.clerk.id, roleId: role.id })
    expect(await roleCodeOf(t, (await joinAs(t, t.users.clerk, 'rpl-fin@example.com', 'finance')).id)).toBe('EMPLOYEE')
    expect(await roleCodeOf(t, (await joinAs(t, t.users.clerk, 'rpl-sales@example.com', 'sales')).id)).toBe('EMPLOYEE')
    // The owner can still do it for the same people.
    expect(await roleCodeOf(t, (await joinAs(t, t.users.owner, 'rpl-fin2@example.com', 'finance')).id)).toBe('FINANCE')
  })
})

describe('Sales people are employees too', () => {
  const SELF = ['hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.self_view', 'hr.leave.self_manage']
  const salesPermissions = async (tenant: TestTenant) => {
    const rows = await db.select({ code: schema.permissions.code }).from(schema.roles)
      .innerJoin(schema.rolePermissions, eq(schema.rolePermissions.roleId, schema.roles.id)).innerJoin(schema.permissions, eq(schema.permissions.id, schema.rolePermissions.permissionId))
      .where(and(eq(schema.roles.workspaceId, tenant.id), eq(schema.roles.code, 'SALES')))
    return rows.map((r: { code: string }) => r.code)
  }

  it('the Sales role of a new company can request leave and clock in, as Finance and HR already could', async () => {
    const t = await createTenant('SalesSelfServiceCo', { owner: 'OWNER', rep: 'SALES' })
    for (const code of SELF) expect(await salesPermissions(t)).toContain(code)
    expect((await request(app).get(`/api/workspace/hr/me?workspaceId=${t.id}`).set('Authorization', `Bearer ${t.users.rep.token}`)).status).not.toBe(403)
  })

  it('the upgrade script gives the same to a company that already existed, and can be run again', async () => {
    const t = await createTenant('SalesUpgradeCo', { owner: 'OWNER' })
    const [role] = await db.select({ id: schema.roles.id }).from(schema.roles).where(and(eq(schema.roles.workspaceId, t.id), eq(schema.roles.code, 'SALES')))
    const stale = await db.select({ id: schema.rolePermissions.id, code: schema.permissions.code }).from(schema.rolePermissions).innerJoin(schema.permissions, eq(schema.permissions.id, schema.rolePermissions.permissionId)).where(eq(schema.rolePermissions.roleId, role.id))
    for (const row of stale.filter((r: { code: string }) => SELF.includes(r.code))) await db.delete(schema.rolePermissions).where(eq(schema.rolePermissions.id, row.id))
    for (const code of SELF) expect(await salesPermissions(t)).not.toContain(code)
    const script = readFileSync(path.join(process.cwd(), 'database', 'sales_self_service_upgrade.sql'), 'utf8')
    await db.execute(sql.raw(script))
    await db.execute(sql.raw(script))
    for (const code of SELF) expect(await salesPermissions(t)).toContain(code)
    expect((await salesPermissions(t)).filter((c: string) => c === SELF[0])).toHaveLength(1)
  })
})
