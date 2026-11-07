import { revokeAllForUser } from '../mobile/service'
import { passwordProblem } from './passwordPolicy'
import { InfectedFileError, ScannerUnavailableError, scanBytes } from '../security/virusScan'
import { beginSetup, challengeOwner, checkSecondFactor, completeChallenge, confirmSetup, createChallenge, disableMfa, isMfaEnabled, issueRecoveryCodes, MfaError, mfaEnforced, mfaStatus, roleRequiresMfa } from './mfa'
import { recordSystemAudit } from '../audit/auditLog'
import { memberships as membershipsTable } from '../db/app-schema'
import { Request, Router } from 'express'
import { emailConfigured, sendEmail } from '../jobs/email'
import { bodyEmail, rateLimit } from '../middleware/rateLimit'
import fs from 'fs/promises'
import path from 'path'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db } from '../db'
import {
  users,
  userCredentials,
  userSessions,
  passwordResetTokens,
  userProfiles,
  workspaces,
  departments,
  workspaceInvitations,
  entityInvitations,
} from '../db/app-schema'
import {
  createSessionToken,
  hashPassword,
  hashSessionToken,
  normalizeEmail,
  sessionCookieOptions,
  sessionExpiry,
  SESSION_COOKIE_NAME,
  verifyPassword,
  burnPasswordTime,
} from './service'

function readCookie(req: Request, name: string) {
  const header = req.header('cookie') || ''
  const pair = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(name + '='))
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null
}

export const authRoutes = Router()

authRoutes.get('/invitations/preview', async (req, res) => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : ''

    if (!token) return res.status(400).json({ error: 'Invitation token is required' })

    const tokenHash = hashSessionToken(token)
    const [invitation] = await db
      .select({
        id: workspaceInvitations.id,
        workspaceId: workspaceInvitations.workspaceId,
        companyName: workspaces.name,
        email: workspaceInvitations.email,
        role: workspaceInvitations.role,
        name: workspaceInvitations.name,
        department: workspaceInvitations.department,
        portalRole: workspaceInvitations.portalRole,
        status: workspaceInvitations.status,
        expiresAt: workspaceInvitations.expiresAt,
      })
      .from(workspaceInvitations)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
      .where(eq(workspaceInvitations.tokenHash, tokenHash))
      .limit(1)

    if (!invitation) {
      const [entityInvitation] = await db
        .select({
          id: entityInvitations.id,
          workspaceId: entityInvitations.workspaceId,
          companyName: workspaces.name,
          email: entityInvitations.email,
          role: entityInvitations.role,
          status: entityInvitations.status,
          expiresAt: entityInvitations.expiresAt,
        })
        .from(entityInvitations)
        .innerJoin(workspaces, eq(workspaces.id, entityInvitations.workspaceId))
        .where(eq(entityInvitations.tokenHash, tokenHash))
        .limit(1)

      if (!entityInvitation) return res.status(404).json({ error: 'Invitation not found or invalid' })

      if (entityInvitation.status !== 'pending') {
        return res.status(409).json({ error: 'This invitation is no longer pending', status: entityInvitation.status })
      }

      if (entityInvitation.expiresAt <= new Date()) {
        await db.update(entityInvitations)
          .set({ status: 'expired' })
          .where(and(eq(entityInvitations.id, entityInvitation.id), eq(entityInvitations.status, 'pending')))
        return res.status(410).json({ error: 'This invitation has expired' })
      }

      return res.json({
        valid: true,
        invitation: {
          kind: 'entity',
          id: entityInvitation.id,
          workspaceId: entityInvitation.workspaceId,
          companyName: entityInvitation.companyName,
          email: entityInvitation.email,
          role: entityInvitation.role,
          expiresAt: entityInvitation.expiresAt,
        },
      })
    }

    if (invitation.status !== 'pending') {
      return res.status(409).json({ error: 'This invitation is no longer pending', status: invitation.status })
    }

    if (invitation.expiresAt <= new Date()) {
      await db.update(workspaceInvitations)
        .set({ status: 'expired' })
        .where(and(eq(workspaceInvitations.id, invitation.id), eq(workspaceInvitations.status, 'pending')))
      return res.status(410).json({ error: 'This invitation has expired' })
    }

    let departmentName = invitation.department
    if (invitation.department && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invitation.department)) {
      const [department] = await db.select({ name: departments.name })
        .from(departments)
        .where(and(
          eq(departments.id, invitation.department),
          eq(departments.workspaceId, invitation.workspaceId),
        ))
        .limit(1)
      departmentName = department?.name || invitation.department
    }

    return res.json({
      valid: true,
      invitation: {
        kind: 'workspace',
        id: invitation.id,
        companyName: invitation.companyName,
        email: invitation.email,
        role: invitation.role,
        name: invitation.name,
        department: departmentName,
        portalRole: invitation.portalRole,
        expiresAt: invitation.expiresAt,
      },
    })
  } catch {
    return res.status(500).json({ error: 'Unable to preview invitation' })
  }
})

