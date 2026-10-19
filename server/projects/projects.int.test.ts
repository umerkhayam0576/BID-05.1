import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let clientId: string
let projectId: string
let storageRoot: string
let previousStorageRoot: string | undefined

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const api = {
  get: (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/projects${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant)),
  post: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/projects${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  patch: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/projects${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  del: (who: string, path: string, tenant: TestTenant = co) => request(app).delete(`/api/projects${path}?workspaceId=${tenant.id}`).set(as(who, tenant)),
}
const notifications = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications as Array<{ title: string; body: string; type: string }>)
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)

beforeAll(async () => {
  assertTestDatabase()
  previousStorageRoot = process.env.FILE_STORAGE_ROOT
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-project-files-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ProjCo', { owner: 'OWNER', sales: 'SALES', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', dan: 'EMPLOYEE', client1: 'CLIENT', client2: 'CLIENT' })
  other = await createTenant('ProjOther', { boss: 'OWNER' })
})

afterAll(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_ROOT
  else process.env.FILE_STORAGE_ROOT = previousStorageRoot
})

describe('client records', () => {
  it('sales can create and list clients; ordinary employees cannot see client identities', async () => {
    expect((await api.post('ann', '/clients', { name: 'Nope' })).status).toBe(403)
    expect((await api.post('sales', '/clients', { name: '  ' })).status).toBe(400)
    const created = await api.post('sales', '/clients', { name: 'Northstar Builders', email: 'ops@northstar.example' })
    expect(created.status).toBe(201)
    clientId = created.body.id
    expect((await api.get('sales', '/clients')).body.clients.map((c: { name: string }) => c.name)).toContain('Northstar Builders')
    expect((await api.get('ann', '/clients')).status).toBe(403)
    expect((await api.get('client1', '/clients')).status).toBe(403)
  })
})

describe('creating projects', () => {
  it('needs projects.manage, valid input and a client of the same company', async () => {
    expect((await api.post('ann', '', { name: 'Rogue' })).status).toBe(403)
    expect((await api.post('owner', '', { name: '  ' })).status).toBe(400)
    expect((await api.post('owner', '', { name: 'x', budget: -1 })).status).toBe(400)
    expect((await api.post('owner', '', { name: 'x', startDate: '2026-05-10', dueDate: '2026-05-01' })).status).toBe(400)
    expect((await api.post('owner', '', { name: 'x', dueDate: '2026-02-31' })).status).toBe(400)
    const foreignClient = (await api.post('boss', '/clients', { name: 'Foreign' }, other)).body.id
    expect((await api.post('owner', '', { name: 'x', clientId: foreignClient })).status).toBe(400)
    const created = await api.post('owner', '', { name: 'Tower Podium', clientId, dueDate: '2026-12-31', budget: 50000 })
    expect(created.status).toBe(201)
    expect(created.body.projectNumber).toBe('PRJ-0001')
    projectId = created.body.id
    expect((await audit())).toContain('project.created')
  })
})

