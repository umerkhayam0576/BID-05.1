import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { resetRateLimits } from '../middleware/rateLimit'

/** Connecting Google and Microsoft accounts, against stand-ins for the providers running on this machine. */
let app: import('express').Express
let co: TestTenant
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let provider: Server
const saved: Record<string, string | undefined> = {}

// What the stand-in providers saw.
const seen = {
  challenge: '' as string,
  tokenCalls: [] as Array<Record<string, string>>,
  revoked: [] as string[],
  mails: [] as Array<{ auth: string; raw?: string; graph?: Record<string, any> }>,
  sheets: [] as Array<{ created: boolean; values?: unknown[][]; option?: string }>,
  uploads: [] as Array<{ name: string; body: string }>,
}
let grantedScopeOverride: string | null = null
let refreshRevoked = false
let counter = 0

const as = (who: string) => bearer(co.users[who])
const withWs = (url: string) => `${url}${url.includes('?') ? '&' : '?'}workspaceId=${co.id}`
const post = (who: string, url: string, body: object = {}) => request(app).post(url).set(as(who)).send({ workspaceId: co.id, ...body })
const list = async (who = 'owner') => (await request(app).get(withWs('/api/connected-apps')).set(as(who))).body.accounts as Array<{ id: string; provider: string; accountEmail: string; features: string[]; status: string }>

/** Starts a connection and plays the part of the person agreeing on the provider's page; returns the callback response. */
async function connect(who: string, providerId: 'google' | 'microsoft', features: string[], extra: { error?: string; code?: string; appRedirect?: string } = {}) {
  const start = await post(who, '/api/connected-apps/connect', { provider: providerId, features, appRedirect: extra.appRedirect ?? 'bidexact://connected' })
  expect(start.status, JSON.stringify(start.body)).toBe(200)
  const url = new URL(start.body.authorizeUrl)
  seen.challenge = url.searchParams.get('code_challenge') ?? ''
  const state = url.searchParams.get('state')!
  const query = extra.error ? `error=${extra.error}&state=${state}` : `code=${extra.code ?? 'good-code'}&state=${state}`
  return { url, state, callback: await request(app).get(`/api/connected-apps/oauth/callback?${query}`) }
}

