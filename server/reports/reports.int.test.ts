import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { csvCell } from './routes'

let app: import('express').Express
let co: TestTenant
let other: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let accountId = ''

const as = (who: string, t: TestTenant = co) => bearer(t.users[who])
const get = (who: string, path: string, t: TestTenant = co) => request(app).get(`/api/reports${path}${path.includes('?') ? '&' : '?'}workspaceId=${t.id}`).set(as(who, t))
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
const post = (who: string, url: string, body: object) => request(app).post(url).set(as(who)).send({ workspaceId: co.id, ...body })

beforeAll(async () => {
  assertTestDatabase()
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ReportCo', { owner: 'OWNER', fin: 'FINANCE', sales: 'SALES', ann: 'EMPLOYEE', client1: 'CLIENT' })
  other = await createTenant('ReportOther', { boss: 'OWNER' })
  accountId = (await post('owner', '/api/finance/company/accounts', { name: 'Operating', openingBalance: 1000 })).body.id
  const tx = (days: number, type: string, amount: number, description: string) => db.insert(schema.financeTransactions).values({ workspaceId: co.id, accountId, transactionType: type, category: 'misc', description, amount: String(amount), transactionDate: daysAgo(days), createdByUserId: co.users.owner.id, status: 'posted' })
  await tx(3, 'income', 700, 'Client payment')
  await tx(5, 'expense', -200, '=HYPERLINK("http://evil.example","click")')
  await tx(6, 'transfer', -400, 'Move to reserve')
  await tx(200, 'expense', -999, 'Old spending outside the period')
  expect((await post('fin', '/api/finance/company/invoices', { invoiceNumber: 'R-1', issueDate: daysAgo(90), dueDate: daysAgo(70), amount: 1000, currency: 'USD', client: 'Apex', project: 'Fit-out' })).status).toBe(201)
  expect((await post('fin', '/api/finance/company/invoices', { invoiceNumber: 'R-2', issueDate: daysAgo(5), dueDate: daysAgo(-20), amount: 500, currency: 'USD', client: 'Apex', project: 'Fit-out' })).status).toBe(201)
  const project = await post('owner', '/api/projects', { name: 'Fit-out', budget: 100, dueDate: daysAgo(2) })
  await post('owner', `/api/projects/${project.body.id}/tasks`, { title: 'Survey' })
  await post('owner', '/api/rfis', { projectId: project.body.id, subject: 'Colour', question: 'Which colour?', dueDate: daysAgo(1) })
  await post('owner', '/api/contracts', { title: 'Services agreement', value: 9000, currency: 'USD' })
})

describe('who can open which report', () => {
  it('lists only the reports a person has the rights for, and never for a client', async () => {
    expect((await get('owner', '')).body.reports.map((r: { id: string }) => r.id).sort()).toEqual(['cash-flow', 'contracts', 'expenses', 'projects', 'receivables', 'rfis'])
    expect((await get('fin', '')).body.reports.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining(['cash-flow', 'receivables', 'expenses']))
    expect((await get('sales', '')).body.reports.map((r: { id: string }) => r.id).sort()).toEqual(['contracts', 'projects', 'rfis'])
    expect((await get('ann', '')).body.reports).toEqual([])
    expect((await get('client1', '')).status).toBe(403)
  })

  it('refuses a report the person is not allowed, and an unknown one', async () => {
    expect((await get('sales', '/cash-flow')).status).toBe(403)
    expect((await get('ann', '/projects')).status).toBe(403)
    expect((await get('client1', '/projects')).status).toBe(403)
    expect((await get('owner', '/nonsense')).status).toBe(404)
  })
})

