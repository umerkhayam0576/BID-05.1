import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { memberships, mobileDevices, userCredentials, users } from '../db/app-schema'
import { requireAuthentication } from '../auth/middleware'
import { burnPasswordTime, normalizeEmail, verifyPassword } from '../auth/service'
import { checkSecondFactor, isMfaEnabled, mfaEnforced, roleRequiresMfa } from '../auth/mfa'
import { bodyEmail, rateLimit } from '../middleware/rateLimit'
import {
  MobileAuthError, checkDevicePolicy, issueSession, markStepUp, mobilePolicy, parseDevice, requireStepUp, revokeAllForUser, revokeDevice, revokeSession, rotateRefresh, upsertDevice,
} from './service'

/** The phone and tablet app's own sign-in and device management. Mounted at /api/mobile. */
export const mobileRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof MobileAuthError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  return res.status(500).json({ error: fallback })
}

/** Device events are written to the audit trail of every company the person belongs to, so each company can see them. */
async function auditEverywhere(userId: string, action: string, entityId: string, after: Record<string, unknown>) {
  const rows = await db.select({ workspaceId: memberships.workspaceId }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
  for (const { workspaceId } of rows) await recordSystemAudit({ workspaceId, action, entityType: 'mobile_device', entityId, after: { ...after, userId } }).catch(() => undefined)
}

/** What the app must do before it lets anyone in. No sign-in needed: the app reads this at start-up. */
mobileRoutes.get('/policy', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json(mobilePolicy())
})

mobileRoutes.post('/auth/login', rateLimit({ name: 'mobile-login-address', windowMs: 900_000, max: 60 }), rateLimit({ name: 'mobile-login-account', windowMs: 900_000, max: 20, keyOf: bodyEmail, ignoreIp: true }), rateLimit({ name: 'mobile-login', windowMs: 900_000, max: 10, keyOf: bodyEmail }), async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : ''
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!email || !password) throw new MobileAuthError(400, 'Email and password are required')
    const device = parseDevice(req.body?.device)
    checkDevicePolicy(device)
    const [user] = await db.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status }).from(users).where(eq(users.email, email)).limit(1)
    const [credential] = user ? await db.select({ passwordHash: userCredentials.passwordHash }).from(userCredentials).where(eq(userCredentials.userId, user.id)).limit(1) : []
    if (!user || !credential) await burnPasswordTime(password)
    if (!user || user.status !== 'active' || !credential || !(await verifyPassword(password, credential.passwordHash))) throw new MobileAuthError(401, 'Invalid email or password')
    // Two-step sign-in: with it on, the app must also send the 6-digit code (or a recovery code); with it required for the person's role
    // but not yet set up, they finish setting it up on the website first.
    if (await isMfaEnabled(user.id)) {
      const mfaCode = typeof req.body?.mfaCode === 'string' ? req.body.mfaCode.trim() : ''
      const recoveryCode = typeof req.body?.recoveryCode === 'string' ? req.body.recoveryCode.trim() : ''
      if (!mfaCode && !recoveryCode) throw new MobileAuthError(401, 'Enter the 6-digit code from your authenticator app.', 'mfa_required')
      if (!(await checkSecondFactor(user.id, { code: mfaCode, recoveryCode }))) throw new MobileAuthError(401, 'That code is not right.', 'mfa_invalid')
    } else if (mfaEnforced() && await roleRequiresMfa(user.id)) {
      throw new MobileAuthError(403, 'Your role needs two-step sign-in. Set it up on the website under Profile, Security, then sign in here.', 'mfa_setup_required')
    }
    const row = await upsertDevice(user.id, device, req.ip ?? null)
    const tokens = await issueSession(user.id, row.id)
    await auditEverywhere(user.id, 'mobile.signed_in', row.id, { device: row.name, platform: row.platform, appVersion: row.appVersion })
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ user: { id: user.id, email: user.email, displayName: user.displayName }, device: { id: row.id, name: row.name }, ...tokens, policy: mobilePolicy() })
  } catch (error) { return fail(res, error, 'Unable to sign in') }
})

