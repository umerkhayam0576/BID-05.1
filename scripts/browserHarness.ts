/**
 * Boots the REAL application (Express API + the built front end in dist/) on a throwaway PostgreSQL and exposes a
 * logged-in Edge/Chrome browser, so screens can be exercised the way a person would use them.
 * It never touches the database in .env. Build the front end first: `npx vite build`.
 *
 * Used by scripts/browserSmoke.ts. Requires Microsoft Edge or Google Chrome to be installed.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Server } from 'node:http'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { startTestDatabase } from '../server/testing/startTestDb'

// Chrome first: when Edge is already open on the machine, a second Edge hands over to the open one and exits at once, so the test cannot start.
const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
]

export interface Harness {
  baseUrl: string
  browser: Browser
  shotsDir: string
  problems: string[]
  newPage: (sessionToken?: string, label?: string) => Promise<Page>
  shot: (page: Page, name: string) => Promise<void>
  stop: () => Promise<void>
}

export async function startHarness(shotsDir: string): Promise<Harness> {
  const executablePath = BROWSERS.find((p) => existsSync(p))
  if (!executablePath) throw new Error('No Edge or Chrome installation found')
  if (!existsSync(path.join(process.cwd(), 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npx vite build` first')
  mkdirSync(shotsDir, { recursive: true })

  const database = await startTestDatabase()
  process.env.DATABASE_URL = database.connectionString
  process.env.NODE_ENV = 'test'
  process.env.AUTH_SECRET = 'browser-smoke-secret-browser-smoke-secret'
  process.env.ALLOW_DEV_HEADER_AUTH = 'false'
  process.env.SCHEDULER_ENABLED = 'false'
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')

  const express = (await import('express')).default
  const { createApp } = await import('../server')
  const app = createApp()
  const dist = path.join(process.cwd(), 'dist')
  // The same function production uses, so the test runs the page under the real Content-Security-Policy.
  const { serveFrontend } = await import('../server/middleware/securityHeaders')
  serveFrontend(app, dist)

  const server: Server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}`

  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'], defaultViewport: { width: 1360, height: 900 }, protocolTimeout: 60_000 })
  const problems: string[] = []

  const newPage = async (sessionToken?: string, label = 'page') => {
    // One isolated browser context per person: pages would otherwise share one cookie jar and silently swap identities.
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    page.on('pageerror', (error) => problems.push(`[${label}] [page error] ${error instanceof Error ? error.message : String(error)}`))
    page.on('console', (message) => { if (message.type() === 'error') problems.push(`[${label}] [console] ${message.text()}`.slice(0, 300)) })
    page.on('response', async (response) => {
      const url = response.url()
      const body = url.includes('/api/') && response.status() >= 400 ? await response.text().catch(() => '') : ''
      if (url.includes('/api/') && response.status() >= 400) problems.push(`[${label}] [http ${response.status()}] ${response.request().method()} ${url.replace(baseUrl, '').replace(/workspaceId=[0-9a-f-]+/, 'workspaceId=…')} ${body.slice(0, 120)}`)
    })
    // Screens ask people to confirm or type a reason with the browser's own dialogs; answer them as a person would.
    page.on('dialog', (dialog) => { void (dialog.type() === 'prompt' ? dialog.accept('Checked and confirmed by the test') : dialog.accept()) })
    if (sessionToken) {
      const { SESSION_COOKIE_NAME } = await import('../server/auth/service')
      await page.setCookie({ name: SESSION_COOKIE_NAME, value: sessionToken, url: baseUrl })
    }
    return page
  }

  return {
    baseUrl, browser, shotsDir, problems, newPage,
    shot: async (page, name) => { await page.screenshot({ path: path.join(shotsDir, `${name}.png`) as `${string}.png`, fullPage: false }) },
    stop: async () => {
      await browser.close()
      await new Promise<void>((r) => server.close(() => r()))
      // Windows can hold the temp folder for a moment after PostgreSQL exits; that must not fail the run.
      await database.stop().catch(() => undefined)
    },
  }
}
