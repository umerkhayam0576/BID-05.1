import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { resetPulseCache } from './pulse'

/** Turning notices on and off, and the right people hearing about changes as they happen. */
let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const as = (who: string) => bearer(co.users[who])
const get = (who: string, url: string) => request(app).get(`${url}${url.includes('?') ? '&' : '?'}workspaceId=${co.id}`).set(as(who))
const post = (who: string, url: string, body: object = {}) => request(app).post(url).set(as(who)).send({ workspaceId: co.id, ...body })
const put = (who: string, url: string, body: object = {}) => request(app).put(url).set(as(who)).send({ workspaceId: co.id, ...body })
const titles = async (who: string) => (((await get(who, '/api/comms/notifications?limit=100')).body.notifications ?? []) as Array<{ title: string }>).map((n) => n.title)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('NoticeCo', { owner: 'OWNER', fin: 'FINANCE', hr: 'HR', ann: 'EMPLOYEE', client1: 'CLIENT' })
})

beforeEach(() => resetPulseCache())

describe('choosing what to hear about', () => {
  it('starts with everything on, and a client is offered only what concerns a client', async () => {
    const staff = (await get('ann', '/api/comms/notification-preferences')).body.categories as Array<{ id: string; inApp: boolean; push: boolean; email: boolean; locked: boolean }>
    expect(staff.map((c) => c.id)).toEqual(['approvals', 'work', 'messages', 'sales', 'money', 'people', 'reminders', 'security'])
    expect(staff.every((c) => c.inApp && c.push && c.email)).toBe(true)
    expect(staff.find((c) => c.id === 'security')?.locked).toBe(true)
    const client = (await get('client1', '/api/comms/notification-preferences')).body.categories as Array<{ id: string }>
    expect(client.map((c) => c.id)).toEqual(['work', 'messages', 'sales'])
  })

  it('saves choices per kind and per way of hearing, keeps what was not mentioned, and is private to the person', async () => {
    const saved = await put('fin', '/api/comms/notification-preferences', { categories: { money: { push: false }, messages: { inApp: false, email: false } } })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    const byId = Object.fromEntries((saved.body.categories as Array<{ id: string }>).map((c) => [c.id, c]))
    expect(byId.money).toMatchObject({ inApp: true, push: false, email: true })
    expect(byId.messages).toMatchObject({ inApp: false, push: true, email: false })
    expect(byId.people).toMatchObject({ inApp: true, push: true, email: true })
    const other = Object.fromEntries(((await get('ann', '/api/comms/notification-preferences')).body.categories as Array<{ id: string; inApp: boolean }>).map((c) => [c.id, c]))
    expect(other.messages.inApp).toBe(true)
  })

  it('refuses unknown kinds, a client choosing a staff kind, and values that are not on or off', async () => {
    expect((await put('fin', '/api/comms/notification-preferences', { categories: { nonsense: { inApp: false } } })).status).toBe(400)
    expect((await put('client1', '/api/comms/notification-preferences', { categories: { money: { inApp: false } } })).status).toBe(400)
    expect((await put('fin', '/api/comms/notification-preferences', { categories: { money: { push: 'no' } } })).status).toBe(400)
    expect((await put('fin', '/api/comms/notification-preferences', { categories: 'x' })).status).toBe(400)
  })

  it('cannot hide security notices from the app', async () => {
    const saved = await put('ann', '/api/comms/notification-preferences', { categories: { security: { inApp: false, push: false } } })
    const security = (saved.body.categories as Array<{ id: string; inApp: boolean; push: boolean }>).find((c) => c.id === 'security')!
    expect(security.inApp).toBe(true)
    expect(security.push).toBe(false)
  })

  it('applies the choices to delivery: in the app, as a push, and by email, separately', async () => {
    const { deliveryPlan } = await import('./preferences')
    await put('ann', '/api/comms/notification-preferences', { categories: { sales: { inApp: false }, reminders: { email: false }, work: { push: false } } })
    const ids = [co.users.ann.id, co.users.fin.id]
    expect(await deliveryPlan(co.id, ids, 'follow_up')).toEqual({ inApp: [co.users.fin.id], push: [co.users.fin.id], email: ids })
    expect(await deliveryPlan(co.id, ids, 'reminder')).toEqual({ inApp: ids, push: ids, email: [co.users.fin.id] })
    expect((await deliveryPlan(co.id, ids, 'job')).push).toEqual([co.users.fin.id])
    // A person who turned the app off for a kind does not get a push for it either: there would be nothing to open.
    expect((await deliveryPlan(co.id, [co.users.ann.id], 'sales')).push).toEqual([])
  })

  it('a notice someone turned off is not saved for them, and others still get it', async () => {
    const { notifyUsers } = await import('./routes')
    await notifyUsers(co.id, [co.users.ann.id, co.users.fin.id], { type: 'follow_up', title: 'Follow-up due (preference test)', body: 'x' })
    expect(await titles('ann')).not.toContain('Follow-up due (preference test)')
    expect(await titles('fin')).toContain('Follow-up due (preference test)')
  })
})

