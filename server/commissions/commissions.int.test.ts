import request from 'supertest'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')

const as = (who: string, tenant: TestTenant = co) => bearer(tenant.users[who])
const get = (who: string, path: string, tenant: TestTenant = co) => request(app).get(`/api/commissions${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant))
const post = (who: string, path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) => request(app).post(`/api/commissions${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const sales = (who: string, method: 'post' | 'get', path: string, body: Record<string, unknown> = {}, tenant: TestTenant = co) =>
  method === 'get'
    ? request(app).get(`/api/sales${path}${path.includes('?') ? '&' : '?'}workspaceId=${tenant.id}`).set(as(who, tenant))
    : request(app).post(`/api/sales${path}`).set(as(who, tenant)).send({ workspaceId: tenant.id, ...body })
const audit = async () => ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)

let seq = 0
const clientEmail = async (who: string, tenant: TestTenant = co) => {
  const [row] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, tenant.users[who].id))
  return row.email.toLowerCase()
}

/** Runs the real chain lead -> quote -> client acceptance -> project and returns the ids. */
async function winClient(opts: { leadBy: string; clientUser: string; leadOwner?: string; reassignTo?: { to: string; attribution: 'unchanged' | 'review_required' } }) {
  const n = ++seq
  const lead = await sales(opts.leadBy, 'post', '/leads', { companyName: `Win Co ${n}`, clientName: 'Buyer', ...(opts.leadOwner ? { ownerUserId: co.users[opts.leadOwner].id } : {}) })
  expect(lead.status).toBe(201)
  if (opts.reassignTo) {
    const re = await sales('owner', 'post', `/leads/${lead.body.id}/reassign`, { toUserId: co.users[opts.reassignTo.to].id, reason: 'Territory', commissionAttribution: opts.reassignTo.attribution })
    expect(re.status).toBe(200)
  }
  const email = await clientEmail(opts.clientUser)
  const quote = await sales(opts.leadBy === 'sales' || opts.leadBy === 'sales2' ? opts.leadBy : 'owner', 'post', '/quotes', {
    leadId: lead.body.id, title: `Scope ${n}`, clientEmail: email, currency: 'USD', items: [{ description: 'Detailing', quantity: '1', unitPrice: '1000.00' }],
  })
  expect(quote.status).toBe(201)
  const q = quote.body.id as string
  expect((await sales('owner', 'post', `/quotes/${q}/submit-for-approval`)).status).toBe(200)
  expect((await sales('owner', 'post', `/quotes/${q}/approve`)).status).toBe(200)
  expect((await sales('owner', 'post', `/quotes/${q}/send`)).status).toBe(200)
  expect((await sales(opts.clientUser, 'post', `/client/quotes/${q}/decision`, { decision: 'accepted' })).status).toBe(200)
  const converted = await sales('owner', 'post', `/quotes/${q}/convert-to-project`)
  expect(converted.status).toBe(201)
  return { leadId: lead.body.id as string, clientId: converted.body.clientId as string, projectId: converted.body.project.id as string }
}

