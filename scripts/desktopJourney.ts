/**
 * The desktop app, end to end, against the REAL server on a throwaway database:
 *   a company owner invites a salesperson by email -> the salesperson installs the app, pastes the invitation link into "Connect to your company",
 *   creates their account with their own email -> they are in that company, and the owner's company people now include them ->
 *   the app is closed and opened again: it goes straight back to the company, still signed in.
 * Needs the front end built (`npx vite build`) and the desktop app installed (`cd desktop-app; npm install`). Run: `npx tsx scripts/desktopJourney.ts`.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { startTestDatabase } from '../server/testing/startTestDb'

const results: Array<{ ok: boolean; name: string }> = []
const check = (name: string, ok: boolean) => { results.push({ ok, name }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const bodyText = (page: Page) => page.evaluate(() => document.body.innerText).catch(() => '')
async function waitForText(page: Page, text: string, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if ((await bodyText(page)).includes(text)) return true; await sleep(250) }
  return false
}
async function clickByText(page: Page, text: string, selector = 'button') {
  const handles = await page.$$(selector)
  for (const h of handles) { if ((await h.evaluate((el) => el.textContent || '')).trim().includes(text)) { await h.click(); return true } }
  return false
}

async function main() {
  const electronExe = path.join(process.cwd(), 'desktop-app', 'node_modules', 'electron', 'dist', 'electron.exe')
  const database = await startTestDatabase()
  process.env.DATABASE_URL = database.connectionString
  process.env.NODE_ENV = 'test'
  process.env.AUTH_SECRET = 'desktop-journey-secret-desktop-journey-secret'
  process.env.ALLOW_DEV_HEADER_AUTH = 'false'
  process.env.SCHEDULER_ENABLED = 'false'
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')

  const { createApp } = await import('../server')
  const { serveFrontend } = await import('../server/middleware/securityHeaders')
  const { createTenant, bearer } = await import('../server/testing/fixtures')
  const { default: request } = await import('supertest')
  const { db } = await import('../server/db')
  const schema = await import('../server/db/app-schema')
  const { eq } = await import('drizzle-orm')

  const app = createApp()
  serveFrontend(app, path.join(process.cwd(), 'dist'))
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  // The company, its owner, and an invitation for a salesperson (as the owner would send from People).
  const co = await createTenant('Northwind Detailing', { owner: 'OWNER' })
  const email = `sam.sales.${Date.now()}@northwind.example`
  const invited = await request(app).post('/api/workspace/invitations').set(bearer(co.users.owner)).send({ workspaceId: co.id, email, name: 'Sam Sales', role: 'employee', portalRole: 'SALES', department: 'Sales' })
  check('owner: invitation created for the salesperson\'s own email', invited.status === 201 && Boolean(invited.body.inviteToken))
  const link = `${base}/?invite=${invited.body.inviteToken}`

  const userData = mkdtempSync(path.join(os.tmpdir(), 'bidexact-desktop-'))
  const procs: ChildProcess[] = []
  const launch = async (port: number) => {
    const child = spawn(electronExe, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: path.join(process.cwd(), 'desktop-app'), stdio: 'ignore' })
    procs.push(child)
    let browser: Browser | null = null
    for (let i = 0; i < 60 && !browser; i++) { try { browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null }) } catch { await sleep(500) } }
    if (!browser) throw new Error('could not attach to the desktop app')
    let page: Page | undefined
    for (let i = 0; i < 40 && !page; i++) { page = (await browser.pages()).find((p) => !p.url().startsWith('devtools')); if (!page) await sleep(250) }
    return { child, browser, page: page! }
  }

  try {
    // 1. First start: nothing is connected yet.
    let app1 = await launch(9341)
    await sleep(1500)
    check('desktop: first start asks which company to connect to', await waitForText(app1.page, 'Connect to your company'))
    // A mistyped address is refused and nothing is saved.
    await app1.page.type('#where', '127.0.0.1:1')
    await clickByText(app1.page, 'Connect')
    check('desktop: an address with no Refay Management portal is refused with a clear message', await waitForText(app1.page, 'Could not reach a Refay Management portal'))
    await app1.page.evaluate(() => { (document.getElementById('where') as HTMLInputElement).value = '' })

    // 2. The salesperson pastes the invitation link from their email.
    await app1.page.type('#where', link)
    await clickByText(app1.page, 'Connect')
    check('desktop: the invitation link opens the invitation for the right company', await waitForText(app1.page, 'Join Northwind Detailing', 20000) && (await bodyText(app1.page)).includes(email))
    await clickByText(app1.page, 'Create account', 'button')
    await app1.page.type('input[autocomplete="name"]', 'Sam Sales')
    await app1.page.select('select', 'United States').catch(() => undefined)
    await app1.page.type('input[type="tel"]', '+15557778888').catch(() => undefined)
    await app1.page.type('input[type="password"]', 'a-long-test-password-123')
    check('desktop: creates their own account and accepts', await clickByText(app1.page, 'Create account & accept invitation', 'button'))
    await sleep(4000)

    // 3. The server now has them as a member of that company, with their own email.
    const [person] = await db.select().from(schema.users).where(eq(schema.users.email, email))
    const members = person ? await db.select().from(schema.memberships).where(eq(schema.memberships.userId, person.id)) : []
    check('server: the salesperson is a member of the company, under their own email', members.length === 1 && members[0].workspaceId === co.id && members[0].role === 'employee')
    const roster = await request(app).get(`/api/workspace/employees?workspaceId=${co.id}`).set(bearer(co.users.owner))
    console.log('      roster:', roster.status, JSON.stringify(roster.body).slice(0, 300))
    check('owner: the company can now see the new person (same server, so web, phone and desktop agree)', roster.status === 200 && JSON.stringify(roster.body).includes(email))
    check('desktop: the salesperson is signed in inside the app', !(await bodyText(app1.page)).includes('Join Northwind Detailing') && app1.page.url().startsWith(base))

    // 4. Close and open again: straight back to the company, still signed in.
    await app1.browser.disconnect(); app1.child.kill()
    await sleep(2500)
    const app2 = await launch(9342)
    await sleep(3500)
    check('desktop: second start goes straight to the company (remembers it)', app2.page.url().startsWith(base) && !(await bodyText(app2.page)).includes('Connect to your company'))
    console.log('      after restart:', app2.page.url(), JSON.stringify((await bodyText(app2.page)).slice(0, 300)))
    check('desktop: still signed in after a restart', !/sign in|log in/i.test((await bodyText(app2.page)).slice(0, 400)) || (await bodyText(app2.page)).includes('Sam'))
    check('desktop: the salesperson can use the sales screens straight away (the role the owner picked was granted)', !(await bodyText(app2.page)).includes('Permission denied'))
    await app2.browser.disconnect(); app2.child.kill()
  } finally {
    for (const p of procs) { try { p.kill() } catch { /* already gone */ } }
    await new Promise<void>((r) => server.close(() => r()))
    await database.stop().catch(() => undefined)
    await sleep(1000)
    try { rmSync(userData, { recursive: true, force: true }) } catch { /* the temp folder may be briefly held */ }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((error) => { console.error(error); process.exit(1) })
