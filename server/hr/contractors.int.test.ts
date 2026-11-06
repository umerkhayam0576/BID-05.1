import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let company: TestTenant
let other: TestTenant

const as = (who: string, tenant: TestTenant = company) => bearer(tenant.users[who])
const base = '/api/workspace/contractors'
const list = (who: string, tenant: TestTenant = company) => request(app).get(`${base}?workspaceId=${tenant.id}`).set(as(who, tenant))
const add = (who: string, body: object, tenant: TestTenant = company) => request(app).post(base).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  company = await createTenant('ContractorsCo', { owner: 'OWNER', hr: 'HR', employee: 'EMPLOYEE' })
  other = await createTenant('ContractorsOther', { boss: 'OWNER' })
})

describe('Contractors', () => {
  it('keeps a roster and moves a contractor invoice from submitted to paid', async () => {
    const created = await add('hr', { name: 'Kavita Patel', discipline: 'Mechanical QTO', activeProject: 'Harbor Logistics Warehouse', hourlyRate: 125, currency: 'usd', taxFormStatus: 'received' })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({ name: 'Kavita Patel', activeProject: 'Harbor Logistics Warehouse', hourlyRate: '125.00', currency: 'USD', status: 'active' })

    // Amount is worked out from hours and the contractor's rate when it is left out.
    const invoice = await request(app).post(`${base}/${created.body.id}/invoices`).set(as('hr'))
      .send({ workspaceId: company.id, hours: 8, invoiceDate: '2030-03-01', description: 'March takeoff' })
    expect(invoice.status).toBe(201)
    expect(invoice.body).toMatchObject({ amount: '1000.00', hours: '8.00', status: 'submitted', currency: 'USD' })

    const patch = (status: string) => request(app).patch(`${base}/invoices/${invoice.body.id}?workspaceId=${company.id}`).set(as('hr')).send({ status })
    expect((await patch('paid')).status).toBe(409)
    expect((await patch('approved')).status).toBe(200)
    expect((await patch('paid')).status).toBe(200)
    expect((await patch('rejected')).status).toBe(409)

    const result = await list('hr')
    expect(result.status).toBe(200)
    expect(result.body.canManage).toBe(true)
    expect(result.body.contractors).toEqual(expect.arrayContaining([expect.objectContaining({ id: created.body.id })]))
    expect(result.body.invoices).toEqual(expect.arrayContaining([expect.objectContaining({ id: invoice.body.id, status: 'paid' })]))
  })

  it('checks what is sent', async () => {
    expect((await add('hr', { name: '   ' })).status).toBe(400)
    expect((await add('hr', { name: 'Bad rate', hourlyRate: -5 })).status).toBe(400)
    expect((await add('hr', { name: 'Bad currency', currency: 'dollars' })).status).toBe(400)
    expect((await add('hr', { name: 'Bad form', taxFormStatus: 'maybe' })).status).toBe(400)
    const person = await add('hr', { name: 'Checked', hourlyRate: 100 })
    const invoiceUrl = `${base}/${person.body.id}/invoices`
    const post = (body: object) => request(app).post(invoiceUrl).set(as('hr')).send({ workspaceId: company.id, ...body })
    expect((await post({ invoiceDate: '2030-03-01' })).status).toBe(400)
    expect((await post({ amount: 0, invoiceDate: '2030-03-01' })).status).toBe(400)
    expect((await post({ amount: 50, invoiceDate: '2030-02-30' })).status).toBe(400)
    expect((await post({ amount: 50 })).status).toBe(400)

    await request(app).patch(`${base}/${person.body.id}?workspaceId=${company.id}`).set(as('hr')).send({ status: 'ended' })
    expect((await post({ amount: 50, invoiceDate: '2030-03-01' })).status).toBe(409)
  })

  it('lets staff look but not change, and keeps companies apart', async () => {
    const person = await add('hr', { name: 'Private Person' })
    expect((await list('employee')).status).toBe(403)
    expect((await add('employee', { name: 'Nope' })).status).toBe(403)

    const outsider = await list('boss', other)
    expect(outsider.status).toBe(200)
    expect(outsider.body.contractors).toEqual([])
    const cross = await request(app).patch(`${base}/${person.body.id}?workspaceId=${other.id}`).set(as('boss', other)).send({ name: 'Taken over' })
    expect(cross.status).toBe(404)
  })
})
