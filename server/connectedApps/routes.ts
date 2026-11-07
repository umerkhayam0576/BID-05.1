import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, ne } from 'drizzle-orm'
import { db } from '../db'
import { resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit, recordSystemAudit } from '../audit/auditLog'
import { requireAuthentication } from '../auth/middleware'
import { connectedAccounts } from '../db/app-schema'
import { rateLimit } from '../middleware/rateLimit'
import { KINDS, anyOf, buildReport } from '../reports/routes'
import { exportReport, parseMessage, sendEmail } from './actions'
import { FEATURES, PROVIDERS, providerConfigured } from './providers'
import { assertCompanyActive, CompanyNotApprovedError } from '../platform/companyStatus'
import { ConnectError, completeConnect, disconnect, parseFeatures, parseProvider, safeAppRedirect, startConnect } from './service'

/** Connecting a person's own Google or Microsoft account, to send email as them and to save reports to their Drive or OneDrive. Mounted at /api/connected-apps. */
export const connectedAppRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof CompanyNotApprovedError) return res.status(403).json({ error: error.message, code: error.code })
  if (error instanceof ConnectError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  const message = (error as { message?: string })?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return res.status(403).json({ error: message })
  return res.status(500).json({ error: fallback })
}

/** `staffOnly` is for things a client has no business with (saving company reports). Clients may connect their own mailbox and send from it. */
async function access(req: Request, staffOnly = false) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new ConnectError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new ConnectError(403, 'Active workspace membership required')
  const ctx = await resolveAuthorizationContext(req, workspaceId)
  if (staffOnly && ctx.membershipRole === 'client') throw new ConnectError(403, 'Permission denied: staff only')
  return { workspaceId, ctx }
}

/** Your own connected account, by id. Another person's account looks like it does not exist. */
async function mine(req: Request, workspaceId: string, userId: string) {
  const id = String(req.params.id)
  if (!UUID.test(id)) throw new ConnectError(404, 'Account not found')
  const [account] = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.id, id), eq(connectedAccounts.workspaceId, workspaceId), eq(connectedAccounts.userId, userId))).limit(1)
  if (!account) throw new ConnectError(404, 'Account not found')
  return account
}

connectedAppRoutes.get('/providers', requireAuthentication, (_req, res) => {
  res.json({ providers: PROVIDERS.map((id) => ({ id, label: id === 'google' ? 'Google (Gmail, Drive, Sheets)' : 'Microsoft (Outlook, OneDrive)', configured: providerConfigured(id), features: FEATURES })) })
})

connectedAppRoutes.get('/', requireAuthentication, async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    const rows = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.workspaceId, workspaceId), eq(connectedAccounts.userId, ctx.userId), ne(connectedAccounts.status, 'disconnected'))).orderBy(desc(connectedAccounts.createdAt))
    return res.json({ accounts: rows.map((a: typeof connectedAccounts.$inferSelect) => ({ id: a.id, provider: a.provider, accountEmail: a.accountEmail, features: a.features, status: a.status, lastError: a.lastError, lastUsedAt: a.lastUsedAt, connectedAt: a.createdAt })) })
  } catch (error) { return fail(res, error, 'Could not load your connected accounts') }
})

connectedAppRoutes.post('/connect', requireAuthentication, rateLimit({ name: 'connect-app', windowMs: 3_600_000, max: 20 }), async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    const out = await startConnect({ workspaceId, userId: ctx.userId, provider: parseProvider(req.body?.provider), features: ctx.membershipRole === 'client' ? (['email'] as ReturnType<typeof parseFeatures>) : parseFeatures(req.body?.features), appRedirect: safeAppRedirect(req.body?.appRedirect) })
    return res.json(out)
  } catch (error) { return fail(res, error, 'Could not start the connection') }
})

/**
 * Where Google or Microsoft sends the person back. Public on purpose (the browser has no sign-in with this server), so it trusts nothing but the
 * one-time state it issued, used once within ten minutes. It never shows tokens or provider messages; it sends the person on to the app.
 */
