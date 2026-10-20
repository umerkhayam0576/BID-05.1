import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/**
 * A company is set up from nothing, in its own words: nothing about any particular line of business is built in or created for it.
 * These tests pin that down, so a construction firm, a farm and a design studio all start from the same blank page.
 */
let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let co: TestTenant
let rival: TestTenant
let storageRoot = ''
let previousStorageRoot: string | undefined

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const createCompany = (who: string, body: Record<string, unknown>, t: TestTenant = co) => request(app).post('/api/entities').set(as(who, t)).send({ name: `Generic ${Math.random().toString(36).slice(2, 7)}`, legalStructure: 'llc', industryType: 'services', country: 'United States', ...body })
const projectSettings = (who: string, t: TestTenant = co) => request(app).get(`/api/projects/settings?workspaceId=${t.id}`).set(as(who, t))

beforeAll(async () => {
  assertTestDatabase()
  previousStorageRoot = process.env.FILE_STORAGE_ROOT
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-generic-files-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('GenericCo', { owner: 'OWNER', ann: 'EMPLOYEE', bob: 'EMPLOYEE', fin: 'FINANCE' })
  rival = await createTenant('GenericRival', { boss: 'OWNER' })
})
afterAll(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_ROOT
  else process.env.FILE_STORAGE_ROOT = previousStorageRoot
})

describe('registering a company in its own words', () => {
  it('"other" needs a description of the business, which is kept and shown; any industry may add one', async () => {
    expect((await createCompany('owner', { industryType: 'other' })).status).toBe(400)
    expect((await createCompany('owner', { industryType: 'other', industryLabel: '   ' })).status).toBe(400)
    expect((await createCompany('owner', { industryType: 'other', industryLabel: 'x'.repeat(81) })).status).toBe(400)
    const created = await createCompany('owner', { industryType: 'other', industryLabel: 'Landscape design' })
    expect(created.status).toBe(201)
    const listed = (await request(app).get('/api/entities').set(as('owner'))).body.entities as Array<{ id: string; industryType: string; industryLabel: string | null }>
    expect(listed.find((e) => e.id === created.body.entity.id)).toMatchObject({ industryType: 'other', industryLabel: 'Landscape design' })
    const withLabel = await createCompany('owner', { industryType: 'agriculture', industryLabel: 'Organic orchards' })
    expect(withLabel.status).toBe(201)
    const plain = await createCompany('owner', { industryType: 'construction_management' })
    expect(plain.status).toBe(201)
    const all = (await request(app).get('/api/entities').set(as('owner'))).body.entities as Array<{ id: string; industryLabel: string | null }>
    expect(all.find((e) => e.id === plain.body.entity.id)!.industryLabel).toBeNull()
    expect((await createCompany('owner', { industryType: 'astrology' })).status).toBe(400)
  })

  it('starts blank whatever the industry: no departments, services, templates or sample work are created for it', async () => {
    for (const industryType of ['construction_management', 'agriculture', 'manufacturing', 'services']) {
      const created = await createCompany('owner', { industryType })
      expect(created.status).toBe(201)
      const id = created.body.entity.id as string
      const count = async (table: unknown) => (await db.select().from(table as typeof schema.departments).where(eq((table as typeof schema.departments).workspaceId, id))).length
      expect(await count(schema.departments)).toBe(0)
      expect(await count(schema.services)).toBe(0)
      expect(await count(schema.serviceCategories)).toBe(0)
      expect(await count(schema.projectTemplates)).toBe(0)
      expect(await count(schema.projects)).toBe(0)
      expect(await count(schema.clients)).toBe(0)
      expect(await count(schema.salesLeads)).toBe(0)
      expect(await count(schema.paymentConnections)).toBe(0)
    }
  })

  it('lets the owner add their own departments and services straight away', async () => {
    const created = await createCompany('owner', { industryType: 'other', industryLabel: 'Boat building' })
    const id = created.body.entity.id as string
    const dept = await request(app).post('/api/workspace/departments').set(as('owner')).send({ workspaceId: id, name: 'Hull fabrication' })
    expect(dept.status).toBe(201)
    const svc = await request(app).post('/api/services').set(as('owner')).send({ workspaceId: id, name: 'Custom hull build', pricingUnit: 'fixed', defaultPrice: '25000', currency: 'USD' })
    expect(svc.status).toBe(201)
    const category = await request(app).post('/api/services/categories').set(as('owner')).send({ workspaceId: id, name: 'Marine' })
    expect(category.status).toBe(201)
    const listed = await request(app).get(`/api/workspace/departments?workspaceId=${id}`).set(as('owner'))
    expect(JSON.stringify(listed.body)).toContain('Hull fabrication')
  })
})

