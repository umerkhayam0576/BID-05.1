import request from 'supertest'
import { createHmac, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let previousKey: string | undefined
let leadId: string
let otherLeadId: string

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const api = {
  get: (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/telephony${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant)),
  post: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/telephony${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  patch: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/telephony${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  del: (who: string, path: string, tenant: TestTenant = co) => request(app).delete(`/api/telephony${path}?workspaceId=${tenant.id}`).set(as(who, tenant)),
}
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)

// ---- Quo signing helpers (Standard Webhooks, as documented by Quo)
const quoSecretBytes = randomBytes(24)
const quoSecret = `whsec_${quoSecretBytes.toString('base64')}`
function quoSend(token: string, payload: unknown, opts: { id?: string; tamper?: boolean; ts?: number; secretBytes?: Buffer } = {}) {
  const body = JSON.stringify(payload)
  const id = opts.id ?? `msg_${randomBytes(6).toString('hex')}`
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000))
  const sig = createHmac('sha256', opts.secretBytes ?? quoSecretBytes).update(`${id}.${ts}.${body}`).digest('base64')
  return request(app).post(`/api/telephony-webhooks/${token}`)
    .set('content-type', 'application/json')
    .set('webhook-id', id).set('webhook-timestamp', ts).set('webhook-signature', `v1,${opts.tamper ? 'AAAA' : sig}`)
    .send(body)
}
const quoEvent = (type: string, resource: Record<string, unknown>) => ({
  id: `EV${randomBytes(4).toString('hex')}`, apiVersion: '2026-03-30', createdAt: new Date().toISOString(), type,
  data: { resource, context: { orgId: 'OR1', participants: { workspace: ['+15550000001'], external: ['+15550000002'] } } },
})

let quoToken: string
let quoConnectionId: string

