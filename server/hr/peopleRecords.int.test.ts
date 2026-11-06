import request from 'supertest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let company: TestTenant
let other: TestTenant
let employeeId = ''
let storageRoot = ''
let previousStorageRoot: string | undefined

const as = (who: string, tenant: TestTenant = company) => bearer(tenant.users[who])
const base = '/api/workspace/hr/records'
const list = (who: string, tenant: TestTenant = company) => request(app).get(`${base}?workspaceId=${tenant.id}`).set(as(who, tenant))
const create = (who: string, body: object, tenant: TestTenant = company) => request(app).post(base).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  previousStorageRoot = process.env.FILE_STORAGE_ROOT
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-hr-records-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  const { createApp } = await import('../../server')
  app = createApp()
  company = await createTenant('PeopleRecordsCo', { owner: 'OWNER', hr: 'HR', employee: 'EMPLOYEE' })
  other = await createTenant('PeopleRecordsOther', { boss: 'OWNER' })
  employeeId = await createEmployee(company, 'employee')
})

afterAll(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_ROOT
  else process.env.FILE_STORAGE_ROOT = previousStorageRoot
})

describe('HR people records', () => {
  it('tracks hiring, onboarding and development with workspace-scoped access', async () => {
    const requisition = await create('hr', { recordType: 'requisition', title: 'Project coordinator' })
    expect(requisition.status).toBe(201)
    const candidate = await create('hr', {
      recordType: 'candidate', title: 'Jordan Candidate', parentId: requisition.body.id,
      details: { email: 'jordan@example.test', notes: 'Referred by the team' },
    })
    expect(candidate.status).toBe(201)
    const onboarding = await create('hr', {
      recordType: 'onboarding_task', title: 'Complete orientation', employeeId,
      dueDate: '2030-02-01', details: { notes: 'Share the staff handbook' },
    })
    expect(onboarding.status).toBe(201)
    expect((await request(app).patch(`${base}/${onboarding.body.id}?workspaceId=${company.id}`).set(as('hr')).send({ status: 'completed' })).status).toBe(200)

    const result = await list('hr')
    expect(result.status).toBe(200)
    expect(result.body.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: requisition.body.id, recordType: 'requisition' }),
      expect.objectContaining({ id: candidate.body.id, parentId: requisition.body.id }),
      expect.objectContaining({ id: onboarding.body.id, employeeName: 'employee', status: 'completed' }),
    ]))
    expect((await create('employee', { recordType: 'training', title: 'Course', employeeId })).status).toBe(403)
    expect((await list('boss', other)).body.records).toEqual([])
    expect((await request(app).get(`${base}?workspaceId=${other.id}`).set(as('hr'))).status).toBe(403)
  })

  it('protects employee documents and stores downloadable versions privately', async () => {
    const record = await create('hr', {
      recordType: 'employment_document', title: 'Employment agreement', employeeId,
      details: { documentType: 'Agreement' },
    })
    expect(record.status).toBe(201)
    expect((await request(app).get(`${base}?workspaceId=${company.id}&kind=employment_document`).set(as('employee'))).status).toBe(403)

    const upload = await request(app).post(`${base}/${record.body.id}/files?workspaceId=${company.id}`).set(as('hr'))
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent('agreement.pdf'))
      .send(Buffer.from('private agreement bytes'))
    expect(upload.status).toBe(201)
    expect(upload.body.file).toMatchObject({ versionNumber: 1, fileName: 'agreement.pdf' })

    const listResponse = await list('hr')
    const saved = listResponse.body.records.find((item: { id: string }) => item.id === record.body.id)
    expect(saved.files).toHaveLength(1)
    expect(saved.files[0]).not.toHaveProperty('filePath')
    const download = await request(app).get(`${base}/${record.body.id}/files/${upload.body.file.id}/download?workspaceId=${company.id}`).set(as('hr'))
    expect(download.status).toBe(200)
    expect(download.body.toString()).toBe('private agreement bytes')
    expect((await request(app).get(`${base}/${record.body.id}/files/${upload.body.file.id}/download?workspaceId=${company.id}`).set(as('employee'))).status).toBe(403)
  })

  it('validates record types, fields, employee membership and status', async () => {
    expect((await create('hr', { recordType: 'unknown', title: 'Nope' })).status).toBe(400)
    expect((await create('hr', { recordType: 'equipment', title: 'Laptop' })).status).toBe(400)
    expect((await create('hr', { recordType: 'training', title: 'Safety', employeeId, status: 'lost' })).status).toBe(400)
    expect((await create('hr', { recordType: 'requisition', title: 'Role', details: { injected: 'not allowed' } })).status).toBe(400)
    expect((await create('hr', { recordType: 'training', title: 'Cross-tenant', employeeId: '00000000-0000-0000-0000-000000000000' })).status).toBe(404)
  })
})