describe('hearing about changes as they happen', () => {
  beforeAll(async () => {
    // Everyone starts from the default again.
    await db.delete(schema.notificationPreferences).where(eq(schema.notificationPreferences.workspaceId, co.id))
  })

  it('finance hears about a new invoice and a payment on it, the person who did it does not, and people without finance rights do not', async () => {
    expect((await post('owner', '/api/finance/company/accounts', { name: 'Operating', openingBalance: 1000 })).status).toBe(201)
    expect((await post('owner', '/api/finance/company/invoices', { invoiceNumber: 'N-1', issueDate: '2026-10-01', dueDate: '2026-11-01', amount: 2500, currency: 'USD', client: 'Apex', project: 'Fit-out' })).status).toBe(201)
    expect(await titles('fin')).toContain('Invoice N-1 was created')
    expect(await titles('owner')).not.toContain('Invoice N-1 was created')
    expect(await titles('ann')).not.toContain('Invoice N-1 was created')
    const account = (await get('owner', '/api/finance/company/accounts')).body
    const accountId = (account.accounts ?? account)[0].id
    const paid = await post('owner', '/api/finance/company/invoices/N-1/payments', { amount: 2500, paymentMethod: 'wire_transfer', accountId })
    expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300)
    expect(await titles('fin')).toContain('A payment was recorded on invoice N-1')
    const body = (((await get('fin', '/api/comms/notifications?limit=100')).body.notifications) as Array<{ title: string; body: string }>).find((n) => n.title === 'Invoice N-1 was created')!
    expect(body.body).toContain('2,500.00 USD')
  })

  it('finance hears about a payment arriving (a transaction in the payment history), not the person who entered it', async () => {
    const connection = await post('owner', '/api/payment-feeds/connections', { provider: 'bank', label: 'Main bank' })
    expect(connection.status, JSON.stringify(connection.body)).toBe(201)
    const entered = await post('fin', '/api/payment-feeds/movements', { direction: 'in', amount: '750.00', currency: 'USD', counterparty: 'Cedar Works', occurredAt: '2026-10-20T00:00:00Z' })
    expect(entered.status, JSON.stringify(entered.body)).toBeLessThan(300)
    const forOwner = ((await get('owner', '/api/comms/notifications?limit=100')).body.notifications as Array<{ title: string; body: string }>).find((n) => n.title === 'A payment was received')
    expect(forOwner?.body).toContain('750.00 USD')
    expect(forOwner?.body).toContain('Cedar Works')
    expect(await titles('fin')).not.toContain('A payment was received')
    expect(await titles('ann')).not.toContain('A payment was received')
  })

  it('finance hears about a new expense claim', async () => {
    await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'expense', name: 'Expenses', mode: 'single', eligibleUserIds: [co.users.owner.id] })
    const claim = await post('ann', '/api/expenses/claims', { category: 'travel', description: 'Taxi to site', amount: '45.50', currency: 'USD' })
    expect(claim.status, JSON.stringify(claim.body)).toBe(201)
    expect(await titles('fin')).toContain('A new expense claim was submitted')
    expect(await titles('ann')).not.toContain('A new expense claim was submitted')
  })

  it('HR and the owner hear about a new team member, and nobody hears about a client joining as a team member', async () => {
    const { recordSystemAudit } = await import('../audit/auditLog')
    await recordSystemAudit({ workspaceId: co.id, action: 'invitation.accepted', entityType: 'invitation', after: { role: 'employee', name: 'Dana Kim' } })
    await recordSystemAudit({ workspaceId: co.id, action: 'invitation.accepted', entityType: 'invitation', after: { role: 'client', name: 'Outside Person' } })
    expect(await titles('hr')).toContain('Dana Kim joined the team')
    expect(await titles('owner')).toContain('Dana Kim joined the team')
    expect(await titles('ann')).not.toContain('Dana Kim joined the team')
    expect((await titles('hr')).join('|')).not.toContain('Outside Person')
  })

  it('turning a kind off stops these too', async () => {
    await put('hr', '/api/comms/notification-preferences', { categories: { people: { inApp: false } } })
    const { recordSystemAudit } = await import('../audit/auditLog')
    await recordSystemAudit({ workspaceId: co.id, action: 'invitation.accepted', entityType: 'invitation', after: { role: 'employee', name: 'Eli Ford' } })
    expect(await titles('hr')).not.toContain('Eli Ford joined the team')
    expect(await titles('owner')).toContain('Eli Ford joined the team')
  })
})

describe('the change pulse', () => {
  it('reports unread notices and the latest change in each area the person may see, and nothing else', async () => {
    const owner = (await get('owner', '/api/comms/pulse')).body
    expect(owner.notifications).toMatchObject({ unread: expect.any(Number) })
    expect(Object.keys(owner.domains)).toEqual(expect.arrayContaining(['finance', 'people']))
    expect(JSON.stringify(owner)).not.toMatch(/N-1|Cedar|Dana/)
    const ann = (await get('ann', '/api/comms/pulse')).body
    expect(ann.domains.finance).toBeUndefined()
    expect(ann.domains.people).toBeUndefined()
    const fin = (await get('fin', '/api/comms/pulse')).body
    expect(fin.domains.finance).toBeTruthy()
  })

  it('moves when something changes, and a client sees only the project area', async () => {
    const before = (await get('owner', '/api/comms/pulse')).body
    await new Promise((r) => setTimeout(r, 15))
    expect((await post('owner', '/api/projects', { name: 'Pulse project', budget: 10 })).status).toBe(201)
    resetPulseCache()
    const after = (await get('owner', '/api/comms/pulse')).body
    expect(new Date(after.domains.projects).getTime()).toBeGreaterThan(new Date(before.domains.projects ?? 0).getTime())
    expect(after.domains.finance).toBe(before.domains.finance)
    const client = (await get('client1', '/api/comms/pulse')).body
    expect(Object.keys(client.domains)).toEqual(['projects'])
    expect(client.chats.latestAt).toBeNull()
  })

  it('needs sign-in and a company the person belongs to', async () => {
    expect((await request(app).get(`/api/comms/pulse?workspaceId=${co.id}`)).status).toBe(401)
    const other = await createTenant('PulseOther', { boss: 'OWNER' })
    expect((await request(app).get(`/api/comms/pulse?workspaceId=${co.id}`).set(bearer(other.users.boss))).status).toBe(403)
  })
})