authRoutes.post('/register', rateLimit({ name: 'register', windowMs: 3_600_000, max: 20 }), async (req, res) => {
  try {
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : ''
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : ''
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : ''
    const country = typeof req.body?.country === 'string' ? req.body.country.trim() : ''

    if (!displayName || !email || !password || !phone || !country) return res.status(400).json({ error: 'Name, email, phone, country, and password are required' })
    if (displayName.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters' })
    const weakPassword = passwordProblem(password, email)
    if (weakPassword) return res.status(400).json({ error: weakPassword })

    const [existingUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
    if (existingUser) return res.status(409).json({ error: 'An account with that email already exists' })

    const passwordHash = await hashPassword(password)
    const [user] = await db.insert(users).values({
      email,
      displayName,
      status: 'active',
    }).returning({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
    })

    await db.insert(userCredentials).values({
      userId: user.id,
      passwordHash,
    })

    const countryCodes: Record<string, string> = {
      Pakistan: '+92', 'United States': '+1', Canada: '+1', 'United Kingdom': '+44',
      'United Arab Emirates': '+971', 'Saudi Arabia': '+966', Qatar: '+974', Kuwait: '+965',
      Australia: '+61', India: '+91', Germany: '+49', France: '+33',
    }
    const phoneCode = countryCodes[country] || ''
    await db.insert(userProfiles).values({
      userId: user.id,
      phone: `${phoneCode} ${phone}`.trim(),
      country,
    })

    const token = createSessionToken()
    await db.insert(userSessions).values({
      userId: user.id,
      tokenHash: hashSessionToken(token),
      expiresAt: sessionExpiry(),
    })

    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions())
    return res.status(201).json({ user })
  } catch {
    return res.status(500).json({ error: 'Unable to create account' })
  }
})
authRoutes.post('/forgot-password', rateLimit({ name: 'forgot', windowMs: 3_600_000, max: 5, keyOf: bodyEmail }), async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string'
      ? normalizeEmail(req.body.email)
      : ''

    if (!email) {
      return res.status(400).json({ error: 'Email is required' })
    }

    const [user] = await db
      .select({
        id: users.id,
        status: users.status,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1)

    const genericResponse = {
      message: 'If an account exists for that email, a password reset link has been created.',
    }

    if (!user || user.status !== 'active') {
      return res.json(genericResponse)
    }

    await db
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(and(
        eq(passwordResetTokens.userId, user.id),
        isNull(passwordResetTokens.usedAt),
      ))

    const resetToken = createSessionToken()
    const tokenHash = hashSessionToken(resetToken)

    const expiresAt = new Date(Date.now() + 60 * 60 * 1000)

    await db.insert(passwordResetTokens).values({
      userId: user.id,
      tokenHash,
      expiresAt,
    })

    const appUrl = process.env.APP_URL || 'http://localhost:3000'
    const resetUrl = `${appUrl}/reset-password?token=${encodeURIComponent(resetToken)}`

    if (emailConfigured()) {
      // Not awaited: the response must not reveal, by timing, whether the address belongs to an account.
      void sendEmail({
        to: email,
        subject: 'Reset your password',
        text: `A password reset was requested for your account.

Open this link within one hour to choose a new password:
${resetUrl}

If you did not ask for this, you can ignore this email; your password has not changed.`,
      }).catch((error) => console.error('Password reset email failed:', error instanceof Error ? error.message : error))
    }

    if (process.env.NODE_ENV !== 'production') {
      return res.json({ ...genericResponse, developmentResetUrl: resetUrl })
    }

    return res.json(genericResponse)
  } catch {
    return res.status(500).json({ error: 'Unable to process password reset request' })
  }
})
authRoutes.post('/reset-password', rateLimit({ name: 'reset', windowMs: 3_600_000, max: 20 }), async (req, res) => {
  try {
    const token = typeof req.body?.token === 'string'
      ? req.body.token.trim()
      : ''

    const newPassword = typeof req.body?.newPassword === 'string'
      ? req.body.newPassword
      : ''

    if (!token || !newPassword) {
      return res.status(400).json({
        error: 'Reset token and new password are required',
      })
    }

    const weakReset = passwordProblem(newPassword)
    if (weakReset) {
      return res.status(400).json({
        error: weakReset,
      })
    }

    const tokenHash = hashSessionToken(token)

    const [resetRecord] = await db
      .select({
        id: passwordResetTokens.id,
        userId: passwordResetTokens.userId,
        expiresAt: passwordResetTokens.expiresAt,
      })
      .from(passwordResetTokens)
      .where(and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, new Date()),
      ))
      .limit(1)

    if (!resetRecord) {
      return res.status(400).json({
        error: 'This password reset link is invalid or has expired',
      })
    }

    const [user] = await db
      .select({
        id: users.id,
        status: users.status,
      })
      .from(users)
      .where(eq(users.id, resetRecord.userId))
      .limit(1)

    if (!user || user.status !== 'active') {
      return res.status(400).json({
        error: 'This password reset link is invalid or has expired',
      })
    }

    const passwordHash = await hashPassword(newPassword)

    await db
      .update(userCredentials)
      .set({
        passwordHash,
        passwordUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(userCredentials.userId, user.id))

    // Make the reset token one-time use.
    await db
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetTokens.id, resetRecord.id))

    // Revoke all existing sessions after a password reset, on the web and on every phone.
    await revokeAllForUser(user.id, 'password_reset')
    await db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(and(
        eq(userSessions.userId, user.id),
        isNull(userSessions.revokedAt),
      ))

    return res.json({
      message: 'Password reset successfully. Please sign in with your new password.',
    })
  } catch {
    return res.status(500).json({
      error: 'Unable to reset password',
    })
  }
})
// Three limits together: one address trying many accounts, one account attacked from many addresses, and one address against one account.
authRoutes.post('/login', rateLimit({ name: 'login-address', windowMs: 900_000, max: 60 }), rateLimit({ name: 'login-account', windowMs: 900_000, max: 20, keyOf: bodyEmail, ignoreIp: true }), rateLimit({ name: 'login', windowMs: 900_000, max: 10, keyOf: bodyEmail }), async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : ''
    const password = typeof req.body?.password === 'string' ? req.body.password : ''

    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' })

    const [user] = await db.select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      status: users.status,
    }).from(users).where(eq(users.email, email)).limit(1)

    if (!user || user.status !== 'active') {
      await burnPasswordTime(password)
      return res.status(401).json({ error: 'Invalid email or password' })
    }

    const [credential] = await db.select({ passwordHash: userCredentials.passwordHash })
      .from(userCredentials)
      .where(eq(userCredentials.userId, user.id))
      .limit(1)

    if (!credential || !(await verifyPassword(password, credential.passwordHash))) {
      await auditSignIn(user.id, 'auth.sign_in_failed')
      return res.status(401).json({ error: 'Invalid email or password' })
    }

    // The password was right. If this person has two-step sign-in on, no session is created yet: they get a short-lived, single-use
    // token and must send the code from their authenticator app (or a recovery code) to /login/mfa.
    if (await isMfaEnabled(user.id)) {
      return res.json({ mfaRequired: true, mfaToken: await createChallenge(user.id) })
    }

    const token = createSessionToken()
    await db.insert(userSessions).values({
      userId: user.id,
      tokenHash: hashSessionToken(token),
      expiresAt: sessionExpiry(),
    })

    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions())
    await auditSignIn(user.id, 'auth.signed_in')
    return res.json({ user: { id: user.id, email: user.email, displayName: user.displayName } })
  } catch {
    return res.status(500).json({ error: 'Unable to sign in' })
  }
})

