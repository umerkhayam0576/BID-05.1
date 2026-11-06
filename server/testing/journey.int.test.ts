import request from 'supertest'
import { SMTPServer } from 'smtp-server'
import { eq } from 'drizzle-orm'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createEmployee, createTenant, type TestTenant } from './fixtures'

/**
 * One customer journey across the modules, the way people actually use them:
 * quotation -> client accepts -> project -> smart and manual assignment -> messages and chat -> RFI -> deliverable reviewed and delivered ->
 * client accepts -> reminders -> invoice and payment -> expense claim -> loan. After each hop the right people are told, and nobody else sees it.
 */
let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let queue: typeof import('../jobs/queue')
let storageRoot = ''
let previousStorageRoot: string | undefined
let projectId = ''
let quoteId = ''
let deliverableId = ''

const as = (who: string) => bearer(co.users[who])
const get = (who: string, url: string) => request(app).get(`${url}${url.includes('?') ? '&' : '?'}workspaceId=${co.id}`).set(as(who))
const post = (who: string, url: string, body: object = {}) => request(app).post(url).set(as(who)).send({ workspaceId: co.id, ...body })
const put = (who: string, url: string, body: object = {}) => request(app).put(url).set(as(who)).send({ workspaceId: co.id, ...body })
const patch = (who: string, url: string, body: object = {}) => request(app).patch(url).set(as(who)).send({ workspaceId: co.id, ...body })
const notes = async (who: string) => ((await get(who, '/api/comms/notifications')).body.notifications ?? []) as Array<{ title: string; body: string; readAt?: string | null; read?: boolean }>
const titles = async (who: string) => (await notes(who)).map((n) => n.title)
// A real SMTP server on localhost captures what would be emailed.
const inbox: Array<{ to: string[]; raw: string }> = []
let smtp: SMTPServer
let smtpPort = 0
const savedEnv: Record<string, string | undefined> = {}
const emailOn = () => { process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(smtpPort); process.env.SMTP_FROM = 'noreply@bidexact.test'; process.env.SMTP_ALLOW_INSECURE = 'true'; process.env.APP_URL = 'https://app.example.test' }
const emailOff = () => { delete process.env.SMTP_HOST; delete process.env.SMTP_FROM }
const decoded = (m: { raw: string }) => m.raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_x, hex) => String.fromCharCode(parseInt(hex, 16)))
const settle = async () => { await queue.drain(new Date(Date.now() + 2000)) }

beforeAll(async () => {
  assertTestDatabase()
  previousStorageRoot = process.env.FILE_STORAGE_ROOT
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'bidexact-journey-'))
  process.env.FILE_STORAGE_ROOT = storageRoot
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_ALLOW_INSECURE', 'APP_URL']) savedEnv[key] = process.env[key]
  emailOff()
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
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  queue = await import('../jobs/queue')
  const { registerJobHandlers } = await import('../jobs/handlers')
  registerJobHandlers()
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('JourneyCo', { owner: 'OWNER', rep: 'SALES', ann: 'EMPLOYEE', bob: 'EMPLOYEE', cat: 'EMPLOYEE', fin: 'FINANCE', client1: 'CLIENT', client2: 'CLIENT' })
  for (const who of ['ann', 'bob', 'cat']) await createEmployee(co, who, { name: who })
})

afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_ROOT
  else process.env.FILE_STORAGE_ROOT = previousStorageRoot
})

