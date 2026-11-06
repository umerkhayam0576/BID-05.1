import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let acme: TestTenant
let globex: TestTenant
let slugOf: (workspaceId: string) => Promise<string>

beforeAll(async () => {
  assertTestDatabase()
  const { db } = await import('../db')
  const { workspaces } = await import('../db/app-schema')
  const { eq } = await import('drizzle-orm')
  slugOf = async (id) => (await db.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, id)))[0].slug
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('IsoAcme', { owner: 'OWNER', worker: 'EMPLOYEE', customer: 'CLIENT' })
  globex = await createTenant('IsoGlobex', { boss: 'OWNER', staff: 'EMPLOYEE' })
})

describe('entities API', () => {
  it('requires sign-in', async () => {
    expect((await request(app).get('/api/entities')).status).toBe(401)
    expect((await request(app).get(`/api/entities/${acme.id}`)).status).toBe(401)
  })

  it('lists only the caller\'s own companies', async () => {
    const res = await request(app).get('/api/entities').set(bearer(acme.users.owner))
    expect(res.status).toBe(200)
    const ids = JSON.stringify(res.body)
    expect(ids).toContain(acme.id)
    expect(ids).not.toContain(globex.id)
  })

  it('the personal dashboard lists every company the caller registered, not companies owned by another partner', async () => {
    const created = await request(app).post('/api/entities').set(bearer(acme.users.owner)).send({
      name: 'IsoAcme Second', country: 'United States', legalStructure: 'llc', industryType: 'services',
      ownershipPercent: 100, profitSharePercent: 100,
    })
    expect(created.status).toBe(201)
    const ownerList = await request(app).get('/api/entities?scope=owned').set(bearer(acme.users.owner))
    expect(ownerList.status).toBe(200)
    expect(ownerList.body.entities.map((entity: { id: string }) => entity.id)).toEqual(expect.arrayContaining([acme.id, created.body.entity.id]))
    const partnerList = await request(app).get('/api/entities?scope=owned').set(bearer(acme.users.worker))
    expect(partnerList.status).toBe(200)
    expect(partnerList.body.entities).toEqual([])
    // Company membership still grants workspace access; it does not add the company to a partner's personal dashboard.
    const workspaceList = await request(app).get('/api/entities').set(bearer(acme.users.worker))
    expect(workspaceList.body.entities.map((entity: { id: string }) => entity.id)).toContain(acme.id)
  })

  it('another company cannot read details, members, or invite', async () => {
    const asAcme = bearer(acme.users.owner)
    expect((await request(app).get(`/api/entities/${globex.id}`).set(asAcme)).status).toBe(403)
    expect((await request(app).get(`/api/entities/${globex.id}/members`).set(asAcme)).status).toBe(403)
    const invite = await request(app).post(`/api/entities/${globex.id}/invitations`).set(asAcme).send({ email: 'x@example.com', role: 'member' })
    expect(invite.status).toBe(403)
  })

  it('an ordinary employee cannot invite owners or admins', async () => {
    const res = await request(app).post(`/api/entities/${acme.id}/invitations`).set(bearer(acme.users.worker)).send({ email: 'x@example.com', role: 'admin' })
    expect(res.status).toBe(403)
  })

  it('external clients cannot list the company\'s people; employees do not see ownership figures', async () => {
    expect((await request(app).get(`/api/entities/${acme.id}/members`).set(bearer(acme.users.customer))).status).toBe(403)
    const asEmployee = await request(app).get(`/api/entities/${acme.id}/members`).set(bearer(acme.users.worker))
    expect(asEmployee.status).toBe(200)
    for (const member of asEmployee.body.members) {
      expect(member.ownershipPercent).toBeNull()
      expect(member.profitSharePercent).toBeNull()
    }
    const asOwner = await request(app).get(`/api/entities/${acme.id}/members`).set(bearer(acme.users.owner))
    expect(asOwner.status).toBe(200)
  })

  it('tax id is hidden from non-owners', async () => {
    const { db } = await import('../db')
    const { workspaces } = await import('../db/app-schema')
    const { eq } = await import('drizzle-orm')
    await db.update(workspaces).set({ taxId: 'TAX-SECRET-123' }).where(eq(workspaces.id, acme.id))
    const owner = await request(app).get(`/api/entities/${acme.id}`).set(bearer(acme.users.owner))
    const worker = await request(app).get(`/api/entities/${acme.id}`).set(bearer(acme.users.worker))
    expect(JSON.stringify(owner.body)).toContain('TAX-SECRET-123')
    expect(JSON.stringify(worker.body)).not.toContain('TAX-SECRET-123')
  })

  it('a malformed id never leaks SQL', async () => {
    const res = await request(app).get('/api/entities/not-a-uuid').set(bearer(acme.users.owner))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(res.body)).not.toMatch(/select|from "|app_|params/i)
  })
})