// Ends every sign-in of this person: other browsers and the phone app as well as this one. For a lost device or a suspected leak.
/**
 * Sign-ins are written to the audit trail of every company the person belongs to, so each company can see who got in and when a known account
 * was attacked. A failed attempt is recorded at most once per person per 15 minutes, so someone guessing passwords cannot fill the log.
 */
const failedSignInRecorded = new Map<string, number>()
type SignInEvent = 'auth.signed_in' | 'auth.sign_in_failed' | 'auth.mfa_enabled' | 'auth.mfa_disabled' | 'auth.mfa_failed' | 'auth.mfa_recovery_used' | 'auth.mfa_recovery_codes_replaced'
async function auditSignIn(userId: string, action: SignInEvent) {
  if (action.endsWith('_failed')) {
    const now = Date.now()
    const key = `${userId}:${action}`
    if (now - (failedSignInRecorded.get(key) ?? 0) < 900_000) return
    failedSignInRecorded.set(key, now)
    if (failedSignInRecorded.size > 5_000) for (const [id, at] of failedSignInRecorded) if (now - at >= 900_000) failedSignInRecorded.delete(id)
  }
  try {
    const rows = await db.select({ workspaceId: membershipsTable.workspaceId }).from(membershipsTable).where(and(eq(membershipsTable.userId, userId), eq(membershipsTable.status, 'active')))
    for (const { workspaceId } of rows) await recordSystemAudit({ workspaceId, action, entityType: 'user_session', entityId: userId, after: { userId, channel: 'web' } }).catch(() => undefined)
  } catch { /* the audit trail must never stop someone signing in */ }
}

