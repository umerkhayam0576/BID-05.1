import { createHash, randomBytes } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { mobileDevices, mobileSessions } from '../db/app-schema'

/**
 * Sign-in for the phone and tablet app.
 *
 *  - An access token lasts 15 minutes. A refresh token lasts 30 days but is single-use: every refresh issues a new pair. If an old refresh token is
 *    ever presented again, a copy has been stolen, so that whole sign-in is ended.
 *  - A sign-in can never be extended past 90 days; after that the password is needed again.
 *  - Tokens are random, shown once, and stored only as hashes. Revoking a device ends all of its sign-ins at once.
 *  - Sensitive actions (deciding an approval, revoking a device) need the person to confirm their password again within the last 5 minutes ("step up").
 */
export const ACCESS_TTL_MS = 15 * 60_000
export const REFRESH_TTL_MS = 30 * 86_400_000
export const ABSOLUTE_TTL_MS = 90 * 86_400_000
export const STEP_UP_WINDOW_MS = 5 * 60_000
export const ACCESS_PREFIX = 'bxm_'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const newToken = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`

export interface MobilePolicy { minAppVersion: string; idleLockSeconds: number; blockCompromisedDevices: boolean; stepUpMinutes: number }
export function mobilePolicy(): MobilePolicy {
  return {
    minAppVersion: process.env.MOBILE_MIN_APP_VERSION || '1.0.0',
    idleLockSeconds: Math.max(15, Number(process.env.MOBILE_IDLE_LOCK_SECONDS) || 120),
    blockCompromisedDevices: process.env.MOBILE_BLOCK_COMPROMISED !== 'false',
    stepUpMinutes: STEP_UP_WINDOW_MS / 60_000,
  }
}

/** Compares dotted version numbers (1.2.10 is newer than 1.2.9). Returns negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

export interface DeviceInput { installId: string; name: string; platform: 'ios' | 'android'; osVersion: string | null; appVersion: string | null; integrity: Record<string, boolean> }

export class MobileAuthError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

export function parseDevice(raw: unknown): DeviceInput {
  const d = (raw ?? {}) as Record<string, unknown>
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const installId = text(d.installId, 100)
  if (installId.length < 8) throw new MobileAuthError(400, 'The app did not identify this device')
  if (d.platform !== 'ios' && d.platform !== 'android') throw new MobileAuthError(400, 'platform must be ios or android')
  const integrity: Record<string, boolean> = {}
  for (const key of ['rooted', 'jailbroken', 'debuggerAttached', 'emulator']) if (typeof (d.integrity as Record<string, unknown> | undefined)?.[key] === 'boolean') integrity[key] = (d.integrity as Record<string, boolean>)[key]
  return { installId, name: text(d.name, 80) || (d.platform === 'ios' ? 'iPhone' : 'Android phone'), platform: d.platform, osVersion: text(d.osVersion, 30) || null, appVersion: text(d.appVersion, 30) || null, integrity }
}

/** Refuses an app that is too old or that reports a rooted/jailbroken device (when the company's server is set to refuse those). */
export function checkDevicePolicy(device: DeviceInput) {
  const policy = mobilePolicy()
  if (device.appVersion && compareVersions(device.appVersion, policy.minAppVersion) < 0) throw new MobileAuthError(426, `Please update the app (version ${policy.minAppVersion} or newer is required)`, 'upgrade_required')
  if (policy.blockCompromisedDevices && (device.integrity.rooted || device.integrity.jailbroken)) throw new MobileAuthError(403, 'This device is rooted or jailbroken, so the app will not run on it', 'device_compromised')
}

export async function upsertDevice(userId: string, device: DeviceInput, ip: string | null) {
  const now = new Date()
  const [row] = await db.insert(mobileDevices).values({ userId, installId: device.installId, name: device.name, platform: device.platform, osVersion: device.osVersion, appVersion: device.appVersion, integrity: device.integrity, lastSeenAt: now, lastIp: ip })
    .onConflictDoUpdate({ target: [mobileDevices.userId, mobileDevices.installId], set: { name: device.name, osVersion: device.osVersion, appVersion: device.appVersion, integrity: device.integrity, lastSeenAt: now, lastIp: ip, updatedAt: now } }).returning()
  if (row.revokedAt) throw new MobileAuthError(403, 'This device was removed from your account. Sign in again from Security settings on the web to allow it.', 'device_revoked')
  return row
}

export interface IssuedTokens { accessToken: string; accessExpiresAt: string; refreshToken: string; refreshExpiresAt: string; sessionId: string }

export async function issueSession(userId: string, deviceId: string): Promise<IssuedTokens> {
  const now = Date.now()
  const accessToken = newToken(ACCESS_PREFIX)
  const refreshToken = newToken('bxr_')
  const [row] = await db.insert(mobileSessions).values({
    userId, deviceId, accessTokenHash: sha256(accessToken), accessExpiresAt: new Date(now + ACCESS_TTL_MS), refreshTokenHash: sha256(refreshToken),
    refreshExpiresAt: new Date(now + REFRESH_TTL_MS), absoluteExpiresAt: new Date(now + ABSOLUTE_TTL_MS), lastUsedAt: new Date(now),
  }).returning()
  return { accessToken, accessExpiresAt: row.accessExpiresAt.toISOString(), refreshToken, refreshExpiresAt: row.refreshExpiresAt.toISOString(), sessionId: row.id }
}

/** Used by the shared sign-in check: a valid, unexpired access token on a device that has not been removed. */
export async function authenticateAccessToken(token: string): Promise<{ userId: string; sessionId: string; deviceId: string } | null> {
  const [row] = await db.select({ id: mobileSessions.id, userId: mobileSessions.userId, deviceId: mobileSessions.deviceId, lastUsedAt: mobileSessions.lastUsedAt })
    .from(mobileSessions).innerJoin(mobileDevices, eq(mobileDevices.id, mobileSessions.deviceId))
    .where(and(eq(mobileSessions.accessTokenHash, sha256(token)), isNull(mobileSessions.revokedAt), isNull(mobileDevices.revokedAt), gt(mobileSessions.accessExpiresAt, new Date()))).limit(1)
  if (!row) return null
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db.update(mobileSessions).set({ lastUsedAt: new Date() }).where(eq(mobileSessions.id, row.id))
    await db.update(mobileDevices).set({ lastSeenAt: new Date() }).where(eq(mobileDevices.id, row.deviceId))
  }
  return { userId: row.userId, sessionId: row.id, deviceId: row.deviceId }
}

export async function revokeSession(sessionId: string, reason: string) {
  await db.update(mobileSessions).set({ revokedAt: new Date(), revokedReason: reason }).where(and(eq(mobileSessions.id, sessionId), isNull(mobileSessions.revokedAt)))
}

export async function revokeDevice(userId: string, deviceId: string, reason: string): Promise<boolean> {
  const [device] = await db.update(mobileDevices).set({ revokedAt: new Date(), revokedReason: reason, pushToken: null, updatedAt: new Date() })
    .where(and(eq(mobileDevices.id, deviceId), eq(mobileDevices.userId, userId), isNull(mobileDevices.revokedAt))).returning({ id: mobileDevices.id })
  if (!device) return false
  await db.update(mobileSessions).set({ revokedAt: new Date(), revokedReason: reason }).where(and(eq(mobileSessions.deviceId, deviceId), isNull(mobileSessions.revokedAt)))
  return true
}

/** Ends every mobile sign-in for a person (for example after a password change). */
export async function revokeAllForUser(userId: string, reason: string, exceptSessionId?: string) {
  await db.update(mobileSessions).set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(eq(mobileSessions.userId, userId), isNull(mobileSessions.revokedAt), exceptSessionId ? ne(mobileSessions.id, exceptSessionId) : undefined))
}

/** Trades a refresh token for a new pair. An old token being replayed ends the whole sign-in. */
export async function rotateRefresh(refreshToken: string): Promise<IssuedTokens & { userId: string }> {
  const hash = sha256(refreshToken)
  const [session] = await db.select().from(mobileSessions).where(sql`${mobileSessions.refreshTokenHash} = ${hash} or ${mobileSessions.previousRefreshHash} = ${hash}`).limit(1)
  if (!session) throw new MobileAuthError(401, 'Please sign in again', 'reauth_required')
  if (session.previousRefreshHash === hash) {
    await revokeSession(session.id, 'refresh_token_reuse')
    throw new MobileAuthError(401, 'This sign-in was ended because it looked copied. Please sign in again.', 'reauth_required')
  }
  const now = new Date()
  if (session.revokedAt || session.refreshExpiresAt <= now || session.absoluteExpiresAt <= now) throw new MobileAuthError(401, 'Please sign in again', 'reauth_required')
  const [device] = await db.select({ revokedAt: mobileDevices.revokedAt }).from(mobileDevices).where(eq(mobileDevices.id, session.deviceId)).limit(1)
  if (!device || device.revokedAt) throw new MobileAuthError(401, 'This device was removed from your account', 'device_revoked')
  const accessToken = newToken(ACCESS_PREFIX)
  const nextRefresh = newToken('bxr_')
  const refreshExpiresAt = new Date(Math.min(now.getTime() + REFRESH_TTL_MS, session.absoluteExpiresAt.getTime()))
  const [updated] = await db.update(mobileSessions).set({
    accessTokenHash: sha256(accessToken), accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS), refreshTokenHash: sha256(nextRefresh), previousRefreshHash: hash, refreshExpiresAt, lastUsedAt: now,
  }).where(and(eq(mobileSessions.id, session.id), eq(mobileSessions.refreshTokenHash, hash), isNull(mobileSessions.revokedAt))).returning()
  // Two refreshes at the same instant: only one can win; the other holds a token that is already spent.
  if (!updated) throw new MobileAuthError(401, 'Please sign in again', 'reauth_required')
  return { userId: session.userId, accessToken, accessExpiresAt: updated.accessExpiresAt.toISOString(), refreshToken: nextRefresh, refreshExpiresAt: refreshExpiresAt.toISOString(), sessionId: session.id }
}

/** Marks the current sign-in as freshly confirmed with the password. */
export async function markStepUp(sessionId: string) {
  const now = new Date()
  await db.update(mobileSessions).set({ stepUpAt: now }).where(eq(mobileSessions.id, sessionId))
  return new Date(now.getTime() + STEP_UP_WINDOW_MS)
}

/**
 * For routes that move money or change who can get in. A phone sign-in must have confirmed the password in the last 5 minutes; the web (cookie)
 * sign-in is unaffected. The app answers a "step_up_required" reply by asking for the password and trying again.
 */
export async function requireStepUp(req: Request, res: Response, next: NextFunction) {
  const sessionId = req.auth?.mobileSessionId
  if (!sessionId) return next()
  const [row] = await db.select({ stepUpAt: mobileSessions.stepUpAt }).from(mobileSessions).where(eq(mobileSessions.id, sessionId)).limit(1)
  if (row?.stepUpAt && Date.now() - row.stepUpAt.getTime() <= STEP_UP_WINDOW_MS) return next()
  return res.status(401).json({ error: 'Please confirm your password to continue', code: 'step_up_required' })
}
