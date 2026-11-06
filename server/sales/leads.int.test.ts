import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let previousKey: string | undefined

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const api = {
  get: (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/sales${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant)),
  post: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/sales${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  patch: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).patch(`/api/sales${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
  put: (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).put(`/api/sales${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body }),
}
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications as Array<{ type: string; body: string }>)
const base = { companyName: 'Northwind Steel', clientName: 'Dana Ruiz' }
const newLead = async (who: string, body: Record<string, unknown>, tenant: TestTenant = co) => {
  const res = await api.post(who, '/leads', { confirmDuplicate: true, ...body }, tenant)
  expect(res.status).toBe(201)
  return res.body as { id: string; ownerUserId: string; email: string | null; phone: string | null }
}

beforeAll(async () => {
  assertTestDatabase()
  previousKey = process.env.INTEGRATION_ENCRYPTION_KEY
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LeadCo', { owner: 'OWNER', sales: 'SALES', sales2: 'SALES', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('LeadOther', { boss: 'OWNER' })
})

afterAll(() => {
  if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY
  else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey
})

describe('lead contact details', () => {
  it('stores normalised email, phone and website, and creator + ownership history', async () => {
    const res = await api.post('sales', '/leads', { ...base, email: '  Dana@Northwind.EXAMPLE ', phone: '+1 (555) 200-0001', website: 'northwind.example/about' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ email: 'dana@northwind.example', phone: '+15552000001', createdByUserId: co.users.sales.id, ownerUserId: co.users.sales.id })
    expect(res.body.website).toBe('https://northwind.example/about')
    const history = (await api.get('sales', `/leads/${res.body.id}/ownership-history`)).body.events
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ eventType: 'created', toOwnerUserId: co.users.sales.id, commissionAttribution: 'unchanged' })
  })
  it('rejects malformed contact details and clients', async () => {
    expect((await api.post('sales', '/leads', { ...base, email: 'not-an-email' })).status).toBe(400)
    expect((await api.post('sales', '/leads', { ...base, phone: '555-1234' })).status).toBe(400)
    expect((await api.post('sales', '/leads', { ...base, website: 'http://nodots' })).status).toBe(400)
    expect((await api.post('client1', '/leads', base)).status).toBe(403)
  })
  it('contact fields are optional', async () => {
    const lead = await newLead('sales', { companyName: 'Plain Co', clientName: 'Someone' })
    expect(lead.email).toBeNull()
    expect(lead.phone).toBeNull()
  })
})

describe('company-configurable sales stages', () => {
  it('lets managers rename, order, and add stages while preserving final outcomes', async () => {
    const initial = await api.get('owner', '/stages')
    expect(initial.status).toBe(200)
    expect(initial.body.stages.map((stage: { key: string }) => stage.key)).toEqual(['new', 'qualified', 'discovery', 'proposal', 'negotiation', 'won', 'lost'])
    expect((await api.put('ann', '/stages', { stages: initial.body.stages })).status).toBe(403)

    const stages = [
      { key: 'new', label: 'Incoming' },
      { key: 'discovery', label: 'Needs analysis' },
      { key: 'review', label: 'Internal review' },
      { key: 'proposal', label: 'Estimate sent' },
      { key: 'negotiation', label: 'Negotiating' },
      { key: 'won', label: 'Won' },
      { key: 'lost', label: 'Lost' },
    ]
    const saved = await api.put('owner', '/stages', { stages })
    expect(saved.status).toBe(200)
    expect(saved.body.stages).toEqual(stages)

    const lead = await newLead('sales', { companyName: 'Custom stage lead', clientName: 'C', stage: 'review' })
    expect((await api.get('sales', '/leads?stage=review')).body.leads.map((item: { id: string }) => item.id)).toContain(lead.id)
    expect((await api.get('sales', '/leads?stage=qualified')).status).toBe(400)
    const removedInUse = stages.filter((stage) => stage.key !== 'review')
    expect((await api.put('owner', '/stages', { stages: removedInUse })).status).toBe(409)
    expect((await api.put('owner', '/stages', { stages: stages.filter((stage) => stage.key !== 'won') })).status).toBe(400)

    const otherStages = await api.get('boss', '/stages', other)
    expect(otherStages.body.stages.some((stage: { key: string }) => stage.key === 'review')).toBe(false)
    expect((await audit()).filter((action) => action === 'sales.stages_updated')).toHaveLength(1)
  })
})