describe('ownership and legal API', () => {
  const routes = ['ownership', 'legal-documents', 'agreements']

  it.each(routes)('GET %s is closed to another company, by id and by slug', async (route) => {
    const asAcme = bearer(acme.users.owner)
    expect((await request(app).get(`/api/ownership-legal/${globex.id}/${route}`).set(asAcme)).status).toBe(403)
    expect((await request(app).get(`/api/ownership-legal/${await slugOf(globex.id)}/${route}`).set(asAcme)).status).toBe(403)
  })

  it.each(routes)('GET %s is closed to external clients', async (route) => {
    const res = await request(app).get(`/api/ownership-legal/${acme.id}/${route}`).set(bearer(acme.users.customer))
    expect(res.status).toBe(403)
  })

  it.each(['legal-documents', 'agreements'])('%s are limited to owners, admins and managers', async (route) => {
    expect((await request(app).get(`/api/ownership-legal/${acme.id}/${route}`).set(bearer(acme.users.worker))).status).toBe(403)
    expect((await request(app).get(`/api/ownership-legal/${acme.id}/${route}`).set(bearer(acme.users.owner))).status).toBe(200)
  })

  it('ownership is limited to owners and admins', async () => {
    expect((await request(app).get(`/api/ownership-legal/${acme.id}/ownership`).set(bearer(acme.users.worker))).status).toBe(403)
    expect((await request(app).get(`/api/ownership-legal/${acme.id}/ownership`).set(bearer(acme.users.owner))).status).toBe(200)
  })

  it('cannot create documents or agreements in another company, nor as an ordinary employee', async () => {
    const doc = { title: 'NDA', documentType: 'nda' }
    expect((await request(app).post(`/api/ownership-legal/${globex.id}/legal-documents`).set(bearer(acme.users.owner)).send(doc)).status).toBe(403)
    expect((await request(app).post(`/api/ownership-legal/${acme.id}/legal-documents`).set(bearer(acme.users.worker)).send(doc)).status).toBe(403)
    expect((await request(app).post(`/api/ownership-legal/${globex.id}/agreements`).set(bearer(acme.users.owner)).send({ title: 'x' })).status).toBe(403)
  })

  it('a document in one company is not readable through another company\'s path', async () => {
    const created = await request(app).post(`/api/ownership-legal/${globex.id}/legal-documents`).set(bearer(globex.users.boss)).send({ title: 'Globex Secret NDA', documentType: 'nda' })
    expect(created.status).toBe(201)
    const id = created.body.document?.id ?? created.body.id
    expect(id).toBeTruthy()
    const viaAcme = await request(app).get(`/api/ownership-legal/${acme.id}/legal-documents/${id}`).set(bearer(acme.users.owner))
    expect([403, 404]).toContain(viaAcme.status)
    expect(JSON.stringify(viaAcme.body)).not.toContain('Globex Secret NDA')
    const list = await request(app).get(`/api/ownership-legal/${acme.id}/legal-documents`).set(bearer(acme.users.owner))
    expect(JSON.stringify(list.body)).not.toContain('Globex Secret NDA')
  })
})

describe('personal finance is private to each user', () => {
  it("one user cannot see or delete another user's personal accounts", async () => {
    const alice = acme.users.owner
    const bob = globex.users.boss
    const created = await request(app).post('/api/personal-finance/accounts').set(bearer(alice)).send({ name: 'Alice Savings', openingBalance: 100 })
    expect(created.status).toBe(201)

    expect(JSON.stringify((await request(app).get('/api/personal-finance/accounts').set(bearer(bob))).body)).not.toContain('Alice Savings')
    expect(JSON.stringify((await request(app).get('/api/personal-finance/accounts').set(bearer(alice))).body)).toContain('Alice Savings')

    const del = await request(app).delete(`/api/personal-finance/accounts/${created.body.id}`).set(bearer(bob))
    expect([403, 404]).toContain(del.status)
    expect(JSON.stringify((await request(app).get('/api/personal-finance/accounts').set(bearer(alice))).body)).toContain('Alice Savings')
  })

  it('legacy finance accounts are also private per user', async () => {
    const created = await request(app).post('/api/finance/accounts').set(bearer(acme.users.owner)).send({ name: 'Alice Legacy', scope: 'personal', openingBalance: 5 })
    expect(created.status).toBe(201)
    expect(JSON.stringify((await request(app).get('/api/finance/accounts').set(bearer(globex.users.boss))).body)).not.toContain('Alice Legacy')
  })

  it('a malformed id returns a clean error instead of hanging or crashing the server', async () => {
    const res = await request(app).delete('/api/personal-finance/accounts/not-a-uuid').set(bearer(acme.users.owner))
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toMatch(/select|update|app_|params/i)
    // the server is still alive afterwards
    expect((await request(app).get('/api/health')).status).toBe(200)
  })

  it('requires sign-in', async () => {
    expect((await request(app).get('/api/personal-finance/accounts')).status).toBe(401)
    expect((await request(app).get('/api/finance/accounts')).status).toBe(401)
  })
})
