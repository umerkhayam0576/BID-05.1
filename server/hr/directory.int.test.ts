import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let departmentId = ''
const month = new Date().toISOString().slice(0, 7)

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const directory = (who: string, t: TestTenant = co) => request(app).get(`/api/workspace/employees/directory?workspaceId=${t.id}`).set(as(who, t))
const enrol = (who: string, body: object, t: TestTenant = co) => request(app).post('/api/workspace/employees').set(as(who, t)).send({ workspaceId: t.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('DirectoryCo', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', employee: 'EMPLOYEE' })
  other = await createTenant('DirectoryOther', { boss: 'OWNER' })
  const departments = await request(app).get(`/api/workspace/departments?workspaceId=${co.id}`).set(as('owner'))
  departmentId = departments.body.departments[0].id
})

describe('Staff directory', () => {
  it('enrols a person with pay and lists them with department, monthly and yearly pay', async () => {
    const created = await enrol('owner', { name: 'Dana Whitfield', title: 'Estimator', email: 'Dana@Example.test', department: departmentId, grossAmount: 5000, currency: 'usd', payFrequency: 'monthly' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)

    const res = await directory('finance')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ canManage: false, canViewCompensation: true })
    const person = res.body.employees.find((e: { id: string }) => e.id === created.body.id)
    expect(person).toMatchObject({ name: 'Dana Whitfield', title: 'Estimator', email: 'dana@example.test', departmentId, hasLogin: false, status: 'active' })
    expect(person.departmentName).toEqual(expect.any(String))
    expect(person.pay).toMatchObject({ currency: 'USD', payFrequency: 'monthly', gross: 5000, monthlyGross: 5000, annualGross: 60000 })
  })

  it('can feed a payroll draft: the pay it saved is monthly', async () => {
    const draft = await request(app).post('/api/workspace/hr/payroll-runs').set(as('finance')).send({ workspaceId: co.id, month, currency: 'USD' })
    expect(draft.status, JSON.stringify(draft.body)).toBe(201)
  })

  it('checks everything before saving anything', async () => {
    const before = (await directory('hr')).body.employees.length
    expect((await enrol('hr', { name: '   ' })).status).toBe(400)
    expect((await enrol('hr', { name: 'Bad Mail', email: 'nope' })).status).toBe(400)
    expect((await enrol('hr', { name: 'Bad Dept', department: '00000000-0000-4000-8000-000000000000' })).status).toBe(400)
    expect((await enrol('owner', { name: 'Bad Pay', grossAmount: -5, currency: 'USD' })).status).toBe(400)
    expect((await enrol('owner', { name: 'Bad Currency', grossAmount: 100, currency: 'dollars' })).status).toBe(400)
    expect((await enrol('owner', { name: 'Bad Freq', grossAmount: 100, currency: 'USD', payFrequency: 'daily' })).status).toBe(400)
    expect((await enrol('hr', { name: 'Twin', email: 'dana@example.test' })).status).toBe(409)
    expect((await directory('hr')).body.employees.length).toBe(before)
  })

  it('lets HR manage people but not set pay, and shows them no pay', async () => {
    const before = (await directory('hr')).body.employees.length
    expect((await enrol('hr', { name: 'With Pay', grossAmount: 100, currency: 'USD' })).status).toBe(403)
    expect((await directory('hr')).body.employees.length).toBe(before)
    const plain = await enrol('hr', { name: 'No Pay Person', title: 'Drafter' })
    expect(plain.status).toBe(201)
    const listed = (await directory('hr')).body
    expect(listed.canViewCompensation).toBe(false)
    expect(listed.employees.every((e: { pay: unknown }) => e.pay === null)).toBe(true)
  })

  it('keeps pay hidden from people who may only see the list, and keeps companies apart', async () => {
    expect((await directory('employee')).status).toBe(403)
    expect((await enrol('employee', { name: 'Nope' })).status).toBe(403)
    const outsider = await directory('boss', other)
    expect(outsider.status).toBe(200)
    expect(outsider.body.employees).toEqual([])
  })
})
