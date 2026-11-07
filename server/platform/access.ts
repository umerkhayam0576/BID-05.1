import type { NextFunction, Request, Response } from 'express'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { users } from '../db/app-schema'
import { isMfaEnabled } from '../auth/mfa'
import { appendPlatformEventQuietly } from './audit'

/**
 * Who may use the platform console. Being an owner of any company counts for nothing here: the platform role lives on the person, is
 * set only by the server command (`npm run platform:grant`), and is useless without two-step sign-in, whatever MFA_ENFORCEMENT says.
 */

export type PlatformRole = 'platform_admin' | 'platform_support'
export const PLATFORM_ROLES: readonly PlatformRole[] = ['platform_admin', 'platform_support']

/**
 * Whether the console insists on two-step sign-in. It always does, EXCEPT on a developer's own machine that has deliberately set
 * PLATFORM_ALLOW_NO_TWO_STEP=true so the screens can be looked at before the sign-in work is finished. The switch is ignored when
 * NODE_ENV is "production" and in the automated tests, so it can never weaken a real server or hide a failing test.
 */
export function twoStepRequired(): boolean {
  const env = process.env.NODE_ENV
  const developmentOnly = env !== 'production' && env !== 'test'
  return !(developmentOnly && process.env.PLATFORM_ALLOW_NO_TWO_STEP === 'true')
}

export interface PlatformIdentity {
  userId: string
  email: string
  displayName: string
  role: PlatformRole
}

declare global {
  namespace Express {
    interface Request {
      platform?: PlatformIdentity
    }
  }
}

/** The person's platform role, if they hold one and their account is active. Null otherwise. */
export async function platformRoleOf(userId: string): Promise<PlatformIdentity | null> {
  const [row] = await db.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status, platformRole: users.platformRole }).from(users).where(eq(users.id, userId)).limit(1)
  if (!row || row.status !== 'active' || !row.platformRole || !PLATFORM_ROLES.includes(row.platformRole as PlatformRole)) return null
  return { userId: row.id, email: row.email, displayName: row.displayName, role: row.platformRole as PlatformRole }
}

/** A platform role AND two-step sign-in set up. The only thing that lets a person act as platform staff. */
export async function platformIdentityWithMfa(userId: string): Promise<PlatformIdentity | null> {
  const identity = await platformRoleOf(userId)
  return identity && (!twoStepRequired() || (await isMfaEnabled(userId))) ? identity : null
}

/** Express guard for platform routes. Mount after requireAuthentication. */
export function requirePlatform(allowed: readonly PlatformRole[] = PLATFORM_ROLES) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.auth?.userId
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    try {
      const identity = await platformRoleOf(userId)
      if (!identity) {
        // Someone signed in tried the console without a platform role: worth a record, and never a hint about what exists.
        await appendPlatformEventQuietly({ actorUserId: userId, action: 'platform.access_denied', details: { path: req.originalUrl.split('?')[0], method: req.method, reason: 'no_platform_role' } })
        return res.status(403).json({ error: 'Platform access required' })
      }
      if (twoStepRequired() && !(await isMfaEnabled(userId))) {
        return res.status(403).json({ error: 'Set up two-step sign-in before using the platform console.', code: 'platform_mfa_required' })
      }
      if (!allowed.includes(identity.role)) {
        await appendPlatformEventQuietly({ actorUserId: userId, actorRole: identity.role, action: 'platform.access_denied', details: { path: req.originalUrl.split('?')[0], method: req.method, reason: 'role_not_allowed' } })
        return res.status(403).json({ error: 'Your platform role does not allow this' })
      }
      req.platform = identity
      return next()
    } catch {
      return res.status(500).json({ error: 'Could not check platform access' })
    }
  }
}