/** The person behind the session cookie, or null. */
async function signedInUser(req: Request): Promise<{ userId: string } | null> {
  const token = readCookie(req, SESSION_COOKIE_NAME)
  if (!token) return null
  const [session] = await db.select({ userId: userSessions.userId }).from(userSessions)
    .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
    .limit(1)
  return session ?? null
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
function mfaFail(res: import('express').Response, error: unknown, fallback: string) {
  if (error instanceof MfaError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  return res.status(500).json({ error: fallback })
}

/** Second step of signing in: the token from /login plus a code from the authenticator app, or a recovery code. */
authRoutes.post('/login/mfa', rateLimit({ name: 'login-mfa-address', windowMs: 900_000, max: 60 }), async (req, res) => {
  try {
    const mfaToken = text(req.body?.mfaToken)
    const done = await completeChallenge(mfaToken, { code: text(req.body?.code), recoveryCode: text(req.body?.recoveryCode) })
    if (!done) {
      const owner = await challengeOwner(mfaToken)
      if (owner) await auditSignIn(owner, 'auth.mfa_failed')
      return res.status(401).json({ error: 'That code is not right, or the sign-in took too long. Please sign in again.' })
    }
    const [user] = await db.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status }).from(users).where(eq(users.id, done.userId)).limit(1)
    if (!user || user.status !== 'active') return res.status(401).json({ error: 'Invalid email or password' })
    const token = createSessionToken()
    await db.insert(userSessions).values({ userId: user.id, tokenHash: hashSessionToken(token), expiresAt: sessionExpiry() })
    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions())
    if (done.method === 'recovery') await auditSignIn(user.id, 'auth.mfa_recovery_used')
    await auditSignIn(user.id, 'auth.signed_in')
    return res.json({ user: { id: user.id, email: user.email, displayName: user.displayName }, usedRecoveryCode: done.method === 'recovery' })
  } catch (error) {
    return mfaFail(res, error, 'Unable to sign in')
  }
})

