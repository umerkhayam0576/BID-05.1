import request from 'supertest'
import { SMTPServer } from 'smtp-server'
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, tokenFor, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let clientId: string
let projectA: string
let projectB: string
let projectOther: string
let otherClientId: string

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const api = {
  get: (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/clients${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant)),
  post: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/clients${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
}
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications ?? []) as Array<{ title: string; body: string }>
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
const drain = () => queue.drain(new Date(Date.now() + 2000))

// ---- a real SMTP server on localhost
interface Captured { to: string[]; raw: string }
const inbox: Captured[] = []
let smtp: SMTPServer
let smtpPort = 0
const saved: Record<string, string | undefined> = {}
const configureEmail = () => { process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(smtpPort); process.env.SMTP_FROM = 'noreply@bidexact.test'; process.env.SMTP_ALLOW_INSECURE = 'true'; process.env.APP_URL = 'https://portal.example.test' }
const unconfigureEmail = () => { delete process.env.SMTP_HOST; delete process.env.SMTP_FROM }
/** What a mail client shows: quoted-printable line wrapping and escapes undone. */
const decoded = (mail: Captured) => mail.raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
const tokenFromMail = (mail: Captured) => {
  const match = /\?invite=([A-Za-z0-9_%-]+)/.exec(decoded(mail))
  return decodeURIComponent(match![1])
}

let seq = 0
async function newClientWithProjects() {
  const created = await request(app).post('/api/projects/clients').set(as('sales')).send({ workspaceId: co.id, name: `Acme ${++seq}`, email: `ops${seq}@acme.example` })
  expect(created.status).toBe(201)
  const mk = async (name: string) => (await request(app).post('/api/projects').set(as('owner')).send({ workspaceId: co.id, name, clientId: created.body.id })).body.id as string
  return { id: created.body.id as string, a: await mk(`Tower ${seq}`), b: await mk(`Warehouse ${seq}`) }
}
const makeUser = async (email: string, name = 'Contact') => {
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email))
  const [u] = existing ? [existing] : await db.insert(schema.users).values({ email, displayName: name }).returning({ id: schema.users.id })
  return { id: u.id as string, headers: { Authorization: `Bearer ${tokenFor(u.id as string)}` } }
}
const acceptAs = (user: { headers: Record<string, string> }, invitationId: string, token: string) =>
  request(app).post(`/api/workspace/invitations/${invitationId}/accept`).set(user.headers).send({ token })
const visibleProjects = async (user: { headers: Record<string, string> }) =>
  ((await request(app).get(`/api/projects?workspaceId=${co.id}`).set(user.headers)).body.projects ?? []) as Array<{ id: string }>

beforeAll(async () => {
  assertTestDatabase()
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY']) saved[key] = process.env[key]
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  unconfigureEmail()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('InviteCo', { owner: 'OWNER', sales: 'SALES', ann: 'EMPLOYEE', fin: 'FINANCE', client1: 'CLIENT' })
  other = await createTenant('InviteOther', { boss: 'OWNER' })
  const first = await newClientWithProjects()
  clientId = first.id; projectA = first.a; projectB = first.b
  const second = await newClientWithProjects()
  otherClientId = second.id; projectOther = second.a
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
    },
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))
  smtpPort = (smtp.server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
})

describe('who may invite', () => {
  it('needs clients.manage; employees and clients are refused, and reads need clients.view', async () => {
    expect((await api.post('ann', `/${clientId}/invite`, { email: 'x@example.test' })).status).toBe(403)
    expect((await api.post('client1', `/${clientId}/invite`, { email: 'x@example.test' })).status).toBe(403)
    expect((await api.get('ann', `/${clientId}/portal`)).status).toBe(403)
    expect((await api.get('client1', '/portal-status')).status).toBe(403)
    expect((await api.get('sales', `/${clientId}/portal`)).status).toBe(200)
  })
  it('validates the address, the client and the projects; staff cannot be invited as clients', async () => {
    expect((await api.post('sales', `/${clientId}/invite`, { email: 'not-an-email' })).status).toBe(400)
    expect((await api.post('sales', `/${clientId}/invite`, { email: 'bad\r\n@example.test' })).status).toBe(400)
    expect((await api.post('sales', '/not-a-uuid/invite', { email: 'x@example.test' })).status).toBe(404)
    expect((await api.post('boss', `/${clientId}/invite`, { email: 'x@example.test' }, other)).status).toBe(404)
    expect((await api.post('sales', `/${clientId}/invite`, { email: 'x@example.test', projectIds: [projectOther] })).status).toBe(400)
    expect((await api.post('sales', `/${clientId}/invite`, { email: 'x@example.test', projectIds: ['nope'] })).status).toBe(400)
    const [staff] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.ann.id))
    const refused = await api.post('sales', `/${clientId}/invite`, { email: staff.email })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatch(/member of your company/)
  })
  it('another company can neither read nor change this client\'s portal', async () => {
    expect((await api.get('boss', `/${clientId}/portal`, other)).status).toBe(404)
    expect((await api.get('boss', '/portal-status', other)).body.statuses).toEqual({})
  })
})

