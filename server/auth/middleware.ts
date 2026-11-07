import type { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db } from '../db'
import { memberships, userSessions } from '../db/app-schema'
import { readCookie } from './routes'
import { hashSessionToken, SESSION_COOKIE_NAME } from './service'
import { ACCESS_PREFIX, authenticateAccessToken } from '../mobile/service'
import { mustSetUpMfa } from './mfa'
import { isCompanySuspended } from '../platform/companyStatus'

// Opt-in only: the legacy x-user-id header lets any caller impersonate any user, so it must be enabled explicitly and never in production.
const devHeaderAuthEnabled = () => process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEV_HEADER_AUTH === 'true'

export type AppRole = 'owner' | 'admin' | 'manager' | 'sales' | 'finance' | 'hr' | 'employee' | 'client'

export interface AuthContext {
  userId: string
  role?: AppRole
  /** Set when the request came from the phone app: which sign-in and which device. */
  mobileSessionId?: string
  mobileDeviceId?: string
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext
    }
  }
}

function authSecret() {
  const secret = process.env.AUTH_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('AUTH_SECRET must be configured with at least 32 characters')
  }
  return secret
}

export function getAuthenticatedUserId(req: Request): string {
  const userId = req.auth?.userId
  if (!userId) throw new Error('Authentication required')
  return userId
}

/**
 * People whose role requires two-step sign-in cannot use the app until they have set it up (when enforcement is on: the default in
 * production). Only the sign-in and two-step setup routes stay open, so they can finish setting it up.
 */
async function blockedUntilTwoStep(req: Request, res: Response, userId: string): Promise<boolean> {
  const path = req.originalUrl.split('?')[0]
  if (path.startsWith('/api/auth/') || path.startsWith('/api/mobile/auth/') || path === '/api/health') return false
  if (!(await mustSetUpMfa(userId))) return false
  res.status(403).json({ error: 'Your role needs two-step sign-in. Set it up under Profile, Security, then continue.', code: 'mfa_required' })
  return true
}

export async function requireAuthentication(req: Request, res: Response, next: NextFunction) {
  try {
    const authorization = req.header('authorization')

    if (authorization?.startsWith('Bearer ')) {
      const token = authorization.slice(7).trim()
      if (token.startsWith(ACCESS_PREFIX)) {
        const mobile = await authenticateAccessToken(token)
        if (!mobile) return res.status(401).json({ error: 'Authentication required', code: 'token_expired' })
        req.auth = { userId: mobile.userId, mobileSessionId: mobile.sessionId, mobileDeviceId: mobile.deviceId }
        if (await blockedUntilTwoStep(req, res, mobile.userId)) return
        return next()
      }
      // Signed bearer tokens are for tests and service use only. No part of the product issues them, and one would skip the second
      // step if AUTH_SECRET ever leaked, so production refuses them unless ALLOW_JWT_BEARER=true is set on purpose.
      if (process.env.NODE_ENV === 'production' && process.env.ALLOW_JWT_BEARER !== 'true') {
        return res.status(401).json({ error: 'Authentication required' })
      }
      const payload = jwt.verify(token, authSecret())
      if (typeof payload === 'string' || !payload.sub) {
        return res.status(401).json({ error: 'Invalid authentication token' })
      }
      req.auth = { userId: String(payload.sub), role: payload.role as AppRole | undefined }
      return next()
    }

    const sessionToken = readCookie(req, SESSION_COOKIE_NAME)
    if (sessionToken) {
      const [session] = await db.select({ userId: userSessions.userId })
        .from(userSessions)
        .where(and(
          eq(userSessions.tokenHash, hashSessionToken(sessionToken)),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, new Date()),
        ))
        .limit(1)

      if (session) {
        req.auth = { userId: session.userId }
        if (await blockedUntilTwoStep(req, res, session.userId)) return
        return next()
      }
    }

    if (devHeaderAuthEnabled()) {
      const userId = req.header('x-user-id')?.trim()
      if (userId) {
        req.auth = { userId }
        return next()
      }
    }

    return res.status(401).json({ error: 'Authentication required' })
  } catch {
    return res.status(401).json({ error: 'Authentication required' })
  }
}

export async function getMembership(userId: string, workspaceId: string) {
  const rows = await db.select({
    id: memberships.id,
    workspaceId: memberships.workspaceId,
    userId: memberships.userId,
    role: memberships.role,
    status: memberships.status,
  }).from(memberships).where(and(
    eq(memberships.workspaceId, workspaceId),
    eq(memberships.userId, userId),
    eq(memberships.status, 'active'),
  )).limit(1)

  // A suspended company is closed to everyone in it (the platform console and support access do not use memberships).
  if (rows[0] && (await isCompanySuspended(workspaceId))) return null
  return rows[0] || null
}

export async function requireWorkspaceMembership(req: Request, workspaceId: string) {
  const userId = getAuthenticatedUserId(req)
  const membership = await getMembership(userId, workspaceId)
  if (!membership) {
    const error = new Error('Workspace access denied')
    ;(error as Error & { status?: number }).status = 403
    throw error
  }
  return membership
}

export async function requireWorkspaceRole(req: Request, workspaceId: string, allowedRoles: AppRole[]) {
  const membership = await requireWorkspaceMembership(req, workspaceId)
  if (!allowedRoles.includes(membership.role as AppRole)) {
    const error = new Error('Insufficient workspace permissions')
    ;(error as Error & { status?: number }).status = 403
    throw error
  }
  return membership
}

export function roleAtLeast(role: string, allowed: AppRole[]) {
  return allowed.includes(role as AppRole)
}