authRoutes.get('/mfa', async (req, res) => {
  try {
    const who = await signedInUser(req)
    if (!who) return res.status(401).json({ error: 'Authentication required' })
    return res.json(await mfaStatus(who.userId))
  } catch (error) { return mfaFail(res, error, 'Unable to read the two-step sign-in status') }
})

// Setup, step 1: a new secret for the authenticator app. It is shown once here and kept encrypted.
authRoutes.post('/mfa/setup', rateLimit({ name: 'mfa-setup', windowMs: 3_600_000, max: 20 }), async (req, res) => {
  try {
    const who = await signedInUser(req)
    if (!who) return res.status(401).json({ error: 'Authentication required' })
    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, who.userId)).limit(1)
    res.setHeader('Cache-Control', 'no-store')
    return res.json(await beginSetup(who.userId, user?.email ?? 'account'))
  } catch (error) { return mfaFail(res, error, 'Unable to start two-step sign-in setup') }
})

// Setup, step 2: the first code proves the authenticator works. Recovery codes are shown once, here.
authRoutes.post('/mfa/enable', rateLimit({ name: 'mfa-enable', windowMs: 900_000, max: 10 }), async (req, res) => {
  try {
    const who = await signedInUser(req)
    if (!who) return res.status(401).json({ error: 'Authentication required' })
    const recoveryCodes = await confirmSetup(who.userId, text(req.body?.code))
    await auditSignIn(who.userId, 'auth.mfa_enabled')
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ recoveryCodes })
  } catch (error) { return mfaFail(res, error, 'Unable to turn on two-step sign-in') }
})

/** The password and a current code (or a recovery code) are needed to change two-step settings. */
async function confirmIdentity(req: Request, userId: string): Promise<string | null> {
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  const [credential] = await db.select({ passwordHash: userCredentials.passwordHash }).from(userCredentials).where(eq(userCredentials.userId, userId)).limit(1)
  if (!password || !credential || !(await verifyPassword(password, credential.passwordHash))) return 'Your password is not right.'
  const method = await checkSecondFactor(userId, { code: text(req.body?.code), recoveryCode: text(req.body?.recoveryCode) })
  if (!method) {
    await auditSignIn(userId, 'auth.mfa_failed')
    return 'That code is not right.'
  }
  return null
}

authRoutes.post('/mfa/disable', rateLimit({ name: 'mfa-disable', windowMs: 900_000, max: 10 }), async (req, res) => {
  try {
    const who = await signedInUser(req)
    if (!who) return res.status(401).json({ error: 'Authentication required' })
    if (mfaEnforced() && await roleRequiresMfa(who.userId)) return res.status(409).json({ error: 'Your role requires two-step sign-in, so it cannot be turned off.' })
    const problem = await confirmIdentity(req, who.userId)
    if (problem) return res.status(400).json({ error: problem })
    await disableMfa(who.userId)
    await auditSignIn(who.userId, 'auth.mfa_disabled')
    return res.json({ ok: true })
  } catch (error) { return mfaFail(res, error, 'Unable to turn off two-step sign-in') }
})

authRoutes.post('/mfa/recovery-codes', rateLimit({ name: 'mfa-recovery', windowMs: 900_000, max: 10 }), async (req, res) => {
  try {
    const who = await signedInUser(req)
    if (!who) return res.status(401).json({ error: 'Authentication required' })
    const problem = await confirmIdentity(req, who.userId)
    if (problem) return res.status(400).json({ error: problem })
    const recoveryCodes = await issueRecoveryCodes(who.userId)
    await auditSignIn(who.userId, 'auth.mfa_recovery_codes_replaced')
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ recoveryCodes })
  } catch (error) { return mfaFail(res, error, 'Unable to make new recovery codes') }
})

