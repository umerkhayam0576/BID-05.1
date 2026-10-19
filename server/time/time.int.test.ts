import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let projectId: string
let otherProjectId: string
let planningId: string
let taskId: string

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const get = (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/time${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant))
const post = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/time${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const patch = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/time${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications as Array<{ title: string }>)

/** Moves the timer's clock back, as if real time had passed, without waiting. The server must derive elapsed time from this. */
async function ageTimer(entryId: string, seconds: number) {
  const [row] = await db.select().from(schema.timeEntries).where(eq(schema.timeEntries.id, entryId))
  await db.update(schema.timeEntries).set({
    startedAt: new Date(row.startedAt.getTime() - seconds * 1000),
    ...(row.lastResumedAt ? { lastResumedAt: new Date(row.lastResumedAt.getTime() - seconds * 1000) } : {}),
  }).where(eq(schema.timeEntries.id, entryId))
}

async function stoppedEntry(who: string, seconds: number) {
  const started = await post(who, '/start', { projectId })
  expect(started.status).toBe(201)
  await ageTimer(started.body.entry.id, seconds)
  const stopped = await post(who, '/stop')
  expect(stopped.status).toBe(200)
  return stopped.body.entry as { id: string; accumulatedSeconds: number }
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('TimeCo', { owner: 'OWNER', mgr: 'ADMIN', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('TimeOther', { boss: 'OWNER' })
  const make = async (name: string) => (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name, budget: 100 })).body.id as string
  projectId = await make('Tracked project')
  otherProjectId = await make('Not Ann\'s project')
  planningId = await make('Still planning')
  for (const id of [projectId, otherProjectId]) await request(app).post(`/api/projects/${id}/activate`).set(as('owner')).send({ workspaceId: co.id })
  for (const who of ['ann', 'bob']) await request(app).post(`/api/projects/${projectId}/access`).set(as('owner')).send({ workspaceId: co.id, userId: co.users[who].id, accessRole: 'member' })
  await request(app).post(`/api/projects/${planningId}/access`).set(as('owner')).send({ workspaceId: co.id, userId: co.users.ann.id, accessRole: 'member' })
  const task = await request(app).post(`/api/projects/${projectId}/tasks`).set(as('owner')).send({ workspaceId: co.id, title: 'Model the frame', estimatedHours: 10 })
  taskId = task.body.id
})

