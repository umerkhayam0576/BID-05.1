import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/services${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const send = (method: 'post' | 'patch', who: string, path: string, body: object = {}, t: TestTenant = co) => request(app)[method](`/api/services${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const createProject = async (body: object = {}) => (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: `Project ${Math.random().toString(36).slice(2, 7)}`, ...body })).body.id as string
const apply = (who: string, projectId: string, body: object, t: TestTenant = co) => request(app).post(`/api/projects/${projectId}/apply-template`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const tasksOf = async (projectId: string) => db.select().from(schema.projectTasks).where(eq(schema.projectTasks.projectId, projectId))
const deliverablesOf = async (projectId: string) => db.select().from(schema.projectDeliverables).where(eq(schema.projectDeliverables.projectId, projectId))

const surveyTemplate = {
  name: 'Site survey',
  tasks: [
    { title: 'Visit the site', offsetDays: 0, estimatedHours: 4, priority: 'high' },
    { title: 'Draw up measurements', description: 'From the field notes', offsetDays: 3, estimatedHours: '6.5' },
    { title: 'Internal review', offsetDays: 5 },
  ],
  deliverables: [{ title: 'Survey report', description: 'PDF', offsetDays: 7 }],
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('CatalogCo', { owner: 'OWNER', ann: 'EMPLOYEE', bob: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('CatalogOther', { boss: 'OWNER' })
})

describe('who can use the catalog', () => {
  it('staff can read it, only service managers can change it, clients and strangers get nothing', async () => {
    expect((await get('ann', '/')).status).toBe(200)
    expect((await get('ann', '/categories')).body.canManage).toBe(false)
    expect((await send('post', 'ann', '/categories', { name: 'Nope' })).status).toBe(403)
    expect((await send('post', 'ann', '/', { name: 'Nope' })).status).toBe(403)
    expect((await send('post', 'ann', '/templates', { name: 'Nope' })).status).toBe(403)
    for (const path of ['/', '/categories', '/templates/list']) expect((await get('client1', path)).status).toBe(403)
    expect((await request(app).get(`/api/services?workspaceId=${co.id}`)).status).toBe(401)
    expect((await request(app).get(`/api/services?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await get('owner', '/categories')).body.canManage).toBe(true)
  })
})

describe('categories', () => {
  it('are created, renamed, ordered and archived; names are unique ignoring case', async () => {
    const created = await send('post', 'owner', '/categories', { name: 'Surveying', sortOrder: 2 })
    expect(created.status).toBe(201)
    expect((await send('post', 'owner', '/categories', { name: 'surveying' })).status).toBe(409)
    expect((await send('post', 'owner', '/categories', { name: '  ' })).status).toBe(400)
    expect((await send('post', 'owner', '/categories', { name: 'X', sortOrder: -1 })).status).toBe(400)
    const second = await send('post', 'owner', '/categories', { name: 'Design', sortOrder: 1 })
    const names = (await get('ann', '/categories')).body.categories.map((c: { name: string }) => c.name)
    expect(names.indexOf('Design')).toBeLessThan(names.indexOf('Surveying'))
    expect((await send('patch', 'owner', `/categories/${created.body.category.id}`, { name: 'Design' })).status).toBe(409)
    const renamed = await send('patch', 'owner', `/categories/${created.body.category.id}`, { name: 'Field surveying' })
    expect(renamed.body.category.name).toBe('Field surveying')
    expect((await send('patch', 'owner', `/categories/${second.body.category.id}`, { status: 'frozen' })).status).toBe(400)
    expect((await send('patch', 'boss', `/categories/${created.body.category.id}`, { name: 'Hijack' }, other)).status).toBe(404)
  })
})