beforeAll(async () => {
  assertTestDatabase()
  const fake = express()
  fake.use(express.urlencoded({ extended: false }))
  fake.use(express.json())
  fake.use(express.raw({ type: 'text/csv' }))
  const tokenHandler = (prefix: string, scopes: () => string) => (req: express.Request, res: express.Response) => {
    seen.tokenCalls.push(req.body)
    if (req.body.grant_type === 'authorization_code') {
      const verifier = String(req.body.code_verifier ?? '')
      const ok = req.body.code === 'good-code' && createHash('sha256').update(verifier).digest('base64url') === seen.challenge
      if (!ok) return res.status(400).json({ error: 'invalid_grant', error_description: 'bad code or verifier' })
      return res.json({ access_token: `${prefix}-access-${++counter}`, refresh_token: `${prefix}-refresh`, expires_in: 3600, scope: grantedScopeOverride ?? scopes() })
    }
    if (refreshRevoked || req.body.refresh_token !== `${prefix}-refresh`) return res.status(400).json({ error: 'invalid_grant' })
    return res.json({ access_token: `${prefix}-access-${++counter}`, expires_in: 3600 })
  }
  fake.post('/google/token', tokenHandler('g', () => 'openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.file'))
  fake.post('/microsoft/token', tokenHandler('m', () => 'openid email offline_access User.Read Mail.Send Files.ReadWrite.AppFolder'))
  fake.get('/google/userinfo', (_req, res) => res.json({ email: 'Sam@Gmail.Example' }))
  fake.get('/microsoft/me', (_req, res) => res.json({ mail: 'sam@outlook.example' }))
  fake.post('/google/revoke', (req, res) => { seen.revoked.push(String(req.body.token)); res.json({}) })
  fake.post('/google/api/gmail/v1/users/me/messages/send', (req, res) => { seen.mails.push({ auth: String(req.headers.authorization), raw: Buffer.from(String(req.body.raw), 'base64url').toString('utf8') }); res.json({ id: 'm1' }) })
  fake.post('/microsoft/graph/me/sendMail', (req, res) => { seen.mails.push({ auth: String(req.headers.authorization), graph: req.body }); res.status(202).json({}) })
  fake.post('/google/sheets/v4/spreadsheets', (_req, res) => { seen.sheets.push({ created: true }); res.json({ spreadsheetId: 'sheet1', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet1' }) })
  fake.put('/google/sheets/v4/spreadsheets/:id/values/A1', (req, res) => { seen.sheets.push({ created: false, values: req.body.values, option: String(req.query.valueInputOption) }); res.json({}) })
  fake.put(/^\/microsoft\/graph\/me\/drive\/special\/approot:\/(.+):\/content$/, (req, res) => { seen.uploads.push({ name: decodeURIComponent(req.params[0]), body: Buffer.from(req.body).toString('utf8') }); res.json({ webUrl: 'https://onedrive.example/file' }) })
  provider = createServer(fake)
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', () => resolve()))
  const port = (provider.address() as { port: number }).port

  for (const key of ['CONNECTED_APPS_FAKE_BASE', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET', 'APP_URL', 'INTEGRATION_ENCRYPTION_KEY']) saved[key] = process.env[key]
  process.env.CONNECTED_APPS_FAKE_BASE = `http://127.0.0.1:${port}`
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'google-client'; process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'google-secret'
  process.env.MICROSOFT_OAUTH_CLIENT_ID = 'ms-client'; process.env.MICROSOFT_OAUTH_CLIENT_SECRET = 'ms-secret'
  process.env.APP_URL = 'https://app.example.test'
  process.env.INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  const { createApp } = await import('../../server')
  app = createApp()
  co = await createTenant('ConnectedCo', { owner: 'OWNER', fin: 'FINANCE', ann: 'EMPLOYEE', client1: 'CLIENT' })
  const project = await post('owner', '/api/projects', { name: 'Fit-out', budget: 100 })
  expect(project.status).toBe(201)
})

afterAll(async () => {
  await new Promise<void>((resolve) => provider.close(() => resolve()))
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
})

beforeEach(() => resetRateLimits())

describe('starting a connection', () => {
  it('shows which providers are ready, and asks only for the permissions the feature needs', async () => {
    const providers = (await request(app).get('/api/connected-apps/providers').set(as('owner'))).body.providers as Array<{ id: string; configured: boolean }>
    expect(providers).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'google', configured: true }), expect.objectContaining({ id: 'microsoft', configured: true })]))
    const g = await post('owner', '/api/connected-apps/connect', { provider: 'google', features: ['email', 'files'] })
    const url = new URL(g.body.authorizeUrl)
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe('google-client')
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.test/api/connected-apps/oauth/callback')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    const scope = url.searchParams.get('scope')!
    expect(scope).toContain('gmail.send')
    expect(scope).toContain('drive.file')
    expect(scope).not.toMatch(/gmail\.(readonly|modify)|mail\.google\.com|auth\/drive($|\s)|spreadsheets/)
    const ms = new URL((await post('owner', '/api/connected-apps/connect', { provider: 'microsoft', features: ['email'] })).body.authorizeUrl).searchParams.get('scope')!
    expect(ms).toContain('Mail.Send')
    expect(ms).not.toMatch(/Mail\.Read|Files\./)
  })

  it('refuses nonsense, limits clients to email, and a provider that is not set up', async () => {
    expect((await post('owner', '/api/connected-apps/connect', { provider: 'yahoo', features: ['email'] })).status).toBe(400)
    expect((await post('owner', '/api/connected-apps/connect', { provider: 'google', features: [] })).status).toBe(400)
    expect((await post('owner', '/api/connected-apps/connect', { provider: 'google', features: ['everything'] })).status).toBe(400)
    // A client may connect their own mailbox to send from it, but never gets file storage, and cannot save company reports.
    const clientConnect = await post('client1', '/api/connected-apps/connect', { provider: 'google', features: ['email', 'files'] })
    expect(clientConnect.status).toBe(200)
    expect(new URL(clientConnect.body.authorizeUrl).searchParams.get('scope')).not.toContain('drive')
    expect((await post('client1', '/api/connected-apps/00000000-0000-4000-8000-000000000000/export-report', { report: 'cash' })).status).toBe(403)
    const id = process.env.GOOGLE_OAUTH_CLIENT_ID
    delete process.env.GOOGLE_OAUTH_CLIENT_ID
    const off = await post('owner', '/api/connected-apps/connect', { provider: 'google', features: ['email'] })
    process.env.GOOGLE_OAUTH_CLIENT_ID = id
    expect(off.status).toBe(503)
    expect(off.body.code).toBe('provider_not_configured')
  })
})

describe('coming back from the provider', () => {
  it('connects the account, sends the person on to the app, and keeps the tokens encrypted', async () => {
    const { callback } = await connect('owner', 'google', ['email', 'files'])
    expect(callback.status).toBe(302)
    expect(callback.headers.location).toBe('bidexact://connected?status=connected&provider=google')
    expect(callback.headers['cache-control']).toBe('no-store')
    const accounts = await list()
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ provider: 'google', accountEmail: 'sam@gmail.example', features: ['email', 'files'], status: 'active' })
    const row = JSON.stringify(await db.select().from(schema.connectedAccounts))
    expect(row).not.toContain('g-access')
    expect(row).not.toContain('g-refresh')
    expect(JSON.stringify(accounts)).not.toMatch(/access|refresh|token/i)
  })

  it('a connection attempt works once only, and a made-up or expired one is refused', async () => {
    const first = await connect('owner', 'google', ['email'])
    expect(first.callback.status).toBe(302)
    const replay = await request(app).get(`/api/connected-apps/oauth/callback?code=good-code&state=${first.state}`)
    expect(replay.status).toBe(200)
    expect(replay.text).toContain('expired or was already used')
    expect((await request(app).get('/api/connected-apps/oauth/callback?code=good-code&state=made-up')).text).toContain('expired or was already used')
    const stale = await post('owner', '/api/connected-apps/connect', { provider: 'google', features: ['email'] })
    const staleState = new URL(stale.body.authorizeUrl).searchParams.get('state')!
    await db.update(schema.oauthStates).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await request(app).get(`/api/connected-apps/oauth/callback?code=good-code&state=${staleState}`)).text).toContain('expired or was already used')
  })

  it('does not accept a code obtained without the secret only the app knows (PKCE)', async () => {
    const start = await post('owner', '/api/connected-apps/connect', { provider: 'google', features: ['email'], appRedirect: 'bidexact://connected' })
    const state = new URL(start.body.authorizeUrl).searchParams.get('state')!
    seen.challenge = 'a-different-challenge'
    const res = await request(app).get(`/api/connected-apps/oauth/callback?code=good-code&state=${state}`)
    expect(res.status).toBe(200)
    expect(res.text).toContain('Could not connect')
  })

  it('will not send the person anywhere except the app or this site', async () => {
    const evil = await connect('owner', 'microsoft', ['email'], { appRedirect: 'https://evil.example/steal' })
    expect(evil.callback.status).toBe(200)
    expect(evil.callback.text).toContain('Connected')
    expect(evil.callback.headers.location).toBeUndefined()
  })

  it('keeps only the permissions that were actually granted, and reports when none were', async () => {
    grantedScopeOverride = 'openid email https://www.googleapis.com/auth/gmail.send'
    const some = await connect('fin', 'google', ['email', 'files'])
    grantedScopeOverride = null
    expect(some.callback.status).toBe(302)
    expect((await list('fin'))[0].features).toEqual(['email'])
    grantedScopeOverride = 'openid email'
    const none = await connect('fin', 'microsoft', ['email'])
    grantedScopeOverride = null
    expect(none.callback.status).toBe(200)
    expect(none.callback.text).toContain('permissions needed were not allowed')
  })

  it('treats the person saying no as a cancel, not an error', async () => {
    const { callback } = await connect('ann', 'google', ['email'], { error: 'access_denied' })
    expect(callback.status).toBe(302)
    expect(callback.headers.location).toBe('bidexact://connected?status=cancelled')
    expect(await list('ann')).toHaveLength(0)
  })

  it('records the connection in the audit trail', async () => {
    const logs = ((await request(app).get(withWs('/api/workspace/audit-logs?limit=300')).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(logs).toContain('connected_app.connected')
  })
})

