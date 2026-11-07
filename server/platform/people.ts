import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { mfaChallenges, mobileSessions, passwordResetTokens, userMfa, userRecoveryCodes, userSessions, users } from '../db/app-schema'
import { createSessionToken, hashSessionToken } from '../auth/service'
import { emailConfigured, sendEmail } from '../jobs/email'
import { forgetMfaState } from '../auth/mfa'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * What a platform administrator can do to another person's account. Never to a platform account (including your own): those are
 * managed only with the server command, so one stolen console session cannot take over another operator.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cleanReason = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 1000) : '')

async function loadTarget(tx: any, actor: PlatformIdentity, userId: string) {
  if (!UUID.test(userId)) throw new PlatformActionError(404, 'Person not found')
  const [row] = await tx.select({ id: users.id, email: users.email, name: users.displayName, status: users.status, platformRole: users.platformRole }).from(users).where(eq(users.id, userId)).for('update').limit(1)
  if (!row) throw new PlatformActionError(404, 'Person not found')
  if (row.id === actor.userId) throw new PlatformActionError(409, 'You cannot do this to your own account')
  if (row.platformRole) throw new PlatformActionError(409, 'This account holds a platform role. Platform accounts are managed only with the server command (npm run platform:revoke).')
  return row as { id: string; email: string; name: string; status: string; platformRole: string | null }
}

/** Ends every web and phone sign-in. Returns how many were open. */
async function endSessions(tx: any, userId: string, why: string): Promise<number> {
  const now = new Date()
  const web = await tx.update(userSessions).set({ revokedAt: now }).where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt))).returning({ id: userSessions.id })
  const phone = await tx.update(mobileSessions).set({ revokedAt: now, revokedReason: why }).where(and(eq(mobileSessions.userId, userId), isNull(mobileSessions.revokedAt))).returning({ id: mobileSessions.id })
  return web.length + phone.length
}

export async function signOutEverywhere(actor: PlatformIdentity, userId: string, reason: unknown) {
  return db.transaction(async (tx: any) => {
    const target = await loadTarget(tx, actor, userId)
    const ended = await endSessions(tx, userId, 'platform_sign_out')
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.user_signed_out', targetType: 'user', targetId: userId, details: { email: target.email, sessionsEnded: ended }, reason: cleanReason(reason) || null }, tx)
    return { id: userId, sessionsEnded: ended }
  })
}

/** For someone who lost their authenticator and recovery codes. They sign in again with their password and set it up afresh. */
export async function resetTwoStep(actor: PlatformIdentity, userId: string, reason: unknown) {
  const why = cleanReason(reason)
  if (!why) throw new PlatformActionError(400, 'Give the reason, for example how you checked that it is really them')
  const result = await db.transaction(async (tx: any) => {
    const target = await loadTarget(tx, actor, userId)
    const [had] = await tx.select({ userId: userMfa.userId }).from(userMfa).where(eq(userMfa.userId, userId)).limit(1)
    await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId))
    await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId))
    await tx.delete(userMfa).where(eq(userMfa.userId, userId))
    const ended = await endSessions(tx, userId, 'platform_two_step_reset')
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.user_two_step_reset', targetType: 'user', targetId: userId, details: { email: target.email, hadTwoStep: !!had, sessionsEnded: ended }, reason: why }, tx)
    return { id: userId, hadTwoStep: !!had, sessionsEnded: ended }
  })
  forgetMfaState(userId)
  return result
}

export async function setAccountStatus(actor: PlatformIdentity, userId: string, to: 'suspended' | 'active', reason: unknown) {
  const why = cleanReason(reason)
  if (to === 'suspended' && !why) throw new PlatformActionError(400, 'Give the reason for suspending this account')
  return db.transaction(async (tx: any) => {
    const target = await loadTarget(tx, actor, userId)
    if (to === 'suspended' && target.status !== 'active') throw new PlatformActionError(409, `This account is ${target.status}`)
    if (to === 'active' && target.status !== 'suspended') throw new PlatformActionError(409, 'This account is not suspended')
    await tx.update(users).set({ status: to, updatedAt: new Date() }).where(eq(users.id, userId))
    const ended = to === 'suspended' ? await endSessions(tx, userId, 'account_suspended') : 0
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: to === 'suspended' ? 'platform.user_suspended' : 'platform.user_reactivated', targetType: 'user', targetId: userId, details: { email: target.email, sessionsEnded: ended }, reason: why || null }, tx)
    return { id: userId, status: to, sessionsEnded: ended }
  })
}

/**
 * Emails the person a link to choose a new password. The link goes ONLY to the account's own address: it is never returned to the
 * console, so nobody at the platform can use it to take over an account. Passwords themselves can never be read by anyone.
 */
export async function sendPasswordReset(actor: PlatformIdentity, userId: string) {
  if (!emailConfigured()) throw new PlatformActionError(409, 'Email is not set up on the server, so a reset link cannot be sent. Set up mail first (SMTP_HOST, SMTP_FROM).')
  const token = createSessionToken()
  const target = await db.transaction(async (tx: any) => {
    const row = await loadTarget(tx, actor, userId)
    if (row.status !== 'active') throw new PlatformActionError(409, `This account is ${row.status}. Reactivate it first.`)
    await tx.update(passwordResetTokens).set({ usedAt: new Date() }).where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)))
    await tx.insert(passwordResetTokens).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.user_password_reset_requested', targetType: 'user', targetId: userId, details: { email: row.email } }, tx)
    return row
  })
  const url = `${process.env.APP_URL || 'http://localhost:3000'}/reset-password?token=${encodeURIComponent(token)}`
  try {
    await sendEmail({ to: target.email, subject: 'Reset your password', text: `Someone at the platform helped you reset your password.\n\nOpen this link within one hour to choose a new password:\n${url}\n\nIf you did not ask for this, ignore this email; your password has not changed.` })
  } catch (error) {
    await db.update(passwordResetTokens).set({ usedAt: new Date() }).where(and(eq(passwordResetTokens.userId, userId), eq(passwordResetTokens.tokenHash, hashSessionToken(token))))
    console.error('[platform] password reset email failed:', error instanceof Error ? error.message : error)
    throw new PlatformActionError(502, 'The email could not be sent. Nothing was changed; try again later.')
  }
  return { id: userId, sentTo: target.email }
}
