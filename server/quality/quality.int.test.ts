import request from 'supertest'
import { SMTPServer } from 'smtp-server'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let scanners: typeof import('../jobs/scanners')
let projectId: string
let storageRoot: string
let previousStorageRoot: string | undefined

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const api = {
  get: (who: string, p: string, tenant: TestTenant = co) => request(app).get(`/api/projects${p}${p.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant)),
  post: (who: string, p: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/projects${p}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  patch: (who: string, p: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/projects${p}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  put: (who: string, p: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).put(`/api/projects${p}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
}
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications ?? []) as Array<{ title: string; body: string }>
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=300`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
const drain = () => queue.drain(new Date(Date.now() + 2000))
const DAY = 86_400_000

// ---- a real SMTP server on localhost
interface Captured { to: string[]; raw: string }
const inbox: Captured[] = []
let smtp: SMTPServer
let smtpPort = 0
const saved: Record<string, string | undefined> = {}
const emailOn = () => { process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(smtpPort); process.env.SMTP_FROM = 'noreply@bidexact.test'; process.env.SMTP_ALLOW_INSECURE = 'true'; process.env.APP_URL = 'https://portal.example.test' }
const emailOff = () => { delete process.env.SMTP_HOST; delete process.env.SMTP_FROM }
const decoded = (m: Captured) => m.raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_x, hex) => String.fromCharCode(parseInt(hex, 16)))

let seq = 0
/** A deliverable with ann responsible and bob reviewing, version 1 uploaded and sent for internal review. */
async function inReview(title = `Drawing set ${++seq}`) {
  const created = await api.post('owner', `/${projectId}/deliverables`, { title, responsibleUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })
  expect(created.status).toBe(201)
  const id = created.body.id as string
  await upload(id)
  expect((await t(id, 'ann', 'submit_review')).status).toBe(200)
  return id
}
const upload = (id: string, who = 'ann') => request(app).post(`/api/projects/deliverables/${id}/versions?workspaceId=${co.id}`).set(as(who))
  .set('X-File-Name', encodeURIComponent(`file-${++seq}.rvt`)).set('X-File-Note', encodeURIComponent('')).type('application/octet-stream').send(Buffer.from(`contents ${seq}`))
const t = (id: string, who: string, action: string, note = '', extra: Record<string, unknown> = {}) => api.post(who, `/deliverables/${id}/transition`, { action, note, ...extra })
const defects = async (id: string, who = 'bob') => (await api.get(who, `/deliverables/${id}/defects`)).body.defects as Array<{ id: string; status: string; description: string; severity: string; foundInVersion: number; fixedInVersion: number | null }>
/** Takes a deliverable through review, approval and delivery to the client. */
async function delivered(title?: string) {
  const id = await inReview(title)
  expect((await t(id, 'bob', 'approve')).status).toBe(200)
  expect((await t(id, 'owner', 'submit_client')).status).toBe(200)
  return id
}

beforeAll(async () => {
  assertTestDatabase()
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY', 'FILE_STORAGE_ROOT']) saved[key] = process.env[key]
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-quality-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  emailOff()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  scanners = await import('../jobs/scanners')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('QualityCo', { owner: 'OWNER', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', sales: 'SALES', client1: 'CLIENT', client2: 'CLIENT' })
  other = await createTenant('QualityOther', { boss: 'OWNER' })
  const client = await request(app).post('/api/projects/clients').set(as('sales')).send({ workspaceId: co.id, name: 'Quality Client' })
  const project = await api.post('owner', '', { name: 'Quality Tower', clientId: client.body.id })
  projectId = project.body.id
  for (const who of ['ann', 'bob']) await api.post('owner', `/${projectId}/access`, { userId: co.users[who].id, accessRole: 'member' })
  await api.post('owner', `/${projectId}/access`, { userId: co.users.client1.id, accessRole: 'client' })
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
    },
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))
  smtpPort = (smtp.server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
})

describe('review standards (checklist templates)', () => {
  let templateId: string
  it('only people who configure the company can create them, and input is validated', async () => {
    const body = { name: 'Structural drawings', items: [{ text: 'Grid lines match the model' }, { text: 'Title block complete', required: true }, { text: 'Optional note sheet', required: false }] }
    expect((await api.post('ann', '/qa-templates', body)).status).toBe(403)
    expect((await api.post('client1', '/qa-templates', body)).status).toBe(403)
    expect((await api.post('owner', '/qa-templates', { ...body, name: ' ' })).status).toBe(400)
    expect((await api.post('owner', '/qa-templates', { ...body, items: [] })).status).toBe(400)
    expect((await api.post('owner', '/qa-templates', { ...body, items: [{ text: ' ' }] })).status).toBe(400)
    const created = await api.post('owner', '/qa-templates', body)
    expect(created.status).toBe(201)
    templateId = created.body.template.id
    expect(created.body.template.items).toHaveLength(3)
    expect(created.body.template.items.every((i: { id: string }) => i.id)).toBe(true)
    expect((await api.post('owner', '/qa-templates', body)).status).toBe(409)
    expect(await audit()).toContain('qa.template_created')
  })
  it('staff can read them, clients and other companies cannot', async () => {
    expect((await api.get('ann', '/qa-templates')).body.templates).toHaveLength(1)
    expect((await api.get('client1', '/qa-templates')).status).toBe(403)
    expect((await api.get('boss', '/qa-templates', other)).body.templates).toEqual([])
    expect((await api.patch('boss', `/qa-templates/${templateId}`, { active: false }, other)).status).toBe(404)
  })
  it('can be edited and retired by a manager', async () => {
    expect((await api.patch('ann', `/qa-templates/${templateId}`, { active: false })).status).toBe(403)
    expect((await api.patch('owner', `/qa-templates/${templateId}`, {})).status).toBe(400)
    const renamed = await api.patch('owner', `/qa-templates/${templateId}`, { description: 'Used for every drawing set' })
    expect(renamed.body.template.description).toBe('Used for every drawing set')
  })
  it('editing a standard never changes a review that already started', async () => {
    const id = await inReview()
    const started = await api.post('bob', `/deliverables/${id}/review/start`, { templateId })
    expect(started.body.review.items).toHaveLength(3)
    await api.patch('owner', `/qa-templates/${templateId}`, { items: [{ text: 'Only one item now' }] })
    const review = (await api.get('bob', `/deliverables/${id}/review`)).body.reviews[0]
    expect(review.items).toHaveLength(3)
    expect(review.templateName).toBe('Structural drawings')
    // Put the original standard back for the tests below.
    await api.patch('owner', `/qa-templates/${templateId}`, { items: [{ text: 'Grid lines match the model' }, { text: 'Title block complete' }, { text: 'Optional note sheet', required: false }] })
  })
})

describe('the checklist review', () => {
  let id: string
  let templateId: string
  beforeAll(async () => {
    templateId = (await api.get('owner', '/qa-templates')).body.templates.find((x: { name: string }) => x.name === 'Structural drawings').id
    id = await inReview('Checklist deliverable')
  })

  it('is run only by the assigned reviewer, not the person who did the work', async () => {
    expect((await api.post('ann', `/deliverables/${id}/review/start`, { templateId })).status).toBe(403)
    expect((await api.post('cat', `/deliverables/${id}/review/start`, { templateId })).status).toBe(404) // not on the project
    expect((await api.post('client1', `/deliverables/${id}/review/start`, { templateId })).status).toBe(404)
    expect((await api.post('owner', `/deliverables/${id}/review/start`, { templateId })).status).toBe(403)
    expect((await api.post('bob', `/deliverables/${id}/review/start`, { templateId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    expect((await api.post('bob', `/deliverables/${id}/review/start`, {})).status).toBe(400) // no standard and no items
    expect((await api.post('boss', `/deliverables/${id}/review/start`, { templateId }, other)).status).toBe(404)
  })
  it('records pass, fail and not-applicable results with the rules applied', async () => {
    const started = await api.post('bob', `/deliverables/${id}/review/start`, { templateId })
    expect(started.status).toBe(201)
    expect((await api.post('bob', `/deliverables/${id}/review/start`, { templateId })).status).toBe(409)
    const [grid, title, optional] = started.body.review.items as Array<{ id: string }>
    const item = (itemId: string, body: Record<string, unknown>, who = 'bob') => request(app).patch(`/api/projects/deliverables/${id}/review/items/${itemId}`).set(as(who)).send({ workspaceId: co.id, ...body })
    expect((await item(grid.id, { result: 'pass' }, 'ann')).status).toBe(403)
    expect((await item(grid.id, { result: 'maybe' })).status).toBe(400)
    expect((await item(grid.id, { result: 'pending' })).status).toBe(400)
    expect((await item(grid.id, { result: 'fail' })).status).toBe(400) // needs a note
    expect((await item(grid.id, { result: 'na' })).status).toBe(400) // required item
    expect((await item('nope', { result: 'pass' })).status).toBe(404)
    expect((await api.post('bob', `/deliverables/${id}/review/complete`)).status).toBe(409) // required items unchecked
    expect((await item(grid.id, { result: 'fail', note: 'Grid B is 40 mm off' })).status).toBe(200)
    expect((await item(title.id, { result: 'pass' })).status).toBe(200)
    expect((await item(optional.id, { result: 'na' })).status).toBe(200)
  })
  it('completing a failed checklist logs each failed item as a defect, once', async () => {
    const done = await api.post('bob', `/deliverables/${id}/review/complete`)
    expect(done.status).toBe(200)
    expect(done.body.review.status).toBe('failed')
    expect(done.body.failedCount).toBe(1)
    expect((await api.post('bob', `/deliverables/${id}/review/complete`)).status).toBe(409)
    const list = await defects(id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ status: 'open', severity: 'major', foundInVersion: 1 })
    expect(list[0].description).toMatch(/Grid lines match the model — Grid B is 40 mm off/)
    expect(await audit()).toEqual(expect.arrayContaining(['qa.review_started', 'qa.review_failed']))
  })
})

describe('defects: found, fixed, verified or waived', () => {
  let id: string
  beforeAll(async () => { id = await inReview('Defect loop') })

  it('cannot be approved with an open defect, and the reviewer can send it back with new findings', async () => {
    const logged = await api.post('bob', `/deliverables/${id}/defects`, { description: 'Level 2 elevation wrong', severity: 'critical' })
    expect(logged.status).toBe(201)
    expect((await api.post('ann', `/deliverables/${id}/defects`, { description: 'x' })).status).toBe(403)
    expect((await api.post('bob', `/deliverables/${id}/defects`, { description: ' ' })).status).toBe(400)
    expect((await api.post('bob', `/deliverables/${id}/defects`, { description: 'x', severity: 'huge' })).status).toBe(400)
    const blocked = await t(id, 'bob', 'approve')
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/1 defect is still open/)
    expect((await t(id, 'bob', 'return', 'Please fix', { defects: [{ description: 'Dimension missing on sheet 3' }] })).status).toBe(200)
    const list = await defects(id)
    expect(list).toHaveLength(2)
    expect(list.find((d) => d.description.startsWith('Dimension'))?.severity).toBe('major')
    expect((await t(id, 'bob', 'return', 'again', { defects: 'nope' })).status).toBe(400) // invalid findings are refused
    expect((await t(id, 'bob', 'return', 'again')).status).toBe(409) // already returned
  })

  it('must be fixed in a newer version, by the person responsible, before another review', async () => {
    const [first, second] = await defects(id)
    expect((await t(id, 'ann', 'submit_review')).status).toBe(409) // defects still open
    expect((await api.post('ann', `/defects/${first.id}/fix`, { note: 'done' })).status).toBe(409) // no new version yet
    await upload(id)
    expect((await api.post('bob', `/defects/${first.id}/fix`, {})).status).toBe(403) // reviewers do not fix their own findings
    expect((await api.post('cat', `/defects/${first.id}/fix`, {})).status).toBe(404)
    expect((await api.post('boss', `/defects/${first.id}/fix`, {}, other)).status).toBe(404)
    const fixed = await api.post('ann', `/defects/${first.id}/fix`, { note: 'Elevation corrected' })
    expect(fixed.body.defect).toMatchObject({ status: 'fixed', fixedInVersion: 2 })
    expect((await api.post('ann', `/defects/${first.id}/fix`, {})).status).toBe(409)
    expect((await t(id, 'ann', 'submit_review')).status).toBe(409) // second one still open
    expect((await api.post('ann', `/defects/${second.id}/fix`, {})).status).toBe(200)
    expect((await t(id, 'ann', 'submit_review')).status).toBe(200)
    expect((await notes('bob')).some((n) => n.title === 'A defect was fixed and needs your check')).toBe(true)
  })

  it('fixes must be checked by the independent reviewer; a manager may waive with a reason', async () => {
    const [first, second] = await defects(id)
    expect((await t(id, 'bob', 'approve')).body.error).toMatch(/fixed defects? ha(s|ve) not been checked/)
    expect((await api.post('ann', `/defects/${first.id}/verify`, {})).status).toBe(403)
    expect((await api.post('owner', `/defects/${first.id}/verify`, {})).status).toBe(403)
    expect((await api.post('bob', `/defects/${first.id}/reopen`, {})).status).toBe(400) // reason needed
    expect((await api.post('bob', `/defects/${first.id}/verify`, { note: 'Checked on site model' })).body.defect.status).toBe('verified')
    expect((await api.post('bob', `/defects/${first.id}/verify`, {})).status).toBe(409)
    expect((await api.post('bob', `/defects/${second.id}/waive`, { reason: 'x' })).status).toBe(403)
    expect((await api.post('owner', `/defects/${second.id}/waive`, {})).status).toBe(400)
    const waived = await api.post('owner', `/defects/${second.id}/waive`, { reason: 'Client confirmed the dimension is not needed' })
    expect(waived.body.defect).toMatchObject({ status: 'waived', resolutionNote: 'Client confirmed the dimension is not needed' })
    expect((await t(id, 'bob', 'approve')).status).toBe(200)
    expect(await audit()).toEqual(expect.arrayContaining(['qa.defect_logged', 'qa.defect_fixed', 'qa.defect_verified', 'qa.defect_waived']))
  })

  it('a reviewer who is not satisfied reopens a fixed defect', async () => {
    const other2 = await inReview('Reopen loop')
    await api.post('bob', `/deliverables/${other2}/defects`, { description: 'Missing revision cloud' })
    await t(other2, 'bob', 'return', 'fix please')
    await upload(other2)
    const [d] = await defects(other2)
    await api.post('ann', `/defects/${d.id}/fix`, {})
    await t(other2, 'ann', 'submit_review')
    const reopened = await api.post('bob', `/defects/${d.id}/reopen`, { note: 'Cloud is on the wrong sheet' })
    expect(reopened.body.defect).toMatchObject({ status: 'open', fixedInVersion: null })
    expect((await notes('ann')).some((n) => n.title === 'A defect was sent back')).toBe(true)
  })

  it('clients never see checklists or defects', async () => {
    expect((await api.get('client1', `/deliverables/${id}/defects`)).status).toBe(404)
    expect((await api.get('client1', `/deliverables/${id}/review`)).status).toBe(404)
    const detail = JSON.stringify((await api.get('client1', `/${projectId}`)).body)
    expect(detail).not.toMatch(/Level 2 elevation|Dimension missing|defect/i)
  })
})

describe('a company that requires a passed checklist', () => {
  it('cannot approve without one; a passed checklist for this version is enough', async () => {
    expect((await api.put('owner', '/settings', { startRule: 'none', qaRequired: true })).status).toBe(200)
    const id = await inReview('Gated deliverable')
    expect((await t(id, 'bob', 'approve')).body.error).toMatch(/requires a completed review checklist/)
    const started = await api.post('bob', `/deliverables/${id}/review/start`, { items: [{ text: 'Sheets are numbered' }, { text: 'Revisions logged' }] })
    expect((await t(id, 'bob', 'approve')).body.error).toMatch(/not finished yet/)
    for (const item of started.body.review.items) await request(app).patch(`/api/projects/deliverables/${id}/review/items/${item.id}`).set(as('bob')).send({ workspaceId: co.id, result: 'pass' })
    expect((await api.post('bob', `/deliverables/${id}/review/complete`)).body.review.status).toBe('passed')
    expect((await t(id, 'bob', 'approve')).status).toBe(200)
    // Saving the start rule again does not silently switch the policy off.
    expect((await api.put('owner', '/settings', { startRule: 'none' })).status).toBe(200)
    expect((await api.get('owner', '/settings')).body.qaRequired).toBe(true)
    expect((await api.put('owner', '/settings', { startRule: 'none', qaRequired: false })).status).toBe(200)
  })
})

describe('delivery to the client', () => {
  let id: string
  let clientEmail: string

  it('records the delivery, notifies the client in the app, and queues an email that waits when email is not set up', async () => {
    emailOff()
    ;[clientEmail] = (await db.select({ e: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.client1.id))).map((r: { e: string }) => r.e)
    id = await delivered('Final drawing set')
    expect((await notes('client1')).some((n) => n.title === 'A deliverable is ready for your review')).toBe(true)
    await drain()
    const tl = (await api.get('owner', `/deliverables/${id}/timeline`)).body
    const m = Object.fromEntries(tl.milestones.map((x: { key: string }) => [x.key, x]))
    expect(m.uploaded.at).toBeTruthy()
    expect(m.review_passed.at).toBeTruthy()
    expect(m.published.at).toBeTruthy()
    expect(m.client_emailed).toMatchObject({ at: null, detail: { state: 'waiting' } })
    for (const key of ['viewed', 'downloaded', 'accepted', 'revision_requested', 'closed']) expect(m[key].at).toBeNull()
    expect(tl.note).toMatch(/does not mean the client saw it/)
  })

  it('once email is set up the notice is delivered exactly once, with the delivered file attached, and no password or file link in it', async () => {
    emailOn()
    inbox.length = 0
    await request(app).post('/api/system/jobs/retry-blocked').set(as('owner')).send({ workspaceId: co.id })
    await drain(); await drain()
    expect(inbox).toHaveLength(1)
    const text = decoded(inbox[0])
    expect(inbox[0].to).toEqual([clientEmail])
    expect(text).toMatch(/Subject: QualityCo: a delivery is ready for your review/)
    expect(text).toMatch(/Project: Quality Tower \(PRJ-\d{4}\)/)
    expect(text).toMatch(/Delivery: Final drawing set \(version \d+\)/)
    expect(text).toMatch(/Delivered: 20\d\d-\d\d-\d\d \d\d:\d\d UTC/)
    expect(text).toMatch(/Status: waiting for your review/)
    expect(text).toMatch(/The delivered file is attached.*portal\.example\.test/s)
    expect(text).toMatch(/Content-Disposition: attachment; filename=file-\d+\.rvt/)
    expect(text).not.toMatch(/password:|\/download/i)
    const tl = (await api.get('owner', `/deliverables/${id}/timeline`)).body
    expect(tl.milestones.find((x: { key: string }) => x.key === 'client_emailed')).toMatchObject({ detail: { state: 'sent', sent: 1 } })
    expect(tl.milestones.find((x: { key: string }) => x.key === 'client_emailed').at).toBeTruthy()
    // Emailed is not seen, and not accepted.
    expect(tl.milestones.find((x: { key: string }) => x.key === 'viewed').at).toBeNull()
    expect(tl.milestones.find((x: { key: string }) => x.key === 'accepted').at).toBeNull()
  })

  it('records when the client opens and downloads it, and they see only their own history', async () => {
    const before = (await api.get('client1', `/deliverables/${id}/timeline`)).body
    expect(before.milestones.map((x: { key: string }) => x.key)).toEqual(['delivered', 'viewed', 'downloaded', 'responded'])
    expect(JSON.stringify(before)).not.toMatch(/review|defect|checklist|emailed|ann|bob/i)
    expect(before.milestones.find((x: { key: string }) => x.key === 'viewed').at).toBeNull()
    expect(before.milestones.find((x: { key: string }) => x.key === 'responded').label).toBe('Your response') // nothing is claimed before they respond
    expect((await api.get('client1', `/${projectId}`)).status).toBe(200) // opening the project counts as opening the delivery
    await api.get('client1', `/${projectId}`) // once per person
    const version = (await api.get('client1', `/${projectId}`)).body.deliverables.find((d: { id: string }) => d.id === id).currentVersion
    const dl = await request(app).get(`/api/projects/deliverables/${id}/versions/${version}/download?workspaceId=${co.id}`).set(as('client1'))
    expect(dl.status).toBe(200)
    const after = (await api.get('client1', `/deliverables/${id}/timeline`)).body
    expect(after.milestones.find((x: { key: string }) => x.key === 'viewed').at).toBeTruthy()
    expect(after.milestones.find((x: { key: string }) => x.key === 'downloaded').at).toBeTruthy()
    const staff = (await api.get('owner', `/deliverables/${id}/timeline`)).body.milestones
    expect(staff.find((x: { key: string }) => x.key === 'accepted').at).toBeNull() // seen and downloaded, still not accepted
    const viewedEvents = await db.select().from(schema.deliveryEvents).where(eq(schema.deliveryEvents.eventType, 'viewed'))
    expect(viewedEvents.filter((e: { actorUserId: string | null }) => e.actorUserId === co.users.client1.id)).toHaveLength(1)
    // Someone with no access to the project cannot read any of it.
    expect((await api.get('client2', `/deliverables/${id}/timeline`)).status).toBe(404) // a project you were not given looks like it does not exist
    expect((await api.get('boss', `/deliverables/${id}/timeline`, other)).status).toBe(404)
    expect((await api.get('cat', `/deliverables/${id}/timeline`)).status).toBe(404)
  })

  it('acceptance is the client\'s alone and is recorded as its own step', async () => {
    expect((await t(id, 'owner', 'accept')).status).toBeGreaterThanOrEqual(400)
    expect((await t(id, 'client1', 'accept')).status).toBe(200)
    const staff = (await api.get('owner', `/deliverables/${id}/timeline`)).body.milestones
    expect(staff.find((x: { key: string }) => x.key === 'accepted').at).toBeTruthy()
    expect(staff.find((x: { key: string }) => x.key === 'revision_requested').at).toBeNull()
    expect((await api.get('client1', `/deliverables/${id}/timeline`)).body.milestones.find((x: { key: string }) => x.key === 'responded')).toMatchObject({ label: 'You accepted it' })
  })

  it('a revision request is recorded separately, and a redelivery is a new delivery', async () => {
    const second = await delivered('Second set')
    expect((await t(second, 'client1', 'request_revision', 'Please add the north elevation')).status).toBe(200)
    const tl = (await api.get('owner', `/deliverables/${second}/timeline`)).body.milestones
    expect(tl.find((x: { key: string }) => x.key === 'revision_requested').at).toBeTruthy()
    expect(tl.find((x: { key: string }) => x.key === 'accepted').at).toBeNull()
    await t(second, 'ann', 'submit_review').catch(() => null)
    const history = await db.select().from(schema.deliveries).where(eq(schema.deliveries.deliverableId, second))
    expect(history).toHaveLength(1)
  })

  it('a mail server failure never undoes the delivery; the notice is retried and then shown as failed', async () => {
    process.env.SMTP_PORT = '1'
    const third = await delivered('Mail failure set')
    let now = new Date(Date.now() + 2000)
    for (let i = 0; i < 6; i++) { await queue.runDueJobs({ now }); now = new Date(now.getTime() + 2 * 3_600_000) }
    const tl = (await api.get('owner', `/deliverables/${third}/timeline`)).body
    expect(tl.milestones.find((x: { key: string }) => x.key === 'published').at).toBeTruthy()
    expect(tl.milestones.find((x: { key: string }) => x.key === 'client_emailed').detail.state).toBe('failed')
    expect((await api.get('owner', `/${projectId}`)).body.deliverables.find((d: { id: string }) => d.id === third).status).toBe('submitted')
    process.env.SMTP_PORT = String(smtpPort)
  })

  it('a company can switch client delivery emails off; the in-app notice remains', async () => {
    expect((await api.put('owner', '/settings', { startRule: 'none', notifyClientsByEmail: false })).status).toBe(200)
    inbox.length = 0
    const fourth = await delivered('No-mail set')
    await drain()
    expect(inbox).toHaveLength(0)
    expect((await api.get('owner', `/deliverables/${fourth}/timeline`)).body.milestones.find((x: { key: string }) => x.key === 'client_emailed').detail.state).toBe('not_queued')
    expect((await notes('client1')).filter((n) => n.title === 'A deliverable is ready for your review').length).toBeGreaterThanOrEqual(4)
    expect((await api.put('owner', '/settings', { startRule: 'none', notifyClientsByEmail: true })).status).toBe(200)
  })
})

describe('the acceptance period', () => {
  const backdate = (id: string, days: number) => db.update(schema.projectDeliverables).set({ submittedAt: new Date(Date.now() - days * DAY) }).where(eq(schema.projectDeliverables.id, id))
  const sweep = async () => { await scanners.runScans(new Date()); await queue.drain(new Date(Date.now() + 2000)) }

  it('validates the setting; nothing happens until it is switched on', async () => {
    expect((await api.put('owner', '/settings', { startRule: 'none', acceptanceReminderDays: 0 })).status).toBe(400)
    expect((await api.put('owner', '/settings', { startRule: 'none', acceptanceReminderDays: 400 })).status).toBe(400)
    expect((await api.put('ann', '/settings', { startRule: 'none', acceptanceReminderDays: 3 })).status).toBe(403)
    const id = await delivered('Waiting set')
    await backdate(id, 10)
    await sweep()
    expect((await notes('owner')).some((n) => n.title === 'Client has not responded to a delivery')).toBe(false)
  })

  it('alerts managers once, reminds the client only when the company chose that, and never accepts anything itself', async () => {
    expect((await api.put('owner', '/settings', { startRule: 'none', acceptanceReminderDays: 3, remindClients: false })).status).toBe(200)
    const id = await delivered('Overdue set')
    await backdate(id, 4)
    inbox.length = 0
    await sweep(); await sweep()
    const alerts = (await notes('owner')).filter((n) => n.title === 'Client has not responded to a delivery' && n.body.includes('Overdue set'))
    expect(alerts).toHaveLength(1)
    expect((await notes('client1')).some((n) => n.title === 'A delivery is waiting for your response')).toBe(false)
    // Not due yet: delivered one day ago.
    const recent = await delivered('Recent set')
    await backdate(recent, 1)
    await sweep()
    expect((await notes('owner')).some((n) => n.title === 'Client has not responded to a delivery' && n.body.includes('Recent set'))).toBe(false)

    expect((await api.put('owner', '/settings', { startRule: 'none', acceptanceReminderDays: 3, remindClients: true })).status).toBe(200)
    await sweep(); await sweep()
    const reminders = (await notes('client1')).filter((n) => n.title === 'A delivery is waiting for your response' && n.body.includes('Overdue set'))
    expect(reminders).toHaveLength(1)
    expect(inbox.filter((m) => decoded(m).includes('Overdue set') && /waiting for your response/.test(decoded(m)))).toHaveLength(1)
    const status = (await api.get('owner', `/${projectId}`)).body.deliverables.find((d: { id: string }) => d.id === id).status
    expect(status).toBe('submitted') // never auto-accepted
    expect((await db.select().from(schema.projectDeliverables).where(eq(schema.projectDeliverables.id, id)))[0].acceptedAt).toBeNull()
    expect((await api.put('owner', '/settings', { startRule: 'none', acceptanceReminderDays: null })).status).toBe(200)
  })
})
