/**
 * Browser smoke test: seeds a realistic company on a disposable database, then opens every screen built for the
 * sales / commission / project-operations / time / system-health work in a real browser and checks what a person sees.
 *
 *   npx vite build && npx tsx scripts/browserSmoke.ts [screenshots-folder]
 *
 * Exit code 1 if any check fails.
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Page } from 'puppeteer-core'
import { startHarness } from './browserHarness'

const shotsDir = path.resolve(process.argv[2] ?? 'smoke-screenshots')
const results: Array<{ name: string; ok: boolean; detail?: string }> = []
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  -> ${detail}`}`) }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function bodyText(page: Page) { return page.evaluate(() => document.body.innerText) }
async function waitForText(page: Page, text: string, timeout = 8000) {
  try { await page.waitForFunction((t) => document.body.innerText.toLowerCase().includes((t as string).toLowerCase()), { timeout }, text); return true } catch { return false }
}
async function clickByText(page: Page, text: string, selector = 'button, a, [role="tab"]') {
  const handle = await page.evaluateHandle((sel, t) => {
    const nodes = Array.from(document.querySelectorAll(sel)) as HTMLElement[]
    return nodes.find((n) => (n.innerText || n.textContent || '').trim().replace(/\s+/g, ' ').toLowerCase().includes((t as string).toLowerCase())) ?? null
  }, selector, text)
  const element = handle.asElement()
  if (!element) return false
  await (element as unknown as { click: () => Promise<void> }).click()
  return true
}

/** Clicks a button inside the card (article) that contains `cardText`, so the right lead is used. */
async function clickInCard(page: Page, cardText: string, buttonText: string) {
  const handle = await page.evaluateHandle((c, b) => {
    const card = Array.from(document.querySelectorAll('article')).find((a) => a.innerText.includes(c as string))
    if (!card) return null
    return Array.from(card.querySelectorAll('button')).find((n) => (n as HTMLElement).innerText.toLowerCase().includes((b as string).toLowerCase())) ?? null
  }, cardText, buttonText)
  const el = handle.asElement()
  if (!el) return false
  await (el as unknown as { click: () => Promise<void> }).click()
  return true
}
const SALES_TABS = 'nav[aria-label="Sales sections"] button'
const OPS_TABS = 'nav[aria-label="Project operations"] button'