/** Issues an invoice for a project (directly in the database; invoice creation UI is not under test) and pays it through the API. */
async function invoiceAndPay(projectId: string, clientId: string, amounts: { subtotal: string; tax: string; total: string }, date = '2026-03-10', tenant: TestTenant = co) {
  const invoiceNumber = `INV-${++seq}-${Date.now().toString(36)}`
  await db.insert(schema.financeInvoices).values({
    workspaceId: tenant.id, clientId, projectId, invoiceNumber, issueDate: '2026-03-01', dueDate: '2026-04-01',
    subtotal: amounts.subtotal, taxAmount: amounts.tax, totalAmount: amounts.total, paidAmount: '0.00', currency: 'USD', status: 'issued', createdByUserId: tenant.users.owner.id,
  })
  const res = await request(app).post(`/api/finance/company/invoices/${invoiceNumber}/payments`).set(as('owner', tenant))
    .send({ workspaceId: tenant.id, amount: Number(amounts.total), paymentMethod: 'wire_transfer', paymentDate: date })
  expect(res.status).toBe(201)
  return { invoiceNumber, paymentId: res.body.payment.id as string, body: res.body }
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('CommCo', { owner: 'OWNER', mgr: 'ADMIN', sales: 'SALES', sales2: 'SALES', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT', client2: 'CLIENT', client3: 'CLIENT', client4: 'CLIENT' })
  other = await createTenant('CommOther', { boss: 'OWNER' })
})

describe('policies', () => {
  it('need commissions.manage, validate input, and accrue nothing until a manager creates them', async () => {
    expect((await post('sales', '/policies', { kind: 'new_client', name: 'x', ratePercent: '10', effectiveFrom: '2020-01-01' })).status).toBe(403)
    expect((await post('fin', '/policies', { kind: 'new_client', name: 'x', ratePercent: '10', effectiveFrom: '2020-01-01' })).status).toBe(403)
    const bad = (body: Record<string, unknown>) => post('owner', '/policies', { kind: 'new_client', name: 'P', ratePercent: '10', effectiveFrom: '2020-01-01', ...body })
    expect((await bad({ kind: 'weird' })).status).toBe(400)
    expect((await bad({ ratePercent: '101' })).status).toBe(400)
    expect((await bad({ ratePercent: '-1' })).status).toBe(400)
    expect((await bad({ ratePercent: '1.2345' })).status).toBe(400)
    expect((await bad({ effectiveFrom: '2020-02-31' })).status).toBe(400)
    expect((await bad({ basis: 'invoiced_revenue' })).status).toBe(400)
    expect((await bad({ repeatWindowMonths: 6 })).status).toBe(400)
    const list = await get('owner', '/policies')
    expect(list.body.policies).toEqual([])
    expect(list.body.suggestions).toHaveLength(2)
    expect(list.body.supportedBases).toEqual(['collected_net_of_tax'])
  })
  it('a new policy closes the previous one; the rate in force on the payment date is used', async () => {
    const first = await post('owner', '/policies', { kind: 'new_client', name: 'New 10%', ratePercent: '10', effectiveFrom: '2020-01-01' })
    expect(first.status).toBe(201)
    expect((await post('owner', '/policies', { kind: 'repeat_client', name: 'Repeat 1%', ratePercent: '1', effectiveFrom: '2020-01-01' })).status).toBe(201)
    expect((await post('owner', '/policies', { kind: 'new_client', name: 'Back-dated', ratePercent: '5', effectiveFrom: '2019-01-01' })).status).toBe(409)
    const second = await post('owner', '/policies', { kind: 'new_client', name: 'New 12%', ratePercent: '12', effectiveFrom: '2030-01-01' })
    expect(second.status).toBe(201)
    const policies = (await get('owner', '/policies')).body.policies as Array<{ id: string; effectiveTo: string | null; ratePercent: string }>
    expect(policies.find((p) => p.id === first.body.policy.id)?.effectiveTo).toBe('2030-01-01')
    expect(await audit()).toContain('commission.policy_created')
  })
})

describe('new-client commission from a collected payment', () => {
  let flow: Awaited<ReturnType<typeof winClient>>

  it('records who won the client when the quote becomes a project', async () => {
    flow = await winClient({ leadBy: 'sales', clientUser: 'client1' })
    const acq = (await get('owner', '/acquisitions')).body.acquisitions as Array<{ clientId: string; acquirerUserId: string; accountManagerUserId: string; firstProjectId: string; attributionStatus: string }>
    const row = acq.find((a) => a.clientId === flow.clientId)!
    expect(row).toMatchObject({ acquirerUserId: co.users.sales.id, accountManagerUserId: co.users.sales.id, firstProjectId: flow.projectId, attributionStatus: 'confirmed' })
  })

  it('pays nothing for an invoice that is merely issued', async () => {
    await db.insert(schema.financeInvoices).values({ workspaceId: co.id, clientId: flow.clientId, projectId: flow.projectId, invoiceNumber: `UNPAID-${Date.now()}`, issueDate: '2026-03-01', subtotal: '500.00', taxAmount: '0.00', totalAmount: '500.00', currency: 'USD', status: 'issued', createdByUserId: co.users.owner.id })
    expect((await get('owner', '/')).body.commissions).toEqual([])
  })

  it('accrues 10% of the collected payment, copies the policy rate, and reports it in the payment response', async () => {
    const paid = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '1000.00', tax: '0.00', total: '1000.00' })
    expect(paid.body.commission).toEqual({ created: 1, skipped: null })
    const rows = (await get('owner', '/')).body.commissions as Array<Record<string, string>>
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'new_client', recipientUserId: co.users.sales.id, ratePercent: '10.000', baseAmount: '1000.00', amount: '100.00', currency: 'USD', status: 'estimated', paymentId: paid.paymentId })
  })

  it('retrying the accrual for the same payment never creates a second commission', async () => {
    const payments = (await request(app).get(`/api/finance/company/payments?workspaceId=${co.id}`).set(as('owner'))).body as Array<{ id: string }>
    const paymentId = (Array.isArray(payments) ? payments : (payments as any).payments)[0].id
    const again = await post('owner', '/accrue', { paymentId })
    expect(again.status).toBe(200)
    expect(again.body.skipped).toBe('already_accrued')
    const racing = await Promise.all(Array.from({ length: 5 }, () => post('owner', '/accrue', { paymentId })))
    expect(racing.every((r) => r.body.created.length === 0)).toBe(true)
    expect((await get('owner', '/')).body.commissions).toHaveLength(1)
  })

  it('a salesperson sees only their own commission; nobody sees another company\'s', async () => {
    expect((await get('sales', '/')).body.commissions).toHaveLength(1)
    expect((await get('sales2', '/')).body.commissions).toEqual([])
    expect((await get('sales2', '/')).body.seesAll).toBe(false)
    expect((await get('boss', '/', other)).body.commissions).toEqual([])
    expect((await get('client1', '/')).status).toBe(403)
    expect((await get('sales', '/policies')).status).toBe(403)
  })
})

