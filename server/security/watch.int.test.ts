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
  co = await createTenant('WatchCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE' })
})

describe('repeated denials', () => {
  it('tell the security auditors once per hour, only past the threshold, and never the person refused', async () => {
    const add = (n: number) => db.insert(schema.auditLogs).values(Array.from({ length: n }, () => ({ workspaceId: co.id, actorUserId: co.users.ann.id, action: 'security.access_denied', entityType: 'http_request' })))
    await add(watch.DENIAL_THRESHOLD - 1)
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