describe('starting a timer', () => {
  it('needs staff access to an active project; a project you are not on looks missing', async () => {
    expect((await post('client1', '/start', { projectId })).status).toBe(403)
    expect((await post('cat', '/start', { projectId })).status).toBe(404)
    expect((await post('ann', '/start', { projectId: otherProjectId })).status).toBe(404)
    expect((await post('ann', '/start', { projectId: planningId })).status).toBe(409)
    expect((await post('ann', '/start', { projectId: 'nope' })).status).toBe(400)
    expect((await post('boss', '/start', { projectId }, other)).status).toBe(404)
    expect((await post('ann', '/start', { projectId, taskId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400)
    expect((await get('ann', '/active')).body.entry).toBeNull()
  })

  it('records the start on the server; billable defaults to false', async () => {
    const res = await post('ann', '/start', { projectId, taskId, note: 'Frame model' })
    expect(res.status).toBe(201)
    expect(res.body.entry).toMatchObject({ status: 'running', taskId, note: 'Frame model', billable: false, approvalStatus: 'open', accumulatedSeconds: 0 })
    expect(res.body.entry.elapsedSeconds).toBeLessThan(5)
  })

  it('timers cannot overlap, even with simultaneous starts', async () => {
    const again = await post('ann', '/start', { projectId })
    expect(again.status).toBe(409)
    expect(again.body.entry.status).toBe('running')
    const racers = await Promise.all(Array.from({ length: 6 }, () => post('bob', '/start', { projectId })))
    expect(racers.filter((r) => r.status === 201)).toHaveLength(1)
    expect(racers.filter((r) => r.status === 409)).toHaveLength(5)
    expect((await post('bob', '/stop')).status).toBe(200)
  })
})

describe('the timer is the server\'s, not the browser\'s', () => {
  it('elapsed time comes from stored timestamps, so a refresh or a new session shows the true value', async () => {
    const before = (await get('ann', '/active')).body.entry
    await ageTimer(before.id, 90)
    const reloaded = await get('ann', '/active')
    expect(reloaded.body.entry.id).toBe(before.id)
    expect(reloaded.body.entry.elapsedSeconds).toBeGreaterThanOrEqual(90)
    expect(reloaded.body.entry.elapsedSeconds).toBeLessThan(100)
    // Another person never sees it.
    expect((await get('bob', '/active')).body.entry).toBeNull()
  })

  it('pausing freezes time, resuming continues it, and a paused timer still blocks a second one', async () => {
    const paused = await post('ann', '/pause')
    expect(paused.status).toBe(200)
    expect(paused.body.entry).toMatchObject({ status: 'paused', lastResumedAt: null })
    const frozen = paused.body.entry.accumulatedSeconds
    expect(frozen).toBeGreaterThanOrEqual(90)
    expect((await get('ann', '/active')).body.entry.elapsedSeconds).toBe(frozen)
    expect((await post('ann', '/start', { projectId })).status).toBe(409)
    // Repeating pause is harmless.
    const again = await post('ann', '/pause')
    expect(again.status).toBe(200)
    expect(again.body.repeated).toBe(true)
    expect(again.body.entry.accumulatedSeconds).toBe(frozen)
    const resumed = await post('ann', '/resume')
    expect(resumed.body.entry.status).toBe('running')
    expect((await post('ann', '/resume')).body.repeated).toBe(true)
    await ageTimer(resumed.body.entry.id, 30)
    expect((await get('ann', '/active')).body.entry.elapsedSeconds).toBeGreaterThanOrEqual(frozen + 30)
  })

  it('stopping stores the total; a repeated stop is safe and a stop with nothing running is refused', async () => {
    const active = (await get('ann', '/active')).body.entry
    const stopped = await post('ann', '/stop', { note: 'Done for now' })
    expect(stopped.status).toBe(200)
    expect(stopped.body.entry).toMatchObject({ status: 'stopped', note: 'Done for now', approvalStatus: 'open' })
    expect(stopped.body.entry.accumulatedSeconds).toBeGreaterThanOrEqual(120)
    expect(stopped.body.entry.stoppedAt).toBeTruthy()
    expect((await post('ann', '/stop')).status).toBe(409)
    const repeated = await post('ann', '/stop', { entryId: active.id })
    expect(repeated.status).toBe(200)
    expect(repeated.body.repeated).toBe(true)
    expect(repeated.body.entry.accumulatedSeconds).toBe(stopped.body.entry.accumulatedSeconds)
    expect((await post('ann', '/pause')).status).toBe(409)
    expect((await post('bob', '/stop', { entryId: active.id })).status).toBe(409)
    expect((await get('ann', '/active')).body.entry).toBeNull()
  })
})

describe('entries, timesheets and approval', () => {
  it('people see their own time; managers can see everyone\'s; nobody else can', async () => {
    const mine = (await get('ann', '/entries')).body.entries as Array<{ userId: string; projectName: string }>
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((e) => e.userId === co.users.ann.id)).toBe(true)
    expect(mine[0].projectName).toBe('Tracked project')
    expect((await get('ann', `/entries?userId=${co.users.bob.id}`)).status).toBe(403)
    expect((await get('ann', '/entries?userId=all')).status).toBe(403)
    const all = (await get('owner', '/entries?userId=all')).body.entries as Array<{ userId: string }>
    expect(new Set(all.map((e) => e.userId)).size).toBeGreaterThan(1)
    expect((await get('boss', '/entries?userId=all', other)).body.entries).toEqual([])
    expect((await get('client1', '/entries')).status).toBe(403)
  })

  it('submitting hands finished time to a manager without approving it', async () => {
    const running = await post('bob', '/start', { projectId })
    expect((await post('bob', '/entries/submit', { entryIds: [running.body.entry.id] })).status).toBe(409)
    expect((await post('bob', '/entries/submit', {})).status).toBe(400)
    await ageTimer(running.body.entry.id, 3600)
    const done = (await post('bob', '/stop')).body.entry
    expect(done.accumulatedSeconds).toBeGreaterThanOrEqual(3600)
    const submitted = await post('bob', '/entries/submit', { entryIds: [done.id] })
    expect(submitted.body.submitted).toBe(1)
    expect((await get('bob', '/entries?approvalStatus=submitted')).body.entries.map((e: { id: string }) => e.id)).toContain(done.id)
    expect((await post('bob', '/entries/submit', { entryIds: [done.id] })).status).toBe(409)
    expect(await audit()).toContain('time.submitted')
  })

  it('only a manager other than the owner of the time can approve, return or correct it', async () => {
    const entry = await stoppedEntry('ann', 1800)
    await post('ann', '/entries/submit', { entryIds: [entry.id] })
    expect((await post('ann', `/entries/${entry.id}/review`, { decision: 'approved' })).status).toBe(403)
    expect((await post('bob', `/entries/${entry.id}/review`, { decision: 'approved' })).status).toBe(403)
    expect((await post('owner', `/entries/${entry.id}/review`, { decision: 'maybe' })).status).toBe(400)
    expect((await post('owner', `/entries/${entry.id}/review`, { decision: 'rejected' })).status).toBe(400)
    expect((await post('boss', `/entries/${entry.id}/review`, { decision: 'approved' }, other)).status).toBe(404)

    // A correction keeps the original number and needs a reason.
    expect((await patch('ann', `/entries/${entry.id}/correct`, { seconds: 10, note: 'x' })).status).toBe(403)
    expect((await patch('owner', `/entries/${entry.id}/correct`, { seconds: 10 })).status).toBe(400)
    expect((await patch('owner', `/entries/${entry.id}/correct`, { seconds: -1, note: 'x' })).status).toBe(400)
    expect((await patch('owner', `/entries/${entry.id}/correct`, { seconds: 90_000, note: 'x' })).status).toBe(400)
    const fixed = await patch('owner', `/entries/${entry.id}/correct`, { seconds: 1500, note: 'Lunch break was included' })
    expect(fixed.status).toBe(200)
    expect(fixed.body.entry).toMatchObject({ accumulatedSeconds: 1500, originalSeconds: entry.accumulatedSeconds })
    const second = await patch('mgr', `/entries/${entry.id}/correct`, { seconds: 1400, note: 'Second look' })
    expect(second.body.entry.originalSeconds).toBe(entry.accumulatedSeconds)

    const rejected = await post('owner', `/entries/${entry.id}/review`, { decision: 'rejected', note: 'Wrong task' })
    expect(rejected.status).toBe(200)
    expect((await notes('ann')).some((n) => n.title === 'Your time was returned')).toBe(true)
    // Returned time can be resubmitted, approved, and is then final.
    expect((await post('ann', '/entries/submit', { entryIds: [entry.id] })).body.submitted).toBe(1)
    const approved = await post('mgr', `/entries/${entry.id}/review`, { decision: 'approved' })
    expect(approved.status).toBe(200)
    expect(approved.body.entry).toMatchObject({ approvalStatus: 'approved', reviewedByUserId: co.users.mgr.id, billable: false })
    expect((await post('owner', `/entries/${entry.id}/review`, { decision: 'rejected', note: 'later' })).status).toBe(409)
    expect((await patch('owner', `/entries/${entry.id}/correct`, { seconds: 5, note: 'x' })).status).toBe(409)
    expect((await post('ann', '/entries/submit', { entryIds: [entry.id] })).status).toBe(409)
    expect(await audit()).toEqual(expect.arrayContaining(['time.corrected', 'time.rejected', 'time.approved']))
  })

  it('a manager cannot approve or correct their own time', async () => {
    const own = await stoppedEntry('mgr', 600) // managers may track time on any active project
    await post('mgr', '/entries/submit', { entryIds: [own.id] })
    expect((await post('mgr', `/entries/${own.id}/review`, { decision: 'approved' })).status).toBe(403)
    expect((await patch('mgr', `/entries/${own.id}/correct`, { seconds: 1, note: 'x' })).status).toBe(403)
    expect((await post('owner', `/entries/${own.id}/review`, { decision: 'approved' })).status).toBe(200)
  })

  it('summaries and the workload view report real tracked hours, kept apart by approval', async () => {
    const summary = await get('owner', '/summary')
    expect(summary.status).toBe(200)
    expect(summary.body.rows.length).toBeGreaterThan(0)
    expect((await get('ann', '/summary')).status).toBe(403)
    const workload = (await request(app).get(`/api/projects/workload?workspaceId=${co.id}`).set(as('owner'))).body
    const row = workload.projects.find((p: { id: string }) => p.id === projectId)
    expect(row.estimatedHours).toBe(10)
    expect(row.actualHours).toBeGreaterThan(1)
    expect(row.approvedHours).toBeGreaterThan(0)
    expect(row.approvedHours).toBeLessThan(row.actualHours)
  })
})

describe('refusals that protect the project', () => {
  it('a project that stops being active cannot get new timers, and clients never touch any of it', async () => {
    const id = (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name: 'Short lived' })).body.id
    await request(app).post(`/api/projects/${id}/activate`).set(as('owner')).send({ workspaceId: co.id })
    await request(app).post(`/api/projects/${id}/access`).set(as('owner')).send({ workspaceId: co.id, userId: co.users.cat.id, accessRole: 'member' })
    expect((await post('cat', '/start', { projectId: id })).status).toBe(201)
    expect((await post('cat', '/stop')).status).toBe(200)
    await request(app).patch(`/api/projects/${id}`).set(as('owner')).send({ workspaceId: co.id, status: 'cancelled' })
    expect((await post('cat', '/start', { projectId: id })).status).toBe(409)
    for (const path of ['/active', '/entries', '/summary']) expect((await get('client1', path)).status).toBe(403)
    expect((await post('client1', '/stop')).status).toBe(403)
  })
})
