import request from 'supertest'
import { and, asc, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let legacy: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let svc: typeof import('./service')
let scanners: typeof import('../jobs/scanners')
let account: string

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const id = (who: string) => co.users[who].id
const loans = {
  get: (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/loans${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t)),
  post: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).post(`/api/loans${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
  put: (who: string, path: string, body: object = {}, t: TestTenant = co) => request(app).put(`/api/loans${path}`).set(as(who, t)).send({ workspaceId: t.id, ...body }),
}
const apply = (who: string, amount: number, months: number, t: TestTenant = co) => request(app).post('/api/finance/company/loan-applications').set(as(who, t)).send({ workspaceId: t.id, requestedAmount: amount, requestedTermMonths: months, purpose: 'Home repair' })
const decide = (who: string, requestId: string, decision = 'approve', comment?: string) => request(app).post(`/api/approvals/requests/${requestId}/decide`).set(as(who)).send({ workspaceId: co.id, decision, comment })
const repay = (loanId: string, amount: number, key?: string, t: TestTenant = co, acct = account) => {
  const r = request(app).post(`/api/finance/company/loans/${loanId}/payments`).set(as('fin', t)).send({ workspaceId: t.id, accountId: acct, amount })
  return key ? r.set('Idempotency-Key', key) : r
}
const settle = async () => {
  await queue.drain(new Date())
  for (let i = 0; i < 40; i++) {
    const busy = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(and(eq(schema.jobs.workspaceId, co.id), eq(schema.jobs.status, 'running'))).limit(1)
    if (!busy.length) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
const newAccount = async (balance: number, t: TestTenant = co) => (await request(app).post('/api/finance/company/accounts').set(as(t === co ? 'owner' : 'owner', t)).send({ workspaceId: t.id, name: `Acct ${Math.random().toString(36).slice(2, 6)}`, openingBalance: balance })).body.id as string
const balance = async (acct: string, t: TestTenant = co) => {
  const res = await request(app).get(`/api/finance/company/accounts?workspaceId=${t.id}`).set(as('owner', t))
  return Number((res.body.accounts ?? res.body).find((a: { id: string }) => a.id === acct).currentBalance)
}
const application = async (appId: string) => (await db.select().from(schema.companyLoanApplications).where(eq(schema.companyLoanApplications.id, appId)))[0]
const installments = async (loanId: string, version?: number) => (await db.select().from(schema.companyLoanInstallments).where(eq(schema.companyLoanInstallments.loanId, loanId)).orderBy(asc(schema.companyLoanInstallments.scheduleVersion), asc(schema.companyLoanInstallments.sequence))).filter((r: { scheduleVersion: number }) => version === undefined || r.scheduleVersion === version)
const loanRow = async (loanId: string) => (await db.select().from(schema.companyLoans).where(eq(schema.companyLoans.id, loanId)))[0]
const notes = async (who: string) => ((await request(app).get(`/api/comms/notifications?workspaceId=${co.id}`).set(as(who))).body.notifications ?? []) as Array<{ title: string; body: string }>

/** Applies, gets two approvals, lets finance choose the account, and returns the created loan. */
async function disbursedLoan(who: string, amount: number, months: number) {
  const a = await apply(who, amount, months)
  expect(a.status, JSON.stringify(a.body)).toBe(201)
  const approvalId = a.body.approvalRequestId as string
  await decide('owner', approvalId); await decide('admin', approvalId)
  await settle()
  const set = await loans.put('fin', `/applications/${a.body.application.id}/account`, { accountId: account })
  expect(set.status, JSON.stringify(set.body)).toBe(200)
  expect(set.body.disbursed).toBe(true)
  const app1 = await application(a.body.application.id)
  return { applicationId: a.body.application.id as string, approvalId, loanId: app1.companyLoanId as string }
}

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  svc = await import('./service')
  scanners = await import('../jobs/scanners')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LoanGovCo', { owner: 'OWNER', admin: 'ADMIN', fin: 'FINANCE', vet: 'EMPLOYEE', rookie: 'EMPLOYEE', peer: 'EMPLOYEE' })
  legacy = await createTenant('LoanLegacyCo', { owner: 'OWNER', worker: 'EMPLOYEE' })
  other = await createTenant('LoanOtherCo', { boss: 'OWNER' })
  const hired = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)
  for (const [t, label, days] of [[co, 'vet', 100], [co, 'rookie', 1], [co, 'peer', 100], [legacy, 'worker', 100]] as const) {
    const empId = await createEmployee(t, label, { name: label })
    await db.update(schema.employees).set({ metadata: { hireDate: hired(days), monthlyGross: 3000 } }).where(eq(schema.employees.id, empId))
  }
  for (const t of [co, legacy]) {
    const res = await request(app).put('/api/finance/company/loan-eligibility/policies/employee').set(as('owner', t)).send({ workspaceId: t.id, minimumTenureDays: 30, maximumLoanAmount: 5000, salaryMultiple: 2, maximumActiveLoans: 5, minimumGapDays: 0, allowAdminOverride: true })
    expect(res.status).toBe(200)
  }
  account = await newAccount(100000)
  const pol = await request(app).post('/api/approvals/policies').set(as('owner')).send({ workspaceId: co.id, requestType: 'loan', name: 'Loans', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [id('owner'), id('admin')], riskClass: 'high' })
  expect(pol.status).toBe(201)
})

describe('schedule arithmetic', () => {
  it('splits the principal exactly in cents, with the remainder on the last installment', () => {
    const rows = svc.buildSchedule('1000.00', 0, 3, '2027-01-31')
    expect(rows.map((r) => r.principalDue)).toEqual(['333.33', '333.33', '333.34'])
    expect(rows.map((r) => r.dueDate)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30'])
    const sum = (list: string[]) => list.reduce((t, v) => t + Math.round(Number(v) * 100), 0)
    for (const [amount, months] of [['100.00', 7], ['0.10', 3], ['99999.99', 120], ['1.00', 1]] as const) {
      const r = svc.buildSchedule(amount, 0, months, '2027-01-01')
      expect(sum(r.map((x) => x.principalDue))).toBe(Math.round(Number(amount) * 100))
      expect(r).toHaveLength(months)
    }
  })
  it('charges interest on the declining balance when a rate is given', () => {
    const rows = svc.buildSchedule('1200.00', 12, 3, '2027-01-01')
    expect(rows.map((r) => r.interestDue)).toEqual(['12.00', '8.00', '4.00'])
    expect(rows.map((r) => r.totalDue)).toEqual(['412.00', '408.00', '404.00'])
  })
  it('refuses nonsense terms and empty balances', () => {
    for (const months of [0, 121, 1.5, -2]) expect(() => svc.buildSchedule('100.00', 0, months, '2027-01-01')).toThrow()
    expect(() => svc.buildSchedule('0.00', 0, 3, '2027-01-01')).toThrow()
  })
})

describe('a company without a loan policy keeps the single-decision flow, now with a schedule', () => {
  it('disburses on a finance decision and creates the installments', async () => {
    const acct = await newAccount(5000, legacy)
    const a = await apply('worker', 900, 3, legacy)
    expect(a.status).toBe(201)
    expect(a.body.approvalRequestId).toBeNull()
    const res = await request(app).patch(`/api/finance/company/loan-applications/${a.body.application.id}/decision`).set(as('owner', legacy)).send({ workspaceId: legacy.id, decision: 'approved', disbursementAccountId: acct, overrideEligibility: true, overrideReason: 'Test' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = await installments(res.body.loan.id)
    expect(rows.map((r: { totalDue: string }) => r.totalDue)).toEqual(['300.00', '300.00', '300.00'])
    expect(await balance(acct, legacy)).toBe(4100)
  })
})

describe('loans decided by the approval engine', () => {
  it('needs two partners; the borrower cannot decide; the old single decision is closed; nothing moves until finance picks the account', async () => {
    const a = await apply('vet', 1000, 4)
    expect(a.status, JSON.stringify(a.body)).toBe(201)
    const approvalId = a.body.approvalRequestId as string
    expect(approvalId).toBeTruthy()
    const appId = a.body.application.id as string
    const legacyDecision = await request(app).patch(`/api/finance/company/loan-applications/${appId}/decision`).set(as('owner')).send({ workspaceId: co.id, decision: 'approved', disbursementAccountId: account, overrideEligibility: true, overrideReason: 'x' })
    expect(legacyDecision.status).toBe(400)
    expect(legacyDecision.body.error).toMatch(/through Approvals/)
    expect((await decide('vet', approvalId)).status).toBe(403)
    expect((await decide('fin', approvalId)).status).toBe(403)
    expect((await decide('owner', approvalId)).body.request.state).toBe('pending')
    const before = await balance(account)
    expect((await decide('admin', approvalId)).body.request.state).toBe('approved')
    await settle()
    expect((await application(appId)).status).toBe('pending')
    expect(await balance(account)).toBe(before)
    expect((await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId)))[0]).toMatchObject({ state: 'approved', executionState: 'failed' })

    expect((await loans.put('vet', `/applications/${appId}/account`, { accountId: account })).status).toBe(403)
    expect((await loans.put('fin', `/applications/${appId}/account`, { accountId: 'nope' })).status).toBe(400)
    const set = await loans.put('fin', `/applications/${appId}/account`, { accountId: account })
    expect(set.body.disbursed).toBe(true)
    expect(await balance(account)).toBe(before - 1000)
    const done = await application(appId)
    expect(done).toMatchObject({ status: 'approved' })
    expect([id('owner'), id('admin')]).toContain(done.decidedByUserId)
    expect((done.eligibilitySnapshot as { overrideEligibility?: boolean }).overrideEligibility).toBe(false)
    const rows = await installments(done.companyLoanId!)
    expect(rows).toHaveLength(4)
    expect(rows.map((r: { principalDue: string }) => r.principalDue)).toEqual(['250.00', '250.00', '250.00', '250.00'])
    expect((await loans.put('fin', `/applications/${appId}/account`, { accountId: account })).status).toBe(409)
    expect(await balance(account)).toBe(before - 1000)
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toEqual(expect.arrayContaining(['approval.submitted', 'approval.approved', 'loan.disbursement_account_chosen', 'loan.disbursed_after_approval', 'approval.executed']))
    expect((await notes('vet')).map((n) => n.title)).toContain('Your loan was approved and disbursed')
    const mine = await loans.get('vet', '/mine')
    expect(mine.body.loans.some((l: { loan: { id: string } }) => l.loan.id === done.companyLoanId)).toBe(true)
  })

  it('an ineligible applicant can still be approved as a deliberate exception, and it is recorded; not enough money waits', async () => {
    const a = await apply('rookie', 800, 2)
    expect(a.body.eligibility.eligible).toBe(false)
    const approvalId = a.body.approvalRequestId as string
    const [req] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId))
    expect(req.justification).toMatch(/deliberate exception/)
    await decide('owner', approvalId); await decide('admin', approvalId)
    await settle()
    const poor = await newAccount(100)
    const first = await loans.put('fin', `/applications/${a.body.application.id}/account`, { accountId: poor })
    expect(first.body.disbursed).toBe(false)
    expect((await application(a.body.application.id)).status).toBe('pending')
    expect(await balance(poor)).toBe(100)
    const set = await loans.put('fin', `/applications/${a.body.application.id}/account`, { accountId: account })
    expect(set.body.disbursed).toBe(true)
    expect(((await application(a.body.application.id)).eligibilitySnapshot as { overrideEligibility?: boolean }).overrideEligibility).toBe(true)
  })

  it('refuses the exception when the loan policy forbids overrides', async () => {
    const put = (allow: boolean) => request(app).put('/api/finance/company/loan-eligibility/policies/employee').set(as('owner')).send({ workspaceId: co.id, minimumTenureDays: 30, maximumLoanAmount: 5000, salaryMultiple: 2, maximumActiveLoans: 5, minimumGapDays: 0, allowAdminOverride: allow })
    await put(false)
    try {
      const a = await apply('rookie', 300, 2)
      await decide('owner', a.body.approvalRequestId); await decide('admin', a.body.approvalRequestId)
      await settle()
      const set = await loans.put('fin', `/applications/${a.body.application.id}/account`, { accountId: account })
      expect(set.body.disbursed).toBe(false)
      expect((await application(a.body.application.id)).status).toBe('pending')
      expect((await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, a.body.approvalRequestId)))[0].executionNote).toMatch(/allows no exceptions/)
    } finally { await put(true) }
  })

  it('a rejected application is closed and nothing is disbursed', async () => {
    const a = await apply('vet', 200, 2)
    // With two of two needed, one rejection already makes approval impossible.
    expect((await decide('owner', a.body.approvalRequestId, 'reject', 'Not now')).body.request.state).toBe('rejected')
    expect((await decide('admin', a.body.approvalRequestId)).status).toBe(409)
    expect((await application(a.body.application.id)).status).toBe('rejected')
    expect((await loans.put('fin', `/applications/${a.body.application.id}/account`, { accountId: account })).status).toBe(409)
  })

  it('refuses an application nobody could approve, and records nothing', async () => {
    const t = await createTenant('LoanSoloCo', { owner: 'OWNER', worker: 'EMPLOYEE' })
    const empId = await createEmployee(t, 'worker', { name: 'worker' })
    await db.update(schema.employees).set({ metadata: { hireDate: '2020-01-01', monthlyGross: 3000 } }).where(eq(schema.employees.id, empId))
    await request(app).post('/api/approvals/policies').set(as('owner', t)).send({ workspaceId: t.id, requestType: 'loan', name: 'Both', mode: 'n_of_m', requiredCount: 2, eligibleUserIds: [t.users.owner.id], riskClass: 'high' })
    const res = await apply('worker', 100, 2, t)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/cannot be approved/)
    expect(await db.select().from(schema.companyLoanApplications).where(eq(schema.companyLoanApplications.workspaceId, t.id))).toHaveLength(0)
  })
})

describe('repayments', () => {
  let loanId: string
  it('are recorded once per idempotency key, and are applied to the oldest installments first', async () => {
    ;({ loanId } = await disbursedLoan('peer', 1000, 4))
    const before = await balance(account)
    const first = await repay(loanId, 250, 'rep-1')
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const again = await repay(loanId, 250, 'rep-1')
    expect(again.status).toBe(200)
    expect(again.body.replayed).toBe(true)
    expect(again.body.payment.id).toBe(first.body.payment.id)
    expect((await repay(loanId, 100, 'rep-1')).status).toBe(400)
    expect(await balance(account)).toBe(before + 250)
    expect((await loanRow(loanId)).currentBalance).toBe('750.00')
    const rows = await installments(loanId)
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['paid', 'scheduled', 'scheduled', 'scheduled'])
    expect((await loanRow(loanId)).nextPaymentDue).toBe(rows[1].dueDate)
  })

  it('a partial payment leaves the installment partly paid; a large one pays ahead', async () => {
    await repay(loanId, 100)
    let rows = await installments(loanId)
    expect(rows[1]).toMatchObject({ status: 'partial', paidAmount: '100.00' })
    await repay(loanId, 400)
    rows = await installments(loanId)
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['paid', 'paid', 'paid', 'scheduled'])
    expect(rows[3].paidAmount).toBe('0.00')
    expect((await loanRow(loanId)).currentBalance).toBe('250.00')
  })

  it('simultaneous repeats of the same repayment count once', async () => {
    const before = await balance(account)
    const results = await Promise.all(Array.from({ length: 5 }, () => repay(loanId, 50, 'burst')))
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    expect(results.filter((r) => r.status === 200)).toHaveLength(4)
    expect(await balance(account)).toBe(before + 50)
    expect((await loanRow(loanId)).currentBalance).toBe('200.00')
    const payments = await db.select().from(schema.companyLoanPayments).where(and(eq(schema.companyLoanPayments.loanId, loanId), eq(schema.companyLoanPayments.idempotencyKey, 'burst')))
    expect(payments).toHaveLength(1)
  })
})

describe('restructuring', () => {
  let loanId: string
  it('is requested by the borrower or finance, needs the approval policy, and changes nothing until approved', async () => {
    ;({ loanId } = await disbursedLoan('vet', 1200, 4))
    await repay(loanId, 300)
    expect((await loans.post('peer', `/${loanId}/restructure`, { newTermMonths: 6, reason: 'x' })).status).toBe(404)
    expect((await loans.post('vet', `/${loanId}/restructure`, { newTermMonths: 0, reason: 'x' })).status).toBe(400)
    expect((await loans.post('vet', `/${loanId}/restructure`, { newTermMonths: 6, reason: '' })).status).toBe(400)
    const asked = await loans.post('vet', `/${loanId}/restructure`, { newTermMonths: 6, reason: 'Car repair costs' })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect((await loans.post('vet', `/${loanId}/restructure`, { newTermMonths: 8, reason: 'again' })).status).toBe(409)
    const approvalId = asked.body.approvalRequestId as string
    expect((await decide('vet', approvalId)).status).toBe(403)
    await decide('owner', approvalId)
    await settle()
    expect((await installments(loanId, 2))).toHaveLength(0)
    expect((await decide('admin', approvalId)).body.request.state).toBe('approved')
    await settle()
    const v1 = await installments(loanId, 1)
    expect(v1.map((r: { status: string }) => r.status)).toEqual(['paid', 'superseded', 'superseded', 'superseded'])
    const v2 = await installments(loanId, 2)
    expect(v2).toHaveLength(6)
    expect(v2.reduce((t: number, r: { principalDue: string }) => t + Math.round(Number(r.principalDue) * 100), 0)).toBe(90000)
    expect(v2.every((r: { status: string }) => r.status === 'scheduled')).toBe(true)
    const row = await loanRow(loanId)
    expect(row.currentBalance).toBe('900.00')
    expect(row.maturityDate).toBe(v2[5].dueDate)
    expect(row.nextPaymentDue).toBe(v2[0].dueDate)
    const trail = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&correlationId=${approvalId}&limit=100`).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(trail).toContain('loan.restructured')
    const view = (await loans.get('vet', `/${loanId}/schedule`)).body
    expect(view.installments).toHaveLength(10)
    expect(view.restructures[0]).toMatchObject({ status: 'applied', newTermMonths: 6 })
    // Repayments after the restructure go to the new schedule only.
    await repay(loanId, 150)
    expect((await installments(loanId, 2))[0]).toMatchObject({ status: 'paid' })
    expect((await installments(loanId, 1))[1]).toMatchObject({ status: 'superseded' })
  })

  it('a rejected or cancelled restructure leaves the schedule alone', async () => {
    const a = await loans.post('fin', `/${loanId}/restructure`, { newTermMonths: 12, reason: 'Finance proposal' })
    expect(a.status, JSON.stringify(a.body)).toBe(201)
    await decide('owner', a.body.approvalRequestId, 'reject', 'No'); await decide('admin', a.body.approvalRequestId, 'reject', 'No')
    expect((await db.select().from(schema.companyLoanRestructures).where(eq(schema.companyLoanRestructures.id, a.body.restructure.id)))[0].status).toBe('rejected')
    const b = await loans.post('vet', `/${loanId}/restructure`, { newTermMonths: 12, reason: 'Try again' })
    expect((await loans.post('peer', `/restructures/${b.body.restructure.id}/cancel`)).status).toBe(403)
    expect((await loans.post('vet', `/restructures/${b.body.restructure.id}/cancel`)).status).toBe(200)
    expect((await installments(loanId, 3))).toHaveLength(0)
  })
})

