import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let acme: TestTenant
let globex: TestTenant

type Who = keyof TestTenant['users']
const as = (tenant: TestTenant, who: string) => bearer(tenant.users[who])
const future = () => new Date(Date.now() + 86_400_000).toISOString()

const call = {
  get: (tenant: TestTenant, who: string, path: string) => request(app).get(`/api/comms${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(tenant, who)),
  post: (tenant: TestTenant, who: string, path: string, body: Record<string, unknown> = {}) => request(app).post(`/api/comms${path}`).set(as(tenant, who)).send({ workspaceId: tenant.id, ...body }),
  put: (tenant: TestTenant, who: string, path: string, body: Record<string, unknown> = {}) => request(app).put(`/api/comms${path}`).set(as(tenant, who)).send({ workspaceId: tenant.id, ...body }),
  del: (tenant: TestTenant, who: string, path: string) => request(app).delete(`/api/comms${path}?workspaceId=${tenant.id}`).set(as(tenant, who)),
}

const reminderTitles = async (tenant: TestTenant, who: string) => ((await call.get(tenant, who, '/reminders')).body.reminders as Array<{ title: string }>).map((r) => r.title)
const notificationBodies = async (tenant: TestTenant, who: string) => ((await call.get(tenant, who, '/notifications')).body.notifications as Array<{ body: string; type: string }>)

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('CommsAcme', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', customer: 'CLIENT' })
  globex = await createTenant('CommsGlobex', { boss: 'OWNER', gus: 'EMPLOYEE' })
})

describe('reminders', () => {
  it('requires sign-in and a valid workspace', async () => {
    expect((await request(app).get(`/api/comms/reminders?workspaceId=${acme.id}`)).status).toBe(401)
    expect((await call.get(globex, 'boss', '/reminders').query({})).status).toBe(200)
    expect((await request(app).get(`/api/comms/reminders?workspaceId=${acme.id}`).set(as(globex, 'boss'))).status).toBe(403)
    expect((await request(app).get('/api/comms/reminders?workspaceId=not-a-uuid').set(as(acme, 'ann'))).status).toBe(403)
  })

  it('a personal reminder is visible only to its creator and notifies nobody', async () => {
    const created = await call.post(acme, 'ann', '/reminders', { title: 'Ann private', dueAt: future() })
    expect(created.status).toBe(201)
    expect(await reminderTitles(acme, 'ann')).toContain('Ann private')
    expect(await reminderTitles(acme, 'bob')).not.toContain('Ann private')
    expect((await notificationBodies(acme, 'bob')).some((n) => n.body.includes('Ann private'))).toBe(false)
  })

  it('tagging specific people shows it to them with a notification, and ignores strangers', async () => {
    const created = await call.post(acme, 'ann', '/reminders', { title: 'Tag Bob', dueAt: future(), audience: { mode: 'specific', userIds: [acme.users.bob.id, globex.users.gus.id] } })
    expect(created.status).toBe(201)
    expect(created.body.recipients).toBe(1)
    expect(await reminderTitles(acme, 'bob')).toContain('Tag Bob')
    expect(await reminderTitles(acme, 'cat')).not.toContain('Tag Bob')
    expect((await notificationBodies(acme, 'bob')).some((n) => n.type === 'reminder' && n.body.includes('Tag Bob'))).toBe(true)
    expect(await reminderTitles(globex, 'gus')).not.toContain('Tag Bob')
    const onlyStrangers = await call.post(acme, 'ann', '/reminders', { title: 'Nobody', dueAt: future(), audience: { mode: 'specific', userIds: [globex.users.gus.id] } })
    expect(onlyStrangers.status).toBe(400)
  })

  it('only HR, finance and administrators can address everyone or departments', async () => {
    const attempt = (mode: string) => call.post(acme, 'ann', '/reminders', { title: 'Sneaky', dueAt: future(), audience: { mode, departmentIds: ['00000000-0000-4000-8000-000000000000'] } })
    expect((await attempt('all')).status).toBe(403)
    expect((await attempt('department')).status).toBe(403)
  })

  it('a company-wide reminder reaches every internal member, never clients, and is audited', async () => {
    const created = await call.post(acme, 'hr', '/reminders', { title: 'All hands', dueAt: future(), audience: { mode: 'all' } })
    expect(created.status).toBe(201)
    for (const who of ['owner', 'finance', 'ann', 'bob', 'cat', 'hr']) expect(await reminderTitles(acme, who), who).toContain('All hands')
    expect(await reminderTitles(acme, 'customer')).not.toContain('All hands')
    expect((await notificationBodies(acme, 'ann')).some((n) => n.body.includes('All hands'))).toBe(true)
    expect((await notificationBodies(acme, 'hr')).some((n) => n.body.includes('All hands'))).toBe(false)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${acme.id}&limit=100`).set(as(acme, 'owner'))
    expect(audit.body.logs.some((l: { action: string }) => l.action === 'reminder.broadcast')).toBe(true)
  })

  it('a department reminder reaches only that department\'s employees', async () => {
    const dept = await request(app).post('/api/workspace/departments').set(as(acme, 'owner')).send({ workspaceId: acme.id, name: 'Reminder Dept' })
    const departmentId = dept.body.department.id as string
    const annEmployee = await createEmployee(acme, 'ann')
    await createEmployee(acme, 'bob')
    await db.update(schema.employees).set({ department: departmentId }).where(eq(schema.employees.id, annEmployee))
    const created = await call.post(acme, 'finance', '/reminders', { title: 'Dept only', dueAt: future(), audience: { mode: 'department', departmentIds: [departmentId] } })
    expect(created.status).toBe(201)
    expect(created.body.recipients).toBe(1)
    expect(await reminderTitles(acme, 'ann')).toContain('Dept only')
    expect(await reminderTitles(acme, 'bob')).not.toContain('Dept only')
  })

  it('done is tracked per person', async () => {
    const created = await call.post(acme, 'hr', '/reminders', { title: 'Per person', dueAt: future(), audience: { mode: 'all' } })
    const id = created.body.id as string
    expect((await call.post(acme, 'ann', `/reminders/${id}/done`, { done: true })).status).toBe(200)
    const ann = (await call.get(acme, 'ann', '/reminders')).body.reminders.find((r: { id: string }) => r.id === id)
    const bob = (await call.get(acme, 'bob', '/reminders')).body.reminders.find((r: { id: string }) => r.id === id)
    expect(ann.done).toBe(true)
    expect(bob.done).toBe(false)
    expect((await call.post(acme, 'ann', `/reminders/${id}/done`, { done: false })).status).toBe(200)
    expect((await call.post(acme, 'customer', `/reminders/${id}/done`, { done: true })).status).toBe(404)
  })

  it('only the creator can delete, and deleting removes it for everyone', async () => {
    const id = (await call.post(acme, 'hr', '/reminders', { title: 'Short lived', dueAt: future(), audience: { mode: 'all' } })).body.id as string
    expect((await call.del(acme, 'ann', `/reminders/${id}`)).status).toBe(404)
    expect(await reminderTitles(acme, 'ann')).toContain('Short lived')
    expect((await call.del(acme, 'hr', `/reminders/${id}`)).status).toBe(200)
    expect(await reminderTitles(acme, 'ann')).not.toContain('Short lived')
  })

  it('another company cannot touch this company\'s reminder', async () => {
    const id = (await call.post(acme, 'ann', '/reminders', { title: 'Acme only', dueAt: future() })).body.id as string
    expect((await request(app).post(`/api/comms/reminders/${id}/done`).set(as(globex, 'boss')).send({ workspaceId: globex.id })).status).toBe(404)
    expect((await request(app).delete(`/api/comms/reminders/${id}?workspaceId=${globex.id}`).set(as(globex, 'boss'))).status).toBe(404)
    expect((await request(app).post(`/api/comms/reminders/${id}/done`).set(as(globex, 'boss')).send({ workspaceId: acme.id })).status).toBe(403)
  })

  it('validates input', async () => {
    expect((await call.post(acme, 'ann', '/reminders', { title: '  ', dueAt: future() })).status).toBe(400)
    expect((await call.post(acme, 'ann', '/reminders', { title: 'x', dueAt: 'not a date' })).status).toBe(400)
    expect((await call.post(acme, 'hr', '/reminders', { title: 'x', dueAt: future(), audience: { mode: 'department', departmentIds: [] } })).status).toBe(400)
  })
})