describe('sending email from the connected mailbox', () => {
  let googleId = ''
  let microsoftId = ''
  beforeAll(async () => {
    googleId = (await list()).find((a) => a.provider === 'google')!.id
    microsoftId = (await list()).find((a) => a.provider === 'microsoft')!.id
  })

  it('sends through Gmail as the person, and never lets a line break add hidden headers', async () => {
    seen.mails.length = 0
    const res = await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: ['Client@Example.test'], subject: 'Your quotation\r\nBcc: spy@evil.example', text: 'Hello.\nRegards' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.from).toBe('sam@gmail.example')
    const raw = seen.mails[0].raw!
    expect(seen.mails[0].auth).toMatch(/^Bearer g-access/)
    expect(raw).toContain('To: client@example.test')
    expect(raw).toContain('Subject: Your quotation Bcc: spy@evil.example')
    expect(raw.split('\r\n').filter((l) => /^bcc:/i.test(l))).toHaveLength(0)
    expect(Buffer.from(raw.split('\r\n\r\n')[1], 'base64').toString('utf8')).toBe('Hello.\nRegards')
  })

  it('sends through Outlook the same way', async () => {
    seen.mails.length = 0
    const res = await post('owner', `/api/connected-apps/${microsoftId}/send-email`, { to: 'a@example.test', subject: 'Hi', text: 'Body' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(seen.mails[0].graph).toMatchObject({ message: { subject: 'Hi', toRecipients: [{ emailAddress: { address: 'a@example.test' } }] }, saveToSentItems: true })
  })

  it('refuses bad recipients and empty messages, and keeps the message text out of the audit trail', async () => {
    expect((await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: [], subject: 'x', text: 'y' })).status).toBe(400)
    expect((await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: ['not an address'], subject: 'x', text: 'y' })).status).toBe(400)
    expect((await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: Array.from({ length: 11 }, (_v, i) => `p${i}@example.test`), subject: 'x', text: 'y' })).status).toBe(400)
    expect((await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: ['a@example.test'], subject: '', text: 'y' })).status).toBe(400)
    await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: ['a@example.test'], subject: 'Audit me', text: 'SECRET-BODY-TEXT' })
    const logs = JSON.stringify((await request(app).get(withWs('/api/workspace/audit-logs?limit=300')).set(as('owner'))).body.logs)
    expect(logs).toContain('connected_app.email_sent')
    expect(logs).toContain('Audit me')
    expect(logs).not.toContain('SECRET-BODY-TEXT')
  })

  it('is private: nobody else can use, see or disconnect your account', async () => {
    expect((await post('ann', `/api/connected-apps/${googleId}/send-email`, { to: 'a@example.test', subject: 'x', text: 'y' })).status).toBe(404)
    expect((await post('ann', `/api/connected-apps/${googleId}/disconnect`)).status).toBe(404)
    expect((await list('ann')).find((a) => a.id === googleId)).toBeUndefined()
  })

  it('is limited to a reasonable number of emails an hour', async () => {
    let last = 0
    for (let i = 0; i < 32; i++) last = (await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: 'a@example.test', subject: `n${i}`, text: 'y' })).status
    expect(last).toBe(429)
  })

  it('renews an expired access token by itself, and asks to reconnect when the provider has cancelled the connection', async () => {
    resetRateLimits()
    await db.update(schema.connectedAccounts).set({ accessExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.connectedAccounts.id, googleId))
    seen.tokenCalls.length = 0
    expect((await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: 'a@example.test', subject: 'after refresh', text: 'y' })).status).toBe(200)
    expect(seen.tokenCalls.some((c) => c.grant_type === 'refresh_token')).toBe(true)
    await db.update(schema.connectedAccounts).set({ accessExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.connectedAccounts.id, googleId))
    refreshRevoked = true
    const dead = await post('owner', `/api/connected-apps/${googleId}/send-email`, { to: 'a@example.test', subject: 'x', text: 'y' })
    refreshRevoked = false
    expect(dead.status).toBe(409)
    expect(dead.body.code).toBe('needs_reconnect')
    expect((await list()).find((a) => a.id === googleId)?.status).toBe('needs_reconnect')
  })
})