describe('1. quotation to accepted project', () => {
  it('the quotation is approved, sent, and the client sees it and accepts it; the team is told', async () => {
    const email = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.client1.id)))[0].email
    const lead = await post('rep', '/api/sales/leads', { companyName: 'Apex Fabrication', clientName: 'Sam Lee', phone: '+15552001003', ownerUserId: co.users.rep.id })
    expect(lead.status).toBe(201)
    const quote = await post('rep', '/api/sales/quotes', { leadId: lead.body.id, title: 'Frame detailing', clientEmail: email, currency: 'USD', items: [{ description: 'Detailing', quantity: '1', unitPrice: '10000.00' }] })
    expect(quote.status, JSON.stringify(quote.body)).toBe(201)
    quoteId = quote.body.id
    expect((await post('rep', `/api/sales/quotes/${quoteId}/submit-for-approval`)).status).toBe(200)
    expect((await post('owner', `/api/sales/quotes/${quoteId}/approve`)).status).toBe(200)
    expect((await post('rep', `/api/sales/quotes/${quoteId}/send`)).status).toBe(200)
    // The client sees exactly this quotation, and another client sees nothing.
    expect(await titles('client1')).toContain('You have a new quotation')
    const mine = (await get('client1', '/api/sales/client/quotes')).body.quotes as Array<{ id: string }>
    expect(mine.map((q) => q.id)).toContain(quoteId)
    expect(((await get('client2', '/api/sales/client/quotes')).body.quotes ?? []) as unknown[]).toHaveLength(0)
    expect((await post('client2', `/api/sales/client/quotes/${quoteId}/decision`, { decision: 'accepted' })).status).toBeGreaterThanOrEqual(403)
    expect((await post('client1', `/api/sales/client/quotes/${quoteId}/decision`, { decision: 'accepted' })).status).toBe(200)
    expect((await post('client1', `/api/sales/client/quotes/${quoteId}/decision`, { decision: 'declined', note: 'changed my mind' })).status).toBeGreaterThanOrEqual(400)
    await settle()
    expect(await titles('rep')).toContain('A client accepted a quotation')
  })

  it('becomes a project the client can see, with a due date', async () => {
    const converted = await post('owner', `/api/sales/quotes/${quoteId}/convert-to-project`)
    expect(converted.status, JSON.stringify(converted.body)).toBe(201)
    projectId = converted.body.project.id
    expect((await patch('owner', `/api/projects/${projectId}`, { dueDate: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10) })).status).toBe(200)
    expect((await post('owner', `/api/projects/${projectId}/access`, { userId: co.users.client1.id, accessRole: 'client' })).status).toBeLessThan(500)
    const list = (await get('client1', '/api/projects')).body.projects as Array<{ id: string; name: string }>
    expect(list.map((p) => p.id)).toContain(projectId)
    expect(((await get('client2', '/api/projects')).body.projects ?? []) as unknown[]).toHaveLength(0)
  })
})

describe('2. smart and manual assignment', () => {
  it('recommends the person with the matching skill and spare time, with reasons, and assigns them automatically', async () => {
    expect((await put('owner', `/api/projects/people/${co.users.ann.id}/skills`, { skills: ['bim', 'detailing'], weeklyCapacityHours: 40 })).status).toBe(200)
    expect((await put('owner', `/api/projects/people/${co.users.bob.id}/skills`, { skills: ['estimating'], weeklyCapacityHours: 40 })).status).toBe(200)
    expect((await post('owner', `/api/projects/${projectId}/activate`)).status).toBe(200)
    const rec = await get('owner', `/api/projects/${projectId}/assignment-recommendations?skills=bim`)
    expect(rec.status).toBe(200)
    const [top] = rec.body.candidates
    expect(top.userId).toBe(co.users.ann.id)
    expect(top.eligible).toBe(true)
    expect(top.reasons.join(' ')).toMatch(/skill/i)
    const bobRow = rec.body.candidates.find((c: { userId: string }) => c.userId === co.users.bob.id)
    expect(bobRow.eligible).toBe(false)
    expect(bobRow.blockers.join(' ')).toMatch(/skill/i)
    const auto = await post('owner', `/api/projects/${projectId}/auto-assign`, { skills: ['bim'] })
    expect(auto.status).toBe(201)
    expect(auto.body.assigned[0].userId).toBe(co.users.ann.id)
    expect(await titles('ann')).toContain('You were assigned to a project')
  })

  it('manual assignment of someone who does not fit needs a reason; with one, it works and is recorded; nobody can be assigned twice', async () => {
    expect((await post('owner', `/api/projects/${projectId}/assign`, { userIds: [co.users.bob.id], skills: ['bim'] })).status).toBe(409)
    expect((await post('owner', `/api/projects/${projectId}/assign`, { userIds: [co.users.ann.id], skills: ['bim'] })).status).toBe(409)
    expect((await post('ann', `/api/projects/${projectId}/assign`, { userIds: [co.users.cat.id] })).status).toBeGreaterThanOrEqual(403)
    const manual = await post('owner', `/api/projects/${projectId}/assign`, { userIds: [co.users.bob.id], skills: ['bim'], overrideReason: 'Needs cover for the review' })
    expect(manual.status, JSON.stringify(manual.body)).toBe(201)
    expect(await titles('bob')).toContain('You were assigned to a project')
    expect(await titles('cat')).not.toContain('You were assigned to a project')
    const logs = (await get('owner', '/api/workspace/audit-logs?limit=300')).body.logs as Array<{ action: string }>
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['project.assigned_automatic', 'project.assigned_manual']))
  })

  it('with nobody eligible the work is queued and managers are told, not silently dropped', async () => {
    const other = await post('owner', '/api/projects', { name: 'Needs a specialist', budget: 100 })
    const res = await post('owner', `/api/projects/${other.body.id}/auto-assign`, { skills: ['underwater welding'] })
    expect(res.status).toBe(200)
    expect(res.body.queued).toBe(true)
    expect(await titles('owner')).toEqual(expect.arrayContaining([expect.stringMatching(/assign/i)]))
  })
})