describe('notifications', () => {
  it('lists only your own, counts unread, and marks read', async () => {
    await call.post(acme, 'ann', '/reminders', { title: 'Notify Cat', dueAt: future(), audience: { mode: 'specific', userIds: [acme.users.cat.id] } })
    const before = await call.get(acme, 'cat', '/notifications')
    expect(before.body.unreadCount).toBeGreaterThan(0)
    const mine = before.body.notifications.find((n: { body: string }) => n.body.includes('Notify Cat'))
    expect(mine).toBeTruthy()
    expect((await notificationBodies(acme, 'bob')).some((n) => n.body.includes('Notify Cat'))).toBe(false)

    expect((await call.post(acme, 'bob', `/notifications/${mine.id}/read`)).status).toBe(404)
    expect((await call.post(acme, 'cat', `/notifications/${mine.id}/read`)).status).toBe(200)
    const after = await call.get(acme, 'cat', '/notifications')
    expect(after.body.unreadCount).toBe(before.body.unreadCount - 1)
    expect((await call.post(acme, 'cat', '/notifications/read-all')).status).toBe(200)
    expect((await call.get(acme, 'cat', '/notifications')).body.unreadCount).toBe(0)
  })

  it('does not cross companies', async () => {
    expect((await request(app).get(`/api/comms/notifications?workspaceId=${acme.id}`).set(as(globex, 'boss'))).status).toBe(403)
  })
})

