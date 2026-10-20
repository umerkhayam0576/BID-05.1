import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from '../testing/fixtures'

let app: import('express').Express
let acme: TestTenant
let globex: TestTenant
const month = new Date().toISOString().slice(0, 7)

type Log = { id: string; action: string; entityType: string; actorUserId: string; actorName: string; beforeData: { status?: string } | null; afterData: { status?: string } | null; createdAt: string }

const logs = (tenant: TestTenant, who: ReturnType<typeof bearer>, query = '') =>
  request(app).get(`/api/workspace/audit-logs?workspaceId=${tenant.id}${query}`).set(who)
const actions = async (tenant: TestTenant, who: ReturnType<typeof bearer>, query = '') =>
  ((await logs(tenant, who, query)).body.logs as Log[]).map((l) => l.action)

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  acme = await createTenant('AuditAcme', { owner: 'OWNER', hr: 'HR', finance: 'FINANCE', worker: 'EMPLOYEE', borrower: 'EMPLOYEE' })
  globex = await createTenant('AuditGlobex', { boss: 'OWNER' })
  await createEmployee(acme, 'worker', { name: 'Audit Worker', compensation: { month, amount: '1000.00', currency: 'USD' } })
})

describe('who can read the audit trail', () => {
  it('requires sign-in and the security.audit permission', async () => {
    expect((await request(app).get(`/api/workspace/audit-logs?workspaceId=${acme.id}`)).status).toBe(401)
    expect((await logs(acme, bearer(acme.users.owner))).status).toBe(200)
    for (const user of [acme.users.hr, acme.users.finance, acme.users.worker]) {
      expect((await logs(acme, bearer(user))).status).toBe(403)
    }
  })
  it('another company cannot read it', async () => {
    expect((await logs(globex, bearer(acme.users.owner))).status).toBe(403)
  })
  it('cannot be edited or deleted through the API', async () => {
    const id = '00000000-0000-0000-0000-000000000000'
    expect((await request(app).delete(`/api/workspace/audit-logs/${id}`).set(bearer(acme.users.owner))).status).toBe(404)
    expect((await request(app).patch(`/api/workspace/audit-logs/${id}`).set(bearer(acme.users.owner)).send({ action: 'x' })).status).toBe(404)
    expect((await request(app).delete(`/api/workspace/audit-logs?workspaceId=${acme.id}`).set(bearer(acme.users.owner))).status).toBe(404)
  })
})