describe('3. messages, chat and notifications', () => {
  it('a client-facing message reaches the client; an internal one never does', async () => {
    expect((await post('ann', `/api/projects/${projectId}/messages`, { body: 'Internal: watch the grid lines', audience: 'internal' })).status).toBe(201)
    expect((await post('owner', `/api/projects/${projectId}/messages`, { body: 'Hello, work has started.', audience: 'client' })).status).toBe(201)
    const detail = (await get('client1', `/api/projects/${projectId}`)).body
    const seen = JSON.stringify(detail.messages ?? [])
    expect(seen).toContain('Hello, work has started.')
    expect(seen).not.toContain('watch the grid lines')
    expect((await get('client2', `/api/projects/${projectId}`)).status).toBe(404)
    expect(await titles('client1')).toEqual(expect.arrayContaining([expect.stringMatching(/message/i)]))
  })

  it('two colleagues chat; the other person is notified, can read it, and marking read clears the count', async () => {
    const dm = await post('ann', '/api/comms/chats/dm', { userId: co.users.bob.id })
    expect(dm.status, JSON.stringify(dm.body)).toBeLessThan(300)
    const chatId = dm.body.chat?.id ?? dm.body.id
    expect((await post('ann', `/api/comms/chats/${chatId}/messages`, { body: 'Can you review the drawings?' })).status).toBeLessThan(300)
    const read = await get('bob', `/api/comms/chats/${chatId}/messages`)
    expect(JSON.stringify(read.body)).toContain('Can you review the drawings?')
    expect((await get('cat', `/api/comms/chats/${chatId}/messages`)).status).toBeGreaterThanOrEqual(403)
    const before = (await get('bob', '/api/comms/summary')).body
    expect((await post('bob', `/api/comms/chats/${chatId}/read`)).status).toBeLessThan(300)
    const after = (await get('bob', '/api/comms/summary')).body
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before))
  })

  it('notifications can be marked read one at a time and all at once', async () => {
    const list = await notes('ann')
    expect(list.length).toBeGreaterThan(0)
    const first = (await get('ann', '/api/comms/notifications')).body.notifications[0]
    expect((await post('ann', `/api/comms/notifications/${first.id}/read`)).status).toBeLessThan(300)
    expect((await post('ann', '/api/comms/notifications/read-all')).status).toBeLessThan(300)
    const unread = (await get('ann', '/api/comms/summary')).body
    expect(JSON.stringify(unread)).toMatch(/0/)
    // Someone else's notification cannot be read by another person.
    expect((await post('cat', `/api/comms/notifications/${first.id}/read`)).status).toBeGreaterThanOrEqual(400)
  })
})

