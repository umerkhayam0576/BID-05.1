import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let co: TestTenant
let outsider: TestTenant

const owner = () => bearer(co.users.owner)
let seq = 0
const loanNumber = () => `L-${Date.now().toString(36)}-${++seq}`

async function newAccount(balance: number, name = `Operating ${++seq}`) {
  const res = await request(app).post('/api/finance/company/accounts').set(owner()).send({ workspaceId: co.id, name, openingBalance: balance })
  expect(res.status).toBe(201)
  return res.body.id as string
}

async function accountBalance(accountId: string) {
  const res = await request(app).get(`/api/finance/company/accounts?workspaceId=${co.id}`).set(owner())
  const account = (res.body.accounts ?? res.body).find((a: { id: string }) => a.id === accountId)
  return Number(account.currentBalance)
}

const disburse = (accountId: string, principal: number, overrides: Record<string, unknown> = {}) =>
  request(app).post('/api/finance/company/loans').set(owner()).send({
    workspaceId: co.id, borrowerUserId: co.users.borrower.id, borrowerName: 'Borrower', loanNumber: loanNumber(), principalAmount: principal, disbursementAccountId: accountId, ...overrides,
  })

const repay = (loanId: string, accountId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/finance/company/loans/${loanId}/payments`).set(owner()).send({ workspaceId: co.id, accountId, ...body })

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('LoanCo', { owner: 'OWNER', finance: 'FINANCE', borrower: 'EMPLOYEE', applicant: 'EMPLOYEE' })
  outsider = await createTenant('OutsiderCo', { boss: 'OWNER' })
  await createEmployee(co, 'applicant', { name: 'Ann Applicant' })
})

describe('loan disbursement', () => {
  it('debits the account, creates the loan, liability and ledger entry once', async () => {
    const account = await newAccount(10000)
    const res = await disburse(account, 1000)
    expect(res.status).toBe(201)
    expect(res.body.loan.currentBalance).toBe('1000.00')
    expect(res.body.loan.status).toBe('active')
    expect(res.body.liability.currentBalance).toBe('1000.00')
    expect(Number(res.body.transaction.amount)).toBe(-1000)
    expect(await accountBalance(account)).toBe(9000)
  })

  it('refuses insufficient funds, duplicate loan numbers, non-members and bad amounts', async () => {
    const account = await newAccount(500)
    expect((await disburse(account, 600)).status).toBe(400)
    expect(await accountBalance(account)).toBe(500)

    const number = loanNumber()
    expect((await disburse(account, 100, { loanNumber: number })).status).toBe(201)
    expect((await disburse(account, 100, { loanNumber: number })).status).toBe(400)
    expect(await accountBalance(account)).toBe(400)

    expect((await disburse(account, 100, { borrowerUserId: outsider.users.boss.id })).status).toBe(400)
    expect((await disburse(account, -50)).status).toBe(400)
    expect((await disburse(account, 0)).status).toBe(400)
  })

  it("cannot disburse from another company's account", async () => {
    const theirAccount = await request(app).post('/api/finance/company/accounts').set(bearer(outsider.users.boss)).send({ workspaceId: outsider.id, name: 'Theirs', openingBalance: 5000 })
    const res = await disburse(theirAccount.body.id, 100)
    expect(res.status).toBe(400)
  })

  it('concurrent disbursements can never overdraw the account', async () => {
    const account = await newAccount(1000)
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => disburse(account, 400)))
    const succeeded = results.filter((r) => r.status === 201).length
    expect(succeeded).toBe(2)
    expect(await accountBalance(account)).toBe(1000 - 400 * succeeded)
  })
})

describe('loan repayment', () => {
  it('reduces the loan and the borrower liability together and credits the account', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 1000)).body.loan
    const first = await repay(loan.id, account, { amount: 400, principalAmount: 400 })
    expect(first.status).toBe(201)
    expect(first.body.loanBalance).toBe('600.00')
    expect(first.body.personalLiabilityBalance).toBe('600.00')
    expect(await accountBalance(account)).toBe(4000 + 400)
  })

  it('splits principal and interest, and rejects a split larger than the payment', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 1000)).body.loan
    const ok = await repay(loan.id, account, { amount: 110, principalAmount: 100, interestAmount: 10 })
    expect(ok.status).toBe(201)
    expect(ok.body.loanBalance).toBe('900.00')
    expect(await accountBalance(account)).toBe(4000 + 110)
    expect((await repay(loan.id, account, { amount: 100, principalAmount: 100, interestAmount: 50 })).status).toBe(400)
  })

  it('rejects overpayment, then closes the loan on the final payment and refuses more', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 300)).body.loan
    expect((await repay(loan.id, account, { amount: 301, principalAmount: 301 })).status).toBe(400)
    const final = await repay(loan.id, account, { amount: 300, principalAmount: 300 })
    expect(final.status).toBe(201)
    expect(final.body.loanStatus).toBe('paid_off')
    expect(final.body.personalLiabilityStatus).toBe('inactive')
    expect((await repay(loan.id, account, { amount: 1, principalAmount: 1 })).status).toBe(400)
  })

  it('rejects zero and negative payments', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 300)).body.loan
    expect((await repay(loan.id, account, { amount: 0 })).status).toBe(400)
    expect((await repay(loan.id, account, { amount: -5 })).status).toBe(400)
    expect(await accountBalance(account)).toBe(4700)
  })

  it('keeps cents exact across many small payments', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 100)).body.loan
    for (let i = 0; i < 10; i += 1) {
      const res = await repay(loan.id, account, { amount: 0.1, principalAmount: 0.1 })
      expect(res.status).toBe(201)
    }
    const list = await request(app).get(`/api/finance/company/loans?workspaceId=${co.id}`).set(owner())
    expect(list.body.find((l: { id: string }) => l.id === loan.id).currentBalance).toBe('99.00')
    expect(await accountBalance(account)).toBe(4900 + 1)
  })

  it('concurrent repayments can never repay more than is owed or double count the account', async () => {
    const account = await newAccount(5000)
    const loan = (await disburse(account, 1000)).body.loan
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => repay(loan.id, account, { amount: 300, principalAmount: 300 })))
    const succeeded = results.filter((r) => r.status === 201).length
    expect(succeeded).toBe(3)
    const list = await request(app).get(`/api/finance/company/loans?workspaceId=${co.id}`).set(owner())
    expect(list.body.find((l: { id: string }) => l.id === loan.id).currentBalance).toBe('100.00')
    expect(await accountBalance(account)).toBe(4000 + 300 * succeeded)
  })

  it("another company cannot repay or read this company's loan", async () => {
    const account = await newAccount(1000)
    const loan = (await disburse(account, 100)).body.loan
    const theirAccount = (await request(app).post('/api/finance/company/accounts').set(bearer(outsider.users.boss)).send({ workspaceId: outsider.id, name: 'T', openingBalance: 10 })).body.id
    const attack = await request(app).post(`/api/finance/company/loans/${loan.id}/payments`).set(bearer(outsider.users.boss)).send({ workspaceId: outsider.id, accountId: theirAccount, amount: 50, principalAmount: 50 })
    expect(attack.status).toBe(400)
    const read = await request(app).get(`/api/finance/company/loans/${loan.id}/payments?workspaceId=${outsider.id}`).set(bearer(outsider.users.boss))
    expect(read.body).toEqual([])
  })
})

describe('loan applications', () => {
  async function applyAndGetId(amount = 500, months = 5) {
    const res = await request(app).post('/api/finance/company/loan-applications').set(bearer(co.users.applicant)).send({ workspaceId: co.id, requestedAmount: amount, requestedTermMonths: months, purpose: 'Test' })
    return res
  }

  it('a person can only apply for themselves, and only within their own company', async () => {
    const forOther = await request(app).post('/api/finance/company/loan-applications').set(bearer(co.users.applicant)).send({ workspaceId: co.id, applicantUserId: co.users.borrower.id, requestedAmount: 100, purpose: 'x' })
    expect(forOther.status).toBe(400)
    const outsiderApply = await request(app).post('/api/finance/company/loan-applications').set(bearer(outsider.users.boss)).send({ workspaceId: co.id, requestedAmount: 100, purpose: 'x' })
    expect(outsiderApply.status).toBe(400)
  })

  it('the applicant cannot decide their own application; a decision is made once; funds move once', async () => {
    const application = await applyAndGetId(500, 5)
    expect(application.status).toBe(201)
    const id = application.body.application.id as string
    const account = await newAccount(2000)
    const decide = (who: ReturnType<typeof bearer>, extra: Record<string, unknown> = {}) =>
      request(app).patch(`/api/finance/company/loan-applications/${id}/decision`).set(who).send({ workspaceId: co.id, decision: 'approved', disbursementAccountId: account, overrideEligibility: true, overrideReason: 'Test approval', ...extra })

    expect((await decide(bearer(co.users.applicant))).status).toBe(403)
    expect((await decide(owner(), { decision: 'maybe' })).status).toBe(400)

    const results = await Promise.all([1, 2, 3, 4].map(() => decide(owner())))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(await accountBalance(account)).toBe(1500)

    const loans = await request(app).get(`/api/finance/company/loans?workspaceId=${co.id}`).set(owner())
    expect(loans.body.filter((l: { applicationId?: string }) => l.applicationId === id)).toHaveLength(1)
    const again = await decide(owner())
    expect(again.status).toBe(400)
  })

  it('the instalment is rounded to cents and the schedule covers the principal', async () => {
    const application = await applyAndGetId(1000, 3)
    const id = application.body.application.id as string
    const account = await newAccount(5000)
    const approved = await request(app).patch(`/api/finance/company/loan-applications/${id}/decision`).set(owner())
      .send({ workspaceId: co.id, decision: 'approved', disbursementAccountId: account, overrideEligibility: true, overrideReason: 'Test' })
    expect(approved.status).toBe(200)
    expect(approved.body.loan.monthlyPayment).toBe('333.33')
    expect(approved.body.loan.principalAmount).toBe('1000.00')
  })
})

describe('loan eligibility policy', () => {
  let elig: TestTenant
  let account: string
  const policy = (body: Record<string, unknown>, who = () => bearer(elig.users.owner)) =>
    request(app).put('/api/finance/company/loan-eligibility/policies/employee').set(who()).send({ workspaceId: elig.id, ...body })
  const apply = (who: string, amount: number) =>
    request(app).post('/api/finance/company/loan-applications').set(bearer(elig.users[who])).send({ workspaceId: elig.id, requestedAmount: amount, requestedTermMonths: 10, purpose: 'Test' })
  const decide = (id: string, body: Record<string, unknown>) =>
    request(app).patch(`/api/finance/company/loan-applications/${id}/decision`).set(bearer(elig.users.owner)).send({ workspaceId: elig.id, decision: 'approved', disbursementAccountId: account, ...body })

  beforeAll(async () => {
    const { db } = await import('../db')
    const { employees } = await import('../db/app-schema')
    elig = await createTenant('EligCo', { owner: 'OWNER', veteran: 'EMPLOYEE', rookie: 'EMPLOYEE', rookie2: 'EMPLOYEE' })
    const hired = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10)
    for (const [label, days] of [['veteran', 100], ['rookie', 1], ['rookie2', 1]] as const) {
      const id = await createEmployee(elig, label, { name: label })
      await db.update(employees).set({ metadata: { hireDate: hired(days), monthlyGross: 3000 } }).where(eq(employees.id, id))
    }
    account = (await request(app).post('/api/finance/company/accounts').set(bearer(elig.users.owner)).send({ workspaceId: elig.id, name: 'Main', openingBalance: 100000 })).body.id
    expect((await policy({ minimumTenureDays: 30, maximumLoanAmount: 5000, salaryMultiple: 2, maximumActiveLoans: 1, minimumGapDays: 0, allowAdminOverride: true })).status).toBe(200)
  })

  it('only finance managers can change the policy, and nonsense values are rejected', async () => {
    expect((await policy({ maximumLoanAmount: 1 }, () => bearer(elig.users.veteran))).status).toBe(403)
    expect((await policy({ maximumLoanAmount: -5 })).status).toBe(400)
  })

  it('tenure and amount limits decide eligibility', async () => {
    const ok = await apply('veteran', 1000)
    expect(ok.body.eligibility.eligible).toBe(true)
    const tooMuch = await apply('veteran', 6000)
    expect(tooMuch.body.eligibility.eligible).toBe(false)
    expect(tooMuch.body.eligibility.reasons.join(' ')).toMatch(/maximum loan amount/i)
    const rookie = await apply('rookie', 1000)
    expect(rookie.body.eligibility.eligible).toBe(false)
    expect(rookie.body.eligibility.reasons.join(' ')).toMatch(/tenure/i)
  })

  it('an ineligible application needs an explicit override with a reason', async () => {
    const id = (await apply('rookie', 1000)).body.application.id as string
    expect((await decide(id, {})).status).toBe(400)
    expect((await decide(id, { overrideEligibility: true })).status).toBe(400)
    expect((await decide(id, { overrideEligibility: true, overrideReason: 'Approved by owner' })).status).toBe(200)
  })

  it('a rejected application never moves money', async () => {
    const id = (await apply('rookie2', 800)).body.application.id as string
    const before = (await request(app).get(`/api/finance/company/accounts?workspaceId=${elig.id}`).set(bearer(elig.users.owner))).body
    const rejected = await request(app).patch(`/api/finance/company/loan-applications/${id}/decision`).set(bearer(elig.users.owner)).send({ workspaceId: elig.id, decision: 'rejected', notes: 'No' })
    expect(rejected.status).toBe(200)
    expect(rejected.body.application.status).toBe('rejected')
    const after = (await request(app).get(`/api/finance/company/accounts?workspaceId=${elig.id}`).set(bearer(elig.users.owner))).body
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
  })

  it('maximum active loans blocks a second loan until the first is repaid', async () => {
    const first = await apply('veteran', 500)
    const approved = await decide(first.body.application.id, {})
    expect(approved.status).toBe(200)
    const second = await apply('veteran', 500)
    expect(second.body.eligibility.eligible).toBe(false)
    expect(second.body.eligibility.reasons.join(' ')).toMatch(/active loans/i)
  })

  it('an override can be forbidden by policy', async () => {
    expect((await policy({ minimumTenureDays: 30, maximumLoanAmount: 5000, maximumActiveLoans: 3, minimumGapDays: 0, allowAdminOverride: false })).status).toBe(200)
    const id = (await apply('rookie2', 600)).body.application.id as string
    expect((await decide(id, { overrideEligibility: true, overrideReason: 'Please' })).status).toBe(400)
  })
})
