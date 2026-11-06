import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const base = '/api/workspace/hr/leave'
const getJson = (who: string, path: string, t: TestTenant = co) => request(app).get(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const setPolicy = (type: string, body: object, who = 'hr') => request(app).put(`${base}/policies/${type}`).set(as(who)).send({ workspaceId: co.id, ...body })
const saveTypes = (who: string, types: Array<{ key: string; label: string; active: boolean }>) => request(app).put(`${base}/types`).set(as(who)).send({ workspaceId: co.id, types })
const requestLeave = (who: string, startDate: string, endDate: string, leaveType = 'annual') =>
  request(app).post('/api/workspace/hr/me/leave-requests').set(as(who)).send({ workspaceId: co.id, leaveType, startDate, endDate })
const decideLeave = (id: string, status: string) => request(app).patch(`/api/workspace/hr/leave-requests/${id}`).set(as('hr')).send({ workspaceId: co.id, status })
const mine = async (who: string, year: number, type = 'annual') => (await getJson(who, `/balances/me?year=${year}`)).body.balances.find((b: { leaveType: string }) => b.leaveType === type)

// Working days used below (all verified weekdays): Mon 2030-01-07 .. Fri 2030-01-11 = 5; Mon 2030-01-14 .. Fri 2030-01-18 = 5;
// Mon 2030-01-21 .. Wed 2030-01-23 = 3; Sat-Sun 2030-01-12/13 = 0; Fri 2030-12-27 .. Tue 2031-01-07 = 3 in 2030 and 5 in 2031.
const WEEK1 = ['2030-01-07', '2030-01-11'] as const
const WEEK2 = ['2030-01-14', '2030-01-18'] as const
const THREE = ['2030-01-21', '2030-01-23'] as const

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LeaveCo', { owner: 'OWNER', hr: 'HR', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', dan: 'EMPLOYEE', eve: 'EMPLOYEE', fay: 'EMPLOYEE', gus: 'EMPLOYEE' })
  other = await createTenant('LeaveOther', { boss: 'OWNER', hr2: 'HR' })
  for (const who of ['ann', 'bob', 'cat', 'dan', 'eve', 'fay']) await createEmployee(co, who)
})