authRoutes.post('/logout-all', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })
    const [session] = await db.select({ userId: userSessions.userId }).from(userSessions)
      .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .limit(1)
    if (!session) return res.status(401).json({ error: 'Authentication required' })
    await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.userId, session.userId), isNull(userSessions.revokedAt)))
    await revokeAllForUser(session.userId, 'signed_out_everywhere')
    res.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions())
    return res.json({ ok: true })
  } catch {
    return res.status(500).json({ error: 'Unable to sign out everywhere' })
  }
})

authRoutes.post('/logout', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (token) {
      await db.update(userSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt)))
    }
    res.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions())
    return res.status(204).end()
  } catch {
    return res.status(500).json({ error: 'Unable to sign out' })
  }
})

authRoutes.get('/profile', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })

    const [session] = await db.select({ userId: userSessions.userId })
      .from(userSessions)
      .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .limit(1)
    if (!session) return res.status(401).json({ error: 'Authentication required' })

    const [user] = await db.select({
      id: users.id, email: users.email, displayName: users.displayName, status: users.status,
    }).from(users).where(eq(users.id, session.userId)).limit(1)
    if (!user || user.status !== 'active') return res.status(401).json({ error: 'Authentication required' })

    let [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, user.id)).limit(1)
    if (!profile) {
      [profile] = await db.insert(userProfiles).values({ userId: user.id }).returning()
    }
    return res.json({ user, profile })
  } catch {
    return res.status(500).json({ error: 'Unable to read profile' })
  }
})

authRoutes.post('/profile/photo', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })

    const [session] = await db.select({ userId: userSessions.userId })
      .from(userSessions)
      .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .limit(1)
    if (!session) return res.status(401).json({ error: 'Authentication required' })

    const photo = typeof req.body?.photo === 'string' ? req.body.photo : ''
    const match = photo.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/)
    if (!match) return res.status(400).json({ error: 'Please upload a JPG, PNG, or WebP image.' })

    const mime = match[1]
    const base64 = match[2]
    const bytes = Buffer.from(base64, 'base64')
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: 'Profile photo must be 5 MB or smaller.' })
    }

    // The first bytes of the file must really be that image type; the type the browser claims is not enough.
    const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const isPng = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const isWebp = bytes.length > 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    const genuine = mime === 'image/jpeg' ? isJpeg : mime === 'image/png' ? isPng : isWebp
    if (!genuine) return res.status(400).json({ error: 'That file is not a valid JPG, PNG, or WebP image.' })
    try { await scanBytes(bytes) } catch (error) {
      if (error instanceof InfectedFileError || error instanceof ScannerUnavailableError) return res.status(400).json({ error: error.message })
      throw error
    }

    const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp'
    const uploadDir = path.join(process.cwd(), 'uploads', 'profile')
    await fs.mkdir(uploadDir, { recursive: true })

    for (const oldExtension of ['jpg', 'png', 'webp']) {
      if (oldExtension !== extension) {
        await fs.rm(path.join(uploadDir, `${session.userId}.${oldExtension}`), { force: true })
      }
    }

    await fs.writeFile(path.join(uploadDir, `${session.userId}.${extension}`), bytes)
    const avatarUrl = `/uploads/profile/${session.userId}.${extension}`

    await db.update(userProfiles)
      .set({ avatarUrl, updatedAt: new Date() })
      .where(eq(userProfiles.userId, session.userId))

    return res.json({ avatarUrl })
  } catch {
    return res.status(500).json({ error: 'Unable to upload profile photo' })
  }
})