describe('4. RFIs', () => {
  it('the client asks, the owner is told and answers, the client is told and sees the answer; the company asks back', async () => {
    const asked = await post('client1', '/api/rfis', { projectId, subject: 'Door hardware', question: 'Which hardware set applies?', dueDate: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) })
    expect(asked.status).toBe(201)
    expect(await titles('owner')).toEqual(expect.arrayContaining([expect.stringMatching(/RFI 1/)]))
    const waiting = (await get('owner', '/api/rfis')).body
    expect(waiting.summary.needsMyResponse).toBe(1)
    expect((await post('owner', `/api/rfis/${asked.body.rfi.id}/respond`, { response: 'Type B.' })).status).toBe(200)
    expect(await titles('client1')).toEqual(expect.arrayContaining([expect.stringMatching(/was answered/)]))
    expect(JSON.stringify((await get('client1', '/api/rfis')).body.rfis)).toContain('Type B.')
    const back = await post('owner', '/api/rfis', { projectId, subject: 'Site access', question: 'Who holds the keys?', direction: 'to_client' })
    expect(back.status).toBe(201)
    expect((await get('client1', '/api/rfis')).body.summary.needsMyResponse).toBe(1)
    expect((await post('client1', `/api/rfis/${back.body.rfi.id}/respond`, { response: 'Reception.' })).status).toBe(200)
    expect(await titles('owner')).toEqual(expect.arrayContaining([expect.stringMatching(/RFI 2 was answered/)]))
  })
})

describe('5. deliverable reviewed, delivered and accepted', () => {
  it('moves from upload to review to approval to the client, who is told and accepts; everyone else is kept out of it', async () => {
    const created = await post('owner', `/api/projects/${projectId}/deliverables`, { title: 'Frame drawing set', responsibleUserId: co.users.ann.id, reviewerUserId: co.users.bob.id })
    expect(created.status).toBe(201)
    deliverableId = created.body.id
    const up = await request(app).post(`/api/projects/deliverables/${deliverableId}/versions?workspaceId=${co.id}`).set(as('ann'))
      .set('X-File-Name', encodeURIComponent('frame.pdf')).set('X-File-Note', encodeURIComponent('')).type('application/octet-stream').send(Buffer.from('%PDF-1.4 drawing set'))
    expect(up.status, JSON.stringify(up.body)).toBeLessThan(300)
    // The client cannot see a deliverable that has not been delivered.
    expect(JSON.stringify((await get('client1', `/api/projects/${projectId}`)).body)).not.toContain('Frame drawing set')
    expect((await post('ann', `/api/projects/deliverables/${deliverableId}/transition`, { action: 'submit_review' })).status).toBe(200)
    expect(await titles('bob')).toEqual(expect.arrayContaining([expect.stringMatching(/review/i)]))
    expect((await post('ann', `/api/projects/deliverables/${deliverableId}/transition`, { action: 'approve' })).status).toBeGreaterThanOrEqual(400) // not their own work
    expect((await post('bob', `/api/projects/deliverables/${deliverableId}/transition`, { action: 'approve' })).status).toBe(200)
    expect((await post('owner', `/api/projects/deliverables/${deliverableId}/transition`, { action: 'submit_client' })).status).toBe(200)
    await settle()
    expect(await titles('client1')).toEqual(expect.arrayContaining([expect.stringMatching(/deliver|ready|submitted/i)]))
    expect(JSON.stringify((await get('client1', `/api/projects/${projectId}`)).body)).toContain('Frame drawing set')
    expect((await get('client2', `/api/projects/${projectId}`)).status).toBe(404)
    expect((await post('client1', `/api/projects/deliverables/${deliverableId}/transition`, { action: 'accept' })).status).toBe(200)
    expect(await titles('owner')).toEqual(expect.arrayContaining([expect.stringMatching(/accept/i)]))
    const detail = (await get('owner', `/api/projects/${projectId}`)).body
    expect(JSON.stringify(detail.deliverables)).toContain('accepted')
  })
})

