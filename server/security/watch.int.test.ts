import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let watch: typeof import('./watch')
let ledger: typeof import('../ledger/service')
let app: import('express').Express

const titles = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(bearer(co.users[who]))).body.notifications ?? []).map((n: { title: string }) => n.title) as string[]
const count = async (who: string, title: string) => (await titles(who)).filter((t) => t === title).length

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  watch = await import('./watch')
  ledger = await import('../ledger/service')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  app = (await import('../../server')).createApp()
  co = await createTenant('WatchCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE' })
})

describe('repeated denials', () => {
  it('tell the security auditors once per hour, only past the threshold, and never the person refused', async () => {
    const add = (n: number) => db.insert(schema.auditLogs).values(Array.from({ length: n }, () => ({ workspaceId: co.id, actorUserId: co.users.ann.id, action: 'security.access_denied', entityType: 'http_request' })))
    await add(4)
    await watch.scanRepeatedDenials(new Date())
    await queue.drain(new Date())
    expect(await count('owner', 'Repeated refused actions')).toBe(0)
    await add(1)
    const now = new Date()
    await watch.scanRepeatedDenials(now)
    await watch.scanRepeatedDenials(now)
    await queue.drain(new Date())
    expect(await count('owner', 'Repeated refused actions')).toBe(1)
    expect(await count('ann', 'Repeated refused actions')).toBe(0)
  })
})

describe('settings change behaviour with no code change', () => {
  it('a company can raise the threshold, switch the watcher off, and go back to the defaults', async () => {
    const put = (body: object) => request(app).put('/api/automations/repeated_denials').set(bearer(co.users.owner)).send({ workspaceId: co.id, ...body })
    const add = (n: number) => db.insert(schema.auditLogs).values(Array.from({ length: n }, () => ({ workspaceId: co.id, actorUserId: co.users.bob.id, action: 'security.access_denied', entityType: 'http_request' })))
    const mail = () => count('owner', 'Repeated refused actions')
    const base = await mail()
    await add(3)
    expect((await put({ params: { threshold: 3 } })).status).toBe(200)
    await watch.scanRepeatedDenials(new Date()); await queue.drain(new Date())
    expect(await mail()).toBe(base + 1)
    expect((await put({ params: { threshold: 1 } })).status).toBe(400)
    expect((await put({ params: { nonsense: 5 } })).status).toBe(400)
    expect((await put({ params: { threshold: 2.5 } })).status).toBe(400)
    expect((await request(app).put('/api/automations/repeated_denials').set(bearer(co.users.ann)).send({ workspaceId: co.id, enabled: false })).status).toBe(403)
    expect((await put({ enabled: false, params: { windowMinutes: 30 } })).status).toBe(200)
    await watch.scanRepeatedDenials(new Date(Date.now() + 2 * 3_600_000)); await queue.drain(new Date())
    expect(await mail()).toBe(base + 1)
    const list = await request(app).get(`/api/automations?workspaceId=${co.id}`).set(bearer(co.users.owner))
    expect(list.body.automations.find((a: { key: string }) => a.key === 'repeated_denials')).toMatchObject({ enabled: false, customised: true, params: { threshold: 3, windowMinutes: 30 } })
    expect((await request(app).get(`/api/automations?workspaceId=${co.id}`).set(bearer(co.users.ann))).status).toBe(403)
    expect((await request(app).delete('/api/automations/repeated_denials').set(bearer(co.users.owner)).send({ workspaceId: co.id })).status).toBe(200)
    const after = await request(app).get(`/api/automations?workspaceId=${co.id}`).set(bearer(co.users.owner))
    expect(after.body.automations.find((a: { key: string }) => a.key === 'repeated_denials')).toMatchObject({ enabled: true, customised: false, params: { threshold: 5, windowMinutes: 60 } })
    const trail = await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, co.id))
    expect(trail.some((r: { action: string }) => r.action === 'automation.settings_changed')).toBe(true)
  })

  it('ledger tolerance hides small differences', async () => {
    const [acct] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: 'Tol', currency: 'EUR', openingBalance: '100.00', currentBalance: '100.00' }).returning()
    await db.transaction((tx: any) => ledger.ensureBankAccount(tx, co.id, acct, co.users.owner.id))
    await db.update(schema.financeAccounts).set({ currentBalance: '99.50' }).where(eq(schema.financeAccounts.id, acct.id))
    expect((await request(app).put('/api/automations/ledger_drift').set(bearer(co.users.owner)).send({ workspaceId: co.id, params: { tolerance: 1 } })).status).toBe(200)
    const before = await count('fin', 'The books need attention')
    await watch.scanLedgerDrift(new Date(Date.now() + 5 * 86_400_000)); await queue.drain(new Date())
    expect(await count('fin', 'The books need attention')).toBe(before)
  })
})

