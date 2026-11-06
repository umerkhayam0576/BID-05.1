import { eq } from 'drizzle-orm'
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const get = (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/projects${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant))
const post = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/projects${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const put = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).put(`/api/projects${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const patch = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/projects${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications as Array<{ type: string; title: string; body: string }>)
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
const setRule = (body: Record<string, unknown>) => put('owner', '/settings', body)

let seq = 0
async function newProject(opts: { budget?: number; dueDate?: string; name?: string } = {}) {
  const res = await post('owner', '/', { name: opts.name ?? `Ops project ${++seq}`, budget: opts.budget ?? 1000, ...(opts.dueDate ? { dueDate: opts.dueDate } : {}) })
  expect(res.status).toBe(201)
  return res.body.id as string
}

/** Raises an invoice linked to a project and, when asked, collects the payment in full through the real endpoint. */
async function invoice(projectId: string, amount: number, pay: boolean) {
  const invoiceNumber = `OPS-${++seq}-${Date.now().toString(36)}`
  const created = await request(app).post('/api/finance/company/invoices').set(as('owner')).send({
    workspaceId: co.id, invoiceNumber, issueDate: '2026-03-01', dueDate: '2026-04-01', amount, currency: 'USD', client: 'Client', project: 'Project', projectId,
  })
  expect(created.status).toBe(201)
  expect(created.body.projectId).toBe(projectId)
  if (pay) {
    const paid = await request(app).post(`/api/finance/company/invoices/${invoiceNumber}/payments`).set(as('owner')).send({ workspaceId: co.id, amount, paymentMethod: 'wire_transfer' })
    expect(paid.status).toBe(201)
  }
  return invoiceNumber
}

const statusOf = async (projectId: string) => (await db.select().from(schema.projects).where(eq(schema.projects.id, projectId)))[0].status as string
const activatedAutomatically = async (projectId: string) => (await db.select().from(schema.projectEvents).where(eq(schema.projectEvents.projectId, projectId))).some((e: { eventType: string; detail: any }) => e.eventType === 'activated' && e.detail?.automatic === true)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('OpsCo', { owner: 'OWNER', mgr: 'ADMIN', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', dan: 'EMPLOYEE', sales: 'SALES', client1: 'CLIENT' })
  other = await createTenant('OpsOther', { boss: 'OWNER' })
  for (const who of ['ann', 'bob', 'cat', 'dan']) await createEmployee(co, who)
})

describe('project settings', () => {
  it('start with no gate, and only people who can configure may change them', async () => {
    const initial = await get('owner', '/settings')
    expect(initial.body).toMatchObject({ startRule: 'none', configured: false, workingDays: [1, 2, 3, 4, 5], timezone: 'UTC', canConfigure: true })
    expect((await put('ann', '/settings', { startRule: 'none' })).status).toBe(403)
    expect((await put('fin', '/settings', { startRule: 'none' })).status).toBe(403)
    expect((await get('client1', '/settings')).status).toBe(403)
  })
  it('validates every field', async () => {
    expect((await setRule({ startRule: 'whenever' })).status).toBe(400)
    expect((await setRule({ startRule: 'deposit' })).status).toBe(400)
    expect((await setRule({ startRule: 'deposit', depositPercent: 0 })).status).toBe(400)
    expect((await setRule({ startRule: 'deposit', depositPercent: 101 })).status).toBe(400)
    expect((await setRule({ startRule: 'none', workingDays: [] })).status).toBe(400)
    expect((await setRule({ startRule: 'none', workingDays: [1, 1] })).status).toBe(400)
    expect((await setRule({ startRule: 'none', workingDays: [7] })).status).toBe(400)
    expect((await setRule({ startRule: 'none', timezone: 'Mars/Olympus' })).status).toBe(400)
    expect((await setRule({ startRule: 'none', holidays: ['2026-02-31'] })).status).toBe(400)
  })
  it('saves a custom calendar and audits the change', async () => {
    expect((await setRule({ startRule: 'none', workingDays: [0, 1, 2, 3, 4], holidays: ['2026-12-25', '2026-12-25'], timezone: 'Asia/Dubai' })).status).toBe(200)
    const saved = (await get('owner', '/settings')).body
    expect(saved).toMatchObject({ configured: true, workingDays: [0, 1, 2, 3, 4], holidays: ['2026-12-25'], timezone: 'Asia/Dubai' })
    expect(await audit()).toContain('project.settings_changed')
    expect((await setRule({ startRule: 'none', workingDays: [1, 2, 3, 4, 5], timezone: 'UTC' })).status).toBe(200)
  })
})

describe('starting a project with no rule', () => {
  it('activates once, cannot be started around the check, and an unstaffed project enters the queue and alerts the manager', async () => {
    const id = await newProject()
    expect((await patch('owner', `/${id}`, { status: 'active' })).status).toBe(409)
    expect((await post('ann', `/${id}/activate`)).status).toBe(403)
    expect((await post('boss', `/${id}/activate`, {}, other)).status).toBe(404)
    const started = await post('owner', `/${id}/activate`)
    expect(started.status).toBe(200)
    expect(started.body).toMatchObject({ status: 'active', overridden: false, needsAssignment: true })
    expect((await post('owner', `/${id}/activate`)).status).toBe(409)
    const queue = (await get('owner', '/assignment-queue')).body.queue as Array<{ id: string }>
    expect(queue.map((p) => p.id)).toContain(id)
    expect((await notes('owner')).some((n) => n.title === 'Project needs someone assigned')).toBe(true)
    expect((await get('ann', '/assignment-queue')).status).toBe(403)
    expect(await audit()).toContain('project.activated')
  })
})

describe('deposit rule', () => {
  it('needs the deposit to be actually collected on this project, counts exactly, and ignores unpaid or other-project money', async () => {
    expect((await setRule({ startRule: 'deposit', depositPercent: 30 })).status).toBe(200)
    const id = await newProject({ budget: 1000 })
    const blocked = await post('owner', `/${id}/activate`)
    expect(blocked.status).toBe(409)
    expect(blocked.body.readiness).toMatchObject({ rule: 'deposit', satisfied: false, required: '300.00', collected: '0.00' })
    expect(blocked.body.error).toMatch(/300\.00 more/)
    // An issued but unpaid invoice is not money received.
    await invoice(id, 500, false)
    // Money received on a different project does not help this one.
    const elsewhere = await newProject({ budget: 5000 })
    await invoice(elsewhere, 900, true)
    expect((await post('owner', `/${id}/activate`)).status).toBe(409)
    await invoice(id, 200, true)
    const partial = await post('owner', `/${id}/activate`)
    expect(partial.status).toBe(409)
    expect(partial.body.readiness).toMatchObject({ collected: '200.00' })
    expect(partial.body.error).toMatch(/100\.00 more/)
    await invoice(id, 100, true)
    expect((await get('owner', `/${id}/readiness`)).body.readiness).toMatchObject({ satisfied: true, collected: '300.00' })
    // The payment that completed the deposit started the project by itself; starting it again is refused.
    expect(await statusOf(id)).toBe('active')
    expect(await activatedAutomatically(id)).toBe(true)
    expect((await post('owner', `/${id}/activate`)).status).toBe(409)
  })
  it('a project with no budget cannot be checked, so it is blocked rather than waved through', async () => {
    const id = await newProject({ budget: 0 })
    const blocked = await post('owner', `/${id}/activate`)
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/no budget/)
  })
  it('a management override needs the override permission and a reason, and is recorded', async () => {
    const id = await newProject({ budget: 2000 })
    expect((await post('ann', `/${id}/activate`, { override: true, reason: 'x' })).status).toBe(403)
    expect((await post('owner', `/${id}/activate`, { override: true })).status).toBe(400)
    const forced = await post('owner', `/${id}/activate`, { override: true, reason: 'Long-standing client, deposit arrives Friday' })
    expect(forced.status).toBe(200)
    expect(forced.body.overridden).toBe(true)
    const history = (await get('owner', `/${id}/readiness`)).body.events as Array<{ eventType: string; detail: { reason: string; missing: string } }>
    const event = history.find((e) => e.eventType === 'activation_override')!
    expect(event.detail.reason).toBe('Long-standing client, deposit arrives Friday')
    expect(event.detail.missing).toMatch(/600\.00 more/)
    expect(await audit()).toContain('project.activated_with_override')
  })
})

describe('full payment, purchase order and credit rules', () => {
  it('full_payment needs the whole budget collected', async () => {
    expect((await setRule({ startRule: 'full_payment' })).status).toBe(200)
    const id = await newProject({ budget: 400 })
    await invoice(id, 399.99, true)
    const blocked = await post('owner', `/${id}/activate`)
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/0\.01 more/)
    await invoice(id, 0.01, true)
    expect(await statusOf(id)).toBe('active')
    expect(await activatedAutomatically(id)).toBe(true)
  })
  it('a project whose company has no payment rule is never started by a payment', async () => {
    expect((await setRule({ startRule: 'none' })).status).toBe(200)
    const id = await newProject({ budget: 400 })
    await invoice(id, 400, true)
    expect(await statusOf(id)).toBe('planning')
    expect((await post('owner', `/${id}/activate`)).status).toBe(200)
  })
  it('purchase_order needs a recorded reference', async () => {
    expect((await setRule({ startRule: 'purchase_order' })).status).toBe(200)
    const id = await newProject()
    expect((await post('owner', `/${id}/activate`)).status).toBe(409)
    expect((await post('ann', `/${id}/purchase-order`, { reference: 'PO-1' })).status).toBe(403)
    expect((await post('owner', `/${id}/purchase-order`, { reference: '  ' })).status).toBe(400)
    expect((await post('owner', `/${id}/purchase-order`, { reference: 'PO-7781' })).status).toBe(201)
    expect((await get('owner', `/${id}/readiness`)).body.readiness).toMatchObject({ satisfied: true, purchaseOrder: 'PO-7781' })
    expect((await post('owner', `/${id}/activate`)).status).toBe(200)
  })
  it('credit_terms needs a finance approval with a note, not just a project manager', async () => {
    expect((await setRule({ startRule: 'credit_terms' })).status).toBe(200)
    const id = await newProject()
    expect((await post('owner', `/${id}/activate`)).status).toBe(409)
    expect((await post('ann', `/${id}/credit-approval`, { note: 'ok' })).status).toBe(403)
    expect((await post('sales', `/${id}/credit-approval`, { note: 'ok' })).status).toBe(403)
    expect((await post('fin', `/${id}/credit-approval`, {})).status).toBe(400)
    expect((await post('fin', `/${id}/credit-approval`, { note: 'Net 45, approved by finance' })).status).toBe(201)
    expect((await post('owner', `/${id}/activate`)).status).toBe(200)
    expect(await audit()).toContain('project.credit_approved')
  })
  it('another company cannot read or change a project\'s readiness', async () => {
    const id = await newProject()
    expect((await get('boss', `/${id}/readiness`, other)).status).toBe(404)
    expect((await post('boss', `/${id}/purchase-order`, { reference: 'X' }, other)).status).toBe(404)
    expect((await post('boss', `/${id}/credit-approval`, { note: 'X' }, other)).status).toBe(404)
    expect((await setRule({ startRule: 'none' })).status).toBe(200)
  })
})

describe('skills, recommendations and assignment', () => {
  let projectId: string
  beforeAll(async () => {
    const skill = (who: string, skills: string[], cap = 40) => put('owner', `/people/${co.users[who].id}/skills`, { skills, weeklyCapacityHours: cap })
    expect((await skill('ann', ['BIM', 'detailing'])).status).toBe(200)
    expect((await skill('bob', ['bim'])).status).toBe(200)
    expect((await skill('cat', [])).status).toBe(200)
    expect((await skill('dan', ['bim', 'detailing'])).status).toBe(200)
    // dan is on approved leave today; bob has 36 of 40 hours already committed.
    const today = new Date().toISOString().slice(0, 10)
    await db.insert(schema.hrLeaveRequests).values({ workspaceId: co.id, employeeId: co.users.dan.employeeId!, leaveType: 'annual', startDate: today, endDate: today, status: 'approved', createdByUserId: co.users.dan.id })
    const busy = await newProject({ name: 'Busy work' })
    await db.insert(schema.projectTasks).values({ workspaceId: co.id, projectId: busy, title: 'Big job', assigneeUserId: co.users.bob.id, status: 'in_progress', estimatedHours: '36', createdByUserId: co.users.owner.id })
    projectId = await newProject({ name: 'Needs staff' })
    expect((await post('owner', `/${projectId}/activate`)).status).toBe(200)
  })

  it('skills are validated, stored lower-case, and need a linked employee', async () => {
    expect((await put('ann', `/people/${co.users.bob.id}/skills`, { skills: ['x'] })).status).toBe(403)
    expect((await put('owner', `/people/${co.users.bob.id}/skills`, { skills: ['x'], weeklyCapacityHours: 0 })).status).toBe(400)
    expect((await put('owner', `/people/${co.users.bob.id}/skills`, { skills: Array.from({ length: 41 }, (_, i) => `s${i}`) })).status).toBe(400)
    expect((await put('owner', `/people/${co.users.mgr.id}/skills`, { skills: ['x'] })).status).toBe(404)
    expect((await put('boss', `/people/${co.users.ann.id}/skills`, { skills: ['x'] }, other)).status).toBe(404)
    expect((await put('owner', `/people/${co.users.ann.id}/skills`, { skills: ['BIM', ' Detailing ', 'bim'], weeklyCapacityHours: 40 })).body.skills).toEqual(['bim', 'detailing'])
  })

  it('ranks real people with an explanation: skills, workload and leave', async () => {
    const res = await get('owner', `/${projectId}/assignment-recommendations?skills=bim,detailing`)
    expect(res.status).toBe(200)
    const by = Object.fromEntries(res.body.candidates.map((c: { userId: string }) => [c.userId, c]))
    const ann = by[co.users.ann.id], bob = by[co.users.bob.id], cat = by[co.users.cat.id], dan = by[co.users.dan.id]
    expect(res.body.candidates[0].userId).toBe(co.users.ann.id)
    expect(ann).toMatchObject({ eligible: true, skillMatch: 1, openHours: 0 })
    expect(ann.reasons.join(' ')).toMatch(/Matches 2 of 2 required skills/)
    expect(ann.reasons.join(' ')).toMatch(/0h of 40h/)
    expect(bob).toMatchObject({ eligible: true, skillMatch: 0.5, openHours: 36 })
    expect(bob.score).toBeLessThan(ann.score)
    expect(cat).toMatchObject({ eligible: false })
    expect(cat.blockers.join(' ')).toMatch(/none of the required skills/)
    expect(dan.eligible).toBe(false)
    expect(dan.blockers.join(' ')).toMatch(/approved leave today/)
    // Owners, admins and clients are not candidates: only active employees.
    expect(Object.keys(by)).not.toContain(co.users.client1.id)
    expect(Object.keys(by)).not.toContain(co.users.owner.id)
    expect((await get('ann', `/${projectId}/assignment-recommendations`)).status).toBe(403)
    expect((await get('boss', `/${projectId}/assignment-recommendations`, other)).status).toBe(404)
  })

  it('automatic assignment picks the best eligible person, notifies them and records why', async () => {
    const res = await post('owner', `/${projectId}/auto-assign`, { skills: ['bim', 'detailing'] })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ queued: false })
    expect(res.body.assigned[0].userId).toBe(co.users.ann.id)
    const people = (await request(app).get(`/api/projects/${projectId}?workspaceId=${co.id}`).set(as('owner'))).body.people as Array<{ userId: string; accessRole: string }>
    expect(people.find((p) => p.userId === co.users.ann.id)?.accessRole).toBe('member')
    expect((await notes('ann')).some((n) => n.title === 'You were assigned to a project')).toBe(true)
    const event = (await get('owner', `/${projectId}/readiness`)).body.events.find((e: { eventType: string }) => e.eventType === 'assigned')
    expect(event.detail).toMatchObject({ mode: 'automatic', wasTopRecommendation: true })
    expect(event.detail.reasons.length).toBeGreaterThan(0)
    // Staffed now, so it leaves the queue; and ann can see her project.
    expect(((await get('owner', '/assignment-queue')).body.queue as Array<{ id: string }>).map((p) => p.id)).not.toContain(projectId)
    expect((await request(app).get(`/api/projects/${projectId}?workspaceId=${co.id}`).set(as('ann'))).status).toBe(200)
    expect(await audit()).toContain('project.assigned_automatic')
  })

  it('a second automatic pass skips people already on the project', async () => {
    const res = await post('owner', `/${projectId}/auto-assign`, { skills: ['bim', 'detailing'] })
    expect(res.body.assigned[0].userId).toBe(co.users.bob.id)
  })

  it('manual assignment of someone the rules reject needs a reason; clients, strangers and duplicates are refused', async () => {
    const id = await newProject({ name: 'Manual staffing' })
    expect((await post('ann', `/${id}/assign`, { userIds: [co.users.cat.id] })).status).toBe(403)
    expect((await post('owner', `/${id}/assign`, { userIds: [] })).status).toBe(400)
    expect((await post('owner', `/${id}/assign`, { userIds: [co.users.client1.id] })).status).toBe(400)
    expect((await post('owner', `/${id}/assign`, { userIds: ['not-a-person'] })).status).toBe(400)
    const needsReason = await post('owner', `/${id}/assign`, { userIds: [co.users.dan.id], skills: ['bim'] })
    expect(needsReason.status).toBe(409)
    expect(needsReason.body.error).toMatch(/approved leave today/)
    expect(needsReason.body.error).toMatch(/override reason/)
    const forced = await post('owner', `/${id}/assign`, { userIds: [co.users.dan.id], skills: ['bim'], overrideReason: 'Only person who knows this client' })
    expect(forced.status).toBe(201)
    const evt = (await get('owner', `/${id}/readiness`)).body.events.find((e: { eventType: string }) => e.eventType === 'assigned')
    expect(evt.detail).toMatchObject({ mode: 'manual', overrideReason: 'Only person who knows this client', wasTopRecommendation: false })
    expect((await post('owner', `/${id}/assign`, { userIds: [co.users.dan.id], overrideReason: 'again' })).status).toBe(409)
    const fine = await post('owner', `/${id}/assign`, { userIds: [co.users.ann.id] })
    expect(fine.status).toBe(201)
    expect((await post('boss', `/${id}/assign`, { userIds: [other.users.boss.id] }, other)).status).toBe(404)
  })

  it('with nobody suitable the project is queued and the manager is told why', async () => {
    const id = await newProject({ name: 'Welding job' })
    expect((await post('owner', `/${id}/activate`)).status).toBe(200)
    const res = await post('owner', `/${id}/auto-assign`, { skills: ['welding'] })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ assigned: [], queued: true })
    expect(res.body.reason).toMatch(/No eligible employee/)
    expect(res.body.considered.length).toBeGreaterThan(0)
    expect(((await get('owner', '/assignment-queue')).body.queue as Array<{ id: string }>).map((p) => p.id)).toContain(id)
    expect((await notes('owner')).some((n) => n.body.includes('Welding job') && /No eligible employee/.test(n.body))).toBe(true)
  })

  it('finished projects cannot be staffed', async () => {
    const id = await newProject()
    expect((await patch('owner', `/${id}`, { status: 'cancelled' })).status).toBe(200)
    expect((await post('owner', `/${id}/assign`, { userIds: [co.users.ann.id] })).status).toBe(409)
    expect((await post('owner', `/${id}/auto-assign`)).status).toBe(409)
  })
})

describe('deadlines and workload', () => {
  it('staff see the full countdown, clients only state and wording, and waiting on the client is not lateness', async () => {
    const late = await newProject({ name: 'Late job', dueDate: '2020-01-06' })
    const none = await newProject({ name: 'No date job' })
    const waiting = await newProject({ name: 'Waiting on client', dueDate: '2020-01-06' })
    await db.insert(schema.projectDeliverables).values({ workspaceId: co.id, projectId: waiting, title: 'Drawings', status: 'submitted', createdByUserId: co.users.owner.id })
    await post('owner', `/${late}/access`, { userId: co.users.client1.id, accessRole: 'client' })
    await post('owner', `/${waiting}/access`, { userId: co.users.client1.id, accessRole: 'client' })

    const staff = (await get('owner', '/deadlines')).body.deadlines as Array<Record<string, unknown>>
    const byId = (id: string) => staff.find((d) => d.projectId === id)!
    expect(byId(late)).toMatchObject({ state: 'overdue' })
    expect(String(byId(late).text)).toMatch(/^Overdue by \d+ days?$/)
    expect(byId(late).overdueWorkingDays).toBeGreaterThan(0)
    expect(byId(none)).toMatchObject({ state: 'none', text: 'No deadline set' })
    expect(byId(waiting)).toMatchObject({ state: 'awaiting_client', text: 'Awaiting client review' })

    const client = (await get('client1', '/deadlines')).body.deadlines as Array<Record<string, unknown>>
    expect(client.map((d) => d.projectId).sort()).toEqual([late, waiting].sort())
    for (const d of client) expect(Object.keys(d).sort()).toEqual(['dueDate', 'projectId', 'state', 'text'])
    const unrelated = (await get('bob', '/deadlines')).body.deadlines as Array<{ projectId: string }>
    expect(unrelated.map((d) => d.projectId)).not.toContain(late)
    expect((await get('boss', '/deadlines', other)).body.deadlines).toEqual([])
  })

  it('the workload view counts real projects and is for managers only', async () => {
    const res = await get('owner', '/workload')
    expect(res.status).toBe(200)
    expect(res.body.counts.overdue).toBeGreaterThanOrEqual(1)
    expect(res.body.counts.awaitingClient).toBeGreaterThanOrEqual(1)
    expect(res.body.overdueProjects.some((p: { name: string }) => p.name === 'Late job')).toBe(true)
    expect(res.body.overdueProjects.some((p: { name: string }) => p.name === 'Waiting on client')).toBe(false)
    const bob = res.body.people.find((p: { userId: string }) => p.userId === co.users.bob.id)
    expect(bob).toMatchObject({ committedHours: 36, capacityHours: 40, utilisationPercent: 90 })
    expect(res.body.definitions.overdue).toBeTruthy()
    expect((await get('ann', '/workload')).status).toBe(403)
    expect((await get('client1', '/workload')).status).toBe(403)
    expect((await get('boss', '/workload', other)).body.counts.active).toBe(0)
  })
})