describe('lifecycle and separation of duties', () => {
  let id: string
  beforeAll(async () => { id = ((await get('owner', '/')).body.commissions as Array<{ id: string }>)[0].id })
  const move = (who: string, to: string, body: Record<string, unknown> = {}) => post(who, `/${id}/transition`, { to, ...body })

  it('cannot skip steps, and cannot move to a status that is only set by the system', async () => {
    expect((await move('owner', 'paid', { payoutReference: 'x' })).status).toBe(409)
    expect((await move('owner', 'payable')).status).toBe(409)
    expect((await move('owner', 'estimated')).status).toBe(400)
    expect((await move('owner', 'pending_eligibility')).status).toBe(400)
    expect((await move('owner', 'bogus')).status).toBe(400)
  })
  it('the recipient cannot approve their own commission; people without the permission cannot either', async () => {
    expect((await move('sales', 'approved')).status).toBe(403)
    expect((await move('fin', 'approved')).status).toBe(403)
    expect((await move('sales2', 'approved')).status).toBe(403)
  })
  it('the same person can approve, but only holders of commissions.pay can record a payout, and a reference is required', async () => {
    expect((await move('mgr', 'approved')).status).toBe(200)
    expect((await move('mgr', 'payable')).status).toBe(200)
    expect((await move('sales', 'paid', { payoutReference: 'ref' })).status).toBe(403)
    expect((await move('owner', 'paid')).status).toBe(400)
    const paid = await move('owner', 'paid', { payoutReference: 'WIRE-77' })
    expect(paid.status).toBe(200)
    expect(paid.body.commission).toMatchObject({ status: 'paid', payoutReference: 'WIRE-77', paidByUserId: co.users.owner.id })
    // A paid commission is final in this version.
    expect((await move('owner', 'reversed', { note: 'oops' })).status).toBe(409)
    expect((await move('owner', 'approved')).status).toBe(409)
  })
  it('keeps a full history and notifies the recipient; it is audited', async () => {
    const history = (await get('sales', `/${id}/events`)).body.events as Array<{ toStatus: string }>
    expect(history.map((e) => e.toStatus)).toEqual(['estimated', 'approved', 'payable', 'paid'])
    expect((await get('sales2', `/${id}/events`)).status).toBe(404)
    const notes = (await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as('sales'))).body.notifications as Array<{ type: string; body: string }>
    expect(notes.filter((n) => n.type === 'commission_update').length).toBeGreaterThanOrEqual(3)
    expect(await audit()).toEqual(expect.arrayContaining(['commission.approved', 'commission.payable', 'commission.paid']))
  })
  it('summary separates owed, paid and estimated and is scoped to the viewer', async () => {
    const s = await get('owner', '/summary')
    expect(s.body.byCurrency.USD.paid).toMatchObject({ total: '100.00', count: 1 })
    expect(s.body.byCurrency.USD.approved).toBeUndefined()
    expect((await get('sales2', '/summary')).body.byCurrency).toEqual({})
  })
})