connectedAppRoutes.get('/oauth/callback', rateLimit({ name: 'oauth-callback', windowMs: 60_000, max: 30 }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const page = (title: string, body: string) => res.status(200).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;margin:2rem;max-width:30rem"><h1 style="font-size:1.2rem">${title}</h1><p>${body}</p></body>`)
  try {
    const state = typeof req.query.state === 'string' ? req.query.state : ''
    const code = typeof req.query.code === 'string' ? req.query.code : ''
    if (!state || (!code && !req.query.error)) return page('Something is missing', 'Return to the app and try connecting again.')
    if (req.query.error || !code) {
      const hashed = await import('node:crypto').then((c) => c.createHash('sha256').update(state).digest('hex'))
      const { oauthStates } = await import('../db/app-schema')
      const [row] = await db.select({ appRedirect: oauthStates.appRedirect }).from(oauthStates).where(eq(oauthStates.stateHash, hashed)).limit(1)
      if (row?.appRedirect) return res.redirect(302, `${row.appRedirect}${row.appRedirect.includes('?') ? '&' : '?'}status=cancelled`)
      return page('Not connected', 'You can return to the app.')
    }
    const { account, appRedirect } = await completeConnect({ state, code })
    await recordSystemAudit({ workspaceId: account.workspaceId, action: 'connected_app.connected', entityType: 'connected_account', entityId: account.id, after: { provider: account.provider, account: account.accountEmail, features: account.features, userId: account.userId } })
    if (appRedirect) return res.redirect(302, `${appRedirect}${appRedirect.includes('?') ? '&' : '?'}status=connected&provider=${account.provider}`)
    return page('Connected', 'Your account is connected. You can close this page and return to the app.')
  } catch (error) {
    const code = error instanceof ConnectError ? error.code : undefined
    return page('Could not connect', code === 'state_invalid' ? 'This link expired or was already used. Return to the app and try again.' : code === 'permission_denied' ? 'The permissions needed were not allowed. Return to the app and try again.' : 'Return to the app and try again.')
  }
})

connectedAppRoutes.post('/:id/disconnect', requireAuthentication, async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    const account = await mine(req, workspaceId, ctx.userId)
    await disconnect(account)
    await recordAudit(req, { workspaceId, action: 'connected_app.disconnected', entityType: 'connected_account', entityId: account.id, after: { provider: account.provider, account: account.accountEmail } })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not disconnect') }
})

connectedAppRoutes.post('/:id/send-email', requireAuthentication, rateLimit({ name: 'connected-send', windowMs: 3_600_000, max: 30 }), async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req)
    await assertCompanyActive(workspaceId, 'send email')
    const account = await mine(req, workspaceId, ctx.userId)
    const message = parseMessage(req.body ?? {})
    await sendEmail(account, message)
    await db.update(connectedAccounts).set({ lastUsedAt: new Date() }).where(eq(connectedAccounts.id, account.id))
    // The audit trail records who it went to and the subject, never the text of the message.
    await recordAudit(req, { workspaceId, action: 'connected_app.email_sent', entityType: 'connected_account', entityId: account.id, after: { provider: account.provider, from: account.accountEmail, to: message.to, subject: message.subject } })
    return res.json({ ok: true, from: account.accountEmail })
  } catch (error) { return fail(res, error, 'Could not send the email') }
})

connectedAppRoutes.post('/:id/export-report', requireAuthentication, rateLimit({ name: 'connected-export', windowMs: 3_600_000, max: 30 }), async (req, res) => {
  try {
    const { workspaceId, ctx } = await access(req, true)
    const account = await mine(req, workspaceId, ctx.userId)
    const kind = typeof req.body?.report === 'string' ? req.body.report : ''
    const spec = KINDS[kind]
    if (!spec) throw new ConnectError(404, 'Unknown report')
    // Exactly the same rights as opening the report; the file lands in the person's own storage, not anyone else's.
    if (!anyOf(ctx, spec.needs)) throw new ConnectError(403, `Permission denied: ${spec.needs[0]}`)
    const today = new Date().toISOString().slice(0, 10)
    const from = typeof req.body?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.from) ? req.body.from : new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
    const to = typeof req.body?.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.to) ? req.body.to : today
    if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 800) throw new ConnectError(400, 'Choose a valid period of at most about two years')
    const report = await buildReport(kind, workspaceId, ctx, { from, to, today })
    const saved = await exportReport(account, report, `${spec.label} ${today}`)
    await db.update(connectedAccounts).set({ lastUsedAt: new Date() }).where(eq(connectedAccounts.id, account.id))
    await recordAudit(req, { workspaceId, action: 'report.exported', entityType: 'report', after: { report: kind, from: spec.ranged ? from : null, to: spec.ranged ? to : null, rows: report.rows.length, destination: account.provider, account: account.accountEmail } })
    return res.json({ ok: true, ...saved })
  } catch (error) { return fail(res, error, 'Could not save the report') }
})
