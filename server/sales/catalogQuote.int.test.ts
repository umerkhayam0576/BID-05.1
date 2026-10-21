import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/** Quotations priced from the service catalog, and the service's project template arriving with the project. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let leadId = ''
let clientEmail = ''
let survey = ''
let archived = ''
let rupees = ''
let noPrice = ''
let foreign = ''

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const post = (who: string, url: string, body: object = {}, t: TestTenant = co) => request(app).post(url).set(as(who, t)).send({ workspaceId: t.id, ...body })
const patch = (who: string, url: string, body: object = {}) => request(app).patch(url).set(as(who)).send({ workspaceId: co.id, ...body })
const quote = (items: object[], extra: object = {}) => post('owner', '/api/sales/quotes', { leadId, title: 'Catalog quote', clientEmail, currency: 'USD', items, ...extra })

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('CatalogQuoteCo', { owner: 'OWNER', client1: 'CLIENT' })
  other = await createTenant('CatalogQuoteOther', { boss: 'OWNER' })
  clientEmail = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.client1.id)))[0].email
  leadId = (await post('owner', '/api/sales/leads', { companyName: 'Apex', clientName: 'Sam', phone: '+15552001003', ownerUserId: co.users.owner.id })).body.id
  const service = async (body: object, t: TestTenant = co) => (await post(t === co ? 'owner' : 'boss', '/api/services', body, t)).body.service.id as string
  survey = await service({ name: 'Site survey', defaultPrice: 1500, currency: 'USD', pricingUnit: 'fixed' })
  archived = await service({ name: 'Old service', defaultPrice: 10, currency: 'USD', pricingUnit: 'fixed' })
  await patch('owner', `/api/services/${archived}`, { status: 'archived' })
  rupees = await service({ name: 'Rupee service', defaultPrice: 5000, currency: 'PKR', pricingUnit: 'fixed' })
  noPrice = await service({ name: 'Custom advice', pricingUnit: 'hour' })
  foreign = await service({ name: 'Their service', defaultPrice: 1, currency: 'USD', pricingUnit: 'fixed' }, other)
  const template = await post('owner', '/api/services/templates', { serviceId: survey, name: 'Survey plan', tasks: [{ title: 'Visit the site', offsetDays: 2 }, { title: 'Write findings', offsetDays: 5 }], deliverables: [{ title: 'Survey report', offsetDays: 7 }] })
  expect(template.status, JSON.stringify(template.body)).toBe(201)
})

describe('pricing a quotation line from the catalog', () => {
  it('fills the description and price from the service, and keeps the link', async () => {
    const res = await quote([{ serviceId: survey, quantity: '2' }])
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.items[0]).toMatchObject({ description: 'Site survey', unitPrice: '1500.00', quantity: '2.00', amount: '3000.00', serviceId: survey })
    expect(res.body.subtotal).toBe('3000.00')
  })

  it('lets the person override the standard price or wording on the line', async () => {
    const res = await quote([{ serviceId: survey, quantity: '1', unitPrice: '1200', description: 'Site survey (discounted)' }])
    expect(res.status).toBe(201)
    expect(res.body.items[0]).toMatchObject({ description: 'Site survey (discounted)', unitPrice: '1200.00', serviceId: survey })
  })

  it('still accepts a line typed by hand, mixed with catalog lines', async () => {
    const res = await quote([{ serviceId: survey, quantity: '1' }, { description: 'Travel', quantity: '1', unitPrice: '100' }])
    expect(res.status).toBe(201)
    expect(res.body.items.map((i: { serviceId: string | null }) => i.serviceId)).toEqual([survey, null])
    expect(res.body.subtotal).toBe('1600.00')
  })

  it('refuses an archived service, a service from another company, an unknown id, a different currency, and a service with no price when none is given', async () => {
    expect((await quote([{ serviceId: archived, quantity: '1' }])).status).toBe(409)
    expect((await quote([{ serviceId: foreign, quantity: '1' }])).status).toBe(400)
    expect((await quote([{ serviceId: 'not-an-id', quantity: '1' }])).status).toBe(400)
    const wrongCurrency = await quote([{ serviceId: rupees, quantity: '1' }])
    expect(wrongCurrency.status).toBe(409)
    expect(wrongCurrency.body.error).toMatch(/PKR/)
    expect((await quote([{ serviceId: noPrice, quantity: '1' }])).status).toBe(400)
    expect((await quote([{ serviceId: noPrice, quantity: '1', unitPrice: '80' }])).status).toBe(201)
  })

  it('also works when a draft is edited, checked against the quotation\'s currency', async () => {
    const draft = await quote([{ description: 'Placeholder', quantity: '1', unitPrice: '1' }])
    const edited = await patch('owner', `/api/sales/quotes/${draft.body.id}`, { items: [{ serviceId: survey, quantity: '3' }] })
    expect(edited.status, JSON.stringify(edited.body)).toBe(200)
    expect(edited.body.items[0]).toMatchObject({ serviceId: survey, amount: '4500.00' })
    expect((await patch('owner', `/api/sales/quotes/${draft.body.id}`, { currency: 'EUR', items: [{ serviceId: survey, quantity: '1' }] })).status).toBe(409)
  })
})

describe('converting to a project', () => {
  it('brings the service\'s template (tasks and deliverables) into the new project and says so', async () => {
    const q = (await quote([{ serviceId: survey, quantity: '1' }, { description: 'Travel', quantity: '1', unitPrice: '100' }])).body
    expect((await post('owner', `/api/sales/quotes/${q.id}/submit-for-approval`)).status).toBe(200)
    expect((await post('owner', `/api/sales/quotes/${q.id}/approve`)).status).toBe(200)
    expect((await post('owner', `/api/sales/quotes/${q.id}/send`)).status).toBe(200)
    expect((await post('client1', `/api/sales/client/quotes/${q.id}/decision`, { decision: 'accepted' })).status).toBe(200)
    const converted = await post('owner', `/api/sales/quotes/${q.id}/convert-to-project`)
    expect(converted.status, JSON.stringify(converted.body)).toBe(201)
    expect(converted.body.templates.applied).toEqual([{ template: 'Survey plan', tasks: 2, deliverables: 1 }])
    const projectId = converted.body.project.id
    const detail = (await request(app).get(`/api/projects/${projectId}?workspaceId=${co.id}`).set(as('owner'))).body
    expect(detail.tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Visit the site', 'Write findings'])
    expect(detail.deliverables.map((d: { title: string }) => d.title)).toEqual(['Survey report'])
    const logs = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=300`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(logs).toContain('project.templates_from_quote')
  })

  it('a quotation of hand-typed lines converts exactly as before, with nothing applied', async () => {
    const q = (await quote([{ description: 'Advice', quantity: '1', unitPrice: '50' }])).body
    await post('owner', `/api/sales/quotes/${q.id}/submit-for-approval`)
    await post('owner', `/api/sales/quotes/${q.id}/approve`)
    await post('owner', `/api/sales/quotes/${q.id}/send`)
    await post('client1', `/api/sales/client/quotes/${q.id}/decision`, { decision: 'accepted' })
    const converted = await post('owner', `/api/sales/quotes/${q.id}/convert-to-project`)
    expect(converted.status).toBe(201)
    expect(converted.body.templates).toEqual({ applied: [], skipped: [] })
  })

  it('a service without a template does not stop the conversion; it is reported', async () => {
    const q = (await quote([{ serviceId: noPrice, quantity: '1', unitPrice: '80' }])).body
    await post('owner', `/api/sales/quotes/${q.id}/submit-for-approval`)
    await post('owner', `/api/sales/quotes/${q.id}/approve`)
    await post('owner', `/api/sales/quotes/${q.id}/send`)
    await post('client1', `/api/sales/client/quotes/${q.id}/decision`, { decision: 'accepted' })
    const converted = await post('owner', `/api/sales/quotes/${q.id}/convert-to-project`)
    expect(converted.status).toBe(201)
    expect(converted.body.templates).toEqual({ applied: [], skipped: [{ service: 'Custom advice', reason: 'It has no project template' }] })
  })
})