describe('services', () => {
  it('are created with an internal price, validated, and unique by name', async () => {
    const category = (await send('post', 'owner', '/categories', { name: 'Modelling' })).body.category
    const created = await send('post', 'owner', '/', { name: 'Rebar detailing', categoryId: category.id, description: 'Shop drawings', pricingUnit: 'hour', defaultPrice: '85.5', currency: 'usd', defaultDurationDays: 14 })
    expect(created.status).toBe(201)
    expect(created.body.service).toMatchObject({ name: 'Rebar detailing', defaultPrice: '85.50', currency: 'USD', pricingUnit: 'hour', defaultDurationDays: 14, categoryId: category.id })
    expect((await send('post', 'owner', '/', { name: 'REBAR DETAILING' })).status).toBe(409)
    expect((await send('post', 'owner', '/', { name: '' })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'Bad price', defaultPrice: -5, currency: 'USD' })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'Bad price 2', defaultPrice: '1.234', currency: 'USD' })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'No currency', defaultPrice: 10 })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'Bad unit', pricingUnit: 'parsec' })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'Bad duration', defaultDurationDays: 0 })).status).toBe(400)
    expect((await send('post', 'owner', '/', { name: 'Free service' })).body.service).toMatchObject({ defaultPrice: null, currency: null, pricingUnit: 'fixed' })
    const foreign = (await send('post', 'boss', '/categories', { name: 'Foreign' }, other)).body.category
    expect((await send('post', 'owner', '/', { name: 'Wrong category', categoryId: foreign.id })).status).toBe(400)
  })

  it('can be edited and archived; archived services disappear from the default list, and archived categories cannot be chosen', async () => {
    const category = (await send('post', 'owner', '/categories', { name: 'Old things' })).body.category
    const service = (await send('post', 'owner', '/', { name: 'Legacy service', defaultPrice: 100, currency: 'USD' })).body.service
    const edited = await send('patch', 'owner', `/${service.id}`, { defaultPrice: '120', currency: 'USD', categoryId: category.id })
    expect(edited.body.service).toMatchObject({ defaultPrice: '120.00', categoryId: category.id })
    const cleared = await send('patch', 'owner', `/${service.id}`, { defaultPrice: null })
    expect(cleared.body.service).toMatchObject({ defaultPrice: null, currency: null })
    expect((await send('patch', 'owner', `/${service.id}`, { status: 'archived' })).body.service.status).toBe('archived')
    expect(((await get('ann', '/')).body.services as Array<{ id: string }>).some((s) => s.id === service.id)).toBe(false)
    expect(((await get('ann', '/?includeArchived=true')).body.services as Array<{ id: string }>).some((s) => s.id === service.id)).toBe(true)
    await send('patch', 'owner', `/categories/${category.id}`, { status: 'archived' })
    expect((await send('post', 'owner', '/', { name: 'Into archived', categoryId: category.id })).status).toBe(400)
    expect((await request(app).patch(`/api/services/${service.id}`).set(as('boss', other)).send({ workspaceId: co.id, name: 'Hijack' })).status).toBe(403)
    expect((await send('patch', 'boss', `/${service.id}`, { name: 'Hijack' }, other)).status).toBe(404)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))
    const actions = (audit.body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(actions).toEqual(expect.arrayContaining(['service.created', 'service.updated', 'service_category.created']))
  })
})

describe('project templates', () => {
  it('are saved with their tasks and deliverables, and refused when an item is wrong', async () => {
    const created = await send('post', 'owner', '/templates', surveyTemplate)
    expect(created.status).toBe(201)
    expect(created.body.template.tasks).toHaveLength(3)
    expect(created.body.template.tasks[1]).toMatchObject({ title: 'Draw up measurements', offsetDays: 3, estimatedHours: '6.50', priority: 'normal' })
    expect(created.body.template.tasks[0].priority).toBe('high')
    expect((await send('post', 'owner', '/templates', { name: 'site SURVEY' })).status).toBe(409)
    expect((await send('post', 'owner', '/templates', { name: 'No title', tasks: [{ title: '' }] })).status).toBe(400)
    expect((await send('post', 'owner', '/templates', { name: 'Neg offset', tasks: [{ title: 'x', offsetDays: -1 }] })).status).toBe(400)
    expect((await send('post', 'owner', '/templates', { name: 'Big offset', deliverables: [{ title: 'x', offsetDays: 99999 }] })).status).toBe(400)
    expect((await send('post', 'owner', '/templates', { name: 'Bad hours', tasks: [{ title: 'x', estimatedHours: -3 }] })).status).toBe(400)
    expect((await send('post', 'owner', '/templates', { name: 'Not a list', tasks: 'many' })).status).toBe(400)
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ title: `t${i}` }))
    const refused = await send('post', 'owner', '/templates', { name: 'Too many', tasks: tooMany })
    expect(refused.status).toBe(400)
    expect((await get('ann', '/templates/list')).body.templates.map((t: { name: string }) => t.name)).not.toContain('Too many')
    const foreignService = (await send('post', 'boss', '/', { name: 'Foreign service' }, other)).body.service
    expect((await send('post', 'owner', '/templates', { name: 'Wrong service', serviceId: foreignService.id })).status).toBe(400)
  })
})