beforeAll(async () => {
  assertTestDatabase()
  previousKey = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('TelCo', { owner: 'OWNER', sales: 'SALES', sales2: 'SALES', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('TelOther', { boss: 'OWNER' })
  const mk = async (tenant: TestTenant, who: string) => (await request(app).post('/api/sales/leads').set(as(who, tenant)).send({ workspaceId: tenant.id, companyName: 'Acme', clientName: 'Pat' })).body.id as string
  leadId = await mk(co, 'sales')
  otherLeadId = await mk(other, 'boss')
})

afterAll(() => {
  if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey
})

describe('provider catalogue', () => {
  it('reports honest capabilities: Google Voice has no server connection', async () => {
    const res = await api.get('sales', '/providers')
    expect(res.status).toBe(200)
    const byId = Object.fromEntries(res.body.providers.map((p: { id: string }) => [p.id, p]))
    expect(Object.keys(byId).sort()).toEqual(['callhippo', 'generic_webhook', 'google_voice', 'manual', 'quo'])
    expect(byId.google_voice.capabilities.inboundWebhooks).toBe(false)
    expect(byId.google_voice.limitations.join(' ')).toMatch(/public API/i)
    // No provider claims server-placed calls, because none is verified.
    for (const p of Object.values(byId) as Array<{ capabilities: { clickToCall: string } }>) expect(p.capabilities.clickToCall).not.toBe('api')
    expect(byId.callhippo.capabilities.webhookAuth).toBe('secret_url_only')
    expect(byId.quo.capabilities.webhookAuth).toBe('hmac_signature')
  })
  it('clients and non-members cannot read it', async () => {
    expect((await api.get('client1', '/providers')).status).toBe(403)
    expect((await api.get('boss', '/providers', other)).status).toBe(200)
    expect((await request(app).get(`/api/telephony/providers?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
  })
})

describe('connections', () => {
  it('need integrations.manage, and validate the provider and the Quo secret', async () => {
    expect((await api.post('sales', '/connections', { provider: 'quo', signingSecret: quoSecret })).status).toBe(403)
    expect((await api.get('sales', '/connections')).status).toBe(403)
    expect((await api.post('owner', '/connections', { provider: 'nope' })).status).toBe(400)
    expect((await api.post('owner', '/connections', { provider: 'quo' })).status).toBe(400)
    expect((await api.post('owner', '/connections', { provider: 'quo', signingSecret: 'plain' })).status).toBe(400)
  })
  it('create returns the webhook URL once and never exposes the secret', async () => {
    const res = await api.post('owner', '/connections', { provider: 'quo', label: 'Main Quo', signingSecret: quoSecret, defaultOwnerUserId: co.users.sales.id })
    expect(res.status).toBe(201)
    expect(res.body.webhookUrl).toMatch(/\/api\/telephony-webhooks\/[A-Za-z0-9_-]{30,}$/)
    expect(JSON.stringify(res.body)).not.toContain(quoSecret)
    expect(res.body.connection.hasSigningSecret).toBe(true)
    expect(res.body.connection.verifiedTraffic).toBe(false)
    quoToken = res.body.webhookUrl.split('/').pop()
    quoConnectionId = res.body.connection.id
    const list = await api.get('owner', '/connections')
    expect(JSON.stringify(list.body)).not.toContain(quoToken)
    expect(JSON.stringify(list.body)).not.toContain('webhookSecretEncrypted')
    expect(await audit()).toContain('telephony.connection.create')
  })
  it('a Google Voice connection has no webhook URL', async () => {
    const res = await api.post('owner', '/connections', { provider: 'google_voice' })
    expect(res.status).toBe(201)
    expect(res.body.webhookUrl).toBeNull()
    const gv = res.body.connection.id
    const hook = await request(app).post('/api/telephony-webhooks/' + 'x'.repeat(43)).send({})
    expect(hook.status).toBe(404)
    expect((await api.post('owner', `/connections/${gv}/rotate-url`)).status).toBe(400)
  })
  it('another company cannot read or change it', async () => {
    expect((await api.patch('boss', `/connections/${quoConnectionId}`, { status: 'disabled' }, other)).status).toBe(404)
    expect((await api.get('boss', '/connections', other)).body.connections).toEqual([])
  })
})

describe('Quo webhooks', () => {
  it('rejects unknown tokens, bad signatures, stale timestamps and the wrong key', async () => {
    const ev = quoEvent('call.ringing', { id: 'AC1', direction: 'incoming', createdAt: new Date().toISOString() })
    expect((await quoSend('z'.repeat(43), ev)).status).toBe(404)
    expect((await quoSend(quoToken, ev, { tamper: true })).status).toBe(401)
    expect((await quoSend(quoToken, ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401)
    expect((await quoSend(quoToken, ev, { secretBytes: randomBytes(24) })).status).toBe(401)
    const unsigned = await request(app).post(`/api/telephony-webhooks/${quoToken}`).send(ev)
    expect(unsigned.status).toBe(401)
    expect((await api.get('owner', '/calls')).body.calls).toEqual([])
    const conn = (await api.get('owner', '/connections')).body.connections.find((c: { id: string }) => c.id === quoConnectionId)
    expect(conn.verifiedTraffic).toBe(false)
    expect(conn.lastWebhookError).toMatch(/signature/i)
  })

  it('records a call from ringing then completed, and marks the connection as verified', async () => {
    const t0 = new Date(Date.now() - 60_000)
    const ring = await quoSend(quoToken, quoEvent('call.ringing', { id: 'AC-A', direction: 'incoming', createdAt: t0.toISOString() }))
    expect(ring.status).toBe(200)
    expect(ring.body).toMatchObject({ received: 1, applied: 1, duplicates: 0 })
    const done = await quoSend(quoToken, quoEvent('call.completed', {
      id: 'AC-A', direction: 'incoming', status: 'answered', createdAt: t0.toISOString(),
      answeredAt: new Date(t0.getTime() + 5000).toISOString(), completedAt: new Date(t0.getTime() + 65_000).toISOString(), duration: 60,
    }))
    expect(done.body.applied).toBe(1)
    const calls = (await api.get('owner', '/calls')).body.calls
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      provider: 'quo', providerCallId: 'AC-A', direction: 'inbound', status: 'completed', durationSeconds: 60,
      externalNumber: '+15550000002', source: 'webhook', ownerUserId: co.users.sales.id,
    })
    const conn = (await api.get('owner', '/connections')).body.connections.find((c: { id: string }) => c.id === quoConnectionId)
    expect(conn.verifiedTraffic).toBe(true)
  })

  it('ignores a redelivered event and never downgrades a finished call', async () => {
    const id = 'msg_fixed_1'
    const ev = quoEvent('call.completed', { id: 'AC-B', direction: 'outgoing', status: 'answered', createdAt: new Date().toISOString(), answeredAt: new Date().toISOString(), completedAt: new Date().toISOString(), duration: 30 })
    expect((await quoSend(quoToken, ev, { id })).body).toMatchObject({ applied: 1, duplicates: 0 })
    expect((await quoSend(quoToken, ev, { id })).body).toMatchObject({ applied: 0, duplicates: 1 })
    // A late ringing event (different delivery) must not reopen the finished call.
    await quoSend(quoToken, quoEvent('call.ringing', { id: 'AC-B', direction: 'outgoing', createdAt: new Date().toISOString() }))
    const calls = (await api.get('owner', '/calls')).body.calls.filter((c: { providerCallId: string }) => c.providerCallId === 'AC-B')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ status: 'completed', durationSeconds: 30, direction: 'outbound' })
  })

  it('handles simultaneous duplicate deliveries without creating two calls', async () => {
    const ev = quoEvent('call.completed', { id: 'AC-C', direction: 'incoming', status: 'answered', createdAt: new Date().toISOString(), answeredAt: new Date().toISOString(), completedAt: new Date().toISOString(), duration: 10 })
    const results = await Promise.all(Array.from({ length: 5 }, () => quoSend(quoToken, ev, { id: 'msg_race' })))
    expect(results.every((r) => r.status === 200)).toBe(true)
    expect(results.reduce((n, r) => n + r.body.applied, 0)).toBe(1)
    expect((await api.get('owner', '/calls')).body.calls.filter((c: { providerCallId: string }) => c.providerCallId === 'AC-C')).toHaveLength(1)
  })

  it('stores a recording link, visible only to the call owner or managers', async () => {
    await quoSend(quoToken, quoEvent('call.recording.completed', { id: 'AC-A', direction: 'incoming', recordings: [{ id: 'RE1', url: 'https://recordings.example.com/RE1.mp3' }] }))
    const ownerView = (await api.get('owner', '/calls')).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'AC-A')
    expect(ownerView.recordingUrl).toBe('https://recordings.example.com/RE1.mp3')
    const own = (await api.get('sales', '/calls')).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'AC-A')
    expect(own.recordingUrl).toBe('https://recordings.example.com/RE1.mp3')
    // Another salesperson cannot even list the call.
    expect((await api.get('sales2', '/calls')).body.calls).toEqual([])
  })

  it('a disabled connection and a rotated URL stop accepting events', async () => {
    const rotated = await api.post('owner', `/connections/${quoConnectionId}/rotate-url`)
    expect(rotated.status).toBe(200)
    const ev = quoEvent('call.ringing', { id: 'AC-D', direction: 'incoming', createdAt: new Date().toISOString() })
    expect((await quoSend(quoToken, ev)).status).toBe(404)
    const newToken = rotated.body.webhookUrl.split('/').pop()
    expect((await quoSend(newToken, ev)).status).toBe(200)
    expect((await api.patch('owner', `/connections/${quoConnectionId}`, { status: 'disabled' })).status).toBe(200)
    expect((await quoSend(newToken, quoEvent('call.ringing', { id: 'AC-E', direction: 'incoming', createdAt: new Date().toISOString() }))).status).toBe(410)
    expect(await audit()).toEqual(expect.arrayContaining(['telephony.connection.rotate_url', 'telephony.connection.update']))
  })
})

describe('CallHippo and generic webhooks', () => {
  it('CallHippo accepts its documented payload via the secret URL', async () => {
    const created = await api.post('owner', '/connections', { provider: 'callhippo' })
    const token = created.body.webhookUrl.split('/').pop()
    const payload = { callSid: 'CH-1', callType: 'Outgoing', from: '+1 (555) 000-0001', to: '+1 555 000 0003', status: 'completed', duration: 42, startTime: new Date().toISOString(), endTime: new Date().toISOString(), recordingUrl: 'https://x.example.com/r.mp3' }
    const r1 = await request(app).post(`/api/telephony-webhooks/${token}`).send(payload)
    expect(r1.body).toMatchObject({ applied: 1 })
    expect((await request(app).post(`/api/telephony-webhooks/${token}`).send(payload)).body).toMatchObject({ applied: 0, duplicates: 1 })
    const call = (await api.get('owner', '/calls')).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'CH-1')
    expect(call).toMatchObject({ provider: 'callhippo', direction: 'outbound', externalNumber: '+15550000003', status: 'completed', durationSeconds: 42 })
    // A payload without a call id is ignored, not stored.
    expect((await request(app).post(`/api/telephony-webhooks/${token}`).send({ hello: 'world' })).body.received).toBe(0)
  })

  it('generic webhook enforces its HMAC signature when a secret is set', async () => {
    const created = await api.post('owner', '/connections', { provider: 'generic_webhook', signingSecret: 'shared-secret-123' })
    const token = created.body.webhookUrl.split('/').pop()
    const body = JSON.stringify({ eventId: 'e1', callId: 'G-1', direction: 'inbound', from: '+15550000009', to: '+15550000001', status: 'missed' })
    const url = `/api/telephony-webhooks/${token}`
    expect((await request(app).post(url).set('content-type', 'application/json').send(body)).status).toBe(401)
    expect((await request(app).post(url).set('content-type', 'application/json').set('x-signature-sha256', 'deadbeef').send(body)).status).toBe(401)
    const good = createHmac('sha256', 'shared-secret-123').update(body).digest('hex')
    const ok = await request(app).post(url).set('content-type', 'application/json').set('x-signature-sha256', good).send(body)
    expect(ok.body.applied).toBe(1)
    const call = (await api.get('owner', '/calls')).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'G-1')
    expect(call).toMatchObject({ direction: 'inbound', status: 'missed', externalNumber: '+15550000009' })
  })
})

describe('dialing and do-not-call', () => {
  it('click-to-call records an attempt as initiated and never claims it was placed', async () => {
    const res = await api.post('sales', '/calls/dial', { toNumber: '+1 (555) 010-0001', leadId })
    expect(res.status).toBe(201)
    expect(res.body.dialLink).toBe('tel:+15550100001')
    expect(res.body.mode).toBe('dial_link')
    expect(res.body.notice).toMatch(/not placed by the server/i)
    expect(res.body.call).toMatchObject({ status: 'initiated', source: 'dial_link', provider: 'manual', ownerUserId: co.users.sales.id, leadId })
  })
  it('validates the number, the lead and workspace scope; clients and non-sales cannot dial', async () => {
    expect((await api.post('sales', '/calls/dial', { toNumber: '12345' })).status).toBe(400)
    expect((await api.post('sales', '/calls/dial', { toNumber: '+15550100001', leadId: otherLeadId })).status).toBe(404)
    expect((await api.post('client1', '/calls/dial', { toNumber: '+15550100001' })).status).toBe(403)
    expect((await api.post('ann', '/calls/dial', { toNumber: '+15550100001' })).status).toBe(403)
    expect((await api.post('sales', '/calls/dial', { toNumber: '+15550100001', connectionId: 'not-a-uuid' })).status).toBe(404)
  })
  it('refuses numbers on the do-not-call list; removal needs the stronger permission', async () => {
    const add = await api.post('sales', '/do-not-call', { phone: '+1 555 010 0002', reason: 'Asked us to stop' })
    expect(add.status).toBe(201)
    expect((await api.post('sales', '/do-not-call', { phone: '+15550100002' })).status).toBe(409)
    const blocked = await api.post('sales', '/calls/dial', { toNumber: '+15550100002' })
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/do-not-call/i)
    expect((await api.del('sales', `/do-not-call/${add.body.entry.id}`)).status).toBe(403)
    expect((await api.get('boss', '/do-not-call', other)).body.numbers).toEqual([])
    expect((await api.del('boss', `/do-not-call/${add.body.entry.id}`, other)).status).toBe(404)
    expect((await api.del('owner', `/do-not-call/${add.body.entry.id}`)).status).toBe(200)
    expect((await api.post('sales', '/calls/dial', { toNumber: '+15550100002' })).status).toBe(201)
    expect(await audit()).toEqual(expect.arrayContaining(['telephony.dnc.add', 'telephony.dnc.remove']))
  })
})

describe('manual call log', () => {
  const base = { direction: 'outbound', externalNumber: '+15550100003', status: 'completed', durationSeconds: 90, disposition: 'callback_requested', notes: 'Wants a quote by Friday' }
  it('validates every field', async () => {
    expect((await api.post('sales', '/calls', { ...base, direction: 'sideways' })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, externalNumber: 'abc' })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, status: 'ringing' })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, status: 'missed', durationSeconds: 10 })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, durationSeconds: -5 })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, disposition: 'bogus' })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, startedAt: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, followUpAt: new Date(Date.now() - 3_600_000).toISOString() })).status).toBe(400)
    expect((await api.post('sales', '/calls', { ...base, leadId: otherLeadId })).status).toBe(404)
    expect((await api.post('client1', '/calls', base)).status).toBe(403)
  })
  it('logs the call, adds it to the lead timeline and schedules the follow-up', async () => {
    const followUpAt = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const res = await api.post('sales', '/calls', { ...base, leadId, followUpAt })
    expect(res.status).toBe(201)
    expect(res.body.call).toMatchObject({ source: 'manual', status: 'completed', durationSeconds: 90, disposition: 'callback_requested' })
    const timeline = await request(app).get(`/api/sales/leads/${leadId}/activities?workspaceId=${co.id}`).set(as('sales'))
    const acts = Array.isArray(timeline.body) ? timeline.body : timeline.body.activities
    expect(acts.some((a: { activityType: string; outcome: string }) => a.activityType === 'call' && a.outcome === 'callback_requested')).toBe(true)
    const leads = await request(app).get(`/api/sales/leads?workspaceId=${co.id}`).set(as('sales'))
    const list = Array.isArray(leads.body) ? leads.body : leads.body.leads
    expect(new Date(list.find((l: { id: string }) => l.id === leadId).nextFollowUpAt).toISOString()).toBe(followUpAt)
  })
  it('a do_not_call disposition adds the number to the list', async () => {
    const res = await api.post('sales', '/calls', { ...base, externalNumber: '+15550100004', disposition: 'do_not_call', durationSeconds: 5 })
    expect(res.status).toBe(201)
    expect((await api.post('sales', '/calls/dial', { toNumber: '+15550100004' })).status).toBe(409)
  })
})

describe('call visibility and edits', () => {
  it('salespeople see only their own calls; the owner (view_all) sees everyone', async () => {
    const mine = await api.post('sales2', '/calls', { direction: 'inbound', externalNumber: '+15550100005', status: 'missed' })
    expect(mine.status).toBe(201)
    const s2 = (await api.get('sales2', '/calls')).body
    expect(s2.canSeeAll).toBe(false)
    expect(s2.calls.every((c: { ownerUserId: string }) => c.ownerUserId === co.users.sales2.id)).toBe(true)
    const all = (await api.get('owner', '/calls?limit=200')).body
    expect(all.canSeeAll).toBe(true)
    expect(new Set(all.calls.map((c: { ownerUserId: string }) => c.ownerUserId)).size).toBeGreaterThan(1)
    expect((await api.get('boss', '/calls', other)).body.calls).toEqual([])
  })
  it('only the call owner (or a manager) can edit notes; provider outcomes are protected', async () => {
    const created = await api.post('sales2', '/calls', { direction: 'outbound', externalNumber: '+15550100006', status: 'no_answer' })
    const id = created.body.call.id
    expect((await api.patch('sales', `/calls/${id}`, { notes: 'hijack' })).status).toBe(404)
    const ok = await api.patch('sales2', `/calls/${id}`, { notes: 'Try again Monday', disposition: 'no_answer' })
    expect(ok.status).toBe(200)
    expect(ok.body.call.notes).toBe('Try again Monday')
    expect((await api.patch('sales2', `/calls/${id}`, { disposition: 'bogus' })).status).toBe(400)
    expect((await api.patch('owner', `/calls/${id}`, { notes: 'manager note' })).status).toBe(200)
    expect((await api.patch('boss', `/calls/${id}`, { notes: 'x' }, other)).status).toBe(404)
    const webhookCall = (await api.get('owner', '/calls?limit=200')).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'AC-A')
    expect((await api.patch('owner', `/calls/${webhookCall.id}`, { status: 'failed' })).status).toBe(409)
  })
})