describe('6. reminders', () => {
  it('a reminder to a colleague arrives, shows as theirs, can be completed, and an outsider cannot touch it', async () => {
    const due = new Date(Date.now() + 60_000).toISOString()
    const made = await post('owner', '/api/comms/reminders', { title: 'Send the revised drawings', dueAt: due, audience: { mode: 'specific', userIds: [co.users.ann.id] } })
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300)
    const mine = (await get('ann', '/api/comms/reminders')).body.reminders as Array<{ id: string; title: string }>
    const reminder = mine.find((r) => r.title === 'Send the revised drawings')
    expect(reminder).toBeTruthy()
    expect(JSON.stringify((await get('cat', '/api/comms/reminders')).body.reminders)).not.toContain('Send the revised drawings')
    // When it falls due, ann is told once (running the scan again does not repeat it); cat, who is not addressed, is not told.
    const { runScans } = await import('../jobs/scanners')
    const later = new Date(Date.now() + 5 * 60_000)
    emailOn()
    await runScans(later); await queue.drain(new Date(later.getTime() + 2000))
    await runScans(later); await queue.drain(new Date(later.getTime() + 2000))
    emailOff()
    // ...and by email, once each.
    const annEmail = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.ann.id)))[0].email
    const mails = inbox.filter((m) => decoded(m).includes('Send the revised drawings'))
    // The person who set it and the person it was addressed to each get exactly one; nobody else does.
    const ownerEmail = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.owner.id)))[0].email
    expect(mails.map((m) => m.to[0]).sort()).toEqual([annEmail, ownerEmail].sort())
    expect((await titles('ann')).filter((t) => t === 'Reminder due')).toHaveLength(1)
    expect(await titles('cat')).not.toContain('Reminder due')
    expect((await post('cat', `/api/comms/reminders/${reminder!.id}/done`)).status).toBeGreaterThanOrEqual(400)
    expect((await post('ann', `/api/comms/reminders/${reminder!.id}/done`)).status).toBeLessThan(300)
    expect((await post('ann', '/api/comms/reminders', { title: 'Everyone', dueAt: due, audience: { mode: 'all' } })).status).toBe(403)
  })
})

describe('7. finance: invoice, payment, expense', () => {
  let accountId = ''
  it('an invoice for the project is paid and the account and project books agree', async () => {
    const acct = await post('owner', '/api/finance/company/accounts', { name: 'Operating', openingBalance: 5000 })
    expect(acct.status).toBe(201)
    accountId = acct.body.id
    expect((await post('fin', '/api/finance/company/invoices', { invoiceNumber: 'INV-J1', issueDate: '2026-03-01', dueDate: '2026-04-01', amount: 4000, currency: 'USD', client: 'Apex Fabrication', project: 'Frame detailing', projectId })).status).toBe(201)
    expect((await post('fin', '/api/finance/company/invoices/INV-J1/payments', { amount: 4000, paymentMethod: 'wire_transfer', accountId })).status).toBeLessThan(300)
    const invoices = (await get('fin', '/api/finance/company/invoices')).body
    expect(JSON.stringify(invoices)).toMatch(/INV-J1/)
    expect((await get('ann', '/api/finance/company/invoices')).status).toBeGreaterThanOrEqual(403)
    expect((await get('client1', '/api/finance/company/invoices')).status).toBeGreaterThanOrEqual(403)
  })

  it('an expense claim is approved, reimbursed from the account, and counted once', async () => {
    const policy = await post('owner', '/api/approvals/policies', { requestType: 'expense', name: 'Expenses', mode: 'single', eligibleUserIds: [co.users.owner.id] })
    expect(policy.status, JSON.stringify(policy.body)).toBeLessThan(300)
    const claim = await post('ann', '/api/expenses/claims', { category: 'travel', description: 'Taxi to site', amount: '45.50', currency: 'USD' })
    expect(claim.status, JSON.stringify(claim.body)).toBe(201)
    const requestId = claim.body.approvalRequestId ?? claim.body.claim?.approvalRequestId
    expect((await request(app).post(`/api/approvals/requests/${requestId}/decide`).set(as('owner')).send({ workspaceId: co.id, decision: 'approve' })).status).toBeLessThan(300)
    await settle()
    const paid = await post('fin', `/api/expenses/claims/${claim.body.claim.id}/reimburse`, { accountId })
    expect(paid.status, JSON.stringify(paid.body)).toBe(200)
    expect((await post('fin', `/api/expenses/claims/${claim.body.claim.id}/reimburse`, { accountId })).status).toBe(200)
    expect(await titles('ann')).toEqual(expect.arrayContaining([expect.stringMatching(/reimbursed/i)]))
    const accounts = (await get('owner', '/api/finance/company/accounts')).body
    const row = (accounts.accounts ?? accounts).find((a: { id: string }) => a.id === accountId)
    expect(Number(row.currentBalance)).toBe(5000 + 4000 - 45.5)
  })
})