describe('inviting a contact', () => {
  let contactEmail: string
  let invitationId: string
  let firstToken: string

  it('creates a pending invitation and queues the email; with no mail server it waits instead of being lost or faked', async () => {
    contactEmail = `buyer${Date.now()}@client.example`
    const res = await api.post('sales', `/${clientId}/invite`, { email: contactEmail.toUpperCase(), name: 'Dana Buyer', projectIds: [projectA] })
    expect(res.status).toBe(201)
    expect(res.body.emailQueued).toBe(true)
    expect(res.body.inviteUrl).toBeNull() // the link is only ever delivered by email, not handed back
    expect(res.body.invitation).toMatchObject({ email: contactEmail, status: 'pending', projectIds: [projectA] })
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|token_hash/)
    invitationId = res.body.invitation.id
    await drain()
    const portal = (await api.get('sales', `/${clientId}/portal`)).body
    const contact = portal.contacts.find((c: { id: string }) => c.id === invitationId)
    expect(contact).toMatchObject({ state: 'pending', email_delivery: 'waiting' })
    expect((await api.get('sales', '/portal-status')).body.statuses[clientId].status).toBe('invited')
    expect(await audit()).toContain('client.portal_invited')
  })

  it('the link is stored encrypted in the queue, never in plain text', async () => {
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `invite-email:${invitationId}`))
    const payload = job.payload as { tokenEnc: string }
    expect(payload.tokenEnc).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/)
    expect(Object.keys(job.payload as object).sort()).toEqual(['invitationId', 'tokenEnc'])
    const [inv] = await db.select().from(schema.workspaceInvitations).where(eq(schema.workspaceInvitations.id, invitationId))
    expect(inv.tokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('once email is set up the waiting invitation is delivered, the stored link is erased, and the mail says what it should', async () => {
    configureEmail()
    inbox.length = 0
    expect((await request(app).post('/api/system/jobs/retry-blocked').set(as('owner')).send({ workspaceId: co.id })).status).toBe(200)
    await drain()
    expect(inbox).toHaveLength(1)
    const mail = inbox[0]
    expect(mail.to).toEqual([contactEmail])
    const text = decoded(mail)
    expect(text).toMatch(/Subject: InviteCo invited you to their client portal/)
    expect(text).toMatch(/Hello Dana Buyer/)
    expect(text).toMatch(/portal\.example\.test\/\?invite=/)
    expect(text).toMatch(/works once and expires on 20\d\d-\d\d-\d\d/)
    expect(text).toMatch(/never send passwords by email/)
    expect(text).not.toMatch(/password:/i)
    firstToken = tokenFromMail(mail)
    expect(firstToken.length).toBeGreaterThanOrEqual(40)
    // The real one-time token is nowhere in the database: not in the queue (before or after sending), not in the invitation row.
    const everything = JSON.stringify([await db.select().from(schema.jobs), await db.select().from(schema.workspaceInvitations)])
    expect(everything).not.toContain(firstToken)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `invite-email:${invitationId}`))
    expect(job.status).toBe('succeeded')
    expect(job.payload).toEqual({ invitationId })
    expect((await api.get('sales', `/${clientId}/portal`)).body.contacts.find((c: { id: string }) => c.id === invitationId).email_delivery).toBe('sent')
    await drain(); await drain()
    expect(inbox).toHaveLength(1) // exactly once
  })

  it('previews safely, and rejects a wrong person, a wrong token and an expired link', async () => {
    const preview = await request(app).get(`/api/auth/invitations/preview?token=${encodeURIComponent(firstToken)}`)
    expect(preview.status).toBe(200)
    expect(preview.body.invitation).toMatchObject({ companyName: 'InviteCo', email: contactEmail, role: 'client' })
    expect((await request(app).get('/api/auth/invitations/preview?token=garbage')).status).toBe(404)
    const stranger = await makeUser(`stranger${Date.now()}@example.test`)
    expect((await acceptAs(stranger, invitationId, firstToken)).status).toBe(403)
    const rightUser = await makeUser(contactEmail, 'Dana Buyer')
    expect((await acceptAs(rightUser, invitationId, 'wrong-token')).status).toBe(400)
    await db.update(schema.workspaceInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.workspaceInvitations.id, invitationId))
    expect((await acceptAs(rightUser, invitationId, firstToken)).status).toBe(410)
    await db.update(schema.workspaceInvitations).set({ status: 'pending', expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(schema.workspaceInvitations.id, invitationId))
  })

  it('accepting gives access to exactly the invited projects, tells the inviter, and works only once', async () => {
    const dana = await makeUser(contactEmail, 'Dana Buyer')
    expect((await request(app).get(`/api/projects?workspaceId=${co.id}`).set(dana.headers)).status).toBe(403) // no access yet
    const accepted = await acceptAs(dana, invitationId, firstToken)
    expect(accepted.status).toBeLessThan(300)
    const seen = (await visibleProjects(dana)).map((p) => p.id)
    expect(seen).toEqual([projectA])
    expect(seen).not.toContain(projectB)
    expect(seen).not.toContain(projectOther)
    expect((await request(app).get(`/api/projects/${projectB}?workspaceId=${co.id}`).set(dana.headers)).status).toBe(404)
    expect((await acceptAs(dana, invitationId, firstToken)).status).toBe(409)
    expect((await notes('sales')).some((n) => n.title === 'A client joined the portal' && n.body.includes('Dana Buyer'))).toBe(true)
    const portal = (await api.get('sales', `/${clientId}/portal`)).body
    const contact = portal.contacts.find((c: { id: string }) => c.id === invitationId)
    expect(contact).toMatchObject({ state: 'active', grantedProjectIds: [projectA] })
    expect((await api.get('sales', '/portal-status')).body.statuses[clientId].status).toBe('active')
    // The client record keeps its staff owner and is not overwritten by the contact's account.
    const [clientRow] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId))
    expect(clientRow.ownerUserId).not.toBe(dana.id)
    // Already joined: inviting the same person again is refused.
    expect((await api.post('sales', `/${clientId}/invite`, { email: contactEmail })).status).toBe(409)
    // Clients cannot reach staff-only areas.
    expect((await request(app).get(`/api/clients/portal-status?workspaceId=${co.id}`).set(dana.headers)).status).toBe(403)
    expect((await request(app).post(`/api/clients/${clientId}/invite`).set(dana.headers).send({ workspaceId: co.id, email: 'z@example.test' })).status).toBe(403)
  })

  it('access to the client\'s projects can be removed without touching anything else, and is audited', async () => {
    const dana = { headers: { Authorization: `Bearer ${tokenFor((await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, contactEmail)))[0].id as string)}` } }
    const danaId = (await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, contactEmail)))[0].id as string
    expect((await api.post('ann', `/${clientId}/contacts/${danaId}/revoke-access`)).status).toBe(403)
    expect((await api.post('sales', `/${clientId}/contacts/${randomBytes(4).toString('hex')}/revoke-access`)).status).toBe(404)
    const removed = await api.post('sales', `/${clientId}/contacts/${danaId}/revoke-access`)
    expect(removed.body.projectsRemoved).toBe(1)
    expect(await visibleProjects(dana)).toEqual([])
    expect(await audit()).toContain('client.portal_access_removed')
  })
})