describe('leave policies', () => {
  it('HR can read them, employees cannot, and only leave managers can change them', async () => {
    const list = await getJson('hr', '/policies')
    expect(list.status).toBe(200)
    expect(list.body.canManage).toBe(true)
    expect(list.body.policies.map((p: { leaveType: string }) => p.leaveType)).toEqual(['annual', 'sick', 'unpaid', 'other'])
    expect(list.body.policies.every((p: { tracked: boolean }) => p.tracked === false)).toBe(true)
    expect((await getJson('ann', '/policies')).status).toBe(403)
    expect((await setPolicy('annual', { annualAllowanceDays: 20 }, 'ann')).status).toBe(403)
    expect((await request(app).get(`${base}/policies?workspaceId=${co.id}`)).status).toBe(401)
    expect((await getJson('boss', '/policies', other)).body.policies.every((p: { tracked: boolean }) => !p.tracked)).toBe(true)
    expect((await request(app).get(`${base}/policies?workspaceId=${co.id}`).set(as('hr2', other))).status).toBe(403)
  })

  it('validates input', async () => {
    expect((await setPolicy('vacation', { annualAllowanceDays: 20 })).status).toBe(404)
    expect((await setPolicy('annual', { annualAllowanceDays: -1 })).status).toBe(400)
    expect((await setPolicy('annual', { annualAllowanceDays: 400 })).status).toBe(400)
    expect((await setPolicy('annual', { annualAllowanceDays: '10.123' })).status).toBe(400)
    expect((await setPolicy('annual', { annualAllowanceDays: 10, carryOverMaxDays: -2 })).status).toBe(400)
    expect((await setPolicy('annual', { annualAllowanceDays: null, carryOverMaxDays: 5 })).status).toBe(400)
  })

  it('saves a policy, shows it, and records who changed it', async () => {
    expect((await setPolicy('sick', { annualAllowanceDays: 10, carryOverMaxDays: 0 })).status).toBe(200)
    const sick = (await getJson('hr', '/policies')).body.policies.find((p: { leaveType: string }) => p.leaveType === 'sick')
    expect(sick).toMatchObject({ tracked: true, annualAllowanceDays: '10.00' })
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=100`).set(as('owner'))
    expect((audit.body.logs as Array<{ action: string }>).some((l) => l.action === 'leave.policy_changed')).toBe(true)
    expect((await setPolicy('sick', { annualAllowanceDays: null })).status).toBe(200)
    expect((await getJson('hr', '/policies')).body.policies.find((p: { leaveType: string }) => p.leaveType === 'sick').tracked).toBe(false)
  })
})

describe('configurable leave types', () => {
  it('lets HR add, rename, and archive company types while preserving past requests', async () => {
    const initial = await getJson('hr', '/types')
    expect(initial.status).toBe(200)
    expect(initial.body.types.map((type: { key: string }) => type.key)).toEqual(['annual', 'sick', 'unpaid', 'other'])
    expect((await saveTypes('ann', initial.body.types)).status).toBe(403)

    const types = [...initial.body.types, { key: 'family_care', label: 'Family care', active: true }]
    expect((await saveTypes('hr', types)).status).toBe(200)
    expect((await setPolicy('family_care', { annualAllowanceDays: 10 })).status).toBe(200)
    const pending = await requestLeave('ann', ...WEEK1, 'family_care')
    expect(pending.status).toBe(201)

    const archived = types.map((type) => type.key === 'family_care' ? { ...type, label: 'Care leave', active: false } : type)
    expect((await saveTypes('hr', archived)).status).toBe(200)
    expect((await requestLeave('ann', ...WEEK2, 'family_care')).status).toBe(400)
    expect((await decideLeave(pending.body.leaveRequestId, 'approved')).status).toBe(200)
    const policies = await getJson('hr', '/policies')
    expect(policies.body.policies.find((policy: { leaveType: string }) => policy.leaveType === 'family_care')).toMatchObject({ label: 'Care leave', active: false })
    const balances = await getJson('ann', '/balances/me?year=2030')
    expect(balances.status).toBe(200)
    expect(balances.body.balances.find((balance: { leaveType: string }) => balance.leaveType === 'family_care')).toMatchObject({ used: '5.00', tracked: true })
    expect((await getJson('hr2', '/types', other)).body.types.some((type: { key: string }) => type.key === 'family_care')).toBe(false)
  })

  it('keeps configured keys and at least one active type', async () => {
    const current = (await getJson('hr', '/types')).body.types
    expect((await saveTypes('hr', current.filter((type: { key: string }) => type.key !== 'annual'))).status).toBe(400)
    expect((await saveTypes('hr', current.map((type: { key: string; label: string; active: boolean }) => ({ ...type, active: false })))).status).toBe(400)
  })
})

describe('types without a policy are not tracked', () => {
  it('never blocks a request, and balances say so', async () => {
    const balance = await mine('ann', 2030, 'unpaid')
    expect(balance).toMatchObject({ tracked: false, available: null })
    expect((await requestLeave('ann', '2030-02-04', '2030-03-29', 'unpaid')).status).toBe(201)
    expect((await requestLeave('ann', '2030-02-02', '2030-02-03', 'other')).status).toBe(201) // a weekend-only request is allowed for an untracked type
  })
})

describe('balances', () => {
  it('count pending and approved days, refuse what exceeds the balance, and give days back when declined', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 8 })).status).toBe(200)
    expect(await mine('bob', 2030)).toMatchObject({ tracked: true, allowance: '8.00', used: '0.00', pending: '0.00', available: '8.00' })

    const first = await requestLeave('bob', ...WEEK1)
    expect(first.status).toBe(201)
    expect(await mine('bob', 2030)).toMatchObject({ pending: '5.00', available: '3.00' })

    const tooMuch = await requestLeave('bob', ...WEEK2)
    expect(tooMuch.status).toBe(409)
    expect(tooMuch.body.error).toMatch(/Not enough annual leave in 2030: 5 working days requested, 3\.00 available/)

    expect((await decideLeave(first.body.leaveRequestId, 'approved')).status).toBe(200)
    expect(await mine('bob', 2030)).toMatchObject({ used: '5.00', pending: '0.00', available: '3.00' })

    const three = await requestLeave('bob', ...THREE)
    expect(three.status).toBe(201)
    expect(await mine('bob', 2030)).toMatchObject({ available: '0.00' })
    expect((await decideLeave(three.body.leaveRequestId, 'declined')).status).toBe(200)
    expect(await mine('bob', 2030)).toMatchObject({ used: '5.00', pending: '0.00', available: '3.00' })
  })

  it('refuse a request with no working days when the type is tracked', async () => {
    const res = await requestLeave('cat', '2030-01-12', '2030-01-13')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/no working days/)
  })

  it('count a request that spans two years in each year', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 4 })).status).toBe(200)
    const refused = await requestLeave('dan', '2030-12-27', '2031-01-07')
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatch(/in 2031: 5 working days requested/)
    expect((await setPolicy('annual', { annualAllowanceDays: 5 })).status).toBe(200)
    const ok = await requestLeave('dan', '2030-12-27', '2031-01-07')
    expect(ok.status).toBe(201)
    expect(await mine('dan', 2030)).toMatchObject({ pending: '3.00', available: '2.00' })
    expect(await mine('dan', 2031)).toMatchObject({ pending: '5.00', available: '0.00' })
  })

  it('carry unused days into the next year up to the cap', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 10, carryOverMaxDays: 3 })).status).toBe(200)
    for (const [start, end] of [['2029-01-01', '2029-01-05'], ['2029-01-08', '2029-01-10']]) {
      const r = await requestLeave('eve', start, end)
      expect(r.status).toBe(201)
      expect((await decideLeave(r.body.leaveRequestId, 'approved')).status).toBe(200)
    }
    expect(await mine('eve', 2029)).toMatchObject({ used: '8.00', carriedOver: '3.00', available: '5.00' })
    expect(await mine('eve', 2030)).toMatchObject({ allowance: '10.00', carriedOver: '2.00', available: '12.00' })
    // Someone who used nothing in 2029 carries the cap, not the whole allowance.
    expect(await mine('fay', 2030)).toMatchObject({ carriedOver: '3.00', available: '13.00' })
    expect((await setPolicy('annual', { annualAllowanceDays: 10, carryOverMaxDays: 0 })).status).toBe(200)
    expect(await mine('fay', 2030)).toMatchObject({ carriedOver: '0.00', available: '10.00' })
  })

  it('approving checks the balance again, so a lowered allowance stops the second approval', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 20 })).status).toBe(200)
    const a = await requestLeave('cat', ...WEEK1)
    const b = await requestLeave('cat', ...WEEK2)
    expect(a.status).toBe(201)
    expect(b.status).toBe(201)
    expect((await setPolicy('annual', { annualAllowanceDays: 6 })).status).toBe(200)
    expect((await decideLeave(a.body.leaveRequestId, 'approved')).status).toBe(200)
    const second = await decideLeave(b.body.leaveRequestId, 'approved')
    expect(second.status).toBe(409)
    expect(second.body.error).toMatch(/Not enough annual leave/)
    expect((await decideLeave(b.body.leaveRequestId, 'declined')).status).toBe(200)
  })

  it('two requests made at the same moment cannot both take the last days', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 8 })).status).toBe(200)
    const attempts = await Promise.all([requestLeave('fay', ...WEEK1), requestLeave('fay', ...WEEK2)])
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409])
    expect(await mine('fay', 2030)).toMatchObject({ pending: '5.00', available: '3.00' })
  })

  it('apply to leave entered by HR as well', async () => {
    expect((await setPolicy('annual', { annualAllowanceDays: 4 })).status).toBe(200)
    const employeeId = co.users.gus.employeeId ?? await createEmployee(co, 'gus')
    const res = await request(app).post('/api/workspace/hr/leave-requests').set(as('hr')).send({ workspaceId: co.id, employeeId, leaveType: 'annual', startDate: WEEK1[0], endDate: WEEK1[1] })
    expect(res.status).toBe(409)
  })
})

describe('reading balances', () => {
  it('an employee sees only their own; HR sees everyone; another company sees nothing', async () => {
    expect((await getJson('ann', '/balances/me?year=1999')).status).toBe(400)
    expect((await getJson('ann', '/balances')).status).toBe(403)
    const all = await getJson('hr', '/balances?year=2030')
    expect(all.status).toBe(200)
    expect(all.body.employees.length).toBeGreaterThanOrEqual(6)
    const one = await getJson('hr', `/balances?year=2030&employeeId=${co.users.bob.employeeId}`)
    expect(one.body.employees).toHaveLength(1)
    expect(one.body.employees[0].balances).toHaveLength((await getJson('hr', '/types')).body.types.length)
    expect((await request(app).get(`${base}/balances?workspaceId=${co.id}&employeeId=${co.users.bob.employeeId}`).set(as('hr2', other))).status).toBe(403)
    expect((await request(app).get(`${base}/balances?workspaceId=${other.id}&employeeId=${co.users.bob.employeeId}`).set(as('hr2', other))).status).toBe(404)
    expect((await getJson('hr', '/balances?employeeId=not-an-id')).status).toBe(404)
    // A signed-in person with no employee record gets a clear answer, not someone else's data.
    expect((await getJson('owner', '/balances/me')).status).toBe(404)
  })
})