authRoutes.patch('/profile', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })

    const [session] = await db.select({ userId: userSessions.userId })
      .from(userSessions)
      .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .limit(1)
    if (!session) return res.status(401).json({ error: 'Authentication required' })

    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : ''
    if (displayName.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters' })

    const fields = {
      phone: typeof req.body?.phone === 'string' ? req.body.phone.trim() || null : null,
      jobTitle: typeof req.body?.jobTitle === 'string' ? req.body.jobTitle.trim() || null : null,
      bio: typeof req.body?.bio === 'string' ? req.body.bio.trim() || null : null,
      avatarUrl: typeof req.body?.avatarUrl === 'string' ? req.body.avatarUrl.trim() || null : null,
      country: typeof req.body?.country === 'string' ? req.body.country.trim() || null : null,
      timezone: typeof req.body?.timezone === 'string' && req.body.timezone.trim() ? req.body.timezone.trim() : 'UTC',
      language: typeof req.body?.language === 'string' && req.body.language.trim() ? req.body.language.trim() : 'en',
      preferredCurrency: typeof req.body?.preferredCurrency === 'string' && req.body.preferredCurrency.trim() ? req.body.preferredCurrency.trim().toUpperCase() : 'USD',
      dateFormat: typeof req.body?.dateFormat === 'string' && req.body.dateFormat.trim() ? req.body.dateFormat.trim() : 'YYYY-MM-DD',
      emailNotifications: req.body?.emailNotifications !== false,
      inAppNotifications: req.body?.inAppNotifications !== false,
    }

    await db.update(users).set({ displayName, updatedAt: new Date() }).where(eq(users.id, session.userId))
    const [existing] = await db.select({ userId: userProfiles.userId }).from(userProfiles).where(eq(userProfiles.userId, session.userId)).limit(1)
    const [profile] = existing
      ? await db.update(userProfiles).set({ ...fields, updatedAt: new Date() }).where(eq(userProfiles.userId, session.userId)).returning()
      : await db.insert(userProfiles).values({ userId: session.userId, ...fields }).returning()

    return res.json({ user: { id: session.userId, displayName }, profile })
  } catch {
    return res.status(500).json({ error: 'Unable to update profile' })
  }
})

authRoutes.post('/change-password', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })
    const [session] = await db.select({ userId: userSessions.userId })
      .from(userSessions)
      .where(and(eq(userSessions.tokenHash, hashSessionToken(token)), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .limit(1)
    if (!session) return res.status(401).json({ error: 'Authentication required' })

    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : ''
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : ''
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current password and a new password are required' })
    const weakChange = passwordProblem(newPassword)
    if (weakChange) return res.status(400).json({ error: weakChange })

    const [credential] = await db.select({ passwordHash: userCredentials.passwordHash }).from(userCredentials).where(eq(userCredentials.userId, session.userId)).limit(1)
    if (!credential || !(await verifyPassword(currentPassword, credential.passwordHash))) return res.status(400).json({ error: 'Current password is incorrect' })

    const passwordHash = await hashPassword(newPassword)
    await db.update(userCredentials).set({ passwordHash, passwordUpdatedAt: new Date(), updatedAt: new Date() }).where(eq(userCredentials.userId, session.userId))
    await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.userId, session.userId), isNull(userSessions.revokedAt)))
    await revokeAllForUser(session.userId, 'password_changed')
    const newToken = createSessionToken()
    await db.insert(userSessions).values({ userId: session.userId, tokenHash: hashSessionToken(newToken), expiresAt: sessionExpiry() })
    res.cookie(SESSION_COOKIE_NAME, newToken, sessionCookieOptions())
    return res.status(204).end()
  } catch {
    return res.status(500).json({ error: 'Unable to change password' })
  }
})

authRoutes.get('/me', async (req, res) => {
  try {
    const token = readCookie(req, SESSION_COOKIE_NAME)
    if (!token) return res.status(401).json({ error: 'Authentication required' })

    const [session] = await db.select({ userId: userSessions.userId })
      .from(userSessions)
      .where(and(
        eq(userSessions.tokenHash, hashSessionToken(token)),
        isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, new Date()),
      ))
      .limit(1)

    if (!session) return res.status(401).json({ error: 'Authentication required' })

    const [user] = await db.select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      status: users.status,
      platformRole: users.platformRole,
    }).from(users).where(eq(users.id, session.userId)).limit(1)

    if (!user || user.status !== 'active') return res.status(401).json({ error: 'Authentication required' })

    // platformRole is only a hint for the screens (which portal to open); every platform route checks it again on the server.
    return res.json({ user })
  } catch {
    return res.status(500).json({ error: 'Unable to read session' })
  }
})

export { readCookie }