describe('team chat', () => {
  it('every internal member is in the General channel; clients are not', async () => {
    const ann = await call.get(acme, 'ann', '/chats')
    expect(ann.status).toBe(200)
    expect(ann.body.chats.some((c: { title: string; isDefault: boolean }) => c.title === 'General' && c.isDefault)).toBe(true)
    const customer = await call.get(acme, 'customer', '/chats')
    expect(customer.body.chats).toHaveLength(0)
    expect((await call.get(acme, 'customer', '/directory')).status).toBe(403)
    expect((await call.get(acme, 'ann', '/directory')).body.people.some((p: { userId: string }) => p.userId === acme.users.customer.id)).toBe(false)
  })

  it('direct messages are private, notify, count unread and clear on read', async () => {
    const opened = await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.bob.id })
    expect(opened.status).toBe(200)
    const chatId = opened.body.id as string
    expect((await call.post(acme, 'bob', '/chats/dm', { userId: acme.users.ann.id })).body.id).toBe(chatId)

    expect((await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'Hi Bob, lunch?' })).status).toBe(201)
    expect((await notificationBodies(acme, 'bob')).some((n) => n.type === 'message' && n.body.includes('lunch'))).toBe(true)
    const bobChats = await call.get(acme, 'bob', '/chats')
    const dm = bobChats.body.chats.find((c: { id: string }) => c.id === chatId)
    expect(dm.title).toBe('ann')
    expect(dm.unread).toBe(1)
    expect((await call.get(acme, 'bob', `/chats/${chatId}/messages`)).body.messages).toHaveLength(1)
    expect((await call.post(acme, 'bob', `/chats/${chatId}/read`)).status).toBe(200)
    expect((await call.get(acme, 'bob', '/chats')).body.chats.find((c: { id: string }) => c.id === chatId).unread).toBe(0)

    expect((await call.get(acme, 'cat', `/chats/${chatId}/messages`)).status).toBe(404)
    expect((await call.post(acme, 'cat', `/chats/${chatId}/messages`, { body: 'eavesdrop' })).status).toBe(404)
    expect((await call.get(acme, 'owner', `/chats/${chatId}/messages`)).status).toBe(404)
  })

  it('rejects messaging yourself, outsiders, clients and other companies', async () => {
    expect((await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.ann.id })).status).toBe(400)
    expect((await call.post(acme, 'ann', '/chats/dm', { userId: globex.users.gus.id })).status).toBe(404)
    expect((await call.post(acme, 'customer', '/chats/dm', { userId: acme.users.ann.id })).status).toBe(403)
    expect((await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.customer.id })).status).toBe(404)
    const chatId = (await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.bob.id })).body.id
    expect((await request(app).get(`/api/comms/chats/${chatId}/messages?workspaceId=${globex.id}`).set(as(globex, 'boss'))).status).toBe(404)
    expect((await request(app).get(`/api/comms/chats/${chatId}/messages?workspaceId=${acme.id}`).set(as(globex, 'boss'))).status).toBe(403)
  })

  it('channels need people.manage, and only members can read or write', async () => {
    expect((await call.post(acme, 'ann', '/chats', { name: 'Rogue', allMembers: true })).status).toBe(403)
    const created = await call.post(acme, 'owner', '/chats', { name: 'Estimating', memberUserIds: [acme.users.ann.id] })
    expect(created.status).toBe(201)
    const chatId = created.body.id as string
    expect((await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'hello team' })).status).toBe(201)
    expect((await call.get(acme, 'bob', `/chats/${chatId}/messages`)).status).toBe(404)
    expect((await call.post(acme, 'bob', `/chats/${chatId}/messages`, { body: 'let me in' })).status).toBe(404)
    expect((await call.post(acme, 'owner', `/chats/${chatId}/members`, { userIds: [acme.users.bob.id, acme.users.customer.id] })).body.added).toBe(1)
    expect((await call.get(acme, 'bob', `/chats/${chatId}/messages`)).status).toBe(200)
  })

  it('pages through long conversations and validates messages', async () => {
    const chatId = (await call.post(acme, 'cat', '/chats/dm', { userId: acme.users.owner.id })).body.id as string
    for (let i = 1; i <= 5; i += 1) await call.post(acme, 'cat', `/chats/${chatId}/messages`, { body: `m${i}` })
    const page1 = await call.get(acme, 'cat', `/chats/${chatId}/messages?limit=2`)
    expect(page1.body.messages.map((m: { body: string }) => m.body)).toEqual(['m4', 'm5'])
    const page2 = await call.get(acme, 'cat', `/chats/${chatId}/messages?limit=2&before=${encodeURIComponent(page1.body.nextBefore)}`)
    expect(page2.body.messages.map((m: { body: string }) => m.body)).toEqual(['m2', 'm3'])
    expect((await call.post(acme, 'cat', `/chats/${chatId}/messages`, { body: '   ' })).status).toBe(400)
    expect((await call.get(acme, 'cat', '/chats/not-a-uuid/messages')).status).toBe(404)
  })
})