describe('sensitive actions are recorded', () => {
  it('records admin, HR and payroll actions with the actor, and keeps companies apart', async () => {
    const owner = bearer(acme.users.owner)
    const finance = bearer(acme.users.finance)
    const hr = bearer(acme.users.hr)

    await request(app).post('/api/workspace/roles').set(owner).send({ workspaceId: acme.id, name: 'Auditor', code: 'AUDITOR_X' })
    await request(app).post('/api/workspace/departments').set(owner).send({ workspaceId: acme.id, name: 'Audit Dept' })
    const invite = await request(app).post('/api/workspace/invitations').set(owner).send({ workspaceId: acme.id, email: 'audit.new@example.com', role: 'employee' })
    await request(app).post(`/api/workspace/invitations/${invite.body.invitation.id}/revoke`).set(owner).send({ workspaceId: acme.id })
    await request(app).patch(`/api/workspace/employees/${acme.users.worker.employeeId}`).set(hr).send({ workspaceId: acme.id, title: 'Auditee' })
    await request(app).post(`/api/workspace/employees/${acme.users.worker.employeeId}/compensation`).set(finance).send({ workspaceId: acme.id, effectiveMonth: '2026-09', grossAmount: 1234.5, currency: 'USD', payFrequency: 'monthly' })
    const run = await request(app).post('/api/workspace/hr/payroll-runs').set(finance).send({ workspaceId: acme.id, month, currency: 'USD' })
    await request(app).patch(`/api/workspace/hr/payroll-runs/${run.body.runId}`).set(finance).send({ workspaceId: acme.id, status: 'approved' })
    await request(app).post('/api/workspace/hr/attendance').set(hr).send({ workspaceId: acme.id, employeeId: acme.users.worker.employeeId, attendanceDate: `${month}-02` })

    const list = await logs(acme, owner, '&limit=100')
    const names = (list.body.logs as Log[]).map((l) => l.action)
    for (const expected of ['role.created', 'department.created', 'invitation.created', 'invitation.revoked', 'employee.updated', 'compensation.recorded', 'payroll.created', 'payroll.approved', 'attendance.recorded']) {
      expect(names, expected).toContain(expected)
    }

    const approved = (list.body.logs as Log[]).find((l) => l.action === 'payroll.approved')!
    expect(approved.actorUserId).toBe(acme.users.finance.id)
    expect(approved.actorName).toBe('finance')
    expect(approved.beforeData?.status).toBe('draft')
    expect(approved.afterData?.status).toBe('approved')

    expect(await actions(globex, bearer(globex.users.boss))).not.toContain('payroll.approved')
  })

  it('never stores invitation tokens or credentials', async () => {
    const list = await logs(acme, bearer(acme.users.owner), '&limit=100')
    expect(JSON.stringify(list.body)).not.toMatch(/inviteToken|tokenHash|password/i)
  })

  it('records role permission changes and deactivation', async () => {
    const owner = bearer(acme.users.owner)
    const created = await request(app).post('/api/workspace/roles').set(owner).send({ workspaceId: acme.id, name: 'Temp', code: 'TEMP_AUDIT' })
    const roleId = created.body.role.id
    await request(app).post(`/api/workspace/roles/${roleId}/permissions`).set(owner).send({ workspaceId: acme.id, permissionCodes: ['hr.attendance.view'] })
    await request(app).delete(`/api/workspace/roles/${roleId}?workspaceId=${acme.id}`).set(owner)
    const names = await actions(acme, owner, '&limit=100')
    expect(names).toContain('role.permissions_changed')
    expect(names).toContain('role.deactivated')
  })

  it('records finance actions: ledger entries, loans, repayments, invoices', async () => {
    const owner = bearer(acme.users.owner)
    const account = (await request(app).post('/api/finance/company/accounts').set(owner).send({ workspaceId: acme.id, name: 'Main', openingBalance: 5000 })).body.id
    await request(app).post('/api/finance/company/transactions').set(owner).send({ workspaceId: acme.id, accountId: account, transactionType: 'income', amount: 10, description: 'x' })
    const loan = await request(app).post('/api/finance/company/loans').set(owner).send({ workspaceId: acme.id, borrowerUserId: acme.users.borrower.id, borrowerName: 'B', loanNumber: `AUD-${Date.now()}`, principalAmount: 100, disbursementAccountId: account })
    await request(app).post(`/api/finance/company/loans/${loan.body.loan.id}/payments`).set(owner).send({ workspaceId: acme.id, accountId: account, amount: 40, principalAmount: 40 })
    const inv = await request(app).post('/api/finance/company/invoices').set(owner).send({ workspaceId: acme.id, invoiceNumber: `AUDINV-${Date.now()}`, issueDate: '2026-01-01', dueDate: '2026-02-01', amount: 50, client: 'C', project: 'P' })
    await request(app).post(`/api/finance/company/invoices/${inv.body.invoiceNumber}/payments`).set(owner).send({ workspaceId: acme.id, amount: 50, paymentMethod: 'wire_transfer', accountId: account })
    const names = await actions(acme, owner, '&limit=100')
    for (const expected of ['ledger.entry', 'loan.disbursed', 'loan.repayment', 'invoice.created', 'invoice.payment_recorded']) {
      expect(names, expected).toContain(expected)
    }
  })

  it('records a refused attempt only as an access denial, never as the action that was refused', async () => {
    const before = await actions(acme, bearer(acme.users.owner), '&limit=100')
    await request(app).post('/api/workspace/roles').set(bearer(acme.users.worker)).send({ workspaceId: acme.id, name: 'Nope', code: 'NOPE_X' })
    await request(app).patch('/api/workspace/hr/payroll-runs/00000000-0000-0000-0000-000000000000').set(bearer(acme.users.finance)).send({ workspaceId: acme.id, status: 'paid' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    const after = await actions(acme, bearer(acme.users.owner), '&limit=100')
    const added = after.slice(0, after.length - before.length > 0 ? after.length - before.length : 0)
    // Anything new is a denial; no role was created and no payroll run was changed.
    expect(added.every((a) => a === 'security.access_denied')).toBe(true)
    expect(after.filter((a) => a === 'role.created' || a === 'payroll.run_updated').length).toBe(before.filter((a) => a === 'role.created' || a === 'payroll.run_updated').length)
  })
})

describe('reading the trail', () => {
  it('filters, paginates newest first, and caps the page size', async () => {
    const owner = bearer(acme.users.owner)
    const page1 = await logs(acme, owner, '&limit=3')
    expect(page1.body.logs).toHaveLength(3)
    expect(page1.body.nextBefore).toBeTruthy()
    const page2 = await logs(acme, owner, `&limit=3&before=${encodeURIComponent(page1.body.nextBefore)}`)
    const ids1 = page1.body.logs.map((l: Log) => l.id)
    expect(page2.body.logs.every((l: Log) => !ids1.includes(l.id))).toBe(true)
    const times = page1.body.logs.map((l: Log) => new Date(l.createdAt).getTime())
    expect([...times].sort((a, b) => b - a)).toEqual(times)

    const onlyRoles = await logs(acme, owner, '&entityType=role&limit=100')
    expect(onlyRoles.body.logs.length).toBeGreaterThan(0)
    expect(onlyRoles.body.logs.every((l: Log) => l.entityType === 'role')).toBe(true)
    const huge = await logs(acme, owner, '&limit=100000')
    expect(huge.body.logs.length).toBeLessThanOrEqual(100)
  })
})