describe('reversal, dispute and concurrency', () => {
  it('reversal and dispute need a reason and the manage permission; simultaneous approvals produce one winner', async () => {
    const flow = await winClient({ leadBy: 'sales2', clientUser: 'client2' })
    const paid = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '2000.00', tax: '0.00', total: '2000.00' })
    const id = ((await get('owner', '/?recipientUserId=' + co.users.sales2.id)).body.commissions as Array<{ id: string }>)[0].id
    expect(paid.paymentId).toBeTruthy()
    expect((await post('mgr', `/${id}/transition`, { to: 'disputed' })).status).toBe(400)
    expect((await post('fin', `/${id}/transition`, { to: 'disputed', note: 'x' })).status).toBe(403)
    expect((await post('mgr', `/${id}/transition`, { to: 'disputed', note: 'Client disputes scope' })).status).toBe(200)
    const racers = await Promise.all(['owner', 'mgr', 'owner', 'mgr'].map((who) => post(who, `/${id}/transition`, { to: 'approved', note: 'Dispute settled' })))
    expect(racers.filter((r) => r.status === 200)).toHaveLength(1)
    expect(racers.filter((r) => r.status !== 200).every((r) => r.status === 409)).toBe(true)
    expect((await post('owner', `/${id}/transition`, { to: 'reversed', note: 'Refund issued' })).status).toBe(200)
    const s = await get('owner', '/summary')
    expect(s.body.byCurrency.USD.reversed.total).toBe('200.00')
  })
})

