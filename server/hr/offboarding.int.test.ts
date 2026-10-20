import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const base = '/api/workspace/hr/offboarding'
const get = (who: string, path = '', t: TestTenant = co) => request(app).get(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const send = (method: 'post' | 'put', who: string, path: string, body: object = {}, t: TestTenant = co) => request(app)[method](`${base}${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body })
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const start = (who: string, leaver: string, body: object = {}) => send('post', who, '', { employeeId: co.users[leaver].employeeId, lastWorkingDay: day(-1), reason: 'Resigned', ...body })
const listed = async (id: string) => ((await get('hr')).body.offboardings as Array<{ id: string; checklist: { blockers: string[]; ready: boolean; advance: { outstanding: string } | null } | null }>).find((o) => o.id === id)!
const employeeRow = async (who: string) => (await db.select().from(schema.employees).where(eq(schema.employees.id, co.users[who].employeeId!)))[0]
async function compensate(who: string, month: string, amount: string) {
  await db.insert(schema.employeeCompensation).values({ workspaceId: co.id, employeeId: co.users[who].employeeId!, effectiveMonth: `${month}-01`, grossAmount: amount, currency: 'USD', payFrequency: 'monthly', createdByUserId: co.users.owner.id })
}
async function newAccount(amount: string) {
  const [a] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, currency: 'USD', openingBalance: amount, currentBalance: amount }).returning()
  return a.id as string
}
const advBase = '/api/workspace/hr/advances'
async function disbursedAdvance(who: string, amount: string, installments: number) {
  const created = await request(app).post(advBase).set(as(who)).send({ workspaceId: co.id, amount, currency: 'USD', installments, reason: 'Rent' })
  expect(created.status).toBe(201)
  expect((await request(app).post(`/api/approvals/requests/${created.body.approvalRequestId}/decide`).set(as('owner')).send({ workspaceId: co.id, decision: 'approve' })).status).toBe(200)
  await queue.drain(new Date())
  expect((await request(app).post(`${advBase}/${created.body.advance.id}/disburse`).set(as('fin')).send({ workspaceId: co.id, accountId: await newAccount('50000.00') })).status).toBe(200)
  return created.body.advance.id as string
}
const draft = async (month: string) => {
  const res = await request(app).post('/api/workspace/hr/payroll-runs').set(as('fin')).send({ workspaceId: co.id, month, currency: 'USD' })
  expect(res.status).toBe(201)
  const items = await db.select().from(schema.hrPayrollItems).where(eq(schema.hrPayrollItems.payrollRunId, res.body.runId))
  return { runId: res.body.runId as string, deduction: (who: string) => Number(items.find((i: { employeeId: string }) => i.employeeId === co.users[who].employeeId)?.deductionAmount ?? 0) }
}
async function payRun(runId: string) {
  const url = `/api/workspace/hr/payroll-runs/${runId}`
  expect((await request(app).patch(url).set(as('fin')).send({ workspaceId: co.id, status: 'approved' })).status).toBe(200)
  expect((await request(app).patch(url).set(as('fin')).send({ workspaceId: co.id, status: 'paid', accountId: await newAccount('50000.00') })).status).toBe(200)
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('OffboardCo', { owner: 'OWNER', hr: 'HR', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', dan: 'EMPLOYEE', eve: 'EMPLOYEE', fay: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('OffboardOther', { boss: 'OWNER', hr2: 'HR' })
  for (const who of ['owner', 'hr', 'ann', 'bob', 'cat', 'dan', 'eve', 'fay']) await createEmployee(co, who)
  const policy = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'employee_advance', riskClass: 'high', currency: 'USD', name: 'Advances', mode: 'single', eligibleRoles: ['OWNER'], amountMax: 100000 })
  expect(policy.status).toBe(201)
})

describe('starting an offboarding', () => {
  it('needs HR rights, valid input, and refuses owners, yourself, leavers and strangers', async () => {
    expect((await start('ann', 'bob')).status).toBe(403)
    expect((await start('fin', 'bob')).status).toBe(403) // finance can read but not start
    expect((await start('hr', 'bob', { lastWorkingDay: '2030-02-31' })).status).toBe(400)
    expect((await start('hr', 'bob', { reason: '' })).status).toBe(400)
    expect((await start('hr', 'bob', { employeeId: 'nope' })).status).toBe(404)
    expect((await start('hr', 'bob', { employeeId: '00000000-0000-4000-8000-000000000001' })).status).toBe(404)
    expect((await start('hr', 'owner')).status).toBe(403) // a company owner
    expect((await start('hr', 'hr')).status).toBe(403) // your own record
    expect((await request(app).post(base).send({ workspaceId: co.id })).status).toBe(401)
    expect((await send('post', 'hr2', '', { employeeId: co.users.bob.employeeId, lastWorkingDay: day(-1), reason: 'x' }, other)).status).toBe(404)
    expect((await request(app).post(base).set(as('hr2', other)).send({ workspaceId: co.id, employeeId: co.users.bob.employeeId, lastWorkingDay: day(-1), reason: 'x' })).status).toBe(403)
  })

  it('allows one in progress per employee, and a cancelled one frees the slot', async () => {
    const first = await start('hr', 'fay')
    expect(first.status).toBe(201)
    expect((await start('hr', 'fay')).status).toBe(409)
    expect((await send('post', 'ann', `/${first.body.offboarding.id}/cancel`)).status).toBe(403)
    expect((await send('post', 'hr', `/${first.body.offboarding.id}/cancel`)).status).toBe(200)
    expect((await employeeRow('fay')).status).toBe('active')
    expect((await send('post', 'hr', `/${first.body.offboarding.id}/cancel`)).status).toBe(409)
    const again = await start('hr', 'fay')
    expect(again.status).toBe(201)
    await send('post', 'hr', `/${again.body.offboarding.id}/cancel`)
  })

  it('is listed with its checklist for HR and finance, but not for employees', async () => {
    expect((await get('ann')).status).toBe(403)
    expect((await get('fin')).status).toBe(200)
    expect((await get('boss', '', other)).body.offboardings).toEqual([])
  })
})

describe('a simple leaver', () => {
  it('completing ends their access and marks them terminated, and only when the checklist is clear', async () => {
    const started = await start('hr', 'ann')
    const id = started.body.offboarding.id
    expect(started.body.checklist.ready).toBe(true)
    // A pending leave request must be decided first.
    const leave = await request(app).post('/api/workspace/hr/me/leave-requests').set(as('ann')).send({ workspaceId: co.id, leaveType: 'sick', startDate: day(-3), endDate: day(-3) })
    expect(leave.status).toBe(201)
    expect((await listed(id)).checklist!.blockers.join(' ')).toMatch(/leave request/)
    const refused = await send('post', 'hr', `/${id}/complete`)
    expect(refused.status).toBe(409)
    expect((await employeeRow('ann')).status).toBe('active')
    expect((await request(app).patch(`/api/workspace/hr/leave-requests/${leave.body.leaveRequestId}`).set(as('hr')).send({ workspaceId: co.id, status: 'declined' })).status).toBe(200)

    expect((await request(app).get(`/api/workspace/hr/me?workspaceId=${co.id}&month=${day(0).slice(0, 7)}`).set(as('ann'))).status).toBe(200) // still has access
    expect((await send('post', 'ann', `/${id}/complete`)).status).toBe(403)
    const done = await send('post', 'hr', `/${id}/complete`)
    expect(done.status).toBe(200)
    expect(done.body.accessEnded).toBe(true)
    expect((await employeeRow('ann')).status).toBe('terminated')
    expect((await request(app).get(`/api/workspace/hr/me?workspaceId=${co.id}&month=${day(0).slice(0, 7)}`).set(as('ann'))).status).toBe(403)
    expect((await get('ann')).status).toBe(403)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(409)
    expect((await start('hr', 'ann')).status).toBe(409) // already terminated
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))
    expect((audit.body.logs as Array<{ action: string }>).some((l) => l.action === 'employee.offboarded')).toBe(true)
  })

  it('cannot be completed before the last working day', async () => {
    const started = await start('hr', 'eve', { lastWorkingDay: day(5) })
    const id = started.body.offboarding.id
    expect(started.body.checklist.blockers.join(' ')).toMatch(/has not arrived yet/)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(409)
    expect((await employeeRow('eve')).status).toBe('active')
    await send('post', 'hr', `/${id}/cancel`)
  })

  it('cannot be completed while an unpaid payroll run still includes them', async () => {
    await compensate('dan', '2033-01', '900.00')
    const run = await draft('2033-01')
    const started = await start('hr', 'dan')
    const id = started.body.offboarding.id
    expect(started.body.checklist.blockers.join(' ')).toMatch(/2033-01 USD payroll run is draft/)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(409)
    expect((await request(app).patch(`/api/workspace/hr/payroll-runs/${run.runId}`).set(as('fin')).send({ workspaceId: co.id, status: 'cancelled' })).status).toBe(200)
    expect((await listed(id)).checklist!.ready).toBe(true)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(200)
  })
})

describe('settling a salary advance', () => {
  it('settle-in-final-pay takes the whole balance in the final payroll, then the person can be completed', async () => {
    await compensate('bob', '2033-02', '1000.00')
    const advanceId = await disbursedAdvance('bob', '300.00', 3)
    const started = await start('hr', 'bob')
    const id = started.body.offboarding.id
    expect(started.body.checklist.blockers.join(' ')).toMatch(/choose to settle it from final pay or have finance write it off/)
    expect((await send('put', 'hr', `/${id}/advance-treatment`, { treatment: 'sideways' })).status).toBe(400)
    expect((await send('put', 'hr', `/${id}/advance-treatment`, { treatment: 'settle_in_final_pay' })).status).toBe(200)
    expect((await listed(id)).checklist!.blockers.join(' ')).toMatch(/make and pay the final payroll draft/)
    const run = await draft('2033-02')
    expect(run.deduction('bob')).toBe(300) // the whole balance, not just the 100 installment
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(409) // run still open
    await payRun(run.runId)
    expect((await db.select().from(schema.hrAdvances).where(eq(schema.hrAdvances.id, advanceId)))[0]).toMatchObject({ status: 'repaid', repaidAmount: '300.00' })
    expect((await listed(id)).checklist!.ready).toBe(true)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(200)
    expect((await employeeRow('bob')).status).toBe('terminated')
  })

  it('what pay cannot cover is written off by finance, with a reason, in the ledger', async () => {
    await compensate('cat', '2033-03', '80.00')
    const advanceId = await disbursedAdvance('cat', '500.00', 1)
    const started = await start('hr', 'cat')
    const id = started.body.offboarding.id
    expect((await send('put', 'hr', `/${id}/advance-treatment`, { treatment: 'settle_in_final_pay' })).status).toBe(200)
    const run = await draft('2033-03')
    expect(run.deduction('cat')).toBe(80) // capped at gross pay
    await payRun(run.runId)
    expect((await listed(id)).checklist!.advance).toMatchObject({ outstanding: '420.00' })
    expect((await listed(id)).checklist!.ready).toBe(false)
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(409)

    expect((await send('post', 'hr', `/${id}/write-off`, { reason: 'Left owing' })).status).toBe(403) // HR cannot give up company money
    expect((await send('post', 'fin', `/${id}/write-off`, { reason: '  ' })).status).toBe(400)
    const written = await send('post', 'fin', `/${id}/write-off`, { reason: 'Left owing; not recoverable' })
    expect(written.status).toBe(200)
    expect(written.body).toMatchObject({ writtenOff: '420.00', currency: 'USD' })
    expect((await send('post', 'fin', `/${id}/write-off`, { reason: 'again' })).status).toBe(409)
    expect((await db.select().from(schema.hrAdvances).where(eq(schema.hrAdvances.id, advanceId)))[0]).toMatchObject({ status: 'written_off', repaidAmount: '80.00', writtenOffAmount: '420.00' })
    const entries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.sourceId, advanceId))
    expect(entries.filter((e: { sourceType: string }) => e.sourceType === 'advance_write_off')).toHaveLength(1)
    const lines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, entries.find((e: { sourceType: string }) => e.sourceType === 'advance_write_off')!.id))
    expect(lines.reduce((s: number, l: { debit: string }) => s + Number(l.debit), 0)).toBeCloseTo(420, 2)
    expect(lines.reduce((s: number, l: { credit: string }) => s + Number(l.credit), 0)).toBeCloseTo(420, 2)
    expect((await send('post', 'hr', `/${id}/cancel`)).status).toBe(409) // cannot undo a write-off by cancelling
    expect((await send('post', 'hr', `/${id}/complete`)).status).toBe(200)
    expect((await employeeRow('cat')).status).toBe('terminated')
  })

  it('there must be something to write off', async () => {
    const started = await start('hr', 'fay')
    expect((await send('post', 'fin', `/${started.body.offboarding.id}/write-off`, { reason: 'nothing owed' })).status).toBe(409)
    await send('post', 'hr', `/${started.body.offboarding.id}/cancel`)
  })
})
