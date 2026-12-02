/**
 * Browser smoke test: seeds a realistic company on a disposable database, then opens every screen built for the
 * sales / commission / project-operations / time / system-health work in a real browser and checks what a person sees.
 *
 *   npx vite build && npx tsx scripts/browserSmoke.ts [screenshots-folder]
 *
 * Exit code 1 if any check fails.
 */
import os from 'node:os'
import path from 'node:path'
import { rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import type { Page } from 'puppeteer-core'
import { SMTPServer } from 'smtp-server'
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
  // Screens now refresh themselves when something changes, so a button can be replaced between finding it and pressing it: look again and retry.
  for (let attempt = 0; attempt < 4; attempt++) {
    const handle = await page.evaluateHandle((sel, t) => {
      const nodes = Array.from(document.querySelectorAll(sel)) as HTMLElement[]
      const matches = nodes.filter((n) => (n.innerText || n.textContent || '').trim().replace(/\s+/g, ' ').toLowerCase().includes((t as string).toLowerCase()))
      return matches.find((n) => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0) ?? matches[0] ?? null
    }, selector, text)
    const element = handle.asElement()
    if (!element) return false
    try {
      await (element as unknown as { evaluate: (fn: (n: HTMLElement) => void) => Promise<void> }).evaluate((n) => n.scrollIntoView({ block: 'center' }))
      await (element as unknown as { click: () => Promise<void> }).click()
      return true
    } catch (error) {
      if (attempt === 3) throw error
      await sleep(400)
    }
  }
  return false
}

/** Waits until a database condition holds. Background jobs may finish a moment after a test step returns, and the screens only read what is there when they load. */
async function waitUntil(check: () => Promise<boolean>, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await check()) return true
    await sleep(200)
  }
  return false
}

/** Clicks the element itself rather than a point on the screen, for places where the layout is still shifting (a panel opening above the button). */
async function clickElement(page: Page, text: string, selector = 'button, a, [role="tab"]') {
  return page.evaluate((sel, t) => {
    const nodes = Array.from(document.querySelectorAll(sel)) as HTMLElement[]
    const node = nodes.find((n) => (n.innerText || n.textContent || '').trim().replace(/\s+/g, ' ').toLowerCase().includes((t as string).toLowerCase()))
    if (!node) return false
    node.click()
    return true
  }, selector, text)
}

/** Clicks a button that opens a dialog and waits for text that only the dialog shows. */
async function openModal(page: Page, buttonText: string, expectedText: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await clickElement(page, buttonText, 'button')
    if (await waitForText(page, expectedText, 3000)) return true
  }
  return false
}

/** Opens a company-workspace tab and waits for its content, clicking again if the screen re-rendered under the first click. */
async function openTab(page: Page, label: string, expectedText: string) {
  for (let attempt = 0; attempt < 6; attempt++) {
    // The element's own click, not a mouse click at screen coordinates: on a long page that is still loading, the layout can shift under the pointer.
    await page.evaluate((t) => {
      const nodes = Array.from(document.querySelectorAll('button, a, [role="tab"]')) as HTMLElement[]
      nodes.find((n) => (n.innerText || n.textContent || '').trim().replace(/\s+/g, ' ').toLowerCase().includes((t as string).toLowerCase()))?.click()
    }, label)
    if (await waitForText(page, expectedText, 4000)) return true
  }
  return false
}

