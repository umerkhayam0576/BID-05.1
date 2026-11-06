import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let company: TestTenant
let other: TestTenant

const as = (who: string, tenant: TestTenant = company) => bearer(tenant.users[who])
const base = '/api/bid-tracker'
const list = (who: string, tenant: TestTenant = company) => request(app).get(`${base}?workspaceId=${tenant.id}`).set(as(who, tenant))
const post = (path: string, who: string, body: object, tenant: TestTenant = company) => request(app).post(`${base}${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const patch = (path: string, who: string, body: object, tenant: TestTenant = company) => request(app).patch(`${base}${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  company = await createTenant('BidTrackerCo', { owner: 'OWNER', employee: 'EMPLOYEE' })
  other = await createTenant('BidTrackerOther', { boss: 'OWNER' })
})

describe('Bid tracker', () => {
  it('numbers bids per company and keeps the pipeline and win rate from real bids', async () => {
    const first = await post('/bids', 'owner', { title: 'St Jude expansion', clientName: 'Turner', amount: 250000, dueDate: '2030-06-01', estimator: 'Ana', winPercent: 60 })
    const second = await post('/bids', 'owner', { title: 'Harbor warehouse', clientName: 'Skanska', amount: 100000, currency: 'eur' })
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ number: 1, status: 'active', amount: '250000.00', winPercent: 60, currency: 'USD' })
    expect(second.body).toMatchObject({ number: 2, currency: 'EUR' })

    // The other company starts its own numbering.
    expect((await post('/bids', 'boss', { title: 'Theirs', clientName: 'X', amount: 1 }, other)).body.number).toBe(1)

    expect((await patch('/bids/1', 'owner', { status: 'awarded', takeoffProgress: 100, specValidated: true })).status).toBe(200)
    expect((await patch('/bids/2', 'owner', { status: 'lost' })).status).toBe(200)
    await post('/bids', 'owner', { title: 'Third', clientName: 'Clark', amount: 40000, status: 'submitted' })

    const { body } = await list('owner')
    expect(body.bids.map((b: { number: number }) => b.number)).toEqual([3, 2, 1])
    expect(body.summary).toMatchObject({ bidsTracked: 3, submittedCount: 1, winRatePercent: 50, pipeline: [{ currency: 'USD', total: 40000 }], activeClients: 1, masterContracts: 0, pipelineMomPercent: null })
  })

  it('applies an RFI cost impact to its bid once, and clears the blocker when none are left', async () => {
    const bid = await post('/bids', 'owner', { title: 'Tower glazing', clientName: 'Turner', amount: 1000 })
    await patch(`/bids/${bid.body.number}`, 'owner', { rfiBlocker: 'Waiting for the schedule revision' })
    const rfi = await post('/rfis', 'owner', { title: 'Schedule revision', clientName: 'Turner', projectName: 'Tower', priority: 'critical', deltaCost: 500.5, deltaTonnage: 31.2, linkedBidNumber: bid.body.number, csiDivision: '03 20 00' })
    expect(rfi.status).toBe(201)
    expect(rfi.body).toMatchObject({ status: 'awaiting_response', priority: 'critical', deltaCost: '500.50', deltaTonnage: '31.20', linkedBidNumber: bid.body.number })

    expect((await patch(`/rfis/${rfi.body.number}`, 'owner', { status: 'under_review' })).body.status).toBe('under_review')
    const applied = await post(`/rfis/${rfi.body.number}/apply-to-bid`, 'owner', {})
    expect(applied.status).toBe(200)
    expect(applied.body.bid).toMatchObject({ amount: '1500.50', rfiBlocker: null })
    expect(applied.body.rfi).toMatchObject({ status: 'resolved', deltaApplied: true })

    expect((await post(`/rfis/${rfi.body.number}/apply-to-bid`, 'owner', {})).status).toBe(409)
    expect((await patch(`/rfis/${rfi.body.number}`, 'owner', { deltaCost: 1 })).status).toBe(409)

    const { body } = await list('owner')
    expect(body.bids.find((b: { number: number }) => b.number === bid.body.number).amount).toBe('1500.50')
    expect(body.rfis.find((r: { number: number }) => r.number === rfi.body.number)).toMatchObject({ linkedBidNumber: bid.body.number, status: 'resolved' })
    expect(body.summary.openRfis).toBe(0)
    expect(body.summary.averageRfiTurnHours).not.toBeNull()
  })

  it('refuses an RFI that is not linked, and moves one back and forth between steps', async () => {
    const rfi = await post('/rfis', 'owner', { title: 'Loose question', clientName: 'Clark', projectName: 'Annex' })
    expect((await post(`/rfis/${rfi.body.number}/apply-to-bid`, 'owner', {})).status).toBe(409)
    expect((await patch(`/rfis/${rfi.body.number}`, 'owner', { status: 'resolved', resolvedNote: 'Answered by phone' })).body).toMatchObject({ status: 'resolved', resolvedNote: 'Answered by phone' })
    expect((await patch(`/rfis/${rfi.body.number}`, 'owner', { status: 'awaiting_response' })).body).toMatchObject({ status: 'awaiting_response', resolvedAt: null, resolvedNote: null })
  })

  it('checks what is sent', async () => {
    expect((await post('/bids', 'owner', { title: ' ', clientName: 'A', amount: 5 })).status).toBe(400)
    expect((await post('/bids', 'owner', { title: 'A', clientName: 'A', amount: -5 })).status).toBe(400)
    expect((await post('/bids', 'owner', { title: 'A', clientName: 'A', amount: 5, dueDate: '2030-02-30' })).status).toBe(400)
    expect((await post('/bids', 'owner', { title: 'A', clientName: 'A', amount: 5, winPercent: 150 })).status).toBe(400)
    expect((await post('/bids', 'owner', { title: 'A', clientName: 'A', amount: 5, status: 'won' })).status).toBe(400)
    expect((await post('/rfis', 'owner', { title: 'A', clientName: 'A', projectName: 'P', priority: 'urgent' })).status).toBe(400)
    expect((await post('/rfis', 'owner', { title: 'A', clientName: 'A', projectName: 'P', linkedBidNumber: 999 })).status).toBe(404)
    expect((await patch('/bids/999', 'owner', { status: 'lost' })).status).toBe(404)
  })

  it('keeps companies apart and lets only people with sales rights change anything', async () => {
    expect((await list('employee')).status).toBe(403)
    expect((await post('/bids', 'employee', { title: 'Nope', clientName: 'A', amount: 5 })).status).toBe(403)
    const theirs = await list('boss', other)
    expect(theirs.body.bids).toHaveLength(1)
    expect((await patch('/bids/2', 'boss', { status: 'lost' }, other)).status).toBe(404)
  })
})