describe('8. loan to a team member', () => {
  it('is disbursed once, appears in the company books and the borrower\'s personal liabilities, and repayments keep both in step', async () => {
    const acct = await post('owner', '/api/finance/company/accounts', { name: 'Loan pot', openingBalance: 10000 })
    const loan = await post('owner', '/api/finance/company/loans', { borrowerUserId: co.users.ann.id, borrowerName: 'Ann', loanNumber: 'J-L1', principalAmount: 1000, disbursementAccountId: acct.body.id })
    expect(loan.status, JSON.stringify(loan.body)).toBe(201)
    expect(loan.body.liability.currentBalance).toBe('1000.00')
    const repay = await post('owner', `/api/finance/company/loans/${loan.body.loan.id}/payments`, { accountId: acct.body.id, amount: 400, principalAmount: 400 })
    expect(repay.status).toBe(201)
    expect(repay.body.loanBalance).toBe('600.00')
    expect(repay.body.personalLiabilityBalance).toBe('600.00')
    // The borrower sees the liability in their own personal finance, and no one else does.
    const mine = await request(app).get('/api/personal-finance/summary').set(as('ann'))
    expect(JSON.stringify(mine.body)).toContain('600')
    expect(JSON.stringify((await request(app).get('/api/personal-finance/summary').set(as('cat'))).body)).not.toContain('J-L1')
  })
})

describe('9. notices reach only the people they are for', () => {
  it('finance receives nothing from the project, quotation, RFI and client-portal side; a client receives nothing internal', async () => {
    const finance = (await titles('fin')).join(' | ')
    expect(finance).not.toMatch(/project|RFI|deliverable|quotation|task|assigned|message/i)
    const allowedForClient = [
      /^You have a new quotation$/, /^You were given access to a project$/, /^RFI \d+/, /^A deliverable is ready for your review$/, /^New message from the project team$/,
      // Money notices that are the client's own business: their receipt, their project starting, a reminder of what they owe.
      /^We received your payment$/, /^Your invoice is paid in full$/, /^Your project has started$/, /^Payment reminder$/,
    ]
    const client = await titles('client1')
    expect(client.length).toBeGreaterThan(0)
    const stray = client.filter((t) => !allowedForClient.some((re) => re.test(t)))
    expect(stray, `a client was sent internal notices: ${stray.join(' | ')}`).toEqual([])
    // Staff who are not on the project were not told about its work either.
    expect((await titles('cat')).join(' | ')).not.toMatch(/RFI|deliverable|quotation|assigned to a project/i)
  })

  it('an internal notice is never delivered to a client, a client notice never to staff, and non-members get nothing', async () => {
    const { notifyUsers } = await import('../communications/routes')
    const before = async (who: string) => (await notes(who)).length
    const [c0, f0] = [await before('client1'), await before('fin')]
    await notifyUsers(co.id, [co.users.client1.id, co.users.fin.id], { type: 'job', title: 'Internal only', body: 'x' })
    expect(await before('client1')).toBe(c0)
    expect(await before('fin')).toBe(f0 + 1)
    await notifyUsers(co.id, [co.users.client1.id, co.users.fin.id], { type: 'job', title: 'For clients only', body: 'x', audience: 'client' })
    expect(await before('client1')).toBe(c0 + 1)
    expect(await before('fin')).toBe(f0 + 1)
    const outsider = (await createTenant('JourneyOutsider', { boss: 'OWNER' })).users.boss.id
    await notifyUsers(co.id, [outsider], { type: 'job', title: 'Not a member', body: 'x', audience: 'any' })
    const stray = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientUserId, outsider))
    expect(stray).toHaveLength(0)
  })

  it('one kind of notice can be marked read without touching the rest', async () => {
    const unreadOf = async (types: string[]) => (await notes('owner')).filter((n: { type?: string; readAt?: string | null }) => !n.readAt && types.includes(n.type ?? '')).length
    const all = (await notes('owner')) as Array<{ type?: string; readAt?: string | null }>
    const approvals = all.filter((n) => !n.readAt && n.type === 'approval').length
    const others = all.filter((n) => !n.readAt && n.type !== 'approval').length
    expect(approvals + others).toBeGreaterThan(0)
    expect((await post('owner', '/api/comms/notifications/read-all', { types: ['approval'] })).status).toBe(200)
    expect(await unreadOf(['approval'])).toBe(0)
    const after = (await notes('owner')) as Array<{ type?: string; readAt?: string | null }>
    expect(after.filter((n) => !n.readAt && n.type !== 'approval').length).toBe(others)
  })
})