async function main() {
  const h = await startHarness(shotsDir)
  const failed: string[] = []
  try {
    const { db } = await import('../server/db')
    const schema = await import('../server/db/app-schema')
    const { createTenant, bearer } = await import('../server/testing/fixtures')
    const { hashSessionToken, sessionExpiry } = await import('../server/auth/service')
    const { eq } = await import('drizzle-orm')

    // ---------------------------------------------------------------- seed a company through the real API
    const co = await createTenant('Northwind Detailing', { owner: 'OWNER', rep: 'SALES', ann: 'EMPLOYEE', fin: 'FINANCE', client1: 'CLIENT' })
    // The sales rep and the detailer sign in to employee portals: employee membership + employee record + portal role.
    const employee = async (who: 'rep' | 'ann', portalRole: string) => {
      await db.update(schema.memberships).set({ role: 'employee' }).where(eq(schema.memberships.userId, co.users[who].id))
      await db.insert(schema.employees).values({ workspaceId: co.id, userId: co.users[who].id, name: who === 'rep' ? 'Riya Rep' : 'Ann Detailer', portalRole, status: 'active', employeeNumber: `E-${who}` })
    }
    await employee('rep', 'sales')
    await employee('ann', 'services')
    await db.update(schema.users).set({ displayName: 'Olivia Owner' }).where(eq(schema.users.id, co.users.owner.id))

    const call = async (who: string, method: string, url: string, body?: Record<string, unknown>) => {
      const res = await fetch(`${h.baseUrl}${url}${method === 'GET' ? `${url.includes('?') ? '&' : '?'}workspaceId=${co.id}` : ''}`, {
        method, headers: { ...bearer(co.users[who]), 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify({ workspaceId: co.id, ...body }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`seed ${method} ${url} -> ${res.status} ${JSON.stringify(json)}`)
      return json as any
    }
    const clientEmail = (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, co.users.client1.id)))[0].email

    await call('owner', 'POST', '/api/commissions/policies', { kind: 'new_client', name: 'New client 10%', ratePercent: '10', effectiveFrom: '2020-01-01' })
    await call('owner', 'POST', '/api/commissions/policies', { kind: 'repeat_client', name: 'Repeat client 1%', ratePercent: '1', effectiveFrom: '2020-01-01' })
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString()
    const lead1 = await call('owner', 'POST', '/api/sales/leads', { companyName: 'Harbor Steel', clientName: 'Mia Chen', email: 'mia@harborsteel.example', phone: '+15552001001', ownerUserId: co.users.rep.id, nextFollowUpAt: inDays(-1), estimatedValue: 25000 })
    await call('owner', 'POST', '/api/sales/leads', { companyName: 'Summit Builders', clientName: 'Raj Patel', phone: '+15552001002', ownerUserId: co.users.rep.id, nextFollowUpAt: inDays(2) })
    await call('owner', 'POST', '/api/telephony/calls', { leadId: lead1.id, direction: 'outbound', externalNumber: '+15552001001', status: 'completed', durationSeconds: 240, disposition: 'interested', notes: 'Wants a quote for the warehouse frame' })
    const won = await call('owner', 'POST', '/api/sales/leads', { companyName: 'Apex Fabrication', clientName: 'Sam Lee', phone: '+15552001003', ownerUserId: co.users.rep.id })
    const quote = await call('owner', 'POST', '/api/sales/quotes', { leadId: won.id, title: 'Frame detailing', clientEmail, currency: 'USD', items: [{ description: 'Detailing', quantity: '1', unitPrice: '10000.00' }] })
    await call('owner', 'POST', `/api/sales/quotes/${quote.id}/submit-for-approval`)
    await call('owner', 'POST', `/api/sales/quotes/${quote.id}/approve`)
    await call('owner', 'POST', `/api/sales/quotes/${quote.id}/send`)
    await call('client1', 'POST', `/api/sales/client/quotes/${quote.id}/decision`, { decision: 'accepted' })
    const converted = await call('owner', 'POST', `/api/sales/quotes/${quote.id}/convert-to-project`)
    const projectId = converted.project.id as string
    await call('owner', 'PATCH', `/api/projects/${projectId}`, { dueDate: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10) })
    await call('owner', 'PUT', `/api/projects/people/${co.users.ann.id}/skills`, { skills: ['bim', 'detailing'], weeklyCapacityHours: 40 })
    await call('owner', 'POST', `/api/projects/${projectId}/activate`)
    await call('owner', 'POST', `/api/projects/${projectId}/auto-assign`, { skills: ['bim'] })
    await call('owner', 'POST', `/api/projects/${projectId}/tasks`, { title: 'Model the frame', estimatedHours: 12 })
    await call('owner', 'POST', '/api/projects', { name: 'Warehouse extension', budget: 40000 })
    await call('owner', 'POST', '/api/finance/company/accounts', { name: 'Operating', openingBalance: 5000 })
    await call('owner', 'POST', '/api/finance/company/invoices', { invoiceNumber: 'INV-1001', issueDate: '2026-03-01', dueDate: '2026-04-01', amount: 4000, currency: 'USD', client: 'Apex Fabrication', project: 'Frame detailing', projectId })
    await call('owner', 'POST', '/api/finance/company/invoices/INV-1001/payments', { amount: 4000, paymentMethod: 'wire_transfer' })

    const sessionFor = async (userId: string) => {
      const token = randomBytes(32).toString('hex')
      await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: sessionExpiry() })
      return token
    }

    // ---------------------------------------------------------------- 1. the owner
    const ownerPage = await h.newPage(await sessionFor(co.users.owner.id), 'owner')
    await ownerPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('owner dashboard loads and lists the company', await waitForText(ownerPage, 'Northwind Detailing'))
    await clickByText(ownerPage, 'Northwind Detailing')
    check('owner opens the company workspace', await waitForText(ownerPage, 'Company Navigation'))
    await h.shot(ownerPage, '02-company-workspace')

    // Sales & Clients
    check('company nav has Sales & Clients', await clickByText(ownerPage, 'Sales & Clients'))
    check('follow-ups: team view shows the overdue lead', await waitForText(ownerPage, 'Team follow-ups') && await waitForText(ownerPage, 'Harbor Steel'))
    check('follow-ups: flags the overdue item', (await bodyText(ownerPage)).includes('overdue'))
    await h.shot(ownerPage, '03-owner-followups')
    await clickByText(ownerPage, 'Pipeline & dialer')
    check('pipeline: leads listed', await waitForText(ownerPage, 'Workspace sales pipeline') && await waitForText(ownerPage, 'Summit Builders'))
    const opened = await clickInCard(ownerPage, 'Harbor Steel', 'Calls & ownership')
    check('lead panel opens', opened && await waitForText(ownerPage, 'Call history'))
    check('lead panel: shows the logged call and its outcome', await waitForText(ownerPage, 'interested'))
    check('lead panel: owner can reassign and merge', await waitForText(ownerPage, 'Reassign lead') && await waitForText(ownerPage, 'Merge into another lead'))
    check('lead panel: ownership history', await waitForText(ownerPage, 'Ownership history'))
    await h.shot(ownerPage, '04-owner-lead-panel')
    await clickByText(ownerPage, 'Clients', SALES_TABS)
    check('clients: list shows the converted client and who won them', await waitForText(ownerPage, 'Sam Lee') && await waitForText(ownerPage, 'Won by'))
    await h.shot(ownerPage, '05-owner-clients')
    await clickByText(ownerPage, 'Call log', SALES_TABS)
    check('call log: all team calls', await waitForText(ownerPage, 'All team calls') && await waitForText(ownerPage, '+15552001001'))
    await clickByText(ownerPage, 'Commissions', SALES_TABS)
    check('commissions: summary and the accrued commission', await waitForText(ownerPage, '400.00'))
    check('commissions: policies visible to the owner', await waitForText(ownerPage, 'New client 10%'))
    await h.shot(ownerPage, '06-owner-commissions')
    check('commissions: owner can approve', await clickByText(ownerPage, 'Approve'))
    check('commissions: confirms the approval', await waitForText(ownerPage, 'Commission marked approved'))
    await clickByText(ownerPage, 'Phone providers', SALES_TABS)
    check('phone providers: setup screen', await waitForText(ownerPage, 'Connect a provider') && await waitForText(ownerPage, 'Quo'))
    await ownerPage.select('select[aria-label="Provider"]', 'google_voice')
    check('phone providers: Google Voice explains it has no API', await waitForText(ownerPage, 'public API'))
    check('phone providers: create a connection', await clickByText(ownerPage, 'Create connection') && await waitForText(ownerPage, 'Connection created'))
    await ownerPage.type('input[aria-label="Phone number to block"]', '+15559990000')
    await clickByText(ownerPage, 'Add number')
    check('do-not-call: number is added and listed', await waitForText(ownerPage, '+15559990000'))
    await h.shot(ownerPage, '07-owner-phone')

    // Project Operations
    await clickByText(ownerPage, 'Project Operations')
    check('project ops: workload counts', await waitForText(ownerPage, 'Active projects') && await waitForText(ownerPage, 'People and capacity'))
    check('project ops: estimated vs actual hours table', await waitForText(ownerPage, 'Estimated vs actual hours') && await waitForText(ownerPage, 'Frame detailing'))
    await h.shot(ownerPage, '08-ops-workload')
    await clickByText(ownerPage, 'Start & assign', OPS_TABS)
    check('start & assign: planning project waits to start', await waitForText(ownerPage, 'Warehouse extension') && await waitForText(ownerPage, 'Waiting to start'))
    check('start & assign: check the start rule', await clickByText(ownerPage, 'Check start rule') && await waitForText(ownerPage, 'No requirement'))
    check('start & assign: start the project', await clickByText(ownerPage, 'Start project') && await waitForText(ownerPage, 'Project started'))
    check('start & assign: unstaffed project goes to the queue', await waitForText(ownerPage, 'nobody assigned'))
    check('start & assign: recommend people with reasons', await clickByText(ownerPage, 'Recommend people') && await waitForText(ownerPage, 'weekly capacity'))
    await h.shot(ownerPage, '09-ops-start-assign')
    await clickByText(ownerPage, 'Timesheets', OPS_TABS)
    check('timesheets screen', await waitForText(ownerPage, 'Timesheets waiting for review'))
    await clickByText(ownerPage, 'Rules & skills', OPS_TABS)
    check('rules screen: start rule, calendar and skills', await waitForText(ownerPage, 'When can a project start?') && await waitForText(ownerPage, 'Team skills and capacity'))
    await h.shot(ownerPage, '10-ops-rules')

    // System Health
    await clickByText(ownerPage, 'System Health')
    check('system health: scheduler status is honest', await waitForText(ownerPage, 'Background scheduler') && await waitForText(ownerPage, 'not running'))
    check('system health: email is not claimed to work', await waitForText(ownerPage, 'not configured'))
    await h.shot(ownerPage, '11-system-health')

    // ---------------------------------------------------------------- 2. the salesperson
    const repPage = await h.newPage(await sessionFor(co.users.rep.id), 'sales-rep')
    await repPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('sales portal: my follow-ups panel', await waitForText(repPage, 'My follow-ups') && await waitForText(repPage, 'Harbor Steel'))
    check('sales portal: pipeline', await waitForText(repPage, 'Workspace sales pipeline'))
    check('sales portal: own commission', await waitForText(repPage, 'My commissions') && await waitForText(repPage, '400.00'))
    const repText = await bodyText(repPage)
    check('sales portal: cannot see manager controls', !repText.includes('Connect a provider') && !repText.includes('Create policy'))
    await h.shot(repPage, '12-sales-portal')
    check('sales portal: lead panel has a dial button', await clickInCard(repPage, 'Harbor Steel', 'Calls & ownership') && await waitForText(repPage, 'Dial +1555'))
    const dialResponse = repPage.waitForResponse((r) => r.url().includes('/api/telephony/calls/dial') && r.request().method() === 'POST', { timeout: 8000 }).catch(() => null)
    await clickByText(repPage, 'Dial +1555')
    const dial = await dialResponse
    check('sales portal: dial records the attempt on the server', !!dial && dial.status() === 201)
    await sleep(500)
    check('sales portal: page survives handing off to the phone', (await bodyText(repPage)).length > 100)
    check('sales portal: cannot reassign leads', !(await bodyText(repPage)).includes('Reassign lead'))
    await h.shot(repPage, '13-sales-dial')

    // ---------------------------------------------------------------- 3. the detailer
    const annPage = await h.newPage(await sessionFor(co.users.ann.id), 'detailer')
    await annPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    await sleep(800)
    await clickByText(annPage, 'Projects')
    check('time clock: shown on the Projects page', await waitForText(annPage, 'Time clock'))
    check('time clock: lists active projects with a deadline', await waitForText(annPage, 'My active projects') && await waitForText(annPage, 'working days remaining'))
    await h.shot(annPage, '14-time-clock')
    await annPage.select('select[aria-label="Project"]', projectId)
    check('time clock: start', await clickByText(annPage, 'Start timer') && await waitForText(annPage, 'Timer started'))
    check('time clock: says the server counts the time', await waitForText(annPage, 'counted by the server'))
    await sleep(2200)
    const running = await annPage.evaluate(() => (document.body.innerText.match(/\d\d:\d\d:\d\d/) || [''])[0])
    check('time clock: the display advances', running !== '' && running !== '00:00:00', running)
    await annPage.reload({ waitUntil: 'networkidle2' })
    await clickByText(annPage, 'Projects')
    check('time clock: still running after a page reload', await waitForText(annPage, 'Working on'))
    const afterReload = await annPage.evaluate(() => (document.body.innerText.match(/\d\d:\d\d:\d\d/) || [''])[0])
    check('time clock: elapsed time survives the reload (not reset)', afterReload !== '' && afterReload !== '00:00:00' && afterReload >= running, `${running} -> ${afterReload}`)
    check('time clock: pause', await clickByText(annPage, 'Pause') && await waitForText(annPage, 'Timer paused'))
    await sleep(700) // let the screen finish refreshing before the next click, as a person would
    check('time clock: resume', await clickByText(annPage, 'Resume') && await waitForText(annPage, 'Timer resumed'))
    await sleep(700)
    check('time clock: stop', await clickByText(annPage, 'Stop') && await waitForText(annPage, 'Timer stopped'))
    check('time clock: recent time can be submitted', await waitForText(annPage, 'Recent time') && await clickByText(annPage, 'for review') && await waitForText(annPage, 'Nothing is approved until they review it'))
    await h.shot(annPage, '15-time-clock-stopped')
    await clickByText(ownerPage, 'Project Operations')
    await clickByText(ownerPage, 'Timesheets', OPS_TABS)
    check('owner sees the submitted timesheet', await waitForText(ownerPage, 'Approve') && await waitForText(ownerPage, 'Frame detailing'))
    check('owner can approve the timesheet', await clickByText(ownerPage, 'Approve') && await waitForText(ownerPage, 'Time approved'))
    await h.shot(ownerPage, '16-owner-timesheet')

    // ---------------------------------------------------------------- 4. the client
    const clientPage = await h.newPage(await sessionFor(co.users.client1.id), 'client')
    await clientPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('client portal shows their project', await waitForText(clientPage, 'Frame detailing'))
    const clientText = await bodyText(clientPage)
    check('client portal does not leak internal data', !clientText.includes('Model the frame') && !clientText.includes('Warehouse extension') && !clientText.includes('Harbor Steel') && !clientText.includes('400.00'))
    await h.shot(clientPage, '17-client-portal')
  } catch (error) {
    console.error('HARNESS ERROR', error)
    failed.push(String(error))
  } finally {
    console.log('--- browser problems ---\n' + (h.problems.length ? Array.from(new Set(h.problems)).join('\n') : '(none)'))
    await h.stop()
  }
  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} checks passed`)
  process.exit(bad.length || failed.length ? 1 : 0)
}

void main()