describe('applying a template to a project', () => {
  it('creates the tasks and deliverables with due dates counted from the start date, records it, and is not repeated by accident', async () => {
    const template = (await send('post', 'owner', '/templates', { ...surveyTemplate, name: 'Survey for applying' })).body.template
    const projectId = await createProject({ startDate: '2035-03-05' })
    const res = await apply('owner', projectId, { templateId: template.id })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ tasks: 3, deliverables: 1, templateName: 'Survey for applying' })
    const tasks = await tasksOf(projectId)
    expect(tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Draw up measurements', 'Internal review', 'Visit the site'])
    const due = Object.fromEntries(tasks.map((t: { title: string; dueDate: string }) => [t.title, t.dueDate]))
    expect(due).toEqual({ 'Visit the site': '2035-03-05', 'Draw up measurements': '2035-03-08', 'Internal review': '2035-03-10' })
    expect(tasks.find((t: { title: string }) => t.title === 'Visit the site')).toMatchObject({ priority: 'high', estimatedHours: '4.00', status: 'todo' })
    const deliverables = await deliverablesOf(projectId)
    expect(deliverables).toHaveLength(1)
    expect(deliverables[0]).toMatchObject({ title: 'Survey report', dueDate: '2035-03-12', status: 'draft' })

    const again = await apply('owner', projectId, { templateId: template.id })
    expect(again.status).toBe(409)
    expect(again.body.error).toMatch(/already applied/)
    expect(await tasksOf(projectId)).toHaveLength(3)
    expect((await apply('owner', projectId, { templateId: template.id, allowRepeat: true, startDate: '2035-04-01' })).status).toBe(201)
    expect(await tasksOf(projectId)).toHaveLength(6)
    const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, projectId))
    expect((project.metadata as { appliedTemplates: unknown[] }).appliedTemplates).toHaveLength(2)
  })

  it('copies the work: editing the template afterwards changes nothing in the project', async () => {
    const template = (await send('post', 'owner', '/templates', { name: 'Copy semantics', tasks: [{ title: 'Original task', offsetDays: 1 }] })).body.template
    const projectId = await createProject({ startDate: '2035-05-01' })
    expect((await apply('owner', projectId, { templateId: template.id })).status).toBe(201)
    expect((await send('patch', 'owner', `/templates/${template.id}`, { tasks: [{ title: 'Renamed task', offsetDays: 9 }] })).status).toBe(200)
    const tasks = await tasksOf(projectId)
    expect(tasks.map((t: { title: string; dueDate: string }) => `${t.title} ${t.dueDate}`)).toEqual(['Original task 2035-05-02'])
  })

  it('uses today when the project has no start date and none is given, and a given date wins', async () => {
    const template = (await send('post', 'owner', '/templates', { name: 'Dates', tasks: [{ title: 'Task', offsetDays: 2 }] })).body.template
    const noStart = await createProject()
    expect((await apply('owner', noStart, { templateId: template.id })).status).toBe(201)
    const expected = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
    expect([expected, new Date(Date.now() + 86_400_000 * 2 + 3_600_000).toISOString().slice(0, 10)]).toContain((await tasksOf(noStart))[0].dueDate)
    const withStart = await createProject({ startDate: '2036-01-01' })
    expect((await apply('owner', withStart, { templateId: template.id, startDate: '2036-02-10' })).status).toBe(201)
    expect((await tasksOf(withStart))[0].dueDate).toBe('2036-02-12')
    expect((await apply('owner', withStart, { templateId: template.id, startDate: '2036-02-31', allowRepeat: true })).status).toBe(400)
  })

  it('refuses archived or empty templates, finished projects, other companies, and anyone who is not a project manager', async () => {
    const archived = (await send('post', 'owner', '/templates', { name: 'To archive', tasks: [{ title: 'x' }] })).body.template
    await send('patch', 'owner', `/templates/${archived.id}`, { status: 'archived' })
    const empty = (await send('post', 'owner', '/templates', { name: 'Empty one' })).body.template
    const live = (await send('post', 'owner', '/templates', { name: 'Live one', tasks: [{ title: 'x' }] })).body.template
    const projectId = await createProject()
    expect((await apply('owner', projectId, { templateId: archived.id })).status).toBe(409)
    expect((await apply('owner', projectId, { templateId: empty.id })).status).toBe(409)
    expect((await apply('owner', projectId, {})).status).toBe(400)
    expect((await apply('owner', projectId, { templateId: '00000000-0000-4000-8000-000000000001' })).status).toBe(404)

    // A member of the project who does not manage it cannot add work this way; a stranger cannot even see the project.
    await request(app).post(`/api/projects/${projectId}/access`).set(as('owner')).send({ workspaceId: co.id, userId: co.users.ann.id, accessRole: 'member' })
    expect((await apply('ann', projectId, { templateId: live.id })).status).toBe(403)
    expect((await apply('bob', projectId, { templateId: live.id })).status).toBe(404)
    expect((await apply('client1', projectId, { templateId: live.id })).status).toBe(404)
    expect((await apply('boss', projectId, { templateId: live.id }, other)).status).toBe(404)
    const foreignTemplate = (await send('post', 'boss', '/templates', { name: 'Foreign', tasks: [{ title: 'x' }] }, other)).body.template
    expect((await apply('owner', projectId, { templateId: foreignTemplate.id })).status).toBe(404)

    await db.update(schema.projects).set({ status: 'completed' }).where(eq(schema.projects.id, projectId))
    expect((await apply('owner', projectId, { templateId: live.id })).status).toBe(409)
    expect(await tasksOf(projectId)).toHaveLength(0)
  })
})