describe('the file types a company accepts', () => {
  let projectId: string
  let deliverableId: string
  let rivalDeliverableId: string
  const upload = (fileName: string, id = deliverableId, tenant: TestTenant = co, who = 'owner') =>
    request(app).post(`/api/projects/deliverables/${id}/versions?workspaceId=${tenant.id}`).set(as(who, tenant)).set('X-File-Name', encodeURIComponent(fileName)).type('application/octet-stream').send(Buffer.from(`${fileName} contents ${Math.random()}`))
  const save = (body: Record<string, unknown>, tenant: TestTenant = co, who = 'owner') =>
    request(app).put('/api/projects/settings').set(as(who, tenant)).send({ workspaceId: tenant.id, startRule: 'none', ...body })

  beforeAll(async () => {
    projectId = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Files project' })).body.id
    deliverableId = (await request(app).post(`/api/projects/${projectId}/deliverables`).set(as('owner')).send({ workspaceId: co.id, title: 'Package', responsibleUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })).body.id
    const rivalProject = (await request(app).post('/api/projects').set(as('boss', rival)).send({ workspaceId: rival.id, name: 'Rival project' })).body.id
    rivalDeliverableId = (await request(app).post(`/api/projects/${rivalProject}/deliverables`).set(as('boss', rival)).send({ workspaceId: rival.id, title: 'Rival package' })).body.id
  })

  it('without a choice, the standard list applies: everyday office files, images, archives and drawings', async () => {
    const settings = (await projectSettings('owner')).body
    expect(settings.allowedFileExtensions).toBeNull()
    for (const extension of ['.pdf', '.docx', '.xlsx', '.pptx', '.png', '.zip', '.csv', '.rvt', '.dwg']) expect(settings.defaultFileExtensions).toContain(extension)
    expect(settings.fileTypePresets.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(['documents', 'images', 'archives', 'engineering']))
    expect(settings.blockedFileExtensions).toEqual(expect.arrayContaining(['.exe', '.html', '.svg', '.js', '.bat']))
    expect((await upload('proposal.docx')).status).toBe(201)
    expect((await upload('model.rvt')).status).toBe(201)
  })

  it('a company can choose its own list: other types are then refused, with a message saying who can change it', async () => {
    const saved = await save({ allowedFileExtensions: ['PDF', '.Png', 'docx', 'pdf'] })
    expect(saved.status).toBe(200)
    expect((await projectSettings('owner')).body.allowedFileExtensions).toEqual(['.docx', '.pdf', '.png'])
    expect((await upload('plan.pdf')).status).toBe(201)
    const refused = await upload('model.rvt')
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatch(/does not accept \.rvt files/)
    expect(refused.body.error).toMatch(/administrator can change/)
    expect((await upload('sheet.xlsx')).status).toBe(400)
    // Another company is not affected.
    expect((await upload('model.rvt', rivalDeliverableId, rival, 'boss')).status).toBe(201)
  })

  it('never accepts programs, scripts or pages a browser would run, even when a company asks', async () => {
    for (const bad of ['.exe', 'bat', '.HTML', '.svg', '.js', '.ps1', '.php', '.iso']) {
      const res = await save({ allowedFileExtensions: ['.pdf', bad] })
      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/can never be accepted/)
    }
    expect((await projectSettings('owner')).body.allowedFileExtensions).toEqual(['.docx', '.pdf', '.png'])
    // A global setting cannot sneak one in either.
    expect((await upload('run.exe')).status).toBe(400)
    expect((await upload('page.html')).status).toBe(400)
  })

  it('refuses malformed lists, and needs the authority to change anything', async () => {
    for (const bad of ['pdf', [], [''], ['.p df'], ['.toolongextension1'], Array.from({ length: 81 }, (_, i) => `.a${i}`), [123]]) expect((await save({ allowedFileExtensions: bad })).status).toBe(400)
    expect((await save({ allowedFileExtensions: ['.pdf'] }, co, 'ann')).status).toBe(403)
    expect((await save({ allowedFileExtensions: ['.pdf'] }, co, 'fin')).status).toBe(403)
    expect((await request(app).put('/api/projects/settings').send({ workspaceId: co.id, startRule: 'none', allowedFileExtensions: ['.pdf'] })).status).toBe(401)
    expect((await projectSettings('owner')).body.allowedFileExtensions).toEqual(['.docx', '.pdf', '.png'])
  })

  it('saving other settings keeps the choice; sending null returns to the standard list; the change is audited', async () => {
    expect((await save({ timezone: 'UTC' })).status).toBe(200)
    expect((await projectSettings('owner')).body.allowedFileExtensions).toEqual(['.docx', '.pdf', '.png'])
    expect((await save({ allowedFileExtensions: null })).status).toBe(200)
    expect((await projectSettings('owner')).body.allowedFileExtensions).toBeNull()
    expect((await upload('model2.rvt')).status).toBe(201)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))
    expect((audit.body.logs as Array<{ action: string }>).filter((l) => l.action === 'project.settings_changed').length).toBeGreaterThanOrEqual(3)
  })
})