mobileRoutes.post('/auth/refresh', rateLimit({ name: 'mobile-refresh', windowMs: 60_000, max: 30 }), async (req, res) => {
  try {
    const token = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : ''
    if (!token) throw new MobileAuthError(400, 'refreshToken is required')
    const issued = await rotateRefresh(token)
    const [user] = await db.select({ status: users.status }).from(users).where(eq(users.id, issued.userId)).limit(1)
    if (!user || user.status !== 'active') { await revokeSession(issued.sessionId, 'account_inactive'); throw new MobileAuthError(401, 'Please sign in again', 'reauth_required') }
    res.setHeader('Cache-Control', 'no-store')
    return res.json(issued)
  } catch (error) { return fail(res, error, 'Unable to refresh the sign-in') }
})

mobileRoutes.post('/auth/logout', requireAuthentication, async (req, res) => {
  if (req.auth?.mobileSessionId) await revokeSession(req.auth.mobileSessionId, 'signed_out')
  return res.status(204).end()
})

/** Confirms the password again, for the next 5 minutes of sensitive actions. */
mobileRoutes.post('/auth/step-up', requireAuthentication, rateLimit({ name: 'mobile-step-up', windowMs: 900_000, max: 10 }), async (req, res) => {
  try {
    if (!req.auth?.mobileSessionId) throw new MobileAuthError(400, 'This is only for the phone app')
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    const [credential] = await db.select({ passwordHash: userCredentials.passwordHash }).from(userCredentials).where(eq(userCredentials.userId, req.auth.userId)).limit(1)
    if (!password || !credential || !(await verifyPassword(password, credential.passwordHash))) throw new MobileAuthError(401, 'That password is not right')
    const validUntil = await markStepUp(req.auth.mobileSessionId)
    return res.json({ validUntil: validUntil.toISOString() })
  } catch (error) { return fail(res, error, 'Could not confirm the password') }
})

mobileRoutes.get('/devices', requireAuthentication, async (req, res) => {
  try {
    const rows = await db.select().from(mobileDevices).where(eq(mobileDevices.userId, req.auth!.userId)).orderBy(desc(mobileDevices.lastSeenAt))
    return res.json({
      devices: rows.map((d: typeof mobileDevices.$inferSelect) => ({
        id: d.id, name: d.name, platform: d.platform, osVersion: d.osVersion, appVersion: d.appVersion, lastSeenAt: d.lastSeenAt, lastIp: d.lastIp,
        revoked: !!d.revokedAt, revokedReason: d.revokedReason, hasPush: !!d.pushToken, thisDevice: d.id === req.auth?.mobileDeviceId,
      })),
    })
  } catch (error) { return fail(res, error, 'Could not load your devices') }
})

mobileRoutes.post('/devices/:id/revoke', requireAuthentication, requireStepUp, async (req: Request, res) => {
  try {
    const id = String(req.params.id)
    if (!UUID.test(id)) throw new MobileAuthError(404, 'Device not found')
    if (!(await revokeDevice(req.auth!.userId, id, 'removed_by_owner'))) throw new MobileAuthError(404, 'Device not found')
    await auditEverywhere(req.auth!.userId, 'mobile.device_removed', id, { by: 'owner' })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not remove the device') }
})

/** "Sign out everywhere else": ends every phone sign-in except the one making the request. */
mobileRoutes.post('/devices/revoke-others', requireAuthentication, requireStepUp, async (req, res) => {
  try {
    await revokeAllForUser(req.auth!.userId, 'signed_out_everywhere', req.auth?.mobileSessionId)
    const others = await db.select({ id: mobileDevices.id }).from(mobileDevices).where(and(eq(mobileDevices.userId, req.auth!.userId), isNull(mobileDevices.revokedAt)))
    await auditEverywhere(req.auth!.userId, 'mobile.signed_out_everywhere', req.auth?.mobileDeviceId ?? 'none', { devices: others.length })
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not sign out the other devices') }
})

/** The app registers where to send push notifications for this device. */
mobileRoutes.put('/devices/current/push-token', requireAuthentication, async (req, res) => {
  try {
    if (!req.auth?.mobileDeviceId) throw new MobileAuthError(400, 'This is only for the phone app')
    const token = typeof req.body?.token === 'string' ? req.body.token.trim().slice(0, 300) : ''
    const provider = req.body?.provider === 'expo' ? 'expo' : null
    if (token && !provider) throw new MobileAuthError(400, 'provider must be expo')
    await db.update(mobileDevices).set({ pushToken: token || null, pushProvider: token ? provider : null, updatedAt: new Date() }).where(eq(mobileDevices.id, req.auth.mobileDeviceId))
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Could not save the push token') }
})