describe('duplicate detection', () => {
  it('warns on the same email (case-insensitive) and on the same phone in another format', async () => {
    const byEmail = await api.post('sales2', '/leads', { companyName: 'Different Name', clientName: 'X', email: 'DANA@northwind.example' })
    expect(byEmail.status).toBe(409)
    expect(byEmail.body.code).toBe('duplicate_lead')
    expect(byEmail.body.duplicates[0]).toMatchObject({ matchedOn: ['email'], strength: 'strong', ownerUserId: co.users.sales.id })
    const byPhone = await api.post('sales2', '/leads', { companyName: 'Another', clientName: 'Y', phone: '0015552000001' })
    expect(byPhone.status).toBe(409)
    expect(byPhone.body.duplicates[0].matchedOn).toEqual(['phone'])
  })
  it('flags the same company name as a weak match, ignoring case and punctuation', async () => {
    const res = await api.post('sales2', '/leads', { companyName: 'NORTHWIND steel!', clientName: 'Z' })
    expect(res.status).toBe(409)
    expect(res.body.duplicates[0]).toMatchObject({ matchedOn: ['company'], strength: 'weak' })
  })
  it('allows creation after the user confirms, and the override is audited', async () => {
    const res = await api.post('sales2', '/leads', { companyName: 'Northwind Steel', clientName: 'Second contact', confirmDuplicate: true })
    expect(res.status).toBe(201)
    const events = (await api.get('sales2', `/leads/${res.body.id}/ownership-history`)).body.events
    expect(events[0].reason).toMatch(/duplicate/i)
  })
  it('check-duplicates previews matches; other companies are never matched', async () => {
    const res = await api.post('sales', '/leads/check-duplicates', { email: 'dana@northwind.example' })
    expect(res.body.duplicates).toHaveLength(1)
    const mine = await api.post('boss', '/leads', { companyName: 'Northwind Steel', clientName: 'Q', email: 'dana@northwind.example' }, other)
    expect(mine.status).toBe(201)
    expect((await api.post('boss', '/leads/check-duplicates', { companyName: 'Northwind Steel' }, other)).body.duplicates).toHaveLength(1)
  })
  it('editing a lead into someone else\'s email is also warned about', async () => {
    const lead = await newLead('sales', { companyName: 'Edit Target', clientName: 'E' })
    const res = await api.patch('sales', `/leads/${lead.id}`, { email: 'dana@northwind.example' })
    expect(res.status).toBe(409)
    expect((await api.patch('sales', `/leads/${lead.id}`, { email: 'dana@northwind.example', confirmDuplicate: true })).status).toBe(200)
  })
})