describe('the reports', () => {
  it('cash movements: only the chosen dates, and transfers between own accounts are not money in or out', async () => {
    const r = (await get('fin', `/cash-flow?from=${daysAgo(30)}&to=${daysAgo(0)}`)).body
    expect(r.rows.map((x: { description: string }) => x.description)).not.toContain('Old spending outside the period')
    expect(r.totals).toEqual(expect.arrayContaining([{ label: 'Money in (USD)', value: '700.00' }, { label: 'Money out (USD)', value: '200.00' }]))
  })

  it('refuses nonsense dates', async () => {
    expect((await get('fin', '/cash-flow?from=2026-02-31')).status).toBe(400)
    expect((await get('fin', `/cash-flow?from=${daysAgo(1)}&to=${daysAgo(5)}`)).status).toBe(400)
    expect((await get('fin', '/cash-flow?from=2020-01-01&to=2026-12-31')).status).toBe(400)
  })

  it('what clients owe: ageing buckets and totals', async () => {
    const r = (await get('fin', '/receivables')).body
    const byNumber = Object.fromEntries(r.rows.map((x: { invoice: string }) => [x.invoice, x]))
    expect(byNumber['R-1']).toMatchObject({ outstanding: '1000.00', bucket: 'Over 60 days late' })
    expect(byNumber['R-2']).toMatchObject({ outstanding: '500.00', bucket: 'Not yet due', daysLate: 0 })
    expect(r.totals).toEqual(expect.arrayContaining([{ label: 'Outstanding (USD)', value: '1500.00' }, { label: 'Of which overdue (USD)', value: '1000.00' }]))
  })

  it('projects, RFIs and contracts', async () => {
    const p = (await get('sales', '/projects')).body
    expect(p.rows[0]).toMatchObject({ project: 'Fit-out', late: 'Yes', tasksOpen: 1, rfisOpen: 1 })
    const f = (await get('sales', `/rfis?from=${daysAgo(1)}&to=${daysAgo(-1)}`)).body
    expect(f.rows[0]).toMatchObject({ subject: 'Colour', status: 'open', overdue: 'Yes', direction: 'Client asked' })
    const c = (await get('sales', '/contracts')).body
    expect(c.rows[0]).toMatchObject({ title: 'Services agreement', status: 'draft', value: '9000.00' })
  })

  it('shows another company nothing of this one', async () => {
    expect((await get('boss', '/projects', other)).body.rows).toEqual([])
    expect((await get('boss', '/receivables', other)).body.rows).toEqual([])
    expect((await get('boss', '/cash-flow', other)).body.rows).toEqual([])
  })
})

describe('taking a report away as a file', () => {
  it('is a spreadsheet file with a header, plain-text protection against formulas, and the totals', async () => {
    const res = await get('fin', `/cash-flow?format=csv&from=${daysAgo(30)}&to=${daysAgo(0)}`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/csv/)
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="cash-flow-\d{4}-\d{2}-\d{2}\.csv"/)
    expect(res.headers['cache-control']).toBe('no-store')
    const body = res.text
    expect(body.charCodeAt(0)).toBe(0xfeff)
    expect(body).toContain('Date,Account,Currency,Type,Category,Description,Amount,Reference')
    expect(body).toContain("'=HYPERLINK") // a formula is neutralised
    expect(body).toContain('Money in (USD),700.00')
  })

  it('escapes commas, quotes and line breaks, and leaves ordinary negative numbers alone', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"')
    expect(csvCell('-200.00')).toBe('-200.00')
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell('+44 20 7946 0000')).toBe("'+44 20 7946 0000")
    expect(csvCell('@home')).toBe("'@home")
    expect(csvCell(null)).toBe('')
  })

  it('records who took which report in the audit trail, and only for the file, not for looking', async () => {
    const before = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).filter((l) => l.action === 'report.exported').length
    await get('owner', '/projects')
    const mid = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).filter((l) => l.action === 'report.exported').length
    expect(mid).toBe(before)
    await get('owner', '/projects?format=csv')
    const after = ((await request(app).get(`/api/workspace/audit-logs?workspaceId=${co.id}&limit=200`).set(as('owner'))).body.logs as Array<{ action: string }>).filter((l) => l.action === 'report.exported').length
    expect(after).toBe(before + 1)
    expect((await get('ann', '/projects?format=csv')).status).toBe(403)
  })
})