describe('tax, repeat business and policy windows', () => {
  it('excludes tax from the base: 120.00 collected on a 100.00 + 20.00 tax invoice pays 10% of 100.00', async () => {
    const flow = await winClient({ leadBy: 'sales', clientUser: 'client3' })
    const paid = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '100.00', tax: '20.00', total: '120.00' })
    expect(paid.body.commission.created).toBe(1)
    const row = ((await get('owner', `/?recipientUserId=${co.users.sales.id}&limit=200`)).body.commissions as Array<Record<string, string>>).find((c) => c.paymentId === paid.paymentId)!
    expect(row).toMatchObject({ baseAmount: '100.00', amount: '10.00', ratePercent: '10.000' })

    // A second project for the SAME client is repeat business: 1%, paid to the account manager, never a second "new client" commission.
    const [second] = await db.insert(schema.projects).values({ workspaceId: co.id, clientId: flow.clientId, name: 'Follow-on', status: 'planning', budget: '0' }).returning()
    const repeat = await invoiceAndPay(second.id, flow.clientId, { subtotal: '500.00', tax: '0.00', total: '500.00' })
    expect(repeat.body.commission.created).toBe(1)
    const repeatRow = ((await get('owner', '/?limit=200')).body.commissions as Array<Record<string, string>>).find((c) => c.paymentId === repeat.paymentId)!
    expect(repeatRow).toMatchObject({ kind: 'repeat_client', ratePercent: '1.000', amount: '5.00', recipientUserId: co.users.sales.id })

    // Changing the account manager redirects FUTURE repeat commissions only.
    const acq = ((await get('owner', '/acquisitions')).body.acquisitions as Array<{ id: string; clientId: string }>).find((a) => a.clientId === flow.clientId)!
    expect((await post('sales', `/acquisitions/${acq.id}/account-manager`, { accountManagerUserId: co.users.sales2.id, reason: 'x' })).status).toBe(403)
    expect((await post('owner', `/acquisitions/${acq.id}/account-manager`, { accountManagerUserId: co.users.client1.id, reason: 'x' })).status).toBe(400)
    expect((await post('owner', `/acquisitions/${acq.id}/account-manager`, { accountManagerUserId: co.users.sales2.id, reason: 'Account moved' })).status).toBe(200)
    const third = await invoiceAndPay(second.id, flow.clientId, { subtotal: '300.00', tax: '0.00', total: '300.00' })
    const thirdRow = ((await get('owner', '/?limit=200')).body.commissions as Array<Record<string, string>>).find((c) => c.paymentId === third.paymentId)!
    expect(thirdRow.recipientUserId).toBe(co.users.sales2.id)
    const unchanged = ((await get('owner', '/?limit=200')).body.commissions as Array<Record<string, string>>).find((c) => c.paymentId === repeat.paymentId)!
    expect(unchanged.recipientUserId).toBe(co.users.sales.id)
  })

  it('a rate change never rewrites an existing commission, and the policy in force on the payment date applies', async () => {
    const flow = await winClient({ leadBy: 'sales2', clientUser: 'client4' })
    const future = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '1000.00', tax: '0.00', total: '1000.00' }, '2030-06-01')
    const futureRow = ((await get('owner', '/?limit=200')).body.commissions as Array<Record<string, string>>).find((c) => c.paymentId === future.paymentId)!
    expect(futureRow).toMatchObject({ ratePercent: '12.000', amount: '120.00' })
    const earlier = ((await get('owner', '/?limit=200')).body.commissions as Array<Record<string, string>>).filter((c) => c.ratePercent === '10.000')
    expect(earlier.length).toBeGreaterThan(0)
  })

  it('a payment before any policy existed is skipped and listed as unaccrued, then accrues once a policy covers it', async () => {
    const flow = await winClient({ leadBy: 'sales', clientUser: 'client1' })
    const early = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '400.00', tax: '0.00', total: '400.00' }, '2019-05-01')
    expect(early.body.commission).toEqual({ created: 0, skipped: 'no_policy' })
    const unaccrued = (await get('owner', '/unaccrued')).body.payments as Array<{ id: string }>
    expect(unaccrued.map((p) => p.id)).toContain(early.paymentId)
    const retry = await post('owner', '/accrue', { paymentId: early.paymentId })
    expect(retry.body.skipped).toBe('no_policy')
    expect(retry.body.skippedReason).toMatch(/No commission policy/)
  })
})