describe('saving reports to Drive and OneDrive', () => {
  let googleId = ''
  let microsoftId = ''
  beforeAll(async () => {
    // Put the Google account back in good standing, then add a description that tries to run as a formula.
    const g = (await list()).find((a) => a.provider === 'google')!
    googleId = g.id
    microsoftId = (await list()).find((a) => a.provider === 'microsoft')!.id
    await db.insert(schema.contracts).values({ workspaceId: co.id, title: '=HYPERLINK("http://evil.example","x")', status: 'draft', createdByUserId: co.users.owner.id })
  })

  it('creates a Google Sheet holding the report as plain text, so nothing can run as a formula', async () => {
    await connect('owner', 'google', ['email', 'files'])
    googleId = (await list()).find((a) => a.provider === 'google' && a.status === 'active')!.id
    seen.sheets.length = 0
    const res = await post('owner', `/api/connected-apps/${googleId}/export-report`, { report: 'contracts' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.url).toBe('https://docs.google.com/spreadsheets/d/sheet1')
    expect(seen.sheets[0].created).toBe(true)
    expect(seen.sheets[1].option).toBe('RAW')
    const values = seen.sheets[1].values as string[][]
    expect(values[0]).toEqual(expect.arrayContaining(['Contract', 'Status', 'Value']))
    expect(JSON.stringify(values)).toContain('=HYPERLINK')
  })

  it('puts a spreadsheet-safe CSV in the app folder on OneDrive', async () => {
    await connect('owner', 'microsoft', ['email', 'files'])
    microsoftId = (await list()).find((x) => x.provider === 'microsoft' && x.status === 'active')!.id
    seen.uploads.length = 0
    const res = await post('owner', `/api/connected-apps/${microsoftId}/export-report`, { report: 'contracts' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.url).toBe('https://onedrive.example/file')
    expect(seen.uploads[0].name).toMatch(/^Contracts \d{4}-\d{2}-\d{2}\.csv$/)
    expect(seen.uploads[0].body).toContain("'=HYPERLINK")
  })

  it('needs the same rights as opening the report, and refuses unknown reports and bad dates', async () => {
    await connect('ann', 'google', ['files'])
    const annId = (await list('ann'))[0].id
    expect((await post('ann', `/api/connected-apps/${annId}/export-report`, { report: 'cash-flow' })).status).toBe(403)
    expect((await post('owner', `/api/connected-apps/${googleId}/export-report`, { report: 'nonsense' })).status).toBe(404)
    expect((await post('owner', `/api/connected-apps/${googleId}/export-report`, { report: 'cash-flow', from: '2026-05-01', to: '2026-04-01' })).status).toBe(400)
  })

  it('refuses to save files from an account that was connected for email only', async () => {
    grantedScopeOverride = 'openid email Mail.Send offline_access User.Read'
    await connect('fin', 'microsoft', ['email'])
    grantedScopeOverride = null
    const finId = (await list('fin')).find((a) => a.provider === 'microsoft')!.id
    const res = await post('fin', `/api/connected-apps/${finId}/export-report`, { report: 'cash-flow' })
    expect(res.status).toBe(409)
  })
})

describe('disconnecting', () => {
  it('removes the tokens here, cancels them at the provider, and stops all use', async () => {
    const g = (await list()).find((a) => a.provider === 'google' && a.status === 'active')!
    seen.revoked.length = 0
    expect((await post('owner', `/api/connected-apps/${g.id}/disconnect`)).status).toBe(200)
    expect(seen.revoked.length).toBeGreaterThan(0)
    const row = (await db.select().from(schema.connectedAccounts).where(eq(schema.connectedAccounts.id, g.id)))[0]
    expect(row).toMatchObject({ status: 'disconnected', accessTokenEnc: null, refreshTokenEnc: null })
    expect((await list()).find((a) => a.id === g.id)).toBeUndefined()
    expect((await post('owner', `/api/connected-apps/${g.id}/send-email`, { to: 'a@example.test', subject: 'x', text: 'y' })).status).toBe(409)
    const logs = ((await request(app).get(withWs('/api/workspace/audit-logs?limit=300')).set(as('owner'))).body.logs as Array<{ action: string }>).map((l) => l.action)
    expect(logs).toContain('connected_app.disconnected')
  })

  it('can be connected again afterwards', async () => {
    expect((await connect('owner', 'google', ['email'])).callback.status).toBe(302)
    expect((await list()).some((a) => a.provider === 'google' && a.status === 'active')).toBe(true)
  })
})