describe('ownership and reassignment', () => {
  it('only holders of sales.leads.assign can create a lead for someone else or change the owner', async () => {
    expect((await api.post('sales', '/leads', { ...base, companyName: 'Own Co', ownerUserId: co.users.sales2.id })).status).toBe(403)
    const assigned = await api.post('owner', '/leads', { companyName: 'Assigned By Owner', clientName: 'A', ownerUserId: co.users.sales2.id })
    expect(assigned.status).toBe(201)
    expect(assigned.body.ownerUserId).toBe(co.users.sales2.id)
    const lead = await newLead('sales', { companyName: 'Stealable', clientName: 'S' })
    // The old PATCH path no longer lets any salesperson take a lead.
    expect((await api.patch('sales2', `/leads/${lead.id}`, { ownerUserId: co.users.sales2.id })).status).toBe(400)
    expect((await api.post('sales2', `/leads/${lead.id}/reassign`, { toUserId: co.users.sales2.id, reason: 'mine now' })).status).toBe(403)
  })
  it('reassign requires a reason and an active internal member, and records history without changing commission attribution', async () => {
    const lead = await newLead('sales', { companyName: 'Handoff Co', clientName: 'H' })
    const url = `/leads/${lead.id}/reassign`
    expect((await api.post('owner', url, { toUserId: co.users.sales2.id })).status).toBe(400)
    expect((await api.post('owner', url, { toUserId: co.users.client1.id, reason: 'x' })).status).toBe(400)
    expect((await api.post('owner', url, { toUserId: 'nobody', reason: 'x' })).status).toBe(400)
    expect((await api.post('owner', url, { toUserId: co.users.sales.id, reason: 'same' })).status).toBe(409)
    const ok = await api.post('owner', url, { toUserId: co.users.sales2.id, reason: 'Territory change' })
    expect(ok.status).toBe(200)
    expect(ok.body.ownerUserId).toBe(co.users.sales2.id)
    const flagged = await api.post('owner', url, { toUserId: co.users.sales.id, reason: 'Back again', commissionAttribution: 'review_required' })
    expect(flagged.status).toBe(200)
    const events = (await api.get('owner', `/leads/${lead.id}/ownership-history`)).body.events
    expect(events.map((e: { eventType: string }) => e.eventType)).toEqual(['reassigned', 'reassigned', 'created'])
    expect(events[1]).toMatchObject({ fromOwnerUserId: co.users.sales.id, toOwnerUserId: co.users.sales2.id, changedByUserId: co.users.owner.id, reason: 'Territory change', commissionAttribution: 'unchanged' })
    expect(events[0].commissionAttribution).toBe('review_required')
    expect((await notes('sales2')).some((n) => n.type === 'lead_assigned' && n.body.includes('Handoff Co'))).toBe(true)
    expect(await audit()).toContain('sales.lead_reassigned')
  })
  it('simultaneous identical reassignments produce exactly one change', async () => {
    const lead = await newLead('sales', { companyName: 'Race Co', clientName: 'R' })
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post('owner', `/leads/${lead.id}/reassign`, { toUserId: co.users.sales2.id, reason: 'race' })))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(results.filter((r) => r.status === 409)).toHaveLength(4)
    const events = (await api.get('owner', `/leads/${lead.id}/ownership-history`)).body.events
    expect(events.filter((e: { eventType: string }) => e.eventType === 'reassigned')).toHaveLength(1)
  })
  it('another company cannot reassign or read a lead', async () => {
    const lead = await newLead('sales', { companyName: 'Isolated Co', clientName: 'I' })
    expect((await api.post('boss', `/leads/${lead.id}/reassign`, { toUserId: other.users.boss.id, reason: 'x' }, other)).status).toBe(404)
    expect((await api.get('boss', `/leads/${lead.id}/ownership-history`, other)).status).toBe(404)
  })
})

describe('assignee picker', () => {
  it('lists internal members for assign holders only', async () => {
    expect((await api.get('sales', '/assignees')).status).toBe(403)
    expect((await api.get('client1', '/assignees')).status).toBe(403)
    const res = await api.get('owner', '/assignees')
    expect(res.status).toBe(200)
    const ids = res.body.assignees.map((a: { userId: string }) => a.userId)
    expect(ids).toEqual(expect.arrayContaining([co.users.owner.id, co.users.sales.id, co.users.sales2.id]))
    expect(ids).not.toContain(co.users.client1.id)
    expect(ids).not.toContain(other.users.boss.id)
  })
})

