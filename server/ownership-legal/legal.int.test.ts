import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

/** Legal documents kept as versions, and agreements that move from a draft through approval and signature to being in force. */
let app: import('express').Express
let co: TestTenant
let other: TestTenant
let docId = ''
let agreementId = ''

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const base = (t: TestTenant = co) => `/api/ownership-legal/${t.id}`
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`${base(t)}${path}`).set(as(who, t))
const send = (method: 'post' | 'patch' | 'delete', who: string, path: string, body: object = {}, t: TestTenant = co) => request(app)[method](`${base(t)}${path}`).set(as(who, t)).send(body)
const upload = (who: string, path: string, content: string, name: string, extra: Record<string, string> = {}, t: TestTenant = co) =>
  request(app).post(`${base(t)}${path}`).set(as(who, t)).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(name)).set(extra).send(Buffer.from(content))

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LegalCo', { owner: 'OWNER', boss2: 'ADMIN', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('LegalOther', { boss: 'OWNER' })
})

describe('legal documents', () => {
  it('creates a document and keeps every uploaded version', async () => {
    const created = await send('post', 'owner', '/legal-documents', { title: 'Operating agreement', documentType: 'Operating agreement' })
    expect(created.status).toBe(201)
    docId = created.body.document.id
    expect((await upload('ann', `/legal-documents/${docId}/versions`, 'x', 'oa.pdf')).status).toBe(403)
    const v1 = await upload('owner', `/legal-documents/${docId}/versions`, 'FIRST DRAFT', 'oa-v1.pdf', { 'X-Version-Label': 'Draft 1' })
    expect(v1.status, JSON.stringify(v1.body)).toBe(201)
    const v2 = await upload('owner', `/legal-documents/${docId}/versions`, 'SIGNED COPY', 'oa-v2.pdf')
    expect(v2.status).toBe(201)
    expect(v2.body.version.label).toBe('v2')
    expect((await upload('owner', `/legal-documents/${docId}/versions`, 'again', 'oa-v3.pdf', { 'X-Version-Label': 'Draft 1' })).status).toBe(409)
    expect((await upload('owner', `/legal-documents/${docId}/versions`, 'x', 'virus.exe')).status).toBe(400)
    const detail = (await get('owner', `/legal-documents/${docId}`)).body
    expect(detail.versions.map((v: { versionLabel: string; status: string }) => [v.versionLabel, v.status])).toEqual([['Draft 1', 'superseded'], ['v2', 'active']])
    expect(detail.document.currentVersionId).toBe(v2.body.version.id)
    // The old version is still there, byte for byte.
    const old = await get('owner', `/legal-documents/${docId}/versions/${detail.versions[0].id}/download`)
    expect(old.status).toBe(200)
    expect(Buffer.from(old.body).toString() || old.text).toContain('FIRST DRAFT')
  })
  it('keeps documents from people outside the company and from clients', async () => {
    const detail = (await get('owner', `/legal-documents/${docId}`)).body
    const versionId = detail.versions[0].id
    expect((await get('client1', `/legal-documents/${docId}/versions/${versionId}/download`)).status).toBe(403)
    expect((await request(app).get(`${base(co)}/legal-documents/${docId}/versions/${versionId}/download`).set(as('boss', other))).status).toBe(403)
    expect((await get('boss', `/legal-documents/${docId}/versions/${versionId}/download`, other)).status).toBe(404) // another company's id looks like it does not exist
  })
  it('edits document details with checks', async () => {
    expect((await send('patch', 'owner', `/legal-documents/${docId}`, { status: 'weird' })).status).toBe(400)
    expect((await send('patch', 'owner', `/legal-documents/${docId}`, { effectiveDate: '2026-05-01', expirationDate: '2026-04-01' })).status).toBe(400)
    expect((await send('patch', 'owner', `/legal-documents/${docId}`, { effectiveDate: '2026-02-31' })).status).toBe(400)
    expect((await send('patch', 'owner', `/legal-documents/${docId}`, { status: 'active', expirationDate: '2099-01-01' })).status).toBe(200)
    expect((await send('patch', 'ann', `/legal-documents/${docId}`, { status: 'archived' })).status).toBe(403)
  })
})