describe('visibility, overdue notices and older loans', () => {
  it('only the borrower and finance see a schedule; other companies do not', async () => {
    const { loanId } = await disbursedLoan('vet', 600, 3)
    expect((await loans.get('vet', `/${loanId}/schedule`)).status).toBe(200)
    expect((await loans.get('fin', `/${loanId}/schedule`)).status).toBe(200)
    expect((await loans.get('peer', `/${loanId}/schedule`)).status).toBe(404)
    expect((await loans.get('boss', `/${loanId}/schedule`, other)).status).toBe(404)
    expect((await request(app).get(`/api/loans/${loanId}/schedule?workspaceId=${co.id}`).set(as('boss', other))).status).toBe(403)
    expect((await request(app).get(`/api/loans/${loanId}/schedule?workspaceId=${co.id}`)).status).toBe(401)
    expect((await loans.get('peer', '/mine')).body.loans.some((l: { loan: { id: string } }) => l.loan.id === loanId)).toBe(false)
  })

  it('tells the borrower before an installment is due and, once, the borrower and finance when it is overdue', async () => {
    const { loanId } = await disbursedLoan('vet', 600, 3)
    const [first, second] = await installments(loanId)
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
    await db.update(schema.companyLoanInstallments).set({ dueDate: day(-2) }).where(eq(schema.companyLoanInstallments.id, first.id))
    await db.update(schema.companyLoanInstallments).set({ dueDate: day(2) }).where(eq(schema.companyLoanInstallments.id, second.id))
    expect(await scanners.scanLoanInstallments(new Date())).toBeGreaterThanOrEqual(2)
    expect(await scanners.scanLoanInstallments(new Date())).toBe(0)
    await settle()
    expect((await notes('vet')).map((n) => n.title)).toEqual(expect.arrayContaining(['A loan installment is overdue', 'A loan installment is due soon']))
    expect((await notes('fin')).map((n) => n.title)).toContain('A loan installment is overdue')
    const view = (await loans.get('vet', `/${loanId}/schedule`)).body
    expect(view.installments[0].overdue).toBe(true)
    expect(view.installments[1].overdue).toBe(false)
  })

  it('finance can give an older loan a schedule, once', async () => {
    const res = await request(app).post('/api/finance/company/loans').set(as('owner')).send({ workspaceId: co.id, borrowerUserId: id('peer'), borrowerName: 'Peer', loanNumber: `OLD-${Date.now()}`, principalAmount: 900, disbursementAccountId: account })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const loanId = res.body.loan.id as string
    expect((await installments(loanId))).toHaveLength(0)
    expect((await loans.post('peer', `/${loanId}/schedule/generate`, { termMonths: 3 })).status).toBe(403)
    expect((await loans.post('fin', `/${loanId}/schedule/generate`, { termMonths: 0 })).status).toBe(400)
    const gen = await loans.post('fin', `/${loanId}/schedule/generate`, { termMonths: 3 })
    expect(gen.status, JSON.stringify(gen.body)).toBe(201)
    expect(gen.body.installments).toBe(3)
    expect((await loans.post('fin', `/${loanId}/schedule/generate`, { termMonths: 3 })).status).toBe(409)
  })
})