describe('merging duplicates', () => {
  it('moves activities, calls and quotes, fills gaps, hides the source and flags attribution when owners differ', async () => {
    const target = await newLead('sales', { companyName: 'Merge Target', clientName: 'T', email: 'target@merge.example' })
    const source = await newLead('owner', { companyName: 'Merge Target Inc', clientName: 'T2', phone: '+15552000077', ownerUserId: co.users.sales2.id, notes: 'Source notes', website: 'merge.example' })
    expect((await api.post('sales2', `/leads/${source.id}/activities`, { activityType: 'note', subject: 'Intro chat' })).status).toBe(201)
    const quote = await api.post('sales2', '/quotes', { leadId: source.id, title: 'Scope A', clientEmail: 'target@merge.example', currency: 'USD', items: [{ description: 'Detailing', quantity: '1', unitPrice: '100.00' }] })
    expect(quote.status).toBe(201)
    const logged = await request(app).post('/api/telephony/calls').set(as('sales2')).send({ workspaceId: co.id, leadId: source.id, direction: 'outbound', externalNumber: '+15552000077', status: 'no_answer' })
    expect(logged.status).toBe(201)

    expect((await api.post('sales', `/leads/${source.id}/merge`, { intoLeadId: target.id, reason: 'dup' })).status).toBe(403)
    expect((await api.post('owner', `/leads/${source.id}/merge`, { intoLeadId: target.id })).status).toBe(400)
    expect((await api.post('owner', `/leads/${source.id}/merge`, { intoLeadId: source.id, reason: 'self' })).status).toBe(400)
    const merged = await api.post('owner', `/leads/${source.id}/merge`, { intoLeadId: target.id, reason: 'Same company, two entries' })
    expect(merged.status).toBe(200)
    // The survivor keeps its owner and its own values, and gains what it was missing.
    expect(merged.body).toMatchObject({ id: target.id, ownerUserId: co.users.sales.id, email: 'target@merge.example', phone: '+15552000077', notes: 'Source notes' })

    const list = (await api.get('owner', '/leads?limit=100')).body.leads as Array<{ id: string }>
    expect(list.some((l) => l.id === source.id)).toBe(false)
    expect(list.some((l) => l.id === target.id)).toBe(true)
    expect((await api.get('owner', `/leads/${source.id}/activities`)).status).toBe(404)
    const acts = (await api.get('owner', `/leads/${target.id}/activities`)).body
    expect((Array.isArray(acts) ? acts : acts.activities).some((a: { subject: string }) => a.subject === 'Intro chat')).toBe(true)
    const quotes = (await api.get('owner', '/quotes')).body.quotes as Array<{ title: string; leadId: string }>
    expect(quotes.find((q) => q.title === 'Scope A')?.leadId).toBe(target.id)
    const calls = (await request(app).get(`/api/telephony/calls?workspaceId=${co.id}&leadId=${target.id}`).set(as('owner'))).body.calls
    expect(calls).toHaveLength(1)

    const history = (await api.get('owner', `/leads/${target.id}/ownership-history`)).body.events
    expect(history[0]).toMatchObject({ eventType: 'merged', relatedLeadId: source.id, fromOwnerUserId: co.users.sales2.id, toOwnerUserId: co.users.sales.id, commissionAttribution: 'review_required', reason: 'Same company, two entries' })
    expect(await audit()).toContain('sales.lead_merged')
    // A merged lead cannot be merged again or edited.
    expect((await api.post('owner', `/leads/${source.id}/merge`, { intoLeadId: target.id, reason: 'again' })).status).toBe(404)
    expect((await api.patch('owner', `/leads/${source.id}`, { notes: 'x' })).status).toBe(404)
  })
  it('merging leads with the same owner does not flag attribution; cross-company merges are impossible', async () => {
    const a = await newLead('sales', { companyName: 'Same Owner A', clientName: 'A' })
    const b = await newLead('sales', { companyName: 'Same Owner B', clientName: 'B' })
    expect((await api.post('owner', `/leads/${a.id}/merge`, { intoLeadId: b.id, reason: 'dup' })).status).toBe(200)
    expect((await api.get('owner', `/leads/${b.id}/ownership-history`)).body.events[0].commissionAttribution).toBe('unchanged')
    const foreign = await newLead('boss', { companyName: 'Foreign', clientName: 'F' }, other)
    const mine = await newLead('sales', { companyName: 'Mine', clientName: 'M' })
    expect((await api.post('owner', `/leads/${mine.id}/merge`, { intoLeadId: foreign.id, reason: 'x' })).status).toBe(404)
    expect((await api.post('boss', `/leads/${foreign.id}/merge`, { intoLeadId: mine.id, reason: 'x' }, other)).status).toBe(404)
  })
})