describe('message policy and security alerts', () => {
  const alerts = (who: string, query = '') => call.get(acme, who, `/security-alerts${query}`)

  it('flag mode: the message is delivered, an alert is raised, and the owner is notified (not the author)', async () => {
    const chatId = (await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.bob.id })).body.id as string
    const sent = await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'my password is hunter2' })
    expect(sent.status).toBe(201)
    expect(sent.body.flagged).toBe(true)
    const list = await alerts('owner', '?status=open')
    expect(list.status).toBe(200)
    const alert = list.body.alerts.find((a: { excerpt: string }) => a.excerpt.includes('hunter2'))
    expect(alert).toBeTruthy()
    expect(alert.blocked).toBe(false)
    expect(alert.authorName).toBe('ann')
    expect((await notificationBodies(acme, 'owner')).some((n) => n.type === 'security')).toBe(true)
    expect((await notificationBodies(acme, 'ann')).some((n) => n.type === 'security')).toBe(false)
  })

  it('only security auditors can read and review alerts; another company cannot', async () => {
    for (const who of ['ann', 'hr', 'finance']) expect((await alerts(who)).status, who).toBe(403)
    expect((await request(app).get(`/api/comms/security-alerts?workspaceId=${acme.id}`).set(as(globex, 'boss'))).status).toBe(403)
    const id = (await alerts('owner')).body.alerts[0].id as string
    expect((await call.post(acme, 'ann', `/security-alerts/${id}/review`, { status: 'dismissed' })).status).toBe(403)
    expect((await call.post(globex, 'boss', `/security-alerts/${id}/review`, { status: 'dismissed' })).status).toBe(404)
    expect((await call.post(acme, 'owner', `/security-alerts/${id}/review`, { status: 'reviewed' })).status).toBe(200)
    expect((await call.post(acme, 'owner', `/security-alerts/${id}/review`, { status: 'bogus' })).status).toBe(400)
    expect((await alerts('owner', '?status=reviewed')).body.alerts.some((a: { id: string }) => a.id === id)).toBe(true)
  })

  it('only holders of roles.manage can change the policy; employees see the rules but not the mode', async () => {
    expect((await call.put(acme, 'ann', '/message-policy', { mode: 'block' })).status).toBe(403)
    expect((await call.put(acme, 'hr', '/message-policy', { mode: 'block' })).status).toBe(403)
    const asEmployee = await call.get(acme, 'ann', '/message-policy')
    expect(asEmployee.status).toBe(200)
    expect(asEmployee.body.rules.credentials).toBe(true)
    expect(asEmployee.body.mode).toBeUndefined()
    expect((await call.get(acme, 'owner', '/message-policy')).body.mode).toBe('flag')
    expect((await call.put(acme, 'owner', '/message-policy', { mode: 'sideways' })).status).toBe(400)
  })

  it('block mode refuses the message, stores nothing, still alerts, and the change is audited', async () => {
    expect((await call.put(acme, 'owner', '/message-policy', { mode: 'block' })).status).toBe(200)
    const chatId = (await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.cat.id })).body.id as string
    const refused = await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'send it to my PayPal please' })
    expect(refused.status).toBe(422)
    expect(refused.body.error).toMatch(/payment/i)
    expect((await call.get(acme, 'cat', `/chats/${chatId}/messages`)).body.messages).toHaveLength(0)
    expect((await alerts('owner', '?status=open')).body.alerts.some((a: { blocked: boolean; excerpt: string }) => a.blocked && a.excerpt.includes('PayPal'))).toBe(true)
    const audit = await request(app).get(`/api/workspace/audit-logs?workspaceId=${acme.id}&limit=100`).set(as(acme, 'owner'))
    expect(audit.body.logs.some((l: { action: string }) => l.action === 'message_policy.updated')).toBe(true)
  })

  it('a rule can be switched off, and ordinary messages are never flagged', async () => {
    await call.put(acme, 'owner', '/message-policy', { mode: 'block', rules: { credentials: false } })
    const chatId = (await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.cat.id })).body.id as string
    expect((await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'the password policy doc is on the wiki' })).status).toBe(201)
    expect((await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'Estimate attached, due 2026-10-19, qty 12345' })).status).toBe(201)
    await call.put(acme, 'owner', '/message-policy', { mode: 'flag', rules: { credentials: true } })
  })

  it('extra alert recipients chosen by the owner are notified', async () => {
    await call.put(acme, 'owner', '/message-policy', { alertRecipientUserIds: [acme.users.hr.id, globex.users.gus.id] })
    const stored = await call.get(acme, 'owner', '/message-policy')
    expect(stored.body.alertRecipientUserIds).toEqual([acme.users.hr.id])
    const chatId = (await call.post(acme, 'ann', '/chats/dm', { userId: acme.users.bob.id })).body.id as string
    await call.post(acme, 'ann', `/chats/${chatId}/messages`, { body: 'login id is ann and my api key is abc' })
    expect((await notificationBodies(acme, 'hr')).some((n) => n.type === 'security')).toBe(true)
  })
})