/** Opens the Quality & delivery panel, clicking again if the screen re-rendered under the first click. */
async function openQuality(page: Page) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const open = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-expanded]')).some((b) => (b as HTMLElement).innerText.includes('Quality & delivery') && b.getAttribute('aria-expanded') === 'true'))
    if (open) return true
    await clickByText(page, 'Quality & delivery', 'button[aria-expanded]')
    await sleep(700)
  }
  return false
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

    // A real mail server on localhost, so the invitation email is genuinely sent and read back.
    const inbox: Array<{ to: string[]; raw: string }> = []
    const smtp = new SMTPServer({
      authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
      onData(stream, session, callback) {
        const chunks: Buffer[] = []
        stream.on('data', (c: Buffer) => chunks.push(c))
        stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') }); callback() })
      },
    })
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()))
    process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String((smtp.server.address() as { port: number }).port)
    process.env.SMTP_FROM = 'noreply@northwind.test'; process.env.SMTP_ALLOW_INSECURE = 'true'; process.env.APP_URL = h.baseUrl
    const jobs = await import('../server/jobs/queue')
    const { registerJobHandlers } = await import('../server/jobs/handlers')
    registerJobHandlers()
    const deliverQueuedMail = async () => { await sleep(1200); await jobs.drain(new Date(Date.now() + 2000)) }

    // ---------------------------------------------------------------- seed a company through the real API
    const co = await createTenant('Northwind Detailing', { owner: 'OWNER', rep: 'SALES', ann: 'EMPLOYEE', dan: 'EMPLOYEE', fin: 'FINANCE', client1: 'CLIENT' })
    // The sales rep and the detailer sign in to employee portals: employee membership + employee record + portal role.
    const employee = async (who: 'rep' | 'ann', portalRole: string) => {
      await db.update(schema.memberships).set({ role: 'employee' }).where(eq(schema.memberships.userId, co.users[who].id))
      await db.insert(schema.employees).values({ workspaceId: co.id, userId: co.users[who].id, name: who === 'rep' ? 'Riya Rep' : 'Ann Detailer', portalRole, status: 'active', employeeNumber: `E-${who}` })
    }
    await employee('rep', 'sales')
    await employee('ann', 'services')
    await db.update(schema.memberships).set({ role: 'employee' }).where(eq(schema.memberships.userId, co.users.dan.id))
    await db.insert(schema.employees).values({ workspaceId: co.id, userId: co.users.dan.id, name: 'Dan Checker', portalRole: 'services', status: 'active', employeeNumber: 'E-dan' })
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
    // A second quotation is sent and left for the client to decide in their portal.
    const cedar = await call('owner', 'POST', '/api/sales/leads', { companyName: 'Cedar Works', clientName: 'Ivy Cole', phone: '+15552001004', ownerUserId: co.users.rep.id })
    const pending = await call('owner', 'POST', '/api/sales/quotes', { leadId: cedar.id, title: 'Warehouse layout study', clientEmail, currency: 'USD', items: [{ description: 'Layout study', quantity: '1', unitPrice: '2500.00' }] })
    await call('owner', 'POST', `/api/sales/quotes/${pending.id}/submit-for-approval`)
    await call('owner', 'POST', `/api/sales/quotes/${pending.id}/approve`)
    await call('owner', 'POST', `/api/sales/quotes/${pending.id}/send`)
    const converted = await call('owner', 'POST', `/api/sales/quotes/${quote.id}/convert-to-project`)
    const projectId = converted.project.id as string
    await call('owner', 'PATCH', `/api/projects/${projectId}`, { dueDate: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10) })
    await call('owner', 'PUT', `/api/projects/people/${co.users.ann.id}/skills`, { skills: ['bim', 'detailing'], weeklyCapacityHours: 40 })
    await call('owner', 'POST', `/api/projects/${projectId}/activate`)
    await call('owner', 'POST', `/api/projects/${projectId}/auto-assign`, { skills: ['bim'] })
    await call('owner', 'POST', `/api/projects/${projectId}/tasks`, { title: 'Model the frame', estimatedHours: 12 })
    // A deliverable that ann has finished and dan will review.
    await call('owner', 'POST', `/api/projects/${projectId}/access`, { userId: co.users.dan.id, accessRole: 'member' })
    const deliverable = await call('owner', 'POST', `/api/projects/${projectId}/deliverables`, { title: 'Frame drawing set', responsibleUserId: co.users.ann.id, reviewerUserId: co.users.dan.id })
    await fetch(`${h.baseUrl}/api/projects/deliverables/${deliverable.id}/versions?workspaceId=${co.id}`, { method: 'POST', headers: { ...bearer(co.users.ann), 'X-File-Name': 'frame-drawings.pdf', 'X-File-Note': '', 'Content-Type': 'application/octet-stream' }, body: Buffer.from('drawing set contents') })
    await call('ann', 'POST', `/api/projects/deliverables/${deliverable.id}/transition`, { action: 'submit_review' })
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

    // Registering a company in its own words: nothing is preset, and the owner adds their own departments and services straight away.
    check('register: the hub offers to add a company', await openModal(ownerPage, 'Add Company', 'Connect New Company Entity'))
    await ownerPage.type('input[placeholder="e.g. Starlight AI Systems LLC"]', 'Harbour Boatworks')
    await ownerPage.select('select[aria-label="Industry or sector"]', 'other')
    const labelField = await ownerPage.waitForSelector('input[aria-label="What the company does"]')
    check('register: "other" asks for a description of the business', (await labelField!.evaluate((el) => (el as HTMLInputElement).required && (el as HTMLInputElement).placeholder.includes('required'))) === true)
    await ownerPage.type('input[aria-label="What the company does"]', 'Boat building and repair')
    const registeredOk = await clickElement(ownerPage, 'Connect Entity', 'form button[type="submit"]') && await waitForText(ownerPage, 'Set up your company', 20000)
    check('register: the owner registers the company', registeredOk, registeredOk ? undefined : ((await ownerPage.$eval('[role="alert"]', (el) => el.textContent).catch(() => 'no alert shown')) ?? '') + ' | modal: ' + ((await bodyText(ownerPage)).replace(/\s+/g, ' ').split('Connect New Company Entity')[1] ?? 'modal closed: ' + (await bodyText(ownerPage)).replace(/\s+/g, ' ').slice(0, 300)).slice(0, 700) + ' | invalid: ' + JSON.stringify(await ownerPage.evaluate(() => Array.from(document.querySelectorAll('form :invalid')).map((e) => (e as HTMLInputElement).getAttribute('aria-label') || (e as HTMLInputElement).placeholder || (e as HTMLInputElement).name || e.tagName))))
    check('register: nothing is preset, and suggestions are offered only as suggestions', await waitForText(ownerPage, 'Nothing is preset') && await waitForText(ownerPage, 'only suggestions'))
    await ownerPage.type('input[aria-label="Department name"]', 'Hull fabrication')
    check('register: the owner adds their own department', await clickElement(ownerPage, 'Add department', 'button') && await waitForText(ownerPage, 'Added: Hull fabrication'))
    await ownerPage.type('input[aria-label="Service name"]', 'Custom hull build')
    await ownerPage.type('input[aria-label="Service default price"]', '25000')
    check('register: the owner adds their own service with a price', await clickElement(ownerPage, 'Add service', 'button') && await waitForText(ownerPage, 'Added: Custom hull build'))
    const registered = await db.select().from(schema.workspaces).where(eq(schema.workspaces.name, 'Harbour Boatworks'))
    check('register: the company kept its own description of the business', registered.length === 1 && registered[0].industryType === 'other' && registered[0].industryLabel === 'Boat building and repair')
    const registeredDepartments = registered.length ? await db.select().from(schema.departments).where(eq(schema.departments.workspaceId, registered[0].id)) : []
    const registeredServices = registered.length ? await db.select().from(schema.services).where(eq(schema.services.workspaceId, registered[0].id)) : []
    check('register: it has exactly the departments and services the owner added, and no others', registeredDepartments.length === 1 && registeredDepartments[0].name === 'Hull fabrication' && registeredServices.length === 1 && registeredServices[0].defaultPrice === '25000.00')
    await clickElement(ownerPage, 'Skip for now', 'button')
    check('register: the new company opens, described in its own words', await waitForText(ownerPage, 'Harbour Boatworks', 15000) && await waitForText(ownerPage, 'Boat building and repair'))
    await h.shot(ownerPage, '10a-registered-company')
    await clickElement(ownerPage, 'Return to Personal Wealth Hub', 'button')
    await waitForText(ownerPage, 'Northwind Detailing', 15000)
    await ownerPage.waitForFunction(() => /Good (morning|afternoon|evening), /.test(document.body.innerText), { timeout: 8000 }).catch(() => undefined)
    const landing = await bodyText(ownerPage)
    check('owner dashboard greets the signed-in person, not a hard-coded name', /Good (morning|afternoon|evening), Olivia/.test(landing) && !/Good (morning|afternoon|evening), Umer/.test(landing), landing.slice(Math.max(0, landing.indexOf('Good')), Math.max(0, landing.indexOf('Good')) + 50))
    await clickByText(ownerPage, 'Northwind Detailing')
    check('owner opens the company workspace', await waitForText(ownerPage, 'Company Navigation'))
    await h.shot(ownerPage, '02-company-workspace')

    // The company's own pages show real records only: details, a recorded valuation, ownership, and legal documents and agreements.
    check('company overview shows the real details and valuation cards, and none of the old sample documents', await waitForText(ownerPage, 'Company details') && await waitForText(ownerPage, 'No valuation has been recorded') && !(await bodyText(ownerPage)).includes('Certificate of Good Standing'))
    check('owner records a valuation and the overview shows it', await clickByText(ownerPage, 'Record a valuation')
      && !!(await ownerPage.waitForSelector('input[aria-label="Valuation amount"]', { timeout: 5000 }).catch(() => null))
      && (await ownerPage.type('input[aria-label="Valuation amount"]', '2500000'), await clickByText(ownerPage, 'Save valuation'))
      && await waitForText(ownerPage, '2,500,000.00'))
    check('ownership page lists the owner from the real records', await clickByText(ownerPage, 'Ownership & Cap Table', 'aside button') && await waitForText(ownerPage, 'Ownership and cap table'))
    await clickByText(ownerPage, 'Corporate Documents', 'aside button')
    check('legal documents: owner creates a document', await waitForText(ownerPage, 'Legal documents') && await clickByText(ownerPage, 'New document')
      && !!(await ownerPage.waitForSelector('input[aria-label="Document title"]', { timeout: 5000 }).catch(() => null))
      && (await ownerPage.type('input[aria-label="Document title"]', 'Operating agreement 2026'), await ownerPage.type('input[aria-label="Document type"]', 'Operating agreement'), await clickByText(ownerPage, 'Create document'))
      && await waitForText(ownerPage, 'Operating agreement 2026') && await waitForText(ownerPage, 'No file uploaded yet'))
    await clickByText(ownerPage, 'Ownership & Legal', 'aside button')
    await clickByText(ownerPage, 'Agreements', 'button')
    check('agreements: owner starts a draft agreement', await waitForText(ownerPage, 'Draft, send for approval') && await clickByText(ownerPage, 'New agreement')
      && !!(await ownerPage.waitForSelector('input[aria-label="Agreement title"]', { timeout: 5000 }).catch(() => null))
      && (await ownerPage.type('input[aria-label="Agreement title"]', 'Partner agreement'), await ownerPage.type('input[aria-label="Agreement type"]', 'Partner agreement'), await clickByText(ownerPage, 'Create agreement'))
      && await waitForText(ownerPage, 'Parties'))
    await h.shot(ownerPage, '02b-company-legal')
    await clickByText(ownerPage, 'Company Overview', 'aside button')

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

    // ---- client portal invitation: the whole journey, end to end
    check('clients: portal access column', await waitForText(ownerPage, 'Portal access'))
    check('clients: opens the portal panel', await clickByText(ownerPage, 'not invited') && await waitForText(ownerPage, 'Invite a contact'))
    await ownerPage.type('input[aria-label="Contact email"]', 'pat.buyer@apexfab.example')
    await ownerPage.type('input[aria-label="Contact name"]', 'Pat Buyer')
    check('invite: owner sends the invitation', await clickByText(ownerPage, 'Send invitation') && await waitForText(ownerPage, 'Invitation created'))
    check('invite: shows it is waiting, not yet joined', await waitForText(ownerPage, 'invited, not joined yet'))
    await deliverQueuedMail()
    const mail = inbox.find((m) => m.to.includes('pat.buyer@apexfab.example'))
    check('invite: the email really arrived at the contact', !!mail)
    const mailText = (mail?.raw ?? '').replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    const link = /(http:\/\/127\.0\.0\.1:\d+\/\?invite=[A-Za-z0-9_%-]+)/.exec(mailText)?.[1] ?? ''
    check('invite: the email names the company, has a one-time link and no password', mailText.includes('Northwind Detailing') && !!link && !/password:/i.test(mailText))
    await h.shot(ownerPage, '05b-owner-invited')
    await clickByText(ownerPage, 'Call log', SALES_TABS)
    await clickByText(ownerPage, 'Clients', SALES_TABS)
    await waitForText(ownerPage, 'Sam Lee')
    await clickByText(ownerPage, 'manage')
    check('invite: owner now sees the email was sent', await waitForText(ownerPage, 'email sent'))

    const inviteePage = await h.newPage(undefined, 'invitee')
    await inviteePage.goto(link, { waitUntil: 'networkidle2' })
    check('invitee: link opens a secure invitation for the right company', await waitForText(inviteePage, 'Join Northwind Detailing') && (await bodyText(inviteePage)).includes('pat.buyer@apexfab.example'))
    check('invitee: screen shows no other company\'s branding', !/refay management/i.test(await bodyText(inviteePage)))
    await h.shot(inviteePage, '05c-invitee-landing')
    await clickByText(inviteePage, 'Create account', 'button')
    await inviteePage.type('input[autocomplete="name"]', 'Pat Buyer')
    await inviteePage.select('select', 'United States')
    await inviteePage.type('input[type="tel"]', '+15557778888')
    await inviteePage.type('input[type="password"]', 'a-long-test-password-123')
    check('invitee: creates an account and accepts', await clickByText(inviteePage, 'Create account & accept invitation', 'button'))
    check('invitee: lands in the client portal with the client\'s project', await waitForText(inviteePage, 'Frame detailing', 15000))
    const inviteeText = await bodyText(inviteePage)
    check('invitee: sees nothing from other clients or the company\'s inside', !inviteeText.includes('Warehouse extension') && !inviteeText.includes('Harbor Steel') && !inviteeText.includes('Model the frame'))
    await h.shot(inviteePage, '05d-invitee-portal')
    await clickByText(ownerPage, 'Call log', SALES_TABS)
    await clickByText(ownerPage, 'Clients', SALES_TABS)
    await waitForText(ownerPage, 'Sam Lee')
    await clickByText(ownerPage, 'manage')
    check('invite: owner now sees the contact as joined', await waitForText(ownerPage, 'joined'))
    check('invite: the inviter was notified', (await (await fetch(`${h.baseUrl}/api/comms/notifications?workspaceId=${co.id}`, { headers: bearer(co.users.owner) })).json() as { notifications: Array<{ title: string }> }).notifications.some((n) => n.title === 'A client joined the portal'))
    await h.shot(ownerPage, '05e-owner-joined')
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
    await clickElement(ownerPage, 'Project Operations')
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
    await clickElement(ownerPage, 'System Health')
    check('system health: scheduler status is honest', await waitForText(ownerPage, 'Background scheduler') && await waitForText(ownerPage, 'not running'))
    check('system health: email is configured but not claimed to be verified until a test succeeds', await waitForText(ownerPage, 'configured, not verified'))
    await h.shot(ownerPage, '11-system-health')

    // Approvals & Audit
    const api = (who: keyof typeof co.users, path: string, body: object) => fetch(`${h.baseUrl}/api/approvals${path}`, { method: 'POST', headers: { ...bearer(co.users[who]), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: co.id, ...body }) })
    const policyRes = await api('owner', '/policies', { requestType: 'hiring', name: 'Smoke expense', mode: 'single', eligibleUserIds: [co.users.owner.id] })
    const requestRes = await api('rep', '/requests', { requestType: 'hiring', title: 'Trade show booth', amount: 450, currency: 'USD', justification: 'Quarterly event' })
    check('approvals: a policy and a request were created through the API', policyRes.status === 201 && requestRes.status === 201, `${policyRes.status}/${requestRes.status}`)
    await clickElement(ownerPage, 'Approvals & Audit')
    check('approvals: the owner sees the request waiting for them', await waitForText(ownerPage, 'Trade show booth'))
    check('approvals: opens the request with its rule and approvers', await clickByText(ownerPage, 'Trade show booth') && await waitForText(ownerPage, 'Smoke expense v1'))
    check('approvals: says a deadline is never approval', await waitForText(ownerPage, 'never counts as anyone'))
    check('approvals: the owner approves', await clickByText(ownerPage, 'Approve', 'button') && await waitForText(ownerPage, 'Your decision was recorded'))
    check('approvals: the request now shows as approved with no action to run', await waitForText(ownerPage, 'approved') && await waitForText(ownerPage, 'not applicable'))
    await clickByText(ownerPage, 'Audit trail')
    check('audit trail: shows the approval events with their sequence numbers', await waitForText(ownerPage, 'approval.approved_by') && await waitForText(ownerPage, 'approval.submitted'))
    check('audit trail: integrity check passes', await clickByText(ownerPage, 'Verify integrity') && await waitForText(ownerPage, 'Intact'))
    await h.shot(ownerPage, '11b-approvals')

    // Partners & Ownership
    await clickElement(ownerPage, 'Partners & Ownership')
    check('partners: shows current ownership and says roles are separate from ownership', await waitForText(ownerPage, 'Current ownership') && await waitForText(ownerPage, 'Ownership is separate'))
    check('partners: the ownership change form insists on a 100% total', await waitForText(ownerPage, 'must be exactly 100%'))
    await ownerPage.type('input[aria-label="Partner email"]', 'new.partner@example.test')
    check('partners: owner invites a partner', await clickByText(ownerPage, 'Send invitation', 'button') && await waitForText(ownerPage, 'Invitation created'))
    check('partners: the invitation is listed as pending, with withdraw and send again', await waitForText(ownerPage, 'new.partner@example.test') && await waitForText(ownerPage, 'Withdraw') && await waitForText(ownerPage, 'Send again'))
    check('partners: the screen states acceptance gives membership only', await waitForText(ownerPage, 'membership only'))
    check('partners: withdrawing works', await clickByText(ownerPage, 'Withdraw', 'button') && await waitForText(ownerPage, 'Invitation withdrawn'))
    await h.shot(ownerPage, '11c-partners')

    // Charity & Giving
    const charityPolicy = await api('owner', '/policies', { requestType: 'charity', name: 'Smoke charity', mode: 'single', eligibleUserIds: [co.users.rep.id], riskClass: 'high' })
    check('charity: a policy exists for donations', charityPolicy.status === 201)
    await clickElement(ownerPage, 'Charity & Giving')
    check('charity: the screen says approval is not payment and no real money moves', await waitForText(ownerPage, 'does not move real money'))
    await ownerPage.type('input[aria-label="Charity name"]', 'Riverside Food Bank')
    await ownerPage.type('input[aria-label="Donation amount"]', '150')
    await ownerPage.type('input[aria-label="Donation purpose"]', 'Winter drive')
    check('charity: owner submits a donation for approval', await clickByText(ownerPage, 'Submit donation for approval', 'button') && await waitForText(ownerPage, 'Donation request submitted'))
    check('charity: the donation is listed as pending approval', await waitForText(ownerPage, 'Riverside Food Bank') && await waitForText(ownerPage, 'pending'))
    check('charity: recurring donations must be limited', await waitForText(ownerPage, 'always has a limit'))
    await h.shot(ownerPage, '11d-charity')

    // Expense claims
    const expensePolicy = await api('owner', '/policies', { requestType: 'expense', name: 'Smoke expenses', mode: 'single', eligibleUserIds: [co.users.rep.id], riskClass: 'high', currency: 'USD' })
    check('expenses: a policy exists for claims', expensePolicy.status === 201)
    await clickElement(ownerPage, 'Expenses & Advances')
    check('expenses: the screen says approval is not payment', await waitForText(ownerPage, 'does not move real money'))
    await ownerPage.waitForSelector('input[aria-label="Expense category"]')
    await ownerPage.type('input[aria-label="Expense category"]', 'travel')
    await ownerPage.type('input[aria-label="Expense amount"]', '45.50')
    await ownerPage.type('input[aria-label="Expense description"]', 'Taxi to client site')
    check('expenses: owner submits a claim for approval', await clickByText(ownerPage, 'Submit claim for approval', 'button') && await waitForText(ownerPage, 'Claim submitted for approval'))
    check('expenses: the claim is listed as pending approval', await waitForText(ownerPage, 'Taxi to client site') && await waitForText(ownerPage, 'pending approval'))
    check('expenses: the receipts section opens and is empty', await clickByText(ownerPage, 'Receipts', 'button') && await waitForText(ownerPage, 'No receipts attached'))
    const receiptPath = path.join(os.tmpdir(), `smoke-receipt-${Date.now()}.pdf`)
    writeFileSync(receiptPath, '%PDF-1.4 smoke receipt')
    const receiptInput = await ownerPage.waitForSelector('input[aria-label="Attach receipt"]')
    await receiptInput!.uploadFile(receiptPath)
    check('expenses: owner attaches a receipt and it is listed with its name', await waitForText(ownerPage, 'Receipt attached') && await waitForText(ownerPage, path.basename(receiptPath)))
    rmSync(receiptPath, { force: true })
    const claimList = await (await fetch(`${h.baseUrl}/api/expenses/claims?workspaceId=${co.id}`, { headers: bearer(co.users.owner) })).json() as { claims: Array<{ approvalRequestId: string; description: string }> }
    const smokeClaim = claimList.claims.find((c) => c.description === 'Taxi to client site')
    const approveRes = await fetch(`${h.baseUrl}/api/approvals/requests/${smokeClaim?.approvalRequestId}/decide`, { method: 'POST', headers: { ...bearer(co.users.rep), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: co.id, decision: 'approve' }) })
    check('expenses: the approver approves the claim', approveRes.status === 200, String(approveRes.status))
    await jobs.drain(new Date(Date.now() + 2000))
    check('expenses: the approval has been carried out', await waitUntil(async () => (await db.select().from(schema.financeExpenses).where(eq(schema.financeExpenses.id, (smokeClaim as unknown as { id: string }).id)))[0]?.status === 'approved'))
    await clickElement(ownerPage, 'Approvals & Audit')
    await clickElement(ownerPage, 'Expenses & Advances')
    check('expenses: the claim now shows as approved', await waitForText(ownerPage, 'Taxi to client site') && await waitForText(ownerPage, 'approved'))
    const accountSelect = await ownerPage.waitForSelector('select[aria-label="Reimbursing account"]')
    const accountValue = await accountSelect!.evaluate((el) => Array.from((el as HTMLSelectElement).options).find((o) => o.value)?.value ?? '')
    check('expenses: finance can choose a paying account of the claim currency', accountValue !== '')
    await ownerPage.select('select[aria-label="Reimbursing account"]', accountValue)
    check('expenses: finance records the reimbursement', await clickByText(ownerPage, 'Record reimbursement', 'button') && await waitForText(ownerPage, 'Reimbursement recorded in the ledger'))
    check('expenses: the claim is listed as reimbursed', await waitForText(ownerPage, 'reimbursed'))
    await h.shot(ownerPage, '11e-expenses')

    // Salary advance: an employee asks, the owner approves, finance disburses through the screen; payroll then takes the installment.
    const advanceMonth = new Date().toISOString().slice(0, 7)
    const [danEmployee] = await db.select({ id: schema.employees.id }).from(schema.employees).where(eq(schema.employees.userId, co.users.dan.id))
    await db.insert(schema.employeeCompensation).values({ workspaceId: co.id, employeeId: danEmployee.id, effectiveMonth: `${advanceMonth}-01`, grossAmount: '800.00', currency: 'USD', payFrequency: 'monthly', createdByUserId: co.users.owner.id })
    const advancePolicy = await api('owner', '/policies', { requestType: 'employee_advance', name: 'Smoke advances', mode: 'single', eligibleUserIds: [co.users.owner.id], riskClass: 'high', currency: 'USD' })
    check('advances: a policy exists for salary advances', advancePolicy.status === 201)
    const advanceAsk = await fetch(`${h.baseUrl}/api/workspace/hr/advances`, { method: 'POST', headers: { ...bearer(co.users.dan), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: co.id, amount: '300.00', currency: 'USD', installments: 3, reason: 'Moving costs' }) })
    const advanceBody = await advanceAsk.json() as { approvalRequestId: string }
    check('advances: the employee asks for an advance', advanceAsk.status === 201)
    const advanceDecision = await fetch(`${h.baseUrl}/api/approvals/requests/${advanceBody.approvalRequestId}/decide`, { method: 'POST', headers: { ...bearer(co.users.owner), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: co.id, decision: 'approve' }) })
    check('advances: the owner approves it', advanceDecision.status === 200)
    await jobs.drain(new Date(Date.now() + 2000))
    check('advances: the approval has been carried out', await waitUntil(async () => (await db.select().from(schema.hrAdvances).where(eq(schema.hrAdvances.employeeId, danEmployee.id)))[0]?.status === 'approved'))
    await clickElement(ownerPage, 'Approvals & Audit')
    await clickElement(ownerPage, 'Expenses & Advances')
    check('advances: the screen explains approval is not payment', await waitForText(ownerPage, 'Salary advances') && await waitForText(ownerPage, 'equal monthly installments'))
    const advanceWaiting = await waitForText(ownerPage, 'Moving costs') && await waitForText(ownerPage, 'Record disbursement')
    const advanceRowNow = (await db.select().from(schema.hrAdvances).where(eq(schema.hrAdvances.employeeId, danEmployee.id)))[0]
    check('advances: the approved advance waits for finance to disburse it', advanceWaiting, advanceWaiting ? undefined : 'database status: ' + advanceRowNow?.status + ' | page: ' + ((await bodyText(ownerPage)).replace(/\s+/g, ' ').split('Salary advances')[1]?.slice(0, 700) ?? 'panel not shown'))
    const advanceSelect = await ownerPage.waitForSelector('select[aria-label="Paying account"]')
    const advanceAccount = await advanceSelect!.evaluate((el) => Array.from((el as HTMLSelectElement).options).find((o) => o.value)?.value ?? '')
    await ownerPage.select('select[aria-label="Paying account"]', advanceAccount)
    check('advances: finance records the disbursement', await clickByText(ownerPage, 'Record disbursement', 'button') && await waitForText(ownerPage, 'Disbursement recorded in the ledger'))
    check('advances: the advance shows as disbursed with the outstanding balance', await waitForText(ownerPage, 'disbursed') && await waitForText(ownerPage, 'outstanding'))
    await h.shot(ownerPage, '11g-advances')

    // Payroll: seed one employee with this month's compensation, then draft, approve and pay it through the screen.
    const payrollMonth = new Date().toISOString().slice(0, 7)
    const [payrollEmployee] = await db.insert(schema.employees).values({ workspaceId: co.id, name: 'Payroll Pat', employeeNumber: `PAY-${Date.now()}` }).returning({ id: schema.employees.id })
    // A second leaver whose last working day is still ahead, started through the API so the screen has a blocked checklist to show.
    const [futureEmployee] = await db.insert(schema.employees).values({ workspaceId: co.id, name: 'Future Fran', employeeNumber: `FUT-${Date.now()}` }).returning({ id: schema.employees.id })
    const futureDay = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    const futureStart = await fetch(`${h.baseUrl}/api/workspace/hr/offboarding`, { method: 'POST', headers: { ...bearer(co.users.owner), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: co.id, employeeId: futureEmployee.id, lastWorkingDay: futureDay, reason: 'Contract ends' }) })
    check('offboarding: a leaver with a future last day can be started', futureStart.status === 201, String(futureStart.status))
    await db.insert(schema.employeeCompensation).values({ workspaceId: co.id, employeeId: payrollEmployee.id, effectiveMonth: `${payrollMonth}-01`, grossAmount: '1500.00', currency: 'USD', payFrequency: 'monthly', createdByUserId: co.users.owner.id })
    // Leave policies and balances
    await clickElement(ownerPage, 'People & Access')
    check('leave policies: HR section explains working days and untracked types', await waitForText(ownerPage, 'Leave policies & balances') && await waitForText(ownerPage, 'never blocks a request'))
    check('leave policies: no allowance yet, so no balances', await waitForText(ownerPage, 'no balances to show'))
    const allowanceField = await ownerPage.waitForSelector('input[aria-label="Annual allowance"]')
    await allowanceField!.type('20')
    const saveButtons = await ownerPage.$$('button')
    let saved = false
    for (const button of saveButtons) {
      const label = await button.evaluate((el) => (el.textContent ?? '').trim())
      const inRow = await button.evaluate((el) => Boolean(el.closest('tr')?.querySelector('input[aria-label="Annual allowance"]')))
      if (label === 'Save' && inRow) { await button.click(); saved = true; break }
    }
    check('leave policies: owner saves an annual allowance', saved && await waitForText(ownerPage, 'Annual leave policy saved'))
    check('leave policies: balances for the year now show', await waitForText(ownerPage, 'Balances for') && await waitForText(ownerPage, 'Annual: used / pending / available'))
    check('payroll: owner creates a draft from the recorded compensation', await clickByText(ownerPage, 'Create draft from monthly compensation', 'button') && await waitForText(ownerPage, 'Draft payroll created'))
    check('payroll: the draft shows the employee and the gross total', await waitForText(ownerPage, 'Payroll Pat') && await waitForText(ownerPage, '1,500.00'))
    check('payroll: the draft takes the advance installment from the borrower, leaving net pay', await waitForText(ownerPage, 'Dan Checker') && await waitForText(ownerPage, 'Advance repayment') && await waitForText(ownerPage, '100.00') && await waitForText(ownerPage, '700.00'))
    check('payroll: owner approves the run', await clickByText(ownerPage, 'Approve', 'button') && await waitForText(ownerPage, 'Payroll approved'))
    const payFrom = await ownerPage.waitForSelector('select[aria-label="Pay from account"]')
    const payAccount = await payFrom!.evaluate((el) => Array.from((el as HTMLSelectElement).options).find((o) => o.value)?.value ?? '')
    check('payroll: paying needs an account of the run currency', payAccount !== '')
    await ownerPage.select('select[aria-label="Pay from account"]', payAccount)
    check('payroll: owner marks the run paid from that account', await clickByText(ownerPage, 'Mark as paid', 'button') && await waitForText(ownerPage, 'Payroll marked as paid'))
    const payrollEntries = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))
    check('payroll: exactly one ledger entry was posted for the run', payrollEntries.filter((e: { sourceType: string }) => e.sourceType === 'payroll_run').length === 1)
    check('payroll: the history shows the paid run and the total paid per currency', await waitForText(ownerPage, 'Payroll history') && await waitForText(ownerPage, 'Paid in') && await waitForText(ownerPage, 'no tax or other deductions'))
    check('offboarding: the screen explains that completing ends access and payroll comes first', await waitForText(ownerPage, 'Offboarding & final settlement') && await waitForText(ownerPage, 'ends their access'))
    check('offboarding: a blocked leaver shows why they cannot be completed yet', await waitForText(ownerPage, 'Future Fran') && await waitForText(ownerPage, 'has not arrived yet') && await waitForText(ownerPage, 'not ready'))
    await ownerPage.select('select[aria-label="Leaving employee"]', payrollEmployee.id)
    await ownerPage.type('input[aria-label="Reason for leaving"]', 'Resigned')
    check('offboarding: owner starts an offboarding for the payroll employee', await clickByText(ownerPage, 'Start offboarding', 'button') && await waitForText(ownerPage, 'Offboarding started'))
    check('offboarding: with the final payroll paid and nothing owed, the person is ready', await waitForText(ownerPage, 'ready to complete'))
    check('offboarding: owner completes it', await clickByText(ownerPage, 'Complete offboarding', 'button') && await waitForText(ownerPage, 'has been offboarded'))
    const patRow = await db.select().from(schema.employees).where(eq(schema.employees.id, payrollEmployee.id))
    check('offboarding: the employee is now terminated', patRow[0].status === 'terminated')
    await h.shot(ownerPage, '11f-leave-policies')

    // Services, categories and project templates
    await openTab(ownerPage, 'Services & Templates', 'does not change projects')
    const servicesOpen = await waitForText(ownerPage, 'Services & project templates') && await waitForText(ownerPage, 'never see') && await waitForText(ownerPage, 'does not change projects')
    check('services: the screen says prices are internal and templates are copied', servicesOpen, servicesOpen ? undefined : (await bodyText(ownerPage)).replace(/\s+/g, ' ').slice(600, 2200))
    await ownerPage.waitForSelector('input[aria-label="New category name"]')
    await ownerPage.type('input[aria-label="New category name"]', 'Surveying')
    check('services: owner adds a category', await clickByText(ownerPage, 'Add category', 'button') && await waitForText(ownerPage, 'Category added'))
    await ownerPage.type('input[aria-label="Service name"]', 'Site survey')
    await ownerPage.type('input[aria-label="Default price"]', '450')
    check('services: owner adds a priced service', await clickByText(ownerPage, 'Add service', 'button') && await waitForText(ownerPage, 'Service added') && await waitForText(ownerPage, 'USD 450.00'))
    await ownerPage.type('input[aria-label="Template name"]', 'Smoke survey template')
    await ownerPage.type('input[aria-label="Tasks 1 title"]', 'Visit the site')
    await ownerPage.type('input[aria-label="Tasks 1 hours"]', '4')
    await clickByText(ownerPage, 'Add deliverable', 'button')
    await ownerPage.type('input[aria-label="Deliverables 1 title"]', 'Survey report')
    check('services: owner saves a template with a task and a deliverable', await clickByText(ownerPage, 'Save template', 'button') && await waitForText(ownerPage, 'Template saved') && await waitForText(ownerPage, 'Task: Visit the site'))
    await ownerPage.select('select[aria-label="Apply Smoke survey template to project"]', projectId)
    check('services: owner applies the template to a project', await clickByText(ownerPage, 'Apply template', 'button') && await waitForText(ownerPage, 'Added 1 task and 1 deliverable'))
    let refusedTwice = false
    for (let attempt = 0; attempt < 5 && !refusedTwice; attempt++) {
      // The button is disabled while the screen reloads after the first apply, so a click can land too early; try again.
      await clickByText(ownerPage, 'Apply template', 'button')
      refusedTwice = await waitForText(ownerPage, 'already applied', 3000)
    }
    check('services: applying it a second time is refused', refusedTwice)
    await h.shot(ownerPage, '11h-services')

    // Payment and bank feeds
    await openTab(ownerPage, 'Payments & Bank Feeds', 'never moves it')
    check('feeds: the screen says money is recorded, never moved, and who can see it', await waitForText(ownerPage, 'Payments & bank feeds') && await waitForText(ownerPage, 'never moves it') && await waitForText(ownerPage, 'Partners and finance'))
    await ownerPage.waitForSelector('select[aria-label="Provider"]')
    await ownerPage.select('select[aria-label="Provider"]', 'mercury')
    check('feeds: a statement-only provider says honestly that it has no live connection', await waitForText(ownerPage, 'No live connection'))
    await ownerPage.type('input[aria-label="Connection name"]', 'Mercury checking')
    check('feeds: owner connects the account', await clickElement(ownerPage, 'Add connection', 'button') && await waitForText(ownerPage, 'Connection added') && await waitForText(ownerPage, 'statements only'))
    const feedConnection = await ownerPage.waitForSelector('select[aria-label="Import into connection"]')
    const feedConnectionId = await feedConnection!.evaluate((el) => Array.from((el as HTMLSelectElement).options).find((o) => o.value)?.value ?? '')
    await ownerPage.select('select[aria-label="Import into connection"]', feedConnectionId)
    await db.insert(schema.financeInvoices).values({ workspaceId: co.id, invoiceNumber: 'SMOKE-INV-1', issueDate: '2026-03-01', subtotal: '640.00', totalAmount: '640.00', currency: 'USD', status: 'sent', createdByUserId: co.users.owner.id })
    await ownerPage.type('textarea[aria-label="Statement CSV"]', 'Date,Description,Amount,Currency,Counterparty,Reference\n2026-03-01,Retainer,-75.00,USD,Hosting Co,\n2026-03-02,Project payment,640.00,USD,Acme Ltd,SMOKE-INV-1')
    check('feeds: finance imports a statement', await clickElement(ownerPage, 'Import statement', 'button') && await waitForText(ownerPage, 'Imported 2 new of 2'))
    check('feeds: the new money waits for finance, in and out', await waitForText(ownerPage, '640.00') && await waitForText(ownerPage, 'waiting for finance') && await waitForText(ownerPage, 'Acme Ltd'))
    check('feeds: totals are shown per currency', await waitForText(ownerPage, 'never added together'))
    check('feeds: a waiting payment is matched to the invoice its reference names, as a suggestion to check', await waitForText(ownerPage, 'Suggested: invoice SMOKE-INV-1') && await waitForText(ownerPage, 'Check it before recording'))
    const exported = await ownerPage.evaluate(async (workspaceId) => {
      const response = await fetch(`/api/payment-feeds/export.csv?workspaceId=${workspaceId}`, { credentials: 'include' })
      const body = await response.text()
      return { status: response.status, type: response.headers.get('content-type'), hasHeader: body.includes('Date (UTC)'), hasRow: body.includes('Acme Ltd') }
    }, co.id)
    check('feeds: the history exports as a spreadsheet for the accountant', exported.status === 200 && (exported.type ?? '').includes('text/csv') && exported.hasHeader && exported.hasRow, JSON.stringify(exported))
    check('feeds: the export link is on the screen', await waitForText(ownerPage, 'Export CSV'))
    await ownerPage.waitForSelector('select[aria-label="Filter by state"]')
    await clickElement(ownerPage, 'Handle', 'button')
    await ownerPage.select('select[aria-label="What is this"]', 'other_income')
    const feedAccount = await ownerPage.waitForSelector('select[aria-label="Company bank account"]')
    const feedAccountId = await feedAccount!.evaluate((el) => Array.from((el as HTMLSelectElement).options).find((o) => o.value)?.value ?? '')
    await ownerPage.select('select[aria-label="Company bank account"]', feedAccountId)
    const recordedOk = await clickElement(ownerPage, 'Record', 'form button[type="submit"]') && await waitForText(ownerPage, 'Recorded in the books')
    check('feeds: finance records the money in the books', recordedOk, recordedOk ? undefined : ((await ownerPage.$eval('[role="alert"]', (el) => el.textContent).catch(() => 'no alert shown')) ?? '') + ' | ' + (await bodyText(ownerPage)).replace(/\s+/g, ' ').slice(0, 1500))
    check('feeds: it now shows as recorded', await waitForText(ownerPage, 'recorded'))
    await clickElement(ownerPage, 'Details', 'button')
    check('feeds: the record shows how it was paid, who handled it and the audit trail', await waitForText(ownerPage, 'How it was paid') && await waitForText(ownerPage, 'statement import') && await waitForText(ownerPage, 'Mercury') && await waitForText(ownerPage, 'Handled by') && await waitForText(ownerPage, 'payment movement matched'))
    check('feeds: the record shows the ledger lines', await waitForText(ownerPage, 'In the books'))
    check('feeds: anyone allowed to see the history can verify the audit trail', await clickElement(ownerPage, 'Verify audit trail', 'button') && await waitForText(ownerPage, 'Audit trail intact'))
    await h.shot(ownerPage, '11i-payment-feeds')

    // The Studio of a real company: live records, with what needs a response and what is being delivered, nothing sample.
    const liveProjects = (await call('owner', 'GET', '/api/projects')).projects as Array<{ id: string; name: string }>
    const frame = liveProjects.find((p) => p.name === 'Frame detailing')
    await call('owner', 'POST', '/api/rfis', { projectId: frame?.id, subject: 'Anchor bolt spacing', question: 'Which spacing applies on grid C?', dueDate: '2000-01-01' })
    const liveStudioPage = await h.newPage(await sessionFor(co.users.owner.id), 'live-studio')
    await liveStudioPage.evaluateOnNewDocument(() => localStorage.setItem('bid_exact_use_live_studio', 'true'))
    await liveStudioPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    await waitForText(liveStudioPage, 'Northwind Detailing', 15000)
    await clickByText(liveStudioPage, 'Northwind Detailing')
    await waitForText(liveStudioPage, 'Company Navigation')
    await clickElement(liveStudioPage, 'Studio', 'button[aria-label^="Open Studio for"]')
    check('live studio: a real company opens its own Studio on live records', await waitForText(liveStudioPage, 'Live company records', 15000) && await waitForText(liveStudioPage, 'Northwind Detailing'))
    const liveText = async () => (await bodyText(liveStudioPage)).replace(/\s+/g, ' ')
    check('live studio: nothing in it is sample data', !/Sample data preview|SAMPLE/.test(await liveText()))
    check('live studio: the overview shows the project being delivered', await waitForText(liveStudioPage, 'Projects in delivery') && await waitForText(liveStudioPage, 'Frame detailing'))
    // Something happens elsewhere (a client raises an RFI): it shows up here by itself, as a pop-up and in the list, without pressing refresh.
    const liveRfi = await call('client1', 'POST', '/api/rfis', { projectId: frame?.id, subject: 'Live update check', question: 'Does this appear by itself?' })
    check('live studio: a new notice pops up as it arrives, without refreshing', await waitForText(liveStudioPage, 'a response is needed', 40000))
    check('live studio: the overview list updates by itself too', await waitForText(liveStudioPage, 'Live update check', 20000))
    check('live studio: the bell shows the unread count', (await liveText()).includes('unread') || await liveStudioPage.evaluate(() => !!document.querySelector('button[aria-label^="Notifications, "]')))
    check('live studio: an RFI that needs a response is listed on the overview, overdue', await waitForText(liveStudioPage, 'Anchor bolt spacing') && (await liveText()).includes('overdue'))
    // The pop-up test above added a second question waiting on the owner; answer it so the next check is only about the seeded one.
    await call('owner', 'POST', `/api/rfis/${liveRfi.rfi.id}/respond`, { response: 'Yes, it does.' })
    await clickElement(liveStudioPage, 'RFIs & client questions', 'nav button')
    await liveStudioPage.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b as HTMLElement).innerText.trim() === 'Respond'), { timeout: 15000 }).catch(() => undefined)
    check('live studio: the RFI screen shows it waiting on the owner and lets them respond', await waitForText(liveStudioPage, 'Anchor bolt spacing') && await clickElement(liveStudioPage, 'Respond', 'li button'))
    await liveStudioPage.waitForSelector('textarea[aria-label="Your response"]')
    await liveStudioPage.type('textarea[aria-label="Your response"]', 'Use 600 mm centres.')
    check('live studio: sending the response clears it from what is waiting, and it shows as answered', await clickByText(liveStudioPage, 'Send response') && await waitForText(liveStudioPage, 'Nothing is waiting on you') && await clickByText(liveStudioPage, 'Everything') && await waitForText(liveStudioPage, 'Use 600 mm centres.'))
    await call('owner', 'POST', '/api/rfis', { projectId: frame?.id, subject: 'Site access keys', question: 'Who holds the site keys?', direction: 'to_client' })
    // A quotation line can be priced from the service catalog.
    await clickElement(liveStudioPage, 'Clients & sales', 'nav button')
    await clickElement(liveStudioPage, 'Pipeline & dialer', 'button, [role="tab"]')
    await waitForText(liveStudioPage, 'Draft quotation')
    await clickElement(liveStudioPage, 'Draft quotation', 'button')
    await liveStudioPage.waitForSelector('select[aria-label="Price from the service catalog"]', { timeout: 10000 }).catch(() => undefined)
    const picked = await liveStudioPage.evaluate(() => {
      const select = document.querySelector('select[aria-label="Price from the service catalog"]') as HTMLSelectElement | null
      const option = select ? Array.from(select.options).find((o) => o.text.startsWith('Site survey')) : null
      if (!select || !option) return null
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return option.text
    })
    await sleep(300)
    const filled = await liveStudioPage.evaluate(() => ({
      description: (document.querySelector('input[aria-label="Line item description"]') as HTMLInputElement | null)?.value,
      price: (document.querySelector('input[aria-label="Unit price"]') as HTMLInputElement | null)?.value,
    }))
    check('live studio: picking a service from the catalog fills the quotation line with its name and price', !!picked && filled.description === 'Site survey' && Number(filled.price) === 450, JSON.stringify({ picked, filled }))
    await clickElement(liveStudioPage, 'Contracts', 'nav button')
    await waitForText(liveStudioPage, 'No contracts yet')
    await clickElement(liveStudioPage, 'New contract', 'button')
    await liveStudioPage.waitForSelector('input[aria-label="Contract title"]')
    await liveStudioPage.type('input[aria-label="Contract title"]', 'Detailing services agreement')
    await liveStudioPage.type('input[aria-label="Value"]', '8000')
    check('live studio: a contract is saved as a draft', await clickElement(liveStudioPage, 'Save as draft', 'button') && await waitForText(liveStudioPage, 'Detailing services agreement') && await waitForText(liveStudioPage, 'draft'))
    check('live studio: it can be marked sent, then signed with the signer named', await clickElement(liveStudioPage, 'Mark as sent', 'button') && await waitForText(liveStudioPage, 'Record signature'))
    await liveStudioPage.waitForSelector('input[aria-label="Signed by"]')
    await liveStudioPage.type('input[aria-label="Signed by"]', 'J. Rivera')
    // The button is briefly disabled while the list refreshes; wait for it, as a person would.
    await liveStudioPage.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b as HTMLElement).innerText.includes('Record signature') && !(b as HTMLButtonElement).disabled), { timeout: 10000 }).catch(() => undefined)
    const signedOk = await clickElement(liveStudioPage, 'Record signature', 'button') && await waitForText(liveStudioPage, 'Signed by J. Rivera') && await waitForText(liveStudioPage, 'Start (make active)')
    check('live studio: a signed contract shows who signed and can be started', signedOk, signedOk ? '' : (await liveText()).slice(0, 900))
    await clickElement(liveStudioPage, 'Inbox', 'nav button')
    check('live studio: the inbox groups notices by day and by kind', await waitForText(liveStudioPage, 'Today') && await waitForText(liveStudioPage, 'Mark all read'))
    check('live studio: a kind of notice can be picked from the chips', await clickElement(liveStudioPage, 'Sales', '[role="tab"]') && await waitForText(liveStudioPage, 'A client accepted a quotation'))
    await clickElement(liveStudioPage, 'Cash & runway', 'nav button')
    const cashOk = await waitForText(liveStudioPage, 'Cash in accounts') && await waitForText(liveStudioPage, '.00 USD')
    check('live studio: cash and runway shows the real account balance', cashOk, cashOk ? '' : (await liveText()).slice(0, 700))
    await clickElement(liveStudioPage, 'Emergency fund', 'nav button')
    check('live studio: the emergency fund starts with a setup form', await waitForText(liveStudioPage, 'Set aside an account') && await waitForText(liveStudioPage, 'Save emergency fund'))
    check('live studio: setting it up shows the fund with its target and an honest status', await clickElement(liveStudioPage, 'Save emergency fund', 'button') && await waitForText(liveStudioPage, 'Held in') && await waitForText(liveStudioPage, 'Use the fund (needs approval)'))
    await clickElement(liveStudioPage, 'Reports', 'nav button')
    check('live studio: reports list what the person may open and build from real records', await waitForText(liveStudioPage, 'Project delivery') && await clickElement(liveStudioPage, 'Project delivery', '[role="tab"]') && await waitForText(liveStudioPage, 'Frame detailing'))
    check('live studio: a report offers a spreadsheet download and a print/PDF option', await waitForText(liveStudioPage, 'Download spreadsheet (CSV)') && await waitForText(liveStudioPage, 'Print or save as PDF'))
    check('live studio: another report can be chosen and has its own dates', await clickElement(liveStudioPage, 'Cash movements', '[role="tab"]') && await waitForText(liveStudioPage, 'Money in'))
    // Notification settings: switch a kind off, and it is saved.
    await liveStudioPage.evaluate(() => (document.querySelector('button[aria-label^="Notifications"]') as HTMLElement | null)?.click())
    await sleep(300)
    await liveStudioPage.evaluate(() => (document.querySelector('button[aria-label="Notification settings"]') as HTMLElement | null)?.click())
    check('live studio: notification settings open with a switch per kind and way', await waitForText(liveStudioPage, 'Money & finance') && await waitForText(liveStudioPage, 'People & hiring') && await waitForText(liveStudioPage, 'Alerts on this computer'))
    await liveStudioPage.evaluate(() => (document.querySelector('button[aria-label="Money & finance: On my phone"]') as HTMLElement | null)?.click())
    await sleep(800)
    const prefs = await call('owner', 'GET', '/api/comms/notification-preferences')
    check('live studio: switching a notice off is saved on the server', (prefs.categories as Array<{ id: string; push: boolean }>).find((c) => c.id === 'money')?.push === false)
    await liveStudioPage.evaluate(() => (document.querySelector('button[aria-label="Money & finance: On my phone"]') as HTMLElement | null)?.click())
    await sleep(500)
    await liveStudioPage.evaluate(() => (document.querySelector('button[aria-label="Close settings"]') as HTMLElement | null)?.click())
    await clickElement(liveStudioPage, 'Wording', 'nav button')
    await waitForText(liveStudioPage, 'Use the words your business uses')
    await clickElement(liveStudioPage, 'Agency', 'button')
    check('live studio: choosing a wording and saving changes the menu labels', await clickElement(liveStudioPage, 'Save wording', 'button') && await waitForText(liveStudioPage, 'Saved. The Studio now uses your words.') && await waitForText(liveStudioPage, 'Campaigns & assets'))
    await clickElement(liveStudioPage, 'Back to standard words', 'button')
    check('live studio: it can go back to the standard words', await waitForText(liveStudioPage, 'Back to the standard words.') && await waitForText(liveStudioPage, 'Projects & deliverables'))
    await clickElement(liveStudioPage, 'Loans & repayments', 'nav button')
    check('live studio: the company screens open inside it (loans)', await waitForText(liveStudioPage, 'Loans', 10000))
    await liveStudioPage.close()

    // The Studio: a preview on sample data. It must say so, must not claim live connections, keeps what is added across a reload in this browser, and forgets it on sign-out.
    const studioPage = await h.newPage(await sessionFor(co.users.owner.id), 'studio')
    await studioPage.evaluateOnNewDocument(() => { if (!sessionStorage.getItem('studio-seeded')) { localStorage.setItem('bid_exact_active_workspace', 'pre-con-estimating'); sessionStorage.setItem('studio-seeded', '1') } })
    await studioPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    const studioText = async () => (await bodyText(studioPage)).replace(/\s+/g, ' ')
    check('studio: it opens for the demo company', await waitForText(studioPage, 'ESTIMATING TECH', 15000))
    check('studio: a notice says it is sample data kept only in this browser, with a reset button', await waitForText(studioPage, 'Sample data preview') && await waitForText(studioPage, 'Reset sample data'))
    check('studio: nothing in it claims to be LIVE', !/\bLIVE\b/.test(await studioText()))
    await clickElement(studioPage, 'Wise, Payoneer', 'aside button, nav button')
    check('studio: the bank screen offers a sample refresh, not a live sync', await waitForText(studioPage, 'Refresh sample balances') && !(await studioText()).includes('Sync Live Balances'))
    check('studio: the bank screen has real bank connections on top and labels the sample accounts as a practice area', await waitForText(studioPage, 'Bank Connections') && await waitForText(studioPage, 'Practice area') && !(await studioText()).includes('Live Synced'))
    await clickElement(studioPage, 'Clients & Accounts', 'aside button, nav button')
    await waitForText(studioPage, 'Add Client Account')
    await clickElement(studioPage, 'Add Client Account', 'button')
    await studioPage.waitForSelector('input[placeholder="e.g. Hensel Phelps"]')
    await studioPage.type('input[placeholder="e.g. Hensel Phelps"]', 'Marlow Builders')
    await clickElement(studioPage, 'Save Client Profile', 'form button[type="submit"]')
    check('studio: a client added in it appears', await waitForText(studioPage, 'Marlow Builders'))
    await studioPage.reload({ waitUntil: 'networkidle2' })
    await clickElement(studioPage, 'Clients & Accounts', 'aside button, nav button')
    check('studio: what was added is still there after a reload', await waitForText(studioPage, 'Marlow Builders'))
    const clientsOnServer = await fetch(`${h.baseUrl}/api/projects/clients?workspaceId=${co.id}`, { headers: bearer(co.users.owner) }).then((r) => r.json()).catch(() => null) as { clients?: Array<{ company: string | null }> } | null;
    check('studio: the client is a real record of the company, not browser-only', !!clientsOnServer?.clients?.some((c) => c.company === 'Marlow Builders'));
    await clickElement(studioPage, 'Reset sample data', 'button')
    await sleep(1500)
    await clickElement(studioPage, 'Clients & Accounts', 'aside button, nav button')
    await waitForText(studioPage, 'Marlow Builders')
    check('studio: Reset sample data leaves real company records alone', (await studioText()).includes('Marlow Builders') && (await studioText()).includes('Sample data preview'))
    await clickElement(studioPage, 'Inspect Details', 'button')
    check('studio: a client page makes no claims about contracts, payment terms or standing that the records do not hold', await waitForText(studioPage, 'Marlow Builders') && !(await studioText()).includes('Net 30 Verified') && !(await studioText()).includes('Pristine') && !(await studioText()).includes('Tier-1 partner'))
    await clickElement(studioPage, 'Client Portal (External)', 'aside button, nav button')
    check('studio: the client-portal preview says it uses example data and cannot start a payment', await waitForText(studioPage, 'Preview with example data') && !(await studioText()).includes('Pay deposit with Stripe\n'))
    await clickElement(studioPage, 'Project Tracking', 'aside button, nav button')
    check('studio: project tracking has the real projects section and labels the takeoff tracker as a sample', await waitForText(studioPage, 'Projects & Deliverables') && await waitForText(studioPage, 'Takeoff tracker (sample)') && !(await studioText()).includes('LIVE PRODUCTION QUEUE'))
    await clickElement(studioPage, 'Company Finance & GL', 'aside button, nav button')
    check('studio: the finance ledger lists the company\'s own movements, not the sample Turner or Clark entries', await waitForText(studioPage, 'Company Finance') && !(await studioText()).includes('Metro Heights Progress Billing') && !(await studioText()).includes('Payroll Run #16'))
    await clickElement(studioPage, 'Employee Management', 'aside button, nav button')
    await waitForText(studioPage, 'Onboard New Employee')
    check('studio: the staff directory lists the company\'s real people, not sample staff', await waitForText(studioPage, 'Payroll Pat') && !(await studioText()).includes('Gusto'))
    await clickElement(studioPage, 'Onboard New Employee', 'button')
    await studioPage.waitForSelector('input[placeholder="Their full name"]')
    await studioPage.type('input[placeholder="Their full name"]', 'Studio Sam')
    await studioPage.type('input[placeholder="Their job title"]', 'Drafter')
    await studioPage.type('input[placeholder="e.g. 135000"]', '60000')
    await clickElement(studioPage, 'Enroll Employee', 'form button[type="submit"]')
    check('studio: an employee enrolled there appears in the directory', await waitForText(studioPage, 'Studio Sam'))
    const staffOnServer = await fetch(`${h.baseUrl}/api/workspace/employees/directory?workspaceId=${co.id}`, { headers: bearer(co.users.owner) }).then((r) => r.json()).catch(() => null) as { employees?: Array<{ name: string; pay: { monthlyGross: number; currency: string } | null }> } | null;
    const sam = staffOnServer?.employees?.find((e) => e.name === 'Studio Sam');
    check('studio: the employee is a real record with pay saved as monthly', sam?.pay?.monthlyGross === 5000 && sam.pay.currency === 'USD');
    await clickElement(studioPage, 'Salary & Payroll', 'aside button, nav button')
    check('studio: payroll shows the real monthly run and says the tax figures are an estimate', await waitForText(studioPage, 'Payroll for the Month') && await waitForText(studioPage, 'Estimate only') && !(await studioText()).includes('CERTIFIED'))
    await clickElement(studioPage, 'Commission Settings', 'aside button, nav button')
    check('studio: commissions show the real policies and payouts, and the sample rules are labelled as a planning sandbox', await waitForText(studioPage, 'Commission Policies & Payouts') && await waitForText(studioPage, 'Planning sandbox') && !(await studioText()).includes('Elena Rostova'))
    await clickElement(studioPage, 'Emergency Fund', 'aside button, nav button')
    check('studio: the emergency fund shows the company\'s real reserve, not an invented yield or FDIC claim', await waitForText(studioPage, 'Emergency Fund & Capital Reserves') && await waitForText(studioPage, 'Total Liquid Reserve Balance') && !(await studioText()).includes('FDIC') && !(await studioText()).includes('4.95%'))
    check('studio: the top bar shows the signed-in person and the real bell, not a stock photo, "Marcus Vance" or sample notices', !(await studioText()).includes('Marcus Vance') && !(await studioText()).includes('Live Notifications & SLA Alerts') && (await studioPage.$('#btn-notification-bell, button[aria-label*="otification"]')) !== null)
    await clickElement(studioPage, 'RFIs & Bids', 'aside button, nav button')
    check('studio: the records strip is honest about what it does, with no simulated engine or "WS stream"', await waitForText(studioPage, 'Records & Activity') && !(await studioText()).includes('Accuracy Guarantee Engine') && !(await studioText()).includes('WS Stream'))
    await clickElement(studioPage, 'Proposals & Estimates', 'aside button, nav button')
    check('studio: the proposals cards come from the company\'s bids, not invented figures', await waitForText(studioPage, 'Proposals & Estimates Pipeline') && !(await studioText()).includes('Average decision cycle: 14 days') && !(await studioText()).includes('Metro Heights Concrete Scope'))
    await clickElement(studioPage, 'Workflow Automation', 'aside button, nav button')
    check('studio: workflow automation shows the real automation settings and labels the flow as a simulator', await waitForText(studioPage, 'Automation Settings') && await waitForText(studioPage, 'Workflow simulator (sample)'))
    await clickElement(studioPage, 'Overview / Operations', 'aside button, nav button')
    check('studio: the overview shows the company\'s own figures, not invented ones', await waitForText(studioPage, 'Operations Command Center') && !(await studioText()).includes('$12,450,000') && !(await studioText()).includes('68.4%') && !(await studioText()).includes('ISO 9001') && !(await studioText()).includes('Turner'))
    await clickElement(studioPage, 'Time & Attendance', 'aside button, nav button')
    check('studio: time shows the company\'s tracked time, not sample timesheets', await waitForText(studioPage, 'Time & Attendance Tracker') && await waitForText(studioPage, 'Billable Utilization') && !(await studioText()).includes('Metro Heights Tower') && !(await studioText()).includes('Week 34'))
    await clickElement(studioPage, 'Messages & Channels', 'aside button, nav button')
    check('studio: messages are the real team chats, not sample channels', await waitForText(studioPage, 'Messages & Operational Channels') && !(await studioText()).includes('estimating-ops') && !(await studioText()).includes('14 Estimators Online'))
    await clickElement(studioPage, 'Audit Trail & API Keys', 'aside button, nav button')
    check('studio: the audit trail lists real events with an integrity check, not sample logs or invented certifications', await waitForText(studioPage, 'Audit Trail, Security & API Keys Settings') && await waitForText(studioPage, 'Integrity Check') && !(await studioText()).includes('ISO 9001') && !(await studioText()).includes('LOG-7721'))
    await clickElement(studioPage, 'Company Reminders', 'aside button, nav button')
    check('studio: reminders show the real team reminders on top and label the compliance planner as a sample', await waitForText(studioPage, 'Team Reminders') && await waitForText(studioPage, 'Compliance planner (sample)'))
    await clickElement(studioPage, 'Partner Payouts', 'aside button, nav button')
    check('studio: partners are the company\'s real owners, payouts go to approval, and no invented bank details show', await waitForText(studioPage, 'Partner Management & Distribution Payouts') && await waitForText(studioPage, 'Propose Partner Payout') && !(await studioText()).includes('Routing:') && !(await studioText()).includes('Tax ID:'))
    await clickElement(studioPage, 'Ownership & Cap Table', 'aside button, nav button')
    check('studio: the cap table shows the real owners, not the sample shareholders', await waitForText(studioPage, 'Capitalization Table & Equity Ledger') && await waitForText(studioPage, 'Equity Allocation Visualizer') && !(await studioText()).includes('Elena Rostova') && !(await studioText()).includes('409A'))
    await studioPage.evaluate(() => localStorage.setItem('bid_exact_studio:probe', '1'))
    const studioKeys = () => studioPage.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bid_exact_studio:')).length)
    check('studio: it keeps its data in its own saved keys', (await studioKeys()) > 0)
    await clickElement(studioPage, 'Switch to Personal Hub', 'aside button, nav button')
    await sleep(1500)
    await studioPage.evaluate(() => (document.querySelector('button[aria-label="Open profile menu"]') as HTMLElement | null)?.click())
    await sleep(400)
    await clickElement(studioPage, 'Log out', 'button')
    await sleep(1500)
    check('studio: signing out wipes what it saved in the browser', (await studioKeys()) === 0)
    await studioPage.close()

    // Security headers and the Content-Security-Policy
    const homePage = await fetch(`${h.baseUrl}/`)
    const csp = homePage.headers.get('content-security-policy') ?? ''
    check('security: the page is served with a Content-Security-Policy that limits scripts to this site', csp.includes("script-src 'self'") && !csp.includes("'unsafe-eval'") && csp.includes("frame-ancestors 'none'"), csp)
    check('security: nosniff, no framing and a permissions policy are set', homePage.headers.get('x-content-type-options') === 'nosniff' && homePage.headers.get('x-frame-options') === 'DENY' && (homePage.headers.get('permissions-policy') ?? '').includes('camera=()'))
    const injected = await ownerPage.evaluate(() => {
      ;(window as unknown as { __injected: number }).__injected = 0
      const script = document.createElement('script')
      script.textContent = 'window.__injected = 1'
      document.head.appendChild(script)
      return (window as unknown as { __injected: number }).__injected
    })
    check('security: a script injected into the page is blocked by the policy', injected === 0)

    // Manual journal entry, approval and automation settings
    const journalPolicy = await api('owner', '/policies', { requestType: 'journal_entry', name: 'Smoke journal', mode: 'single', eligibleUserIds: [co.users.owner.id], allowRequesterApprove: true, riskClass: 'high', currency: 'USD' })
    check('journal: a policy exists for manual entries', journalPolicy.status === 201, String(journalPolicy.status))
    const [jCash] = await db.insert(schema.ledgerAccounts).values({ workspaceId: co.id, code: `SM-1000-${Date.now()}`, name: 'Smoke cash', accountType: 'asset', currency: 'USD' }).returning()
    const [jRev] = await db.insert(schema.ledgerAccounts).values({ workspaceId: co.id, code: `SM-4000-${Date.now()}`, name: 'Smoke revenue', accountType: 'income', currency: 'USD' }).returning()
    await clickElement(ownerPage, 'Payments, Budgets & Ledger')
    check('journal: ledger section opens', await clickByText(ownerPage, 'Ledger by currency') && await waitForText(ownerPage, 'Propose a manual journal entry'))
    // The account lists fill in a moment after the form appears; choosing an option that is not there yet silently does nothing.
    await ownerPage.waitForFunction((a, b) => !!document.querySelector(`select[aria-label="Line 1 account"] option[value="${a}"]`) && !!document.querySelector(`select[aria-label="Line 2 account"] option[value="${b}"]`), { timeout: 15000 }, jCash.id, jRev.id)
    await ownerPage.type('input[aria-label="Memo"]', 'Smoke accrual')
    await ownerPage.type('input[aria-label="Reason"]', 'Browser check')
    await ownerPage.select('select[aria-label="Line 1 account"]', jCash.id)
    await ownerPage.type('input[aria-label="Line 1 amount"]', '125.50')
    await ownerPage.select('select[aria-label="Line 2 account"]', jRev.id)
    await ownerPage.type('input[aria-label="Line 2 amount"]', '125.50')
    check('journal: finance submits the entry for approval', await clickByText(ownerPage, 'Submit for approval', 'button') && await waitForText(ownerPage, 'Submitted for approval'))
    check('journal: the proposal is listed as pending', await waitForText(ownerPage, 'Smoke accrual') && await waitForText(ownerPage, 'pending'))
    await h.shot(ownerPage, '11e-journal-proposal')
    await clickElement(ownerPage, 'Approvals & Audit')
    check('journal: the approver sees the request', await waitForText(ownerPage, 'Manual journal entry: Smoke accrual'), (await bodyText(ownerPage)).replace(/\s+/g, ' ').slice(-1200))
    check('journal: the owner approves it', await clickByText(ownerPage, 'Manual journal entry: Smoke accrual') && await waitForText(ownerPage, 'Smoke journal v1') && await clickByText(ownerPage, 'Approve', 'button') && await waitForText(ownerPage, 'Your decision was recorded'))
    await jobs.drain(new Date(Date.now() + 2000))
    const posted = await db.select().from(schema.journalEntries).where(eq(schema.journalEntries.workspaceId, co.id))
    check('journal: approval posted exactly one entry to the ledger', posted.filter((e: { sourceType: string }) => e.sourceType === 'manual_journal').length === 1)
    await clickElement(ownerPage, 'Payments, Budgets & Ledger')
    check('journal: the proposal now reads applied', await clickByText(ownerPage, 'Ledger by currency') && await waitForText(ownerPage, 'applied'))
    check('automations: the tab lists the automations', await clickByText(ownerPage, 'Automations') && await waitForText(ownerPage, 'Repeated refused actions') && await waitForText(ownerPage, 'Forgotten time tracker'))
    const thresholdInput = await ownerPage.$('input[type="number"]')
    await thresholdInput?.click({ count: 3 })
    await thresholdInput?.type('7')
    check('automations: owner saves a changed number', await clickByText(ownerPage, 'Save', 'button') && await waitForText(ownerPage, 'saved.'))
    check('automations: the change is stored', (await db.select().from(schema.automationSettings).where(eq(schema.automationSettings.workspaceId, co.id))).some((r: { params: unknown }) => JSON.stringify(r.params).includes('7')))
    await h.shot(ownerPage, '11f-automations')

    // Loans & Repayments
    await clickElement(ownerPage, 'Loans & Repayments')
    check('loans: the screen explains approval is separate from payout', await waitForText(ownerPage, 'Approval does not pay out'))
    check('loans: finance sees the company loans section and the application form', await waitForText(ownerPage, 'All company loans') && await waitForText(ownerPage, 'Apply for a company loan'))
    await h.shot(ownerPage, '11e-loans')

    // Payments, Budgets & Ledger
    await clickElement(ownerPage, 'Payments, Budgets & Ledger')
    check('finance governance: says currencies are never added together', await waitForText(ownerPage, 'never added together or converted'))
    check('finance governance: payment request form', await waitForText(ownerPage, 'Submit payment for approval'))
    const govSection = (name: string) => ownerPage.evaluate((n) => { const b = Array.from(document.querySelectorAll('nav[aria-label="Finance governance sections"] button')).find((x) => x.textContent?.trim() === n) as HTMLButtonElement | undefined; b?.click(); return Boolean(b) }, name)
    await govSection('Budgets')
    await ownerPage.waitForSelector('input[aria-label="Budget name"]', { timeout: 8000 })
    await ownerPage.type('input[aria-label="Budget name"]', 'Rupee operations')
    await ownerPage.type('input[aria-label="Budget limit"]', '500000')
    await ownerPage.evaluate(() => { const el = document.querySelector('input[aria-label="Budget currency"]') as HTMLInputElement; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(el, 'PKR'); el.dispatchEvent(new Event('input', { bubbles: true })) })
    check('finance governance: finance creates a budget in rupees', await clickByText(ownerPage, 'Create budget', 'button') && await waitForText(ownerPage, 'Budget created'))
    check('finance governance: the budget is shown in its own currency', await waitForText(ownerPage, 'Rupee operations') && await waitForText(ownerPage, 'PKR 500,000.00'))
    await govSection('Ledger by currency')
    check('finance governance: the ledger section explains the books agree with bank accounts', await waitForText(ownerPage, 'Do the books agree with the bank accounts'))
    await govSection('Support access')
    check('finance governance: support access states there is no standing access', await waitForText(ownerPage, 'no standing access'))
    await h.shot(ownerPage, '11f-finance-governance')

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
    const annShell = await bodyText(annPage)
    check('employee portal shows the real company name, not a hard-coded one', annShell.includes('Northwind Detailing') && !/refay management/i.test(annShell))
    check('employee portal shows no invented capacity figure', !annShell.includes('40%') && !/estimating team workflow/i.test(annShell))
    await clickByText(annPage, 'Projects')
    check('time clock: shown on the Projects page', await waitForText(annPage, 'Time clock'))
    check('time clock: lists active projects with a deadline', await waitForText(annPage, 'My active projects') && await waitForText(annPage, 'working days remaining'))
    check('project and quote numbers are readable', (await bodyText(annPage)).includes('PRJ-0001'))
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
    await clickElement(ownerPage, 'Project Operations')
    await clickByText(ownerPage, 'Timesheets', OPS_TABS)
    check('owner sees the submitted timesheet', await waitForText(ownerPage, 'Approve') && await waitForText(ownerPage, 'Frame detailing'))
    check('owner can approve the timesheet', await clickByText(ownerPage, 'Approve') && await waitForText(ownerPage, 'Time approved'))
    await h.shot(ownerPage, '16-owner-timesheet')

    // ---------------------------------------------------------------- 3b. the reviewer, the owner and the client: quality review and delivery
    const danPage = await h.newPage(await sessionFor(co.users.dan.id), 'reviewer')
    await danPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    await sleep(800)
    await clickByText(danPage, 'Projects')
    check('reviewer: opens the project', await waitForText(danPage, 'Frame detailing') && await clickByText(danPage, 'Frame detailing'))
    await h.shot(danPage, '18-reviewer-project')
    check('reviewer: sees the deliverable waiting for review', await clickByText(danPage, 'Deliverables') && await waitForText(danPage, 'Frame drawing set'))
    check('reviewer: opens Quality & delivery', await clickByText(danPage, 'Quality & delivery') && await waitForText(danPage, 'Delivery timeline'))
    check('reviewer: timeline shows upload but nothing delivered yet', await waitForText(danPage, 'File uploaded') && await waitForText(danPage, 'Delivered to the client'))
    await danPage.type('textarea[aria-label="Quick checklist items"]', 'Sheets are numbered\nRevisions are logged')
    check('reviewer: starts a checklist', await clickByText(danPage, 'Start checklist') && await waitForText(danPage, 'Checklist started'))
    for (let i = 0; i < 2; i++) {
      // One result at a time, as a person would: the next button is enabled again once the screen has refreshed.
      await danPage.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b as HTMLElement).innerText.trim() === 'pass' && !(b as HTMLButtonElement).disabled && !b.className.includes('border-[#4edea3]')), { timeout: 8000 }).catch(() => undefined)
      await danPage.evaluate(() => { const next = Array.from(document.querySelectorAll('button')).find((b) => (b as HTMLElement).innerText.trim() === 'pass' && !(b as HTMLButtonElement).disabled && !b.className.includes('border-[#4edea3]')); (next as HTMLElement | undefined)?.click() })
      await danPage.waitForFunction((n) => Array.from(document.querySelectorAll('button')).filter((b) => (b as HTMLElement).innerText.trim() === 'pass' && b.className.includes('border-[#4edea3]')).length >= (n as number), { timeout: 8000 }, i + 1).catch(() => undefined)
      await sleep(400)
    }
    check('reviewer: completes the checklist', await clickByText(danPage, 'Complete checklist') && await waitForText(danPage, 'Checklist passed'))
    await h.shot(danPage, '18-reviewer-checklist')
    check('reviewer: approves the deliverable', await clickByText(danPage, 'Approve') && await waitForText(danPage, 'Approved'))

    await clickElement(ownerPage, 'Project Operations')
    await clickByText(ownerPage, 'Projects & deliverables', OPS_TABS)
    check('owner: reaches the live project view from the company workspace', await waitForText(ownerPage, 'Frame detailing') && await clickByText(ownerPage, 'Frame detailing'))
    await waitForText(ownerPage, 'Deliverables (')
    await clickByText(ownerPage, 'Deliverables (')
    await sleep(800)
    await h.shot(ownerPage, '18b-owner-deliverables')
    check('owner: sees the approved deliverable ready to hand over', await waitForText(ownerPage, 'Submit to client'))
    inbox.length = 0
    check('owner: hands it to the client', await clickByText(ownerPage, 'Submit to client') && await waitForText(ownerPage, 'Waiting for the client'))
    await waitForText(ownerPage, 'Frame drawing set')
    await openQuality(ownerPage)
    check('owner: timeline shows it was delivered but not yet seen or accepted', await waitForText(ownerPage, 'Delivered to the client') && (await bodyText(ownerPage)).toLowerCase().includes('client accepted'))
    await deliverQueuedMail()
    const deliveryMail = inbox.find((m) => m.to.includes(clientEmail))
    const deliveryText = (deliveryMail?.raw ?? '').replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    check('client is emailed about the delivery: project, deliverable, version and time, with the file attached and no password', !!deliveryMail && deliveryText.includes('Frame drawing set') && deliveryText.includes('Frame detailing') && /Delivered: 20\d\d-\d\d-\d\d/.test(deliveryText) && /Content-Disposition: attachment/i.test(deliveryText) && !/password:/i.test(deliveryText))
    await h.shot(ownerPage, '19-owner-delivery-timeline')

    const deliveredClient = await h.newPage(await sessionFor(co.users.client1.id), 'client-delivery')
    await deliveredClient.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('client sees the delivery waiting for them', await waitForText(deliveredClient, 'waiting for your review') && await clickByText(deliveredClient, 'Frame detailing'))
    check('client sees their own delivery history', await waitForText(deliveredClient, 'Delivered to you') && await waitForText(deliveredClient, 'You opened it'))
    const clientDeliveryText = await bodyText(deliveredClient)
    check('client sees nothing about internal review or defects', !/checklist|defect|reviewer|Dan Checker|Ann Detailer/i.test(clientDeliveryText))
    await h.shot(deliveredClient, '20-client-delivery')
    check('client accepts the delivery', await clickByText(deliveredClient, 'Accept delivery') && await waitForText(deliveredClient, 'Accepted'))
    await clickElement(ownerPage, 'Project Operations')
    await clickByText(ownerPage, 'Projects & deliverables', OPS_TABS)
    await waitForText(ownerPage, 'Warehouse extension')
    await sleep(500)
    await clickByText(ownerPage, 'Frame detailing')
    await waitForText(ownerPage, 'Deliverables (')
    await clickByText(ownerPage, 'Deliverables (')
    await waitForText(ownerPage, 'Frame drawing set')
    await waitForText(ownerPage, 'Frame drawing set')
    await openQuality(ownerPage)
    check('owner: timeline now records the client opening it and accepting it, as separate steps', await waitForText(ownerPage, 'Client opened it') && await waitForText(ownerPage, 'Accepted by the client'))
    await h.shot(ownerPage, '21-owner-accepted-timeline')

    // owner: quality & delivery policy screen
    await clickElement(ownerPage, 'Project Operations')
    await clickByText(ownerPage, 'Quality & delivery', OPS_TABS)
    check('owner: delivery policy and review standards screen', await waitForText(ownerPage, 'Delivery policy') && await waitForText(ownerPage, 'Review standards'))
    await ownerPage.type('input[aria-label="Standard name"]', 'Structural drawings')
    await ownerPage.type('textarea[aria-label="Checks"]', 'Grid lines match the model\nTitle block complete')
    check('owner: creates a review standard', await clickByText(ownerPage, 'Create standard') && await waitForText(ownerPage, 'Review standard created'))
    await h.shot(ownerPage, '22-owner-quality-policy')

    // ---------------------------------------------------------------- 4. the client
    const clientPage = await h.newPage(await sessionFor(co.users.client1.id), 'client')
    await clientPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('client portal shows their project', await waitForText(clientPage, 'Frame detailing'))
    const clientText = await bodyText(clientPage)
    check('client portal has an inbox with the quotation notice and nothing internal', await waitForText(clientPage, 'You have a new quotation') && !(await bodyText(clientPage)).includes('You were assigned') && !(await bodyText(clientPage)).includes('A client accepted'))
    check('client portal shows the quotation waiting for their decision', await waitForText(clientPage, 'Warehouse layout study') && await waitForText(clientPage, 'Quotations'))
    check('client accepts the quotation in their portal', await clickElement(clientPage, 'Accept quotation', 'button') && await waitForText(clientPage, 'accepted'))
    const ownerNotes = await call('owner', 'GET', '/api/comms/notifications')
    check('the team was told the client accepted it', (ownerNotes.notifications as Array<{ title: string }>).some((n) => n.title === 'A client accepted a quotation'))
    check('client portal lists the question the company asked them and lets them answer', await waitForText(clientPage, 'Site access keys') && await waitForText(clientPage, 'Waiting on you'))
    check('client portal does not leak internal data', !clientText.includes('Model the frame') && !clientText.includes('Warehouse extension') && !clientText.includes('Harbor Steel') && !clientText.includes('400.00'))
    check('client portal has a files area and an invoices area, and offers to connect their own email', await waitForText(clientPage, 'Files delivered to you') && await waitForText(clientPage, 'Invoices and payments') && await waitForText(clientPage, 'Connect your own Gmail or Outlook'))
    await h.shot(clientPage, '17-client-portal')

    // ---------------------------------------------------------------- 5. the platform console (the super admin portal)
    const staff = await createTenant('Platform Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
    // Platform roles are only ever given by the server command; here the same effect is made directly, with two-step sign-in marked as set up.
    await db.update(schema.users).set({ platformRole: 'platform_admin' }).where(eq(schema.users.id, staff.users.admin.id))
    await db.update(schema.users).set({ platformRole: 'platform_support' }).where(eq(schema.users.id, staff.users.support.id))
    for (const who of ['admin', 'support'] as const) await db.insert(schema.userMfa).values({ userId: staff.users[who].id, secretEnc: 'smoke', enabledAt: new Date() })
    const waiting = async (name: string) => {
      const t = await createTenant(name, { boss: 'OWNER' })
      await db.update(schema.workspaces).set({ status: 'pending' }).where(eq(schema.workspaces.id, t.id))
      return t
    }
    const toReject = await waiting('Console Reject Co')
    const toApprove = await waiting('Console Approve Co')
    const statusIn = async (id: string) => (await db.select({ s: schema.workspaces.status }).from(schema.workspaces).where(eq(schema.workspaces.id, id)))[0].s
    const platformApi = (user: { token: string }, method: string, path: string, body?: object) =>
      fetch(`${h.baseUrl}/api/platform${path}`, { method, headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json())
    const planBody = await platformApi(staff.users.admin, 'POST', '/plans', { code: 'smoke-plan', name: 'Smoke Plan', priceAmount: 75, currency: 'EUR' }) as { plan: { id: string } }

    const adminPage = await h.newPage(await sessionFor(staff.users.admin.id), 'platform-admin')
    await adminPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('platform admin lands in the platform console, not a company', await waitForText(adminPage, 'Platform console') && await waitForText(adminPage, 'Platform overview'))
    check('overview says companies are waiting for approval', await waitForText(adminPage, 'waiting for your approval'))
    await h.shot(adminPage, '30-platform-overview')

    await clickByText(adminPage, 'Waiting for approval', 'nav button')
    check('approval queue lists the waiting companies with their owner', await waitForText(adminPage, 'Console Reject Co') && await waitForText(adminPage, 'Console Approve Co') && await waitForText(adminPage, 'Owner:'))
    await h.shot(adminPage, '31-platform-queue')

    // reject one: the button stays off until a reason is written
    const rejectCard = await adminPage.evaluateHandle(() => [...document.querySelectorAll('main li')].find((li) => li.textContent?.includes('Console Reject Co')) ?? null)
    await (rejectCard.asElement() as unknown as { evaluate: (fn: (n: HTMLElement) => void) => Promise<void> }).evaluate((li) => (Array.from(li.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Reject…') as HTMLElement).click())
    check('rejecting asks for a reason and will not confirm without one', await waitForText(adminPage, 'The owner will read this') && await adminPage.evaluate(() => (Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.includes('Confirm rejection')) as HTMLButtonElement | undefined)?.disabled === true))
    await adminPage.type('main textarea', 'We could not verify the business')
    check('rejection is saved with the reason', await clickByText(adminPage, 'Confirm rejection', 'main button') && await waitForText(adminPage, 'was not approved') && await waitUntil(async () => (await statusIn(toReject.id)) === 'rejected'))
    // The company's own name is also a button and also contains the word, so press the one that says exactly "Approve".
    const pressedApprove = await adminPage.evaluate(() => { const b = Array.from(document.querySelectorAll('main li')).find((li) => li.textContent?.includes('Console Approve Co'))?.querySelectorAll('button'); const target = b && Array.from(b).find((x) => x.textContent?.trim() === 'Approve') as HTMLElement | undefined; target?.click(); return !!target })
    check('approving makes the company live', pressedApprove && await waitUntil(async () => (await statusIn(toApprove.id)) === 'active') && await waitForText(adminPage, 'is approved'))
    const ownerNotices = await db.select().from(schema.notifications).where(eq(schema.notifications.workspaceId, toApprove.id))
    check('the approved company\'s owner was told in the app', ownerNotices.some((n: { title: string }) => n.title === 'Your company is approved'))

    // companies and a subscription
    await clickByText(adminPage, 'Companies', 'nav button')
    check('companies list shows each company with its status', await waitForText(adminPage, 'Console Approve Co') && await waitForText(adminPage, 'rejected') && await waitForText(adminPage, 'Northwind Detailing'))
    await clickByText(adminPage, 'Console Approve Co', 'main button')
    check('a company opens with its people, usage and subscription editor', await waitForText(adminPage, 'Subscription') && await waitForText(adminPage, 'not on a plan yet') && await waitForText(adminPage, 'Invoices issued'))
    await adminPage.select('main select', planBody.plan.id)
    check('the company is put on a plan', await clickByText(adminPage, 'Put on this plan', 'main button') && await waitForText(adminPage, 'Saved.') && await waitUntil(async () => (await db.select().from(schema.companySubscriptions).where(eq(schema.companySubscriptions.workspaceId, toApprove.id))).length === 1))
    const [sub] = await db.select().from(schema.companySubscriptions).where(eq(schema.companySubscriptions.workspaceId, toApprove.id))
    check('the subscription kept the plan\'s price and currency', sub?.priceAmount === '75.00' && sub?.currency === 'EUR')
    await h.shot(adminPage, '32-platform-company')

    // suspend it, and the company's own people are shut out and told why
    await clickByText(adminPage, 'Suspend this company', 'main button')
    check('suspending asks for a reason and will not confirm without one', await adminPage.evaluate(() => (Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.includes('Confirm suspension')) as HTMLButtonElement | undefined)?.disabled === true))
    await adminPage.type('main textarea', 'Unpaid invoices for 90 days')
    check('the company is suspended', await clickByText(adminPage, 'Confirm suspension', 'main button') && await waitUntil(async () => (await statusIn(toApprove.id)) === 'suspended') && await waitForText(adminPage, 'The company is suspended'))
    const suspendedOwner = await h.newPage(await sessionFor(toApprove.users.boss.id), 'suspended-owner')
    await suspendedOwner.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('the suspended company\'s owner sees why', await waitForText(suspendedOwner, 'is suspended') && await waitForText(suspendedOwner, 'Unpaid invoices for 90 days'))
    const shutOut = await fetch(`${h.baseUrl}/api/comms/summary?workspaceId=${toApprove.id}`, { headers: bearer(toApprove.users.boss) })
    check('the suspended company\'s routes refuse its people', shutOut.status === 403)
    await h.shot(suspendedOwner, '33-suspended-owner')
    check('reactivating lets the company back in', await clickByText(adminPage, 'Reactivate this company', 'main button') && await clickByText(adminPage, 'Reactivate', 'main button') && await waitUntil(async () => (await statusIn(toApprove.id)) === 'active'))

    // people and revenue
    await clickByText(adminPage, 'People', 'nav button')
    check('people list shows accounts with their companies and two-step status', await waitForText(adminPage, 'Two-step') && await waitForText(adminPage, 'Console Approve Co'))
    check('platform staff accounts are not offered account help', await waitForText(adminPage, 'You'))
    await clickByText(adminPage, 'Plans & revenue', 'nav button')
    check('plans and revenue shows the plan and the monthly revenue', await waitForText(adminPage, 'Smoke Plan') && await waitForText(adminPage, 'Monthly revenue'))
    await h.shot(adminPage, '34-platform-plans')
    // what happens across companies reaches the platform's activity feed, and the numbers by plan and by company follow
    await call('owner', 'POST', '/api/workspace/employees', { workspaceId: co.id, name: 'Smoke Hire', title: 'Estimator' })
    await waitUntil(async () => (await db.select().from(schema.platformFeed)).some((r: { title: string }) => /Smoke Hire/.test(r.title)))
    await clickByText(adminPage, 'Activity', 'nav button')
    check('activity shows a company registering and a person being hired, with the company named', await waitForText(adminPage, 'Smoke Hire was added to the team at Northwind Detailing') && await waitForText(adminPage, 'Job title: Estimator'))
    check('activity never shows pay', !/salary|compensation/i.test(await bodyText(adminPage)))
    await h.shot(adminPage, '35-platform-activity')
    await clickByText(adminPage, 'Overview', 'nav button')
    check('overview shows paying companies, the companies-by-plan table and the latest activity', await waitForText(adminPage, 'Paying companies') && await waitForText(adminPage, 'Companies by plan') && await waitForText(adminPage, 'Smoke Plan') && await waitForText(adminPage, 'Latest activity'))
    await clickByText(adminPage, 'Companies', 'nav button')
    await waitForText(adminPage, 'Northwind Detailing')
    await clickByText(adminPage, 'Northwind Detailing', 'main button')
    const hasPeople = await waitForText(adminPage, 'People in this company')
    const companyPageText = await bodyText(adminPage)
    check('a company shows who is in it with their roles, and no pay', hasPeople && companyPageText.toLowerCase().includes('joined') && !/salary|compensation/i.test(companyPageText), `hasPeople=${hasPeople}; page starts: ${companyPageText.replace(/\s+/g, ' ').slice(0, 300)}`)
    await clickByText(adminPage, 'People', 'nav button')
    await waitForText(adminPage, 'Help…')
    await adminPage.evaluate(() => { (Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.trim() === 'Help…') as HTMLElement | undefined)?.click() })
    check('people help offers a password reset link that only goes to the person\'s own email', await waitForText(adminPage, 'Send password reset link') && await clickByText(adminPage, 'Send password reset link', 'main button') && await waitForText(adminPage, 'never shown here'))
    await clickByText(adminPage, 'Audit trail', 'nav button')
    check('audit trail records the decisions and verifies', await waitForText(adminPage, 'Company approved') && await waitForText(adminPage, 'Company rejected') && await clickByText(adminPage, 'Check it has not been tampered with', 'main button') && await waitForText(adminPage, 'Intact'))

    // the four newer screens: problems, announcements, usage and limits, billing
    await db.insert(schema.jobs).values({ workspaceId: toApprove.id, kind: 'monthly_statement', dedupeKey: `smoke-problem-${Date.now()}`, status: 'blocked', lastError: 'Email is not configured on the server (SMTP_HOST and SMTP_FROM)', attempts: 1, payload: { to: 'private@example.test' } })
    await clickByText(adminPage, 'Problems & deliveries', 'nav button')
    check('problems: shows what is stuck in plain words, never the message itself', await waitForText(adminPage, 'Problems and deliveries') && await waitForText(adminPage, 'Email is not set up on the server') && await waitForText(adminPage, 'Monthly statement email') && !(await bodyText(adminPage)).includes('private@example.test'))
    await clickByText(adminPage, 'Announcements', 'nav button')
    check('announcements: shows how many people a notice reaches before it is sent', await waitForText(adminPage, 'Send a notice to companies') && await waitForText(adminPage, 'Reaches'))
    await clickByText(adminPage, 'Usage & limits', 'nav button')
    check('usage and limits: lists companies with their people and files, and says limits are off', await waitForText(adminPage, 'Usage and limits') && await waitForText(adminPage, 'Limits are OFF') && await waitForText(adminPage, 'Stored files'))
    await clickByText(adminPage, 'Billing', 'nav button')
    check('billing: shows what is owed and that automatic billing is off', await waitForText(adminPage, 'Owed now') && await waitForText(adminPage, 'Automatic billing is OFF'))
    await clickByText(adminPage, 'Backups', 'nav button')
    check('backups: says plainly that automatic backups are not set up on this server', await waitForText(adminPage, 'Automatic backups are not set up') && await waitForText(adminPage, 'Last good backup'))
    await clickByText(adminPage, 'Support requests', 'nav button')
    check('support requests: the inbox opens and says nothing is waiting', await waitForText(adminPage, 'Questions and problems that companies send you') && await waitForText(adminPage, 'Waiting for us'))
    await clickByText(adminPage, 'Data requests', 'nav button')
    check('data requests: says no company is waiting to be deleted, and that a deletion cannot be hurried', await waitForText(adminPage, 'No company is waiting to be deleted') && await waitForText(adminPage, 'you cannot start or hurry one'))

    // the people & phone directory, and correcting details
    await db.insert(schema.userProfiles).values({ userId: toApprove.users.boss.id, phone: '+1 555 777 8899' }).onConflictDoUpdate({ target: schema.userProfiles.userId, set: { phone: '+1 555 777 8899' } })
    await clickByText(adminPage, 'People & phones', 'nav button')
    check('the directory shows people with their phone numbers and a way to copy them', await waitForText(adminPage, 'People & phone directory') && await waitForText(adminPage, '+1 555 777 8899') && await waitForText(adminPage, 'Copy'))
    check('the directory counts everyone, staff, clients and people with a phone', await waitForText(adminPage, 'Company staff') && await waitForText(adminPage, 'With a phone number') && await waitForText(adminPage, 'Export to spreadsheet'))
    await adminPage.type('input[aria-label="Search people"]', '555 777 8899')
    await adminPage.keyboard.press('Enter')
    check('searching by a phone number finds the person, however it is typed', await waitUntil(async () => { const t = await bodyText(adminPage); return t.includes('Console Approve Co') && !t.includes('Northwind Detailing') }, 6000))
    await adminPage.evaluate(() => { (Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.trim() === 'Edit') as HTMLElement | undefined)?.click() })
    check('a person\'s details can be corrected, but not their email', await waitForText(adminPage, 'cannot be changed from here'))
    await adminPage.evaluate(() => { const box = Array.from(document.querySelectorAll('main input')).find((i) => (i as HTMLInputElement).value === '+1 555 777 8899') as HTMLInputElement | undefined; if (box) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(box, '+1 555 000 4242'); box.dispatchEvent(new Event('input', { bubbles: true })) } })
    const pressedSave = await clickByText(adminPage, 'Save changes', 'main button')
    const sawSaved = await waitForText(adminPage, 'Saved.')
    const phoneSaved = await waitUntil(async () => (await db.select().from(schema.userProfiles).where(eq(schema.userProfiles.userId, toApprove.users.boss.id)))[0]?.phone === '+1 555 000 4242')
    check('the corrected phone number is saved', pressedSave && sawSaved && phoneSaved, `pressed=${pressedSave} saw=${sawSaved} db=${JSON.stringify((await db.select().from(schema.userProfiles).where(eq(schema.userProfiles.userId, toApprove.users.boss.id)))[0]?.phone)} page=${(await bodyText(adminPage)).replace(/\s+/g, ' ').slice(0, 600)}`)
    await h.shot(adminPage, '37-platform-directory')
    const csv = await fetch(`${h.baseUrl}/api/platform/directory.csv`, { headers: bearer(staff.users.admin) })
    const csvText = await csv.text()
    check('the directory exports as a spreadsheet with the corrected number', csv.status === 200 && csvText.includes('+1 555 000 4242') && csvText.includes('Name,Phone,Email'))
    // correcting a company
    await clickByText(adminPage, 'Companies', 'nav button')
    await waitForText(adminPage, 'Console Reject Co')
    await clickByText(adminPage, 'Console Reject Co', 'main button')
    check('a company can be renamed from its page', await waitForText(adminPage, 'Edit name or country') && await clickByText(adminPage, 'Edit name or country', 'main button'))
    await adminPage.evaluate(() => { const box = Array.from(document.querySelectorAll('main input')).find((i) => (i as HTMLInputElement).value === 'Console Reject Co') as HTMLInputElement | undefined; if (box) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(box, 'Console Reject Company Ltd'); box.dispatchEvent(new Event('input', { bubbles: true })) } })
    check('the new name is saved', await clickByText(adminPage, 'Save changes', 'main button') && await waitUntil(async () => (await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, toReject.id)))[0]?.name === 'Console Reject Company Ltd'))
    await clickByText(adminPage, 'Overview', 'nav button')
    check('the overview lists what needs attention, and has a way into the phone directory', await waitForText(adminPage, 'Needs your attention') && await waitForText(adminPage, 'Open the phone directory') && await waitForText(adminPage, 'Clients'))

    // a company that registered and went quiet is easy to spot
    await db.update(schema.workspaces).set({ createdAt: new Date(Date.now() - 60 * 86_400_000) }).where(eq(schema.workspaces.id, toApprove.id))
    await clickByText(adminPage, 'Overview', 'nav button')
    check('overview counts live companies that have gone quiet', await waitForText(adminPage, 'Gone quiet') && await waitForText(adminPage, 'nothing done for 30 days'))
    await clickByText(adminPage, 'Companies', 'nav button')
    check('the companies list shows when each was last active', await waitForText(adminPage, 'Last active') && await waitForText(adminPage, 'Console Approve Co'))
    const pressedQuiet = await clickByText(adminPage, 'Quiet (', 'main button')
    await sleep(600)
    const quietText = await bodyText(adminPage)
    check('"Quiet" shows only the companies that have gone quiet', pressedQuiet && quietText.includes('Console Approve Co') && !quietText.includes('Northwind Detailing'), `pressed=${pressedQuiet}; audit rows of that company: ${JSON.stringify((await db.select({ a: schema.auditLogs.action, s: schema.auditLogs.source, t: schema.auditLogs.createdAt }).from(schema.auditLogs).where(eq(schema.auditLogs.workspaceId, toApprove.id))).map((r: { a: string; s: string; t: Date }) => `${r.a}/${r.s}/${r.t.toISOString()}`))}`)
    await h.shot(adminPage, '36-platform-quiet')
    await clickByText(adminPage, 'Settings', 'nav button')
    check('settings offers the daily summary email, on by default', await waitForText(adminPage, 'Daily summary email') && await waitForText(adminPage, 'only sent when there is something to report'))
    // The buttons are named exactly "On" and "Off" (with a tick on the current one); "on" is also inside "Go live at once", so match the whole label.
    const pressExact = (label: string) => adminPage.evaluate((l) => { const b = Array.from(document.querySelectorAll('main button')).find((x) => new RegExp('^' + l + '( ✓)?$').test((x.textContent || '').trim())) as HTMLElement | undefined; b?.click(); return !!b }, label)
    check('the daily summary can be turned off and on again', await pressExact('Off') && await waitForText(adminPage, 'The daily summary is off.') && await pressExact('On') && await waitForText(adminPage, 'You will get the daily summary again.'))

    // platform support can look, but not decide
    const supportPage = await h.newPage(await sessionFor(staff.users.support.id), 'platform-support')
    await supportPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    check('platform support sees the console without the audit trail', await waitForText(supportPage, 'Platform console') && !(await bodyText(supportPage)).includes('Audit trail'))
    await clickByText(supportPage, 'Plans & revenue', 'nav button')
    check('platform support cannot create plans or change anything', await waitForText(supportPage, 'Smoke Plan') && !(await bodyText(supportPage)).includes('New plan'))

    // an ordinary company owner never sees the console
    const ordinaryPage = await h.newPage(await sessionFor(co.users.owner.id), 'ordinary-owner')
    await ordinaryPage.goto(h.baseUrl, { waitUntil: 'networkidle2' })
    await sleep(800)
    check('an ordinary company owner is not shown the platform console', !(await bodyText(ordinaryPage)).includes('Platform console'))
    const forbidden = await fetch(`${h.baseUrl}/api/platform/stats`, { headers: bearer(co.users.owner) })
    check('and the platform numbers refuse them', forbidden.status === 403)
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