describe('who can see a project', () => {
  it('nobody but managers sees it until they are given access; clients only with client access', async () => {
    const list = async (who: string) => ((await api.get(who, '')).body.projects as Array<{ id: string }>).map((p) => p.id)
    expect(await list('owner')).toContain(projectId)
    for (const who of ['ann', 'cat', 'client1']) {
      expect(await list(who), who).not.toContain(projectId)
      expect((await api.get(who, `/${projectId}`)).status, who).toBe(404)
    }
    expect((await api.get('boss', `/${projectId}`, other)).status).toBe(404)
    expect((await request(app).get(`/api/projects/${projectId}?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
  })

  it('access grants are validated: clients get client access only, staff never do', async () => {
    expect((await api.post('ann', `/${projectId}/access`, { userId: co.users.ann.id, accessRole: 'member' })).status).toBe(403)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.client1.id, accessRole: 'member' })).status).toBe(400)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.ann.id, accessRole: 'client' })).status).toBe(400)
    expect((await api.post('owner', `/${projectId}/access`, { userId: other.users.boss.id, accessRole: 'member' })).status).toBe(404)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.ann.id, accessRole: 'bogus' })).status).toBe(400)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.ann.id, accessRole: 'member' })).status).toBe(201)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.bob.id, accessRole: 'member' })).status).toBe(201)
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.client1.id, accessRole: 'client' })).status).toBe(201)
  })

  it('staff with access see the project but not its budget; managers do', async () => {
    const asAnn = await api.get('ann', `/${projectId}`)
    expect(asAnn.status).toBe(200)
    expect(asAnn.body.view).toBe('staff')
    expect(asAnn.body.project.budget).toBeUndefined()
    expect(asAnn.body.canManage).toBe(false)
    const asOwner = await api.get('owner', `/${projectId}`)
    expect(Number(asOwner.body.project.budget)).toBe(50000)
    expect((await api.get('cat', `/${projectId}`)).status).toBe(404)
    // a client user is never shown the staff view
    const asClient = await api.get('client1', `/${projectId}`)
    expect(asClient.body.view).toBe('client')
    expect(JSON.stringify(asClient.body)).not.toMatch(/budget|50000|tasks/)
  })

  it('access can be withdrawn', async () => {
    expect((await api.post('owner', `/${projectId}/access`, { userId: co.users.cat.id, accessRole: 'member' })).status).toBe(201)
    expect((await api.get('cat', `/${projectId}`)).status).toBe(200)
    expect((await api.del('owner', `/${projectId}/access/${co.users.cat.id}`)).status).toBe(200)
    expect((await api.get('cat', `/${projectId}`)).status).toBe(404)
    expect((await api.del('owner', `/${projectId}/access/${co.users.cat.id}`)).status).toBe(404)
  })
})

describe('tasks and separation of duties', () => {
  let taskId: string
  const act = (who: string, id: string, action: string, note = '') => api.post(who, `/tasks/${id}/transition`, { action, note })

  it('only a project manager creates tasks; assignee and reviewer must be different employees', async () => {
    const make = (who: string, body: Record<string, unknown>) => api.post(who, `/${projectId}/tasks`, { title: 'Model Level 3', ...body })
    expect((await make('ann', {})).status).toBe(403)
    expect((await make('owner', { title: ' ' })).status).toBe(400)
    expect((await make('owner', { assigneeUserId: co.users.ann.id, reviewerUserId: co.users.ann.id })).status).toBe(400)
    expect((await make('owner', { assigneeUserId: co.users.client1.id })).status).toBe(400)
    expect((await make('owner', { assigneeUserId: other.users.boss.id })).status).toBe(400)
    const created = await make('owner', { assigneeUserId: co.users.ann.id, reviewerUserId: co.users.bob.id, priority: 'high', dueDate: '2026-11-30', estimatedHours: 12.5 })
    expect(created.status).toBe(201)
    taskId = created.body.id
    expect((await notifications('ann')).some((n) => n.title === 'New task assigned to you')).toBe(true)
  })

  it('the review cycle: start, submit, return with a note, resubmit, approve - and nobody approves their own work', async () => {
    expect((await act('bob', taskId, 'start')).status).toBe(403)
    expect((await act('ann', taskId, 'submit')).status).toBe(409)
    expect((await act('ann', taskId, 'start')).status).toBe(200)
    expect((await act('ann', taskId, 'start')).status).toBe(409)
    expect((await act('ann', taskId, 'approve')).status).toBe(403)
    expect((await act('ann', taskId, 'submit')).status).toBe(200)
    expect((await notifications('bob')).some((n) => n.title === 'A task is waiting for your review')).toBe(true)
    expect((await act('ann', taskId, 'approve')).status).toBe(403)
    expect((await act('bob', taskId, 'return', '')).status).toBe(400)
    expect((await act('bob', taskId, 'return', 'Missing the stair core')).status).toBe(200)
    expect((await notifications('ann')).some((n) => n.title === 'Your task needs changes')).toBe(true)
    expect((await act('ann', taskId, 'start')).status).toBe(200)
    expect((await act('ann', taskId, 'submit')).status).toBe(200)
    expect((await act('bob', taskId, 'approve')).status).toBe(200)
    expect((await act('bob', taskId, 'approve')).status).toBe(409)
    const detail = await api.get('ann', `/${projectId}`)
    expect(detail.body.tasks.find((t: { id: string }) => t.id === taskId).status).toBe('done')
    const names = await audit()
    expect(names).toEqual(expect.arrayContaining(['task.created', 'task.start', 'task.submit', 'task.return', 'task.approve']))
  })

  it('people without access cannot touch a task; only the manager can cancel; the board counts progress', async () => {
    expect((await act('cat', taskId, 'cancel')).status).toBe(404)
    expect((await act('client1', taskId, 'cancel')).status).toBe(404)
    const second = (await api.post('owner', `/${projectId}/tasks`, { title: 'Second', assigneeUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })).body.id
    expect((await act('ann', second, 'cancel')).status).toBe(403)
    expect((await act('owner', second, 'cancel')).status).toBe(200)
    const list = (await api.get('owner', '')).body.projects.find((p: { id: string }) => p.id === projectId)
    expect(list.tasks).toEqual({ total: 2, open: 0, done: 1 })
    expect(list.progressPercent).toBe(100)
  })

  it('concurrent approvals of the same task: exactly one wins', async () => {
    const id = (await api.post('owner', `/${projectId}/tasks`, { title: 'Race', assigneeUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })).body.id
    await act('ann', id, 'start'); await act('ann', id, 'submit')
    const results = await Promise.all([1, 2, 3, 4].map(() => act('bob', id, 'approve')))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(results.filter((r) => r.status === 409)).toHaveLength(3)
  })
})

describe('deliverables: internal review, then client acceptance', () => {
  let deliverableId: string
  const t = (who: string, action: string, note = '') => api.post(who, `/deliverables/${deliverableId}/transition`, { action, note })
  const upload = (who: string, body: Record<string, unknown> = {}) => {
    const fileName = String(body.fileName ?? 'podium-v.rvt')
    const note = String(body.note ?? '')
    return request(app).post(`/api/projects/deliverables/${deliverableId}/versions?workspaceId=${co.id}`)
      .set(as(who)).set('X-File-Name', encodeURIComponent(fileName)).set('X-File-Note', encodeURIComponent(note))
      .type('application/octet-stream').send(Buffer.from(`${fileName} test contents`))
  }
  const clientView = async (who = 'client1') => (await api.get(who, `/${projectId}`)).body
  const download = (who: string, version: number, tenant: TestTenant = co) => request(app)
    .get(`/api/projects/deliverables/${deliverableId}/versions/${version}/download?workspaceId=${tenant.id}`).set(as(who, tenant))

  it('is created by a manager with a reviewer who is not the responsible person', async () => {
    const make = (who: string, body: Record<string, unknown>) => api.post(who, `/${projectId}/deliverables`, { title: 'Podium model', ...body })
    expect((await make('ann', {})).status).toBe(403)
    expect((await make('owner', { responsibleUserId: co.users.ann.id, reviewerUserId: co.users.ann.id })).status).toBe(400)
    expect((await make('owner', { taskId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400)
    const created = await make('owner', { responsibleUserId: co.users.ann.id, reviewerUserId: co.users.bob.id, dueDate: '2026-12-01' })
    expect(created.status).toBe(201)
    deliverableId = created.body.id
  })

  it('the client sees nothing until it is handed over', async () => {
    expect((await clientView()).deliverables).toEqual([])
    expect((await t('client1', 'accept')).status).toBe(404)
  })

  it('a version must exist before review; only the responsible person uploads; versions count up', async () => {
    expect((await t('ann', 'submit_review')).status).toBe(409)
    expect((await upload('bob')).status).toBe(403)
    expect((await upload('ann', { fileName: '  ' })).status).toBe(400)
    expect((await upload('ann', { fileName: '../secret.rvt' })).status).toBe(400)
    expect((await request(app).post(`/api/projects/deliverables/${deliverableId}/versions?workspaceId=${co.id}`).set(as('ann')).send({ fileName: 'forged.pdf', fileSizeBytes: 20 })).status).toBe(415)
    const previousLimit = process.env.DELIVERABLE_MAX_FILE_BYTES
    process.env.DELIVERABLE_MAX_FILE_BYTES = '4'
    try { expect((await upload('ann', { fileName: 'oversized.rvt' })).status).toBe(413) }
    finally {
      if (previousLimit === undefined) delete process.env.DELIVERABLE_MAX_FILE_BYTES
      else process.env.DELIVERABLE_MAX_FILE_BYTES = previousLimit
    }
    const v1 = await upload('ann', { note: 'first cut' })
    expect(v1.status).toBe(201)
    expect(v1.body.version).toBe(1)
    expect(v1.body.fileSizeBytes).toBeGreaterThan(0)
    expect(v1.body.sha256).toMatch(/^[0-9a-f]{64}$/)
    const staffFile = await download('ann', 1)
    expect(staffFile.status).toBe(200)
    expect(staffFile.body.toString()).toBe('podium-v.rvt test contents')
    expect((await download('client1', 1)).status).toBe(404)
    expect((await download('boss', 1, other)).status).toBe(404)
    expect((await download('ann', 99)).status).toBe(404)
    expect((await upload('ann')).status).toBe(409)

    const previousQuota = process.env.DELIVERABLE_WORKSPACE_QUOTA_BYTES
    process.env.DELIVERABLE_WORKSPACE_QUOTA_BYTES = '4'
    try { expect((await upload('ann', { fileName: 'overquota.rvt' })).status).toBe(413) }
    finally {
      if (previousQuota === undefined) delete process.env.DELIVERABLE_WORKSPACE_QUOTA_BYTES
      else process.env.DELIVERABLE_WORKSPACE_QUOTA_BYTES = previousQuota
    }

    const usage = await api.get('owner', '/storage/usage')
    expect(usage.status).toBe(200)
    expect(usage.body.provider).toBe('private-filesystem')
    expect(usage.body.usedBytes).toBe(v1.body.fileSizeBytes)
    expect((await api.get('ann', '/storage/usage')).status).toBe(403)
    expect((await api.get('client1', '/storage/usage')).status).toBe(404)
  })

  it('the reviewer decides; the responsible person cannot approve their own work', async () => {
    expect((await t('ann', 'submit_review')).status).toBe(200)
    expect((await upload('ann')).status).toBe(409)
    expect((await t('ann', 'approve')).status).toBe(403)
    expect((await t('owner', 'approve')).status).toBe(403)
    expect((await t('bob', 'return', '')).status).toBe(400)
    expect((await t('bob', 'return', 'Levels are off')).status).toBe(200)
    expect((await upload('ann', { fileName: 'podium-v2.rvt' })).body.version).toBe(2)
    expect((await t('ann', 'submit_review')).status).toBe(200)
    expect((await t('bob', 'approve')).status).toBe(200)
    expect((await clientView()).deliverables).toEqual([])
  })

  it('only a project manager hands it to the client, who is then notified', async () => {
    expect((await t('ann', 'submit_client')).status).toBe(403)
    expect((await t('bob', 'submit_client')).status).toBe(403)
    expect((await t('owner', 'submit_client')).status).toBe(200)
    expect((await t('owner', 'submit_client')).status).toBe(409)
    expect((await notifications('client1')).some((n) => n.title === 'A deliverable is ready for your review')).toBe(true)
    const view = await clientView()
    expect(view.deliverables).toHaveLength(1)
    expect(view.deliverables[0].status).toBe('submitted')
    expect(view.deliverables[0].versions.map((v: { version: number }) => v.version)).toEqual([2])
    expect(view.deliverables[0].versions[0].hasFile).toBe(true)
    expect((await download('client1', 2)).status).toBe(200)
    expect((await download('client1', 1)).status).toBe(404)
  })

  it('what the client sees leaves out staff, internal notes and costs', async () => {
    const text = JSON.stringify(await clientView())
    expect(text).not.toMatch(/Levels are off|ann|bob|reviewerName|responsibleName|uploadedBy|budget|reviewerUserId|responsibleUserId/)
  })

  it('a client without access to this project sees nothing and cannot act', async () => {
    expect((await api.get('client2', `/${projectId}`)).status).toBe(404)
    expect((await t('client2', 'accept')).status).toBe(404)
  })

  it('the client can ask for a revision (with a reason), and the team gets it as a change request', async () => {
    expect((await t('client1', 'request_revision', '')).status).toBe(400)
    expect((await t('client1', 'request_revision', 'Please add the east ramp')).status).toBe(200)
    expect((await download('client1', 2)).status).toBe(200)
    expect((await notifications('ann')).some((n) => n.title === 'The client asked for a revision')).toBe(true)
    const staff = await api.get('owner', `/${projectId}`)
    expect(staff.body.messages.some((m: { kind: string; body: string }) => m.kind === 'change_request' && m.body.includes('east ramp'))).toBe(true)
    expect((await clientView()).deliverables[0].status).toBe('revision_requested')
  })

  it('a revision is a new version that goes through review again; earlier versions are kept', async () => {
    expect((await t('client1', 'accept')).status).toBe(409)
    expect((await upload('ann', { fileName: 'podium-v3.rvt', note: 'east ramp added' })).body.version).toBe(3)
    expect((await download('client1', 2)).status).toBe(404)
    expect((await t('ann', 'submit_review')).status).toBe(200)
    expect((await t('bob', 'approve')).status).toBe(200)
    expect((await t('owner', 'submit_client')).status).toBe(200)
    const view = await clientView()
    const staffView = await api.get('owner', `/${projectId}`)
    const staffDeliverable = staffView.body.deliverables.find((x: { id: string }) => x.id === deliverableId)
    expect(staffDeliverable.versions).toHaveLength(3)
    expect(view.deliverables[0].versions.map((v: { version: number }) => v.version)).toEqual([3])
    expect((await download('client1', 3)).status).toBe(200)
  })

  it('staff cannot accept on the client\'s behalf; the client accepts, and that is recorded against the version', async () => {
    expect((await t('owner', 'accept')).status).toBe(403)
    expect((await t('ann', 'accept')).status).toBe(403)
    expect((await t('client1', 'accept')).status).toBe(200)
    expect((await t('client1', 'accept')).status).toBe(409)
    const staff = await api.get('owner', `/${projectId}`)
    const d = staff.body.deliverables.find((x: { id: string }) => x.id === deliverableId)
    expect(d.status).toBe('accepted')
    expect(d.acceptedAt).toBeTruthy()
    expect(d.acceptedVersion).toBe(3)
    expect(staff.body.messages.some((m: { body: string }) => m.body.includes('Accepted version 3'))).toBe(true)
    expect(await audit()).toEqual(expect.arrayContaining(['deliverable.created', 'deliverable.version_uploaded', 'deliverable.submit_review', 'deliverable.approve', 'deliverable.return', 'deliverable.submit_client', 'deliverable.request_revision', 'deliverable.accept']))
    expect((await t('client1', 'archive')).status).toBe(404)
    expect((await t('owner', 'archive')).status).toBe(200)
    expect((await download('ann', 1)).status).toBe(200)
  })

  it('another company cannot reach any of it', async () => {
    expect((await request(app).post(`/api/projects/deliverables/${deliverableId}/transition?workspaceId=${other.id}`).set(as('boss', other)).send({ workspaceId: other.id, action: 'archive' })).status).toBe(404)
    expect((await request(app).post(`/api/projects/deliverables/${deliverableId}/transition`).set(as('boss', other)).send({ workspaceId: co.id, action: 'archive' })).status).toBe(403)
  })
})

describe('the project conversation', () => {
  const messages = async (who: string) => (await api.get(who, `/${projectId}`)).body.messages as Array<{ body: string; audience?: string }>

  it('internal notes never reach the client; client-facing messages do', async () => {
    expect((await api.post('ann', `/${projectId}/messages`, { audience: 'internal', body: 'Budget is tight, do not mention it' })).status).toBe(201)
    expect((await api.post('ann', `/${projectId}/messages`, { audience: 'client', body: 'The model is on track for Friday.' })).status).toBe(201)
    const client = await messages('client1')
    expect(client.some((m) => m.body.includes('on track'))).toBe(true)
    expect(client.some((m) => m.body.includes('Budget is tight'))).toBe(false)
    expect((await messages('owner')).some((m) => m.body.includes('Budget is tight'))).toBe(true)
    expect((await notifications('client1')).some((n) => n.title === 'New message from the project team')).toBe(true)
  })

  it('a client can only write to the client conversation, and can send change requests and addenda', async () => {
    expect((await api.post('client1', `/${projectId}/messages`, { audience: 'internal', body: 'psst' })).status).toBe(201)
    expect((await messages('owner')).find((m) => m.body === 'psst')?.audience).toBe('client')
    const change = await api.post('client1', `/${projectId}/messages`, { kind: 'change_request', body: 'Please move the core 300mm east.' })
    expect(change.status).toBe(201)
    expect((await api.post('client1', `/${projectId}/messages`, { kind: 'addendum', body: 'Addendum 2 attached.' })).status).toBe(201)
    expect((await notifications('owner')).some((n) => n.title === 'The client requested a change')).toBe(true)
    expect((await api.post('client2', `/${projectId}/messages`, { body: 'hi' })).status).toBe(404)
    expect((await api.post('ann', `/${projectId}/messages`, { audience: 'internal', kind: 'change_request', body: 'x' })).status).toBe(400)
    expect((await api.post('ann', `/${projectId}/messages`, { body: '   ' })).status).toBe(400)
  })

  it('staff messages to the client are checked against the company policy: flagged mode delivers and alerts the owner', async () => {
    const sent = await api.post('ann', `/${projectId}/messages`, { audience: 'client', body: 'Call me on 0300 123 4567 to discuss' })
    expect(sent.status).toBe(201)
    expect(sent.body.flagged).toBe(true)
    const alerts = await request(app).get(`/api/comms/security-alerts?workspaceId=${co.id}`).set(as('owner'))
    expect(alerts.body.alerts.some((a: { source: string; excerpt: string; blocked: boolean }) => a.source === 'project' && a.excerpt.includes('0300') && !a.blocked)).toBe(true)
    expect((await notifications('owner')).some((n) => n.type === 'security')).toBe(true)
    // The same text sent internally is not a problem
    expect((await api.post('ann', `/${projectId}/messages`, { audience: 'internal', body: 'Call me on 0300 123 4567' })).body.flagged).toBe(false)
  })

  it('block mode refuses the message, stores nothing and still alerts', async () => {
    await request(app).put('/api/comms/message-policy').set(as('owner')).send({ workspaceId: co.id, mode: 'block' })
    const refused = await api.post('ann', `/${projectId}/messages`, { audience: 'client', body: 'Email me at ann@gmail.example please' })
    expect(refused.status).toBe(422)
    expect((await messages('client1')).some((m) => m.body.includes('gmail'))).toBe(false)
    const alerts = await request(app).get(`/api/comms/security-alerts?workspaceId=${co.id}`).set(as('owner'))
    expect(alerts.body.alerts.some((a: { source: string; blocked: boolean; excerpt: string }) => a.source === 'project' && a.blocked && a.excerpt.includes('gmail'))).toBe(true)
    // client messages are not policed
    expect((await api.post('client1', `/${projectId}/messages`, { body: 'You can reach me at client@acme.example' })).status).toBe(201)
    await request(app).put('/api/comms/message-policy').set(as('owner')).send({ workspaceId: co.id, mode: 'flag' })
  })
})

describe('finishing a project', () => {
  it('cannot be completed while work or handovers are open; then it is final', async () => {
    const open = await api.post('owner', `/${projectId}/tasks`, { title: 'Late task', assigneeUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })
    expect(open.status).toBe(201)
    const blocked = await api.patch('owner', `/${projectId}`, { status: 'completed' })
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/1 open task/)
    expect((await api.patch('ann', `/${projectId}`, { status: 'active' })).status).toBe(403)
    expect((await api.patch('owner', `/${projectId}`, { status: 'sideways' })).status).toBe(400)
    // Starting work now goes through the checked activation, not a plain edit.
    expect((await api.patch('owner', `/${projectId}`, { status: 'active' })).status).toBe(409)
    expect((await api.post('owner', `/${projectId}/activate`)).status).toBe(200)

    expect((await api.post('owner', `/tasks/${open.body.id}/transition`, { action: 'cancel' })).status).toBe(200)
    expect((await api.patch('owner', `/${projectId}`, { status: 'completed' })).status).toBe(200)
    expect((await api.patch('owner', `/${projectId}`, { status: 'active' })).status).toBe(409)
    expect((await api.post('owner', `/${projectId}/tasks`, { title: 'Too late' })).status).toBe(409)
    expect((await api.post('owner', `/${projectId}/deliverables`, { title: 'Too late' })).status).toBe(409)
    expect(await audit()).toContain('project.updated')
  })
})

describe('people picker', () => {
  it('lists employees and client accounts separately, for project managers only', async () => {
    expect((await api.get('ann', '/people')).status).toBe(403)
    expect((await api.get('client1', '/people')).status).toBe(403)
    const res = await api.get('owner', '/people')
    expect(res.status).toBe(200)
    expect(res.body.staff.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['ann', 'bob']))
    expect(res.body.staff.some((p: { name: string }) => p.name === 'client1')).toBe(false)
    expect(res.body.clientUsers.map((p: { name: string }) => p.name).sort()).toEqual(['client1', 'client2'])
    expect(JSON.stringify(res.body)).not.toContain(other.users.boss.id)
  })
})