describe('search and inbound call matching', () => {
  it('searches by name, email and phone and filters by owner', async () => {
    const lead = await newLead('sales2', { companyName: 'Searchable Widgets', clientName: 'Wanda', email: 'wanda@widgets.example', phone: '+15552000555' })
    const q = async (term: string) => ((await api.get('owner', `/leads?q=${encodeURIComponent(term)}`)).body.leads as Array<{ id: string }>).map((l) => l.id)
    expect(await q('widgets')).toContain(lead.id)
    expect(await q('WANDA')).toContain(lead.id)
    expect(await q('wanda@widgets')).toContain(lead.id)
    expect(await q('2000555')).toContain(lead.id)
    expect(await q('%')).not.toContain(lead.id)
    const mine = (await api.get('owner', `/leads?ownerUserId=${co.users.sales2.id}`)).body.leads as Array<{ ownerUserId: string }>
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((l) => l.ownerUserId === co.users.sales2.id)).toBe(true)
  })
  it('an inbound call from a lead\'s saved number is attached to that lead and its owner', async () => {
    const lead = await newLead('sales2', { companyName: 'Inbound Co', clientName: 'Ira', phone: '+15552000999' })
    const created = await request(app).post('/api/telephony/connections').set(as('owner')).send({ workspaceId: co.id, provider: 'generic_webhook' })
    const token = created.body.webhookUrl.split('/').pop()
    const hook = await request(app).post(`/api/telephony-webhooks/${token}`).send({ eventId: 'in-1', callId: 'IN-1', direction: 'inbound', from: '+15552000999', to: '+15550000001', status: 'missed' })
    expect(hook.body.applied).toBe(1)
    const calls = (await request(app).get(`/api/telephony/calls?workspaceId=${co.id}&leadId=${lead.id}`).set(as('sales2'))).body.calls
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ providerCallId: 'IN-1', ownerUserId: co.users.sales2.id, status: 'missed' })
  })
  it('a number shared by two leads is not auto-assigned', async () => {
    await newLead('sales', { companyName: 'Shared A', clientName: 'A', phone: '+15552000888' })
    await newLead('sales', { companyName: 'Shared B', clientName: 'B', phone: '+15552000888' })
    const created = await request(app).post('/api/telephony/connections').set(as('owner')).send({ workspaceId: co.id, provider: 'generic_webhook' })
    const token = created.body.webhookUrl.split('/').pop()
    await request(app).post(`/api/telephony-webhooks/${token}`).send({ eventId: 'in-2', callId: 'IN-2', direction: 'inbound', from: '+15552000888', to: '+15550000001', status: 'missed' })
    const call = (await request(app).get(`/api/telephony/calls?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.calls.find((c: { providerCallId: string }) => c.providerCallId === 'IN-2')
    expect(call.leadId).toBeNull()
  })
  it('dialing a lead uses its saved number when none is given', async () => {
    const lead = await newLead('sales', { companyName: 'Dial Me', clientName: 'D', phone: '+15552000444' })
    const res = await request(app).post('/api/telephony/calls/dial').set(as('sales')).send({ workspaceId: co.id, leadId: lead.id })
    expect(res.status).toBe(201)
    expect(res.body.dialLink).toBe('tel:+15552000444')
    const noPhone = await newLead('sales', { companyName: 'No Phone', clientName: 'N' })
    expect((await request(app).post('/api/telephony/calls/dial').set(as('sales')).send({ workspaceId: co.id, leadId: noPhone.id })).status).toBe(400)
  })
})

describe('follow-ups and owner access', () => {
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
  it('lists overdue and upcoming follow-ups: a salesperson sees their own, the owner sees the whole team', async () => {
    const mine = await newLead('sales', { companyName: 'FU Mine', clientName: 'M', nextFollowUpAt: future(-1) })
    const theirs = await newLead('sales2', { companyName: 'FU Theirs', clientName: 'T', nextFollowUpAt: future(2) })
    const later = await newLead('sales', { companyName: 'FU Later', clientName: 'L', nextFollowUpAt: future(30) })
    const none = await newLead('sales', { companyName: 'FU None', clientName: 'N' })
    const own = (await api.get('sales', '/follow-ups')).body
    const ownIds = own.leads.map((l: { id: string }) => l.id)
    expect(ownIds).toContain(mine.id)
    expect(ownIds).not.toContain(theirs.id)
    expect(ownIds).not.toContain(later.id)
    expect(ownIds).not.toContain(none.id)
    const team = (await api.get('owner', '/follow-ups?scope=all')).body
    const teamIds = team.leads.map((l: { id: string }) => l.id)
    expect(teamIds).toEqual(expect.arrayContaining([mine.id, theirs.id]))
    // Soonest first.
    expect(teamIds.indexOf(mine.id)).toBeLessThan(teamIds.indexOf(theirs.id))
    expect((await api.get('sales', '/follow-ups?scope=all')).status).toBe(403)
    expect((await api.get('client1', '/follow-ups')).status).toBe(403)
    expect((await api.get('boss', '/follow-ups?scope=all', other)).body.leads.map((l: { id: string }) => l.id)).not.toContain(mine.id)
  })
  it('won and lost leads drop out of follow-ups', async () => {
    const lead = await newLead('sales', { companyName: 'FU Lost', clientName: 'X', nextFollowUpAt: future(-2) })
    expect((await api.get('sales', '/follow-ups')).body.leads.map((l: { id: string }) => l.id)).toContain(lead.id)
    expect((await api.patch('sales', `/leads/${lead.id}`, { stage: 'lost' })).status).toBe(200)
    expect((await api.get('sales', '/follow-ups')).body.leads.map((l: { id: string }) => l.id)).not.toContain(lead.id)
  })
  it('a follow-up can be snoozed or cleared', async () => {
    const lead = await newLead('sales', { companyName: 'FU Snooze', clientName: 'S', nextFollowUpAt: future(-1) })
    const when = future(1)
    expect((await api.patch('sales', `/leads/${lead.id}`, { nextFollowUpAt: when })).status).toBe(200)
    expect((await api.patch('sales', `/leads/${lead.id}`, { nextFollowUpAt: null })).status).toBe(200)
    expect((await api.get('sales', '/follow-ups')).body.leads.map((l: { id: string }) => l.id)).not.toContain(lead.id)
  })
  it('a quote sent several days ago with no answer becomes a follow-up for its lead owner', async () => {
    const lead = await newLead('sales', { companyName: 'FU Quote', clientName: 'Q' })
    const q = await api.post('sales', '/quotes', { leadId: lead.id, title: 'Old quote', clientEmail: 'q@example.test', currency: 'USD', items: [{ description: 'x', quantity: '1', unitPrice: '10.00' }] })
    await api.post('sales', `/quotes/${q.body.id}/submit-for-approval`)
    await api.post('owner', `/quotes/${q.body.id}/approve`)
    await api.post('owner', `/quotes/${q.body.id}/send`)
    expect((await api.get('sales', '/follow-ups')).body.quotes.map((x: { id: string }) => x.id)).not.toContain(q.body.id)
    const { db } = await import('../db')
    const { salesQuotes } = await import('../db/app-schema')
    const { eq } = await import('drizzle-orm')
    await db.update(salesQuotes).set({ sentAt: new Date(Date.now() - 5 * 86_400_000) }).where(eq(salesQuotes.id, q.body.id))
    const feed = (await api.get('sales', '/follow-ups')).body.quotes as Array<{ id: string; companyName: string }>
    expect(feed.find((x) => x.id === q.body.id)?.companyName).toBe('FU Quote')
    expect((await api.get('sales2', '/follow-ups')).body.quotes.map((x: { id: string }) => x.id)).not.toContain(q.body.id)
  })
  it('the owner can dial, see every lead, every call, and the client list', async () => {
    const lead = await newLead('sales', { companyName: 'Owner Dial', clientName: 'O', phone: '+15552000333' })
    const dial = await request(app).post('/api/telephony/calls/dial').set(as('owner')).send({ workspaceId: co.id, leadId: lead.id })
    expect(dial.status).toBe(201)
    expect(dial.body.dialLink).toBe('tel:+15552000333')
    const clientDial = await request(app).post('/api/telephony/calls/dial').set(as('owner')).send({ workspaceId: co.id, toNumber: '+15552000334' })
    expect(clientDial.status).toBe(201)
    const calls = (await request(app).get(`/api/telephony/calls?workspaceId=${co.id}&limit=200`).set(as('owner'))).body
    expect(calls.canSeeAll).toBe(true)
    expect(new Set(calls.calls.map((c: { ownerUserId: string }) => c.ownerUserId)).size).toBeGreaterThan(1)
    const leads = (await api.get('owner', '/leads?limit=100')).body
    expect(leads.canManage).toBe(true)
    expect(leads.canAssign).toBe(true)
    const clientsRes = await request(app).get(`/api/projects/clients?workspaceId=${co.id}`).set(as('owner'))
    expect(clientsRes.status).toBe(200)
    expect(Array.isArray(clientsRes.body.clients)).toBe(true)
    expect((await request(app).get(`/api/commissions?workspaceId=${co.id}`).set(as('owner'))).body.seesAll).toBe(true)
    expect((await request(app).get(`/api/telephony/connections?workspaceId=${co.id}`).set(as('owner'))).status).toBe(200)
  })
})

describe('readable document numbers', () => {
  it('quotations are numbered Q-<year>-0001, 0002... and stay unique when created at the same moment', async () => {
    const lead = await newLead('sales', { companyName: 'Numbering Co', clientName: 'N' })
    const make = (n: number) => api.post('sales', '/quotes', { leadId: lead.id, title: `Q${n}`, clientEmail: 'n@example.test', currency: 'USD', items: [{ description: 'x', quantity: '1', unitPrice: '10.00' }] })
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => make(i)))
    expect(results.every((r) => r.status === 201)).toBe(true)
    const numbers = results.map((r) => r.body.quoteNumber as string)
    expect(new Set(numbers).size).toBe(6)
    const year = new Date().getUTCFullYear()
    for (const n of numbers) expect(n).toMatch(new RegExp('^Q-' + year + '-[0-9]{4}$'))
    const seqs = numbers.map((n) => Number(n.slice(-4))).sort((a, b) => a - b)
    expect(seqs[5] - seqs[0]).toBe(5) // consecutive, no gaps
    // Another company starts again from 0001.
    const theirs = await newLead('boss', { companyName: 'Other Numbering', clientName: 'O' }, other)
    const first = await api.post('boss', '/quotes', { leadId: theirs.id, title: 'First', clientEmail: 'o@example.test', currency: 'USD', items: [{ description: 'x', quantity: '1', unitPrice: '10.00' }] }, other)
    expect(first.body.quoteNumber).toBe(`Q-${year}-0001`)
  })
})