describe('resending and revoking', () => {
  it('a re-invitation replaces the old one: the old link stops working and its email is never sent', async () => {
    configureEmail()
    inbox.length = 0
    const email = `replace${Date.now()}@client.example`
    const first = await api.post('sales', `/${clientId}/invite`, { email })
    await drain()
    const firstToken = tokenFromMail(inbox[0])
    const second = await api.post('sales', `/${clientId}/invite`, { email })
    expect(second.status).toBe(201)
    await drain()
    expect(inbox).toHaveLength(2)
    const secondToken = tokenFromMail(inbox[1])
    expect(secondToken).not.toBe(firstToken)
    const portal = (await api.get('sales', `/${clientId}/portal`)).body.contacts.filter((c: { email: string }) => c.email === email)
    expect(portal.map((c: { state: string }) => c.state).sort()).toEqual(['pending', 'revoked'])
    const user = await makeUser(email)
    expect((await acceptAs(user, first.body.invitation.id, firstToken)).status).toBe(409)
    expect((await acceptAs(user, second.body.invitation.id, secondToken)).status).toBeLessThan(300)
    expect((await visibleProjects(user)).length).toBe(2) // defaults to every project of the client
    // Resending a used invitation is refused.
    expect((await api.post('sales', `/${clientId}/invitations/${second.body.invitation.id}/resend`)).status).toBe(409)
  })

  it('revoking cancels the email even while it is still waiting, and erases the stored link', async () => {
    unconfigureEmail()
    inbox.length = 0
    const email = `revoke${Date.now()}@client.example`
    const created = await api.post('sales', `/${clientId}/invite`, { email })
    await drain()
    const id = created.body.invitation.id
    expect((await api.post('ann', `/${clientId}/invitations/${id}/revoke`)).status).toBe(403)
    expect((await api.post('boss', `/${clientId}/invitations/${id}/revoke`, {}, other)).status).toBe(404)
    expect((await api.post('sales', `/${clientId}/invitations/${id}/revoke`)).body.revoked).toBe(true)
    expect((await api.post('sales', `/${clientId}/invitations/${id}/revoke`)).status).toBe(404)
    configureEmail()
    await request(app).post('/api/system/jobs/retry-blocked').set(as('owner')).send({ workspaceId: co.id })
    await drain()
    expect(inbox).toHaveLength(0)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `invite-email:${id}`))
    expect(job.payload).toEqual({ invitationId: id, cancelled: true })
    expect((await api.get('sales', `/${clientId}/portal`)).body.contacts.find((c: { id: string }) => c.id === id)).toMatchObject({ state: 'revoked', email_delivery: 'cancelled' })
  })

  it('a mail server failure is retried and then reported as failed, without losing the invitation', async () => {
    configureEmail()
    process.env.SMTP_PORT = '1'
    const email = `outage${Date.now()}@client.example`
    const created = await api.post('sales', `/${clientId}/invite`, { email })
    let now = new Date(Date.now() + 2000)
    for (let i = 0; i < 6; i++) { await queue.runDueJobs({ now }); now = new Date(now.getTime() + 2 * 3_600_000) }
    const contact = (await api.get('sales', `/${clientId}/portal`)).body.contacts.find((c: { id: string }) => c.id === created.body.invitation.id)
    expect(contact.email_delivery).toBe('failed')
    expect(contact.state).toBe('pending') // still valid; staff can resend
    process.env.SMTP_PORT = String(smtpPort)
  })
})

describe('without a safe way to email', () => {
  it('without the encryption key nothing is queued and the staff member gets the link to share themselves', async () => {
    const key = process.env.INTEGRATION_ENCRYPTION_KEY
    delete process.env.INTEGRATION_ENCRYPTION_KEY
    try {
      const email = `manual${Date.now()}@client.example`
      const res = await api.post('sales', `/${clientId}/invite`, { email })
      expect(res.status).toBe(201)
      expect(res.body.emailQueued).toBe(false)
      expect(res.body.inviteUrl).toMatch(/\?invite=/)
      expect(res.body.note).toMatch(/INTEGRATION_ENCRYPTION_KEY/)
      const token = decodeURIComponent(res.body.inviteUrl.split('?invite=')[1])
      const user = await makeUser(email)
      expect((await acceptAs(user, res.body.invitation.id, token)).status).toBeLessThan(300)
      expect((await visibleProjects(user)).length).toBe(2)
      expect((await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `invite-email:${res.body.invitation.id}`))).length).toBe(0)
    } finally {
      process.env.INTEGRATION_ENCRYPTION_KEY = key
    }
  })
})
