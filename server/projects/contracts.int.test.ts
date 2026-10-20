import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let clientId: string
let projectId: string

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path = '', t: TestTenant = co) => request(app).get(`/api/contracts${path}?workspaceId=${t.id}`).set(as(who, t))
const post = (who: string, path: string, body: Record<string, unknown> = {}, t: TestTenant = co) => request(app).post(`/api/contracts${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const patch = (who: string, path: string, body: Record<string, unknown> = {}, t: TestTenant = co) => request(app).patch(`/api/contracts${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ContractCo', { owner: 'OWNER', sales: 'SALES', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('ContractOther', { boss: 'OWNER' })
  clientId = (await request(app).post('/api/projects/clients').set(as('owner')).send({ workspaceId: co.id, name: 'Northstar' })).body.id
  projectId = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Fit-out', budget: 100 })).body.id
})

describe('contracts', () => {
  let id: string

  it('is created by someone who manages clients, with valid input and links in the same company', async () => {
    expect((await post('ann', '', { title: 'x' })).status).toBe(403)
    expect((await post('owner', '', { title: '  ' })).status).toBe(400)
    expect((await post('owner', '', { title: 'x', value: -5 })).status).toBe(400)
    expect((await post('owner', '', { title: 'x', startDate: '2026-02-31' })).status).toBe(400)
    expect((await post('owner', '', { title: 'x', startDate: '2026-05-01', endDate: '2026-04-01' })).status).toBe(400)
    expect((await post('owner', '', { title: 'x', clientId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400)
    const created = await post('owner', '', { title: 'Master services agreement', contractNumber: 'MSA-1', clientId, projectId, value: 12000, currency: 'usd', startDate: '2026-01-01', endDate: '2099-01-01', terms: 'Net 30.' })
    expect(created.status).toBe(201)
    expect(created.body.contract.status).toBe('draft')
    id = created.body.contract.id
  })

  it('is listed with client and project names, and hidden from clients and other companies', async () => {
    const list = (await get('owner')).body.contracts
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ title: 'Master services agreement', clientName: 'Northstar', projectName: 'Fit-out', currency: 'USD', value: '12000.00' })
    expect((await get('sales')).status).toBe(200)
    expect((await get('ann')).status).toBe(403)
    expect((await get('client1')).status).toBe(403)
    expect((await get('boss', '', other)).body.contracts).toEqual([])
    expect((await patch('boss', `/${id}`, { title: 'hijack' }, other)).status).toBe(404)
    expect((await post('boss', `/${id}/status`, { status: 'sent' }, other)).status).toBe(404)
  })

  it('can be edited while a draft, then moves through its life in order', async () => {
    expect((await patch('owner', `/${id}`, { value: 15000 })).status).toBe(200)
    expect((await post('owner', `/${id}/status`, { status: 'active' })).status).toBe(409) // cannot skip being signed
    expect((await post('owner', `/${id}/status`, { status: 'sent' })).status).toBe(200)
    expect((await post('owner', `/${id}/status`, { status: 'signed' })).status).toBe(400) // who signed?
    expect((await post('owner', `/${id}/status`, { status: 'signed', signedByName: 'J. Rivera' })).status).toBe(200)
    expect((await patch('owner', `/${id}`, { value: 1 })).status).toBe(409) // a signed contract is not edited
    expect((await post('owner', `/${id}/status`, { status: 'active' })).status).toBe(200)
    const row = (await get('owner')).body.contracts[0]
    expect(row).toMatchObject({ status: 'active', value: '15000.00', signedByName: 'J. Rivera', pastEnd: false, endingSoon: false })
    expect(row.signedAt).toBeTruthy()
    expect((await post('owner', `/${id}/status`, { status: 'completed' })).status).toBe(200)
    expect((await post('owner', `/${id}/status`, { status: 'active' })).status).toBe(409)
  })

  it('flags an active contract that is ending soon or past its end date', async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    const a = (await post('owner', '', { title: 'Ending', endDate: soon })).body.contract.id
    const b = (await post('owner', '', { title: 'Lapsed', endDate: '2000-01-01' })).body.contract.id
    for (const x of [a, b]) {
      await post('owner', `/${x}/status`, { status: 'signed', signedByName: 'A. Signer' })
      await post('owner', `/${x}/status`, { status: 'active' })
    }
    const list = (await get('owner')).body.contracts as Array<{ title: string; endingSoon: boolean; pastEnd: boolean }>
    expect(list.find((c) => c.title === 'Ending')).toMatchObject({ endingSoon: true, pastEnd: false })
    expect(list.find((c) => c.title === 'Lapsed')).toMatchObject({ endingSoon: false, pastEnd: true })
  })

  it('the company context tells each screen which permissions the person has', async () => {
    const ctx = async (who: string) => (await request(app).get(`/api/workspace/context/${co.id}`).set(as(who))).body
    expect((await ctx('owner')).permissions).toEqual(expect.arrayContaining(['clients.manage', 'finance.view']))
    const ann = await ctx('ann')
    expect(ann.permissions).not.toContain('clients.manage')
    expect(ann.permissions).not.toContain('finance.view')
  })

  it('records each step in the audit trail', async () => {
    const logs = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['contract.created', 'contract.updated', 'contract.sent', 'contract.signed', 'contract.active', 'contract.completed']))
  })
})
