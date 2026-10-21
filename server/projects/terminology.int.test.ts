import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, t: TestTenant = co) => request(app).get(`/api/projects/terminology?workspaceId=${t.id}`).set(as(who, t))
const put = (who: string, terms: unknown, t: TestTenant = co) => request(app).put('/api/projects/terminology').set(as(who, t)).send({ workspaceId: t.id, terms })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('WordsCo', { owner: 'OWNER', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('WordsOther', { boss: 'OWNER' })
})

describe('company wording', () => {
  it('starts with the standard words, for everyone in the company', async () => {
    for (const who of ['owner', 'ann', 'client1']) {
      const res = await get(who)
      expect(res.status).toBe(200)
      expect(res.body.terms.project).toEqual({ one: 'Project', many: 'Projects' })
      expect(res.body.custom).toBe(false)
    }
  })

  it('is changed only by someone allowed to configure projects, and only with valid words', async () => {
    expect((await put('ann', { project: { one: 'Engagement', many: 'Engagements' } })).status).toBe(403)
    expect((await put('owner', { colour: { one: 'a', many: 'b' } })).status).toBe(400)
    expect((await put('owner', { project: { one: '', many: 'Engagements' } })).status).toBe(400)
    expect((await put('owner', { project: { one: '<b>x</b>', many: 'y' } })).status).toBe(400)
    expect((await put('owner', 'nonsense')).status).toBe(400)
  })

  it('saves the company\'s own words, keeps the rest standard, is private to the company, and can be reset', async () => {
    expect((await put('owner', { project: { one: 'Engagement', many: 'Engagements' }, client: { one: 'Customer', many: 'Customers' } })).status).toBe(200)
    const mine = (await get('client1')).body
    expect(mine.terms.project).toEqual({ one: 'Engagement', many: 'Engagements' })
    expect(mine.terms.client).toEqual({ one: 'Customer', many: 'Customers' })
    expect(mine.terms.contract).toEqual({ one: 'Contract', many: 'Contracts' })
    expect(mine.custom).toBe(true)
    expect((await get('boss', other)).body.terms.project.one).toBe('Project')
    const logs = (await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=50`).set(as('owner'))).body.logs as Array<{ action: string }>
    expect(logs.map((l) => l.action)).toContain('project.terminology_changed')
    expect((await put('owner', null)).status).toBe(200)
    expect((await get('owner')).body.terms.project.one).toBe('Project')
  })
})