describe('loans in another currency', () => {
  it('a rupee loan is paid from a rupee account, repaid in rupees and recorded as a rupee liability', async () => {
    const pkrAccount = (await request(app).post('/api/finance/company/accounts').set(as('owner')).send({ workspaceId: co.id, name: 'Rupee account', openingBalance: 3000000, currency: 'PKR' })).body.id as string
    const a = await request(app).post('/api/finance/company/loan-applications').set(as('vet')).send({ workspaceId: co.id, requestedAmount: 240000, requestedTermMonths: 4, purpose: 'Family event', currency: 'PKR' })
    expect(a.status, JSON.stringify(a.body)).toBe(201)
    expect(a.body.application.currency).toBe('PKR')
    expect(a.body.eligibility.reasons.join(' ')).toMatch(/limits are set in USD/)
    await decide('owner', a.body.approvalRequestId); await decide('admin', a.body.approvalRequestId)
    await settle()
    const appId = a.body.application.id as string
    const wrong = await loans.put('fin', `/applications/${appId}/account`, { accountId: account })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error).toMatch(/This loan is in PKR; that account holds USD/)
    const set = await loans.put('fin', `/applications/${appId}/account`, { accountId: pkrAccount })
    expect(set.body.disbursed).toBe(true)
    const loan = await loanRow((await application(appId)).companyLoanId!)
    expect(loan.currency).toBe('PKR')
    expect(await balance(pkrAccount)).toBe(2760000)
    const [liability] = await db.select().from(schema.personalLiabilities).where(eq(schema.personalLiabilities.linkedCompanyLoanId, loan.id))
    expect(liability.currency).toBe('PKR')
    expect((await installments(loan.id)).map((r: { totalDue: string }) => r.totalDue)).toEqual(['60000.00', '60000.00', '60000.00', '60000.00'])
    const badRepay = await repay(loan.id, 60000, 'pk-1', co, account)
    expect(badRepay.status).toBe(400)
    expect(badRepay.body.error).toMatch(/This loan is in PKR/)
    const goodRepay = await repay(loan.id, 60000, 'pk-1', co, pkrAccount)
    expect(goodRepay.status, JSON.stringify(goodRepay.body)).toBe(201)
    expect(await balance(pkrAccount)).toBe(2820000)
    const ledgerReport = (await request(app).get(`/api/ledger/report?workspaceId=${co.id}`).set(as('fin'))).body.byCurrency as Array<{ currency: string; assets: string }>
    expect(ledgerReport.map((r) => r.currency)).toEqual(expect.arrayContaining(['USD', 'PKR']))
  })
})
