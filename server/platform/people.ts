import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { mfaChallenges, mobileSessions, userMfa, userRecoveryCodes, userSessions, users } from '../db/app-schema'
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