describe('the older scans follow the same settings', () => {
  it('a forgotten timer and a quotation reminder wait as long as the company says, and can be switched off', async () => {
    const put = (key: string, body: object) => request(app).put(`/api/automations/${key}`).set(bearer(co.users.owner)).send({ workspaceId: co.id, ...body })
    const scanners = await import('../jobs/scanners')
    const [project] = await db.insert(schema.projects).values({ workspaceId: co.id, name: 'Timer project', status: 'active' }).returning()
    const [entry] = await db.insert(schema.timeEntries).values({ workspaceId: co.id, projectId: project.id, userId: co.users.ann.id, status: 'running', startedAt: new Date(Date.now() - 6 * 3_600_000), lastResumedAt: new Date(Date.now() - 6 * 3_600_000) } as never).returning()
    const mails = () => count('ann', 'Your timer is still running')
    await scanners.scanForgottenTimers(new Date()); await queue.drain(new Date())
    expect(await mails()).toBe(0) // default is 12 hours
    expect((await put('forgotten_timer', { params: { afterHours: 4 } })).status).toBe(200)
    await scanners.scanForgottenTimers(new Date()); await queue.drain(new Date())
    expect(await mails()).toBe(1)
    await db.delete(schema.jobs).where(eq(schema.jobs.dedupeKey, `timer:${entry.id}`))
    expect((await put('forgotten_timer', { enabled: false })).status).toBe(200)
    await scanners.scanForgottenTimers(new Date()); await queue.drain(new Date())
    expect(await mails()).toBe(1)
    expect((await put('forgotten_timer', { params: { afterHours: 0 } })).status).toBe(400)
    expect((await put('quote_follow_up', { params: { afterDays: 30 } })).status).toBe(400)
  })
})

describe('probing', () => {
  it('is recorded once at platform level when one person is refused in several other companies', async () => {
    const userId = co.users.ann.id
    const hit = (ws: string) => db.insert(schema.securityEvents).values({ userId, workspaceAttempted: ws, eventType: 'access_denied', method: 'GET', route: '/x', status: 403 })
    await hit('00000000-0000-4000-8000-000000000001'); await hit('00000000-0000-4000-8000-000000000002')
    const probes = async () => (await db.select().from(schema.securityEvents).where(eq(schema.securityEvents.userId, userId))).filter((r: { eventType: string }) => r.eventType === 'probing_pattern')
    await watch.scanProbing(new Date())
    expect(await probes()).toHaveLength(0)
    await hit('00000000-0000-4000-8000-000000000003')
    await watch.scanProbing(new Date())
    await watch.scanProbing(new Date())
    expect(await probes()).toHaveLength(1)
  })
})

describe('ledger drift', () => {
  it('tells finance once a day when a bank account stops matching its ledger, and stays quiet when it matches', async () => {
    const [acct] = await db.insert(schema.financeAccounts).values({ workspaceId: co.id, name: 'Main', currency: 'USD', openingBalance: '100.00', currentBalance: '100.00' }).returning()
    await db.transaction((tx: any) => ledger.ensureBankAccount(tx, co.id, acct, co.users.owner.id))
    expect(await watch.scanLedgerDrift(new Date())).toBe(0)
    await db.update(schema.financeAccounts).set({ currentBalance: '90.00' }).where(eq(schema.financeAccounts.id, acct.id))
    const now = new Date()
    expect(await watch.scanLedgerDrift(now)).toBe(1)
    expect(await watch.scanLedgerDrift(now)).toBe(0)
    await queue.drain(new Date())
    expect(await count('fin', 'The books need attention')).toBe(1)
    expect(await count('ann', 'The books need attention')).toBe(0)
  })
})