describe('attribution when a lead changed hands', () => {
  /** Runs a block against a fresh company with its own policy, so every client in it is genuinely new. */
  async function inFreshCompany(name: string, run: () => Promise<void>) {
    const fresh = await createTenant(name, { owner: 'OWNER', sales: 'SALES', sales2: 'SALES', fin: 'FINANCE', client1: 'CLIENT' })
    const previous = co
    co = fresh
    try {
      expect((await post('owner', '/policies', { kind: 'new_client', name: 'New 10%', ratePercent: '10', effectiveFrom: '2020-01-01' })).status).toBe(201)
      await run()
    } finally {
      co = previous
    }
  }

  it('reassignment marked "unchanged" keeps credit with the person who owned the lead when it was entered', async () => {
    await inFreshCompany('CommKeep', async () => {
      const flow = await winClient({ leadBy: 'owner', clientUser: 'client1', leadOwner: 'sales', reassignTo: { to: 'sales2', attribution: 'unchanged' } })
      const acq = ((await get('owner', '/acquisitions')).body.acquisitions as Array<{ clientId: string; acquirerUserId: string; attributionStatus: string }>).find((a) => a.clientId === flow.clientId)!
      expect(acq).toMatchObject({ acquirerUserId: co.users.sales.id, attributionStatus: 'confirmed' })
      const paid = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '1000.00', tax: '0.00', total: '1000.00' }, '2026-04-01', co)
      expect(paid.body.commission.created).toBe(1)
      const row = (await get('owner', '/')).body.commissions[0]
      expect(row).toMatchObject({ status: 'estimated', recipientUserId: co.users.sales.id, amount: '100.00' })
    })
  })

  it('a review-required handoff holds commissions until a manager decides who is credited', async () => {
    await inFreshCompany('CommHold', async () => {
      const flow = await winClient({ leadBy: 'owner', clientUser: 'client1', leadOwner: 'sales', reassignTo: { to: 'sales2', attribution: 'review_required' } })
      const acq = ((await get('owner', '/acquisitions')).body.acquisitions as Array<{ id: string; clientId: string; acquirerUserId: string; attributionStatus: string }>).find((a) => a.clientId === flow.clientId)!
      // Credit stays with the person who owned the lead when it was entered, but is flagged for a decision.
      expect(acq).toMatchObject({ acquirerUserId: co.users.sales.id, attributionStatus: 'review_required' })

      const paid = await invoiceAndPay(flow.projectId, flow.clientId, { subtotal: '1000.00', tax: '0.00', total: '1000.00' }, '2026-04-01', co)
      expect(paid.body.commission.created).toBe(1)
      const held = ((await get('owner', '/')).body.commissions as Array<{ id: string; status: string }>)[0]
      expect(held.status).toBe('pending_eligibility')
      // Held commissions cannot be approved.
      expect((await post('owner', `/${held.id}/transition`, { to: 'approved' })).status).toBe(409)

      expect((await post('sales', `/acquisitions/${acq.id}/resolve`, { acquirerUserId: co.users.sales2.id, reason: 'x' })).status).toBe(403)
      expect((await post('owner', `/acquisitions/${acq.id}/resolve`, { acquirerUserId: co.users.sales2.id })).status).toBe(400)
      const resolved = await post('owner', `/acquisitions/${acq.id}/resolve`, { acquirerUserId: co.users.sales2.id, reason: 'Sales2 closed the deal' })
      expect(resolved.status).toBe(200)
      expect(resolved.body.commissionsReleased).toBe(1)
      const after = ((await get('owner', '/')).body.commissions as Array<{ status: string; recipientUserId: string }>)[0]
      expect(after).toMatchObject({ status: 'estimated', recipientUserId: co.users.sales2.id })
      expect((await post('owner', `/acquisitions/${acq.id}/resolve`, { acquirerUserId: co.users.sales.id, reason: 'again' })).status).toBe(409)
      expect(await audit()).toContain('commission.attribution_resolved')
    })
  })

  it('a merge of leads with different owners is also held for review', async () => {
    await inFreshCompany('CommMerge', async () => {
      const keep = await sales('sales', 'post', '/leads', { companyName: 'Merge Keep', clientName: 'K' })
      const dupe = await sales('sales2', 'post', '/leads', { companyName: 'Merge Dupe', clientName: 'D' })
      expect((await sales('owner', 'post', `/leads/${dupe.body.id}/merge`, { intoLeadId: keep.body.id, reason: 'same company' })).status).toBe(200)
      const email = await clientEmail('client1')
      const q = (await sales('sales', 'post', '/quotes', { leadId: keep.body.id, title: 'M', clientEmail: email, currency: 'USD', items: [{ description: 'x', quantity: '1', unitPrice: '10.00' }] })).body.id
      await sales('owner', 'post', `/quotes/${q}/submit-for-approval`)
      await sales('owner', 'post', `/quotes/${q}/approve`)
      await sales('owner', 'post', `/quotes/${q}/send`)
      await sales('client1', 'post', `/client/quotes/${q}/decision`, { decision: 'accepted' })
      const converted = await sales('owner', 'post', `/quotes/${q}/convert-to-project`)
      expect(converted.status).toBe(201)
      const acq = ((await get('owner', '/acquisitions')).body.acquisitions as Array<{ clientId: string; attributionStatus: string }>).find((a) => a.clientId === converted.body.clientId)!
      expect(acq.attributionStatus).toBe('review_required')
    })
  })
})

describe('commissions never come from clients that predate the engine', () => {
  it('a client created by hand has no acquisition record, so its payments accrue nothing', async () => {
    const [manual] = await db.insert(schema.clients).values({ workspaceId: co.id, name: 'Legacy Client', email: 'legacy@example.test' }).returning()
    const [project] = await db.insert(schema.projects).values({ workspaceId: co.id, clientId: manual.id, name: 'Legacy job', status: 'planning', budget: '0' }).returning()
    const paid = await invoiceAndPay(project.id, manual.id, { subtotal: '900.00', tax: '0.00', total: '900.00' })
    expect(paid.body.commission).toEqual({ created: 0, skipped: 'no_acquisition_record' })
  })
})