describe('portal summary', () => {
  it('returns identity, capabilities and badge counts for the caller only', async () => {
    const owner = await call.get(acme, 'owner', '/summary')
    expect(owner.status).toBe(200)
    expect(owner.body.me.userId).toBe(acme.users.owner.id)
    expect(owner.body.canAudit).toBe(true)
    expect(owner.body.canEditPolicy).toBe(true)
    expect(owner.body.canBroadcast).toBe(true)

    const ann = await call.get(acme, 'ann', '/summary')
    expect(ann.body.canAudit).toBe(false)
    expect(ann.body.canBroadcast).toBe(false)
    expect(ann.body.openAlerts).toBe(0)
    expect((await call.get(acme, 'hr', '/summary')).body.canBroadcast).toBe(true)
    expect((await call.get(acme, 'customer', '/summary')).body.internal).toBe(false)

    await call.post(acme, 'hr', '/reminders', { title: 'Summary count', dueAt: future(), audience: { mode: 'specific', userIds: [acme.users.cat.id] } })
    const cat = await call.get(acme, 'cat', '/summary')
    expect(cat.body.openReminders).toBeGreaterThan(0)
    expect(cat.body.unreadNotifications).toBeGreaterThan(0)
    expect((await request(app).get(`/api/comms/summary?workspaceId=${acme.id}`).set(as(globex, 'boss'))).status).toBe(403)
  })
})

describe('portal summary names the company', () => {
  it('returns the signed-in company\'s own name so screens never need a hard-coded one', async () => {
    const res = await request(app).get(`/api/comms/summary?workspaceId=${acme.id}`).set(bearer(acme.users.owner))
    expect(res.status).toBe(200)
    expect(res.body.workspace).toEqual({ id: acme.id, name: expect.any(String) })
    expect(res.body.workspace.name.length).toBeGreaterThan(0)
    expect(res.body.workspace.name).toBe('CommsAcme')
  })
})