describe('agreements', () => {
  it('goes from draft to in force: parties, approval by everyone named, signatures, activation', async () => {
    const created = await send('post', 'owner', '/agreements', { title: 'Partner agreement', agreementType: 'Partner agreement', documentId: docId })
    expect(created.status).toBe(201)
    agreementId = created.body.agreement.id
    const A = `/agreements/${agreementId}`
    // Not yet: no parties.
    const ids = [co.users.owner.id, co.users.boss2.id]
    expect((await send('post', 'owner', `${A}/request-approval`, { approverUserIds: ids })).status).toBe(409)
    expect((await send('post', 'owner', `${A}/parties`, { partyName: '' })).status).toBe(400)
    const party = await send('post', 'owner', `${A}/parties`, { partyName: 'Acme Partners Ltd', role: 'counterparty' })
    expect(party.status).toBe(201)
    await send('post', 'owner', `${A}/parties`, { partyName: 'LegalCo', role: 'company', userId: co.users.owner.id })
    // Approvers must be owners or administrators.
    expect((await send('post', 'owner', `${A}/request-approval`, { approverUserIds: [co.users.ann.id] })).status).toBe(400)
    expect((await send('post', 'owner', `${A}/request-approval`, { approverUserIds: [] })).status).toBe(400)
    expect((await send('post', 'owner', `${A}/request-approval`, { approverUserIds: ids })).body.status).toBe('pending_approval')
    // A sent agreement is fixed.
    expect((await send('patch', 'owner', A, { title: 'Changed' })).status).toBe(409)
    expect((await send('post', 'owner', `${A}/parties`, { partyName: 'Late addition' })).status).toBe(409)
    // Only the named approvers decide, each once.
    expect((await send('post', 'ann', `${A}/decide`, { decision: 'approved' })).status).toBe(403)
    expect((await send('post', 'owner', `${A}/decide`, { decision: 'maybe' })).status).toBe(400)
    expect((await send('post', 'owner', `${A}/decide`, { decision: 'approved' })).body.status).toBe('pending_approval')
    expect((await send('post', 'owner', `${A}/decide`, { decision: 'approved' })).status).toBe(409)
    expect((await send('post', 'boss2', `${A}/decide`, { decision: 'approved' })).body.status).toBe('approved')
    // Signatures: named only after approval; recorded with a reference.
    const s1 = await send('post', 'owner', `${A}/signatures`, { signerName: 'Pat Partner' })
    const s2 = await send('post', 'owner', `${A}/signatures`, { signerName: 'Sam Owner', signerUserId: co.users.owner.id })
    expect(s1.status).toBe(201)
    expect((await get('owner', `${A}/detail`)).body.agreement.status).toBe('awaiting_signature')
    expect((await send('post', 'owner', `${A}/signatures/${s1.body.id}/sign`, { provider: 'manual' })).status).toBe(400)
    expect((await send('post', 'owner', `${A}/signatures/${s1.body.id}/sign`, { provider: 'pigeon', reference: 'x' })).status).toBe(400)
    expect((await send('post', 'owner', `${A}/signatures/${s1.body.id}/sign`, { provider: 'docusign', reference: 'ENV-123' })).body.status).toBe('awaiting_signature')
    expect((await send('post', 'owner', `${A}/signatures/${s1.body.id}/sign`, { provider: 'docusign', reference: 'ENV-123' })).status).toBe(409)
    expect((await send('post', 'owner', `${A}/activate`)).status).toBe(409)
    expect((await send('post', 'owner', `${A}/signatures/${s2.body.id}/sign`, { provider: 'manual', reference: 'Wet-ink copy in the safe, folder 7' })).body.status).toBe('signed')
    const detail = (await get('owner', `${A}/detail`)).body
    expect(detail.agreement.signedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(detail.signatures.every((s: { status: string }) => s.status === 'signed')).toBe(true)
    expect(detail.approvals.map((a: { name: string; status: string }) => a.status)).toEqual(['approved', 'approved'])
    expect((await send('post', 'owner', `${A}/activate`)).body.status).toBe('active')
    expect((await send('post', 'owner', `${A}/terminate`)).status).toBe(400)
    expect((await send('post', 'owner', `${A}/terminate`, { reason: 'Partner left' })).body.status).toBe('terminated')
    expect((await send('post', 'owner', `${A}/activate`)).status).toBe(409)
  })
  it('sends a rejected agreement back with the reason, and it can be fixed and sent again', async () => {
    const a = (await send('post', 'owner', '/agreements', { title: 'Lease', agreementType: 'Lease' })).body.agreement.id
    await send('post', 'owner', `/agreements/${a}/parties`, { partyName: 'Landlord Inc' })
    await send('post', 'owner', `/agreements/${a}/request-approval`, { approverUserIds: [co.users.boss2.id] })
    expect((await send('post', 'boss2', `/agreements/${a}/decide`, { decision: 'rejected' })).status).toBe(400)
    expect((await send('post', 'boss2', `/agreements/${a}/decide`, { decision: 'rejected', comments: 'Rent is wrong' })).body.status).toBe('rejected')
    expect((await send('patch', 'owner', `/agreements/${a}`, { title: 'Lease (corrected)' })).status).toBe(200)
    expect((await send('post', 'owner', `/agreements/${a}/request-approval`, { approverUserIds: [co.users.boss2.id] })).body.status).toBe('pending_approval')
    expect((await get('owner', `/agreements/${a}/detail`)).body.approvals).toHaveLength(1)
  })
  it('keeps everything confidential and tenant-bound', async () => {
    expect((await get('ann', `/agreements/${agreementId}/detail`)).status).toBe(403)
    expect((await get('client1', `/agreements/${agreementId}/detail`)).status).toBe(403)
    expect((await get('boss', `/agreements/${agreementId}/detail`, other)).status).toBe(404)
    expect((await send('post', 'boss', `/agreements/${agreementId}/terminate`, { reason: 'x' }, other)).status).toBe(404)
  })
})

describe('legal history', () => {
  it('records who did what, newest first, for owners and managers only', async () => {
    const h = (await get('owner', '/legal-history')).body.history as Array<{ action: string; actor: string | null }>
    expect(h.length).toBeGreaterThan(10)
    expect(h.map((x) => x.action)).toEqual(expect.arrayContaining(['document.version_uploaded', 'agreement.approval_requested', 'agreement.signature_recorded', 'agreement.terminate']))
    expect(h[0].actor).toBeTruthy()
    expect((await get('ann', '/legal-history')).status).toBe(403)
    expect((await get('owner', '/legal-people')).body.people.length).toBeGreaterThanOrEqual(2)
  })
})
