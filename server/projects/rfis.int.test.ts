import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let projectId: string
let otherProjectId: string

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const get = (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/rfis${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant))
const post = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/rfis${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const grant = (userId: string, accessRole: string) => request(app).post(`/api/projects/${projectId}/access`).set(as('owner')).send({ workspaceId: co.id, userId, accessRole })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('RfiCo', { owner: 'OWNER', ann: 'EMPLOYEE', bob: 'EMPLOYEE', outsider: 'EMPLOYEE', client1: 'CLIENT', client2: 'CLIENT' })
  other = await createTenant('RfiOther', { boss: 'OWNER' })
  projectId = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Harbour Fit-out', budget: 1000 })).body.id
  otherProjectId = (await request(app).post('/api/projects').set(as('boss', other)).send({ workspaceId: other.id, name: 'Elsewhere', budget: 1 })).body.id
  expect((await grant(co.users.ann.id, 'member')).status).toBe(201)
  expect((await grant(co.users.bob.id, 'member')).status).toBe(201)
  expect((await grant(co.users.client1.id, 'client')).status).toBe(201)
})

describe('project RFIs', () => {
  let fromClient: string
  let toClient: string

  it('a client raises a question; it is numbered, goes to the project owner and needs their response', async () => {
    expect((await post('client1', '', { projectId, subject: '', question: 'x' })).status).toBe(400)
    expect((await post('client1', '', { projectId, subject: 'Door schedule', question: 'Which door hardware applies?', dueDate: '2026-02-31' })).status).toBe(400)
    const created = await post('client1', '', { projectId, subject: 'Door schedule', question: 'Which door hardware applies?', dueDate: '2099-01-10', assigneeUserId: co.users.ann.id, direction: 'to_client' })  // a client cannot pick the responder or the direction
    expect(created.status).toBe(201)
    expect(created.body.rfi.number).toBe(1)
    expect(created.body.rfi.direction).toBe('from_client') // a client cannot send a question "to" themselves
    fromClient = created.body.rfi.id
    const ownerList = (await get('owner', '')).body
    expect(ownerList.rfis).toHaveLength(1)
    expect(ownerList.rfis[0]).toMatchObject({ subject: 'Door schedule', needsMyResponse: true, assigneeName: expect.any(String), projectName: 'Harbour Fit-out' })
    expect(ownerList.summary.needsMyResponse).toBe(1)
    // Someone else on the team can see it but it is not waiting on them.
    expect((await get('bob', '')).body.rfis[0].needsMyResponse).toBe(false)
    expect((await get('client1', '')).body.rfis[0].needsMyResponse).toBe(false)
  })

  it('the responder must be on the project team', async () => {
    expect((await post('owner', '', { projectId, subject: 'Q', question: 'Q', assigneeUserId: co.users.outsider.id })).status).toBe(400)
  })

  it('the company asks the client; the client sees it needs their response and answers it', async () => {
    const created = await post('owner', '', { projectId, subject: 'Site access', question: 'Who holds the keys?', direction: 'to_client', dueDate: '2000-01-01' })
    expect(created.status).toBe(201)
    expect(created.body.rfi.number).toBe(2)
    toClient = created.body.rfi.id
    const clientList = (await get('client1', '')).body
    const mine = clientList.rfis.find((r: { id: string }) => r.id === toClient)
    expect(mine).toMatchObject({ needsMyResponse: true, overdue: true })
    expect(clientList.summary.overdue).toBe(1)
    expect((await post('ann', `/${toClient}/respond`, { response: 'not my question' })).status).toBe(403)
    expect((await post('client1', `/${toClient}/respond`, { response: '' })).status).toBe(400)
    expect((await post('client1', `/${toClient}/respond`, { response: 'Reception has them.' })).status).toBe(200)
    expect((await post('client1', `/${toClient}/respond`, { response: 'again' })).status).toBe(409)
    expect((await get('owner', '?status=answered')).body.rfis.map((r: { id: string }) => r.id)).toEqual([toClient])
  })

  it('only the assigned team member (or a manager) answers a client question; the asker is notified', async () => {
    // The owner hands it to ann; from then on it is waiting on ann (and any manager).
    const logged = await post('owner', '', { projectId, subject: 'Window spec', question: 'Which glazing?', assigneeUserId: co.users.ann.id })
    expect(logged.status).toBe(201)
    expect((await get('ann', '')).body.rfis.find((r: { id: string }) => r.id === logged.body.rfi.id).needsMyResponse).toBe(true)
    expect((await post('bob', `/${logged.body.rfi.id}/respond`, { response: 'mine' })).status).toBe(403)
    expect((await post('client1', `/${fromClient}/respond`, { response: 'self' })).status).toBe(403)
    expect((await post('ann', `/${fromClient}/respond`, { response: 'not mine' })).status).toBe(403)
    expect((await post('ann', `/${logged.body.rfi.id}/respond`, { response: 'Double glazed.' })).status).toBe(200)
    expect((await post('owner', `/${fromClient}/respond`, { response: 'Use the type B set.' })).status).toBe(200)
    const note = (await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as('client1'))).body.notifications as Array<{ title: string }>
    expect(note.some((n) => n.title.includes('was answered'))).toBe(true)
    // the client's question was answered after they raised it, so it is no longer open
    expect((await get('client1', '?status=open')).body.rfis.map((r: { id: string }) => r.id)).not.toContain(fromClient)
  })

  it('closing needs the person who raised it or a manager', async () => {
    expect((await post('client1', `/${fromClient}/close`)).status).toBe(403)
    expect((await post('bob', `/${fromClient}/close`)).status).toBe(403)
    expect((await post('owner', `/${fromClient}/close`)).status).toBe(200)
    expect((await post('owner', `/${fromClient}/close`)).status).toBe(409)
  })

  it('is isolated: other clients, outsiders and other companies see nothing and cannot act', async () => {
    expect((await get('client2', '')).body.rfis).toEqual([])
    expect((await get('outsider', '')).body.rfis).toEqual([])
    expect((await post('client2', '', { projectId, subject: 'x', question: 'y' })).status).toBe(404)
    expect((await post('client2', `/${toClient}/respond`, { response: 'x' })).status).toBe(404)
    expect((await post('boss', '', { projectId, subject: 'x', question: 'y' }, other)).status).toBe(404)
    expect((await post('boss', `/${toClient}/close`, {}, other)).status).toBe(404)
    expect((await get('boss', '', other)).body.rfis).toEqual([])
    expect((await post('boss', '', { projectId: otherProjectId, subject: 'Own', question: 'Own' }, other)).status).toBe(201)
    expect((await get('boss', '', other)).body.rfis).toHaveLength(1)
  })

  it('records the raising, answering and closing in the audit trail', async () => {
    const logs = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>
    const actions = logs.map((l) => l.action)
    expect(actions).toEqual(expect.arrayContaining(['rfi.raised', 'rfi.answered', 'rfi.closed']))
  })
})
