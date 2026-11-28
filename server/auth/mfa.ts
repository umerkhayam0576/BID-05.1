import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { memberships, mfaChallenges, userMfa, userRecoveryCodes } from '../db/app-schema'
import { decryptSecret, encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { newSecret, otpauthUrl, stepAt, verifyCode } from './totp'

/**
 * Two-step sign-in: after the password, a 6-digit code from an authenticator app (or a one-time recovery code).
 *
 * - The secret is stored encrypted and is shown once, at setup. Recovery codes are stored only as hashes and each works once.
 * - A code can be used once: the last accepted 30-second step is kept, and a code for that step or an earlier one is refused.
 * - Between the password and the code the person holds a short-lived, single-use challenge with at most 5 tries.
 * - Who must use it: people whose role in any company is in MFA_REQUIRED_ROLES (default owner, admin, finance). It is enforced when
 *   MFA_ENFORCEMENT=on, and by default in production (off in development and tests). Enforcement blocks the API until it is set up.
 */
export const ISSUER = 'Refay Management'
export const CHALLENGE_TTL_MS = 5 * 60 * 1000
export const MAX_CHALLENGE_ATTEMPTS = 5
export const RECOVERY_CODE_COUNT = 10
export const MAX_FAILED_CODES = 5
export const LOCK_MS = 15 * 60 * 1000

export function mfaEnforced(): boolean {
  const setting = process.env.MFA_ENFORCEMENT?.trim().toLowerCase()
  if (setting === 'on') return true
  if (setting === 'off') return false
  return process.env.NODE_ENV === 'production'
}

export function requiredRoles(): Set<string> {
  const raw = process.env.MFA_REQUIRED_ROLES?.trim() || 'owner,admin,finance'
  return new Set(raw.split(',').map((role) => role.trim().toLowerCase()).filter(Boolean))
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** Whether a role they hold in any company puts this person under the rule. */
export async function roleRequiresMfa(userId: string): Promise<boolean> {
  const rows = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
  const required = requiredRoles()
  return rows.some((row: { role: string }) => required.has(String(row.role).toLowerCase()))
}

async function enabledRow(userId: string) {
  const [row] = await db.select().from(userMfa).where(eq(userMfa.userId, userId)).limit(1)
  return row && row.enabledAt ? row : null
}

export const isMfaEnabled = async (userId: string) => (await enabledRow(userId)) !== null

// Asking the database on every request would be wasteful; a short memory is enough because setting it up clears it at once.
const setupNeeded = new Map<string, { at: number; value: boolean }>()
export const forgetMfaState = (userId: string) => { setupNeeded.delete(userId) }

/** True when the rule is enforced, this person's role requires it, and they have not set it up yet. */
export async function mustSetUpMfa(userId: string): Promise<boolean> {
  if (!mfaEnforced()) return false
  const cached = setupNeeded.get(userId)
  if (cached && Date.now() - cached.at < 30_000) return cached.value
  const value = (await roleRequiresMfa(userId)) && !(await isMfaEnabled(userId))
  if (setupNeeded.size > 5_000) setupNeeded.clear()
  setupNeeded.set(userId, { at: Date.now(), value })
  return value
}

export async function mfaStatus(userId: string) {
  const row = await enabledRow(userId)
  const left = row ? await db.select({ id: userRecoveryCodes.id }).from(userRecoveryCodes).where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt))) : []
  return {
    enabled: !!row,
    required: await roleRequiresMfa(userId),
    enforced: mfaEnforced(),
    recoveryCodesLeft: left.length,
    available: secretStorageAvailable(),
  }
}

export class MfaError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

/** Starts (or restarts) setup: makes a new secret and keeps it pending until the first code is confirmed. */
export async function beginSetup(userId: string, label: string) {
  if (!secretStorageAvailable()) throw new MfaError(503, 'Two-step sign-in cannot be set up on this server yet: INTEGRATION_ENCRYPTION_KEY is not configured.', 'storage_not_configured')
  if (await isMfaEnabled(userId)) throw new MfaError(409, 'Two-step sign-in is already on. Turn it off first if you want to set it up again on a new phone.')
  const secret = newSecret()
  const secretEnc = encryptSecret(secret)
  await db.insert(userMfa).values({ userId, secretEnc }).onConflictDoUpdate({ target: userMfa.userId, set: { secretEnc, enabledAt: null, lastUsedStep: 0, updatedAt: new Date() } })
  return { secret, otpauthUrl: otpauthUrl(label, ISSUER, secret) }
}

function makeRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(10)
  let text = ''
  for (const byte of bytes) text += alphabet[byte % alphabet.length]
  return `${text.slice(0, 5)}-${text.slice(5)}`
}

const normalizeRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')

/** Replaces all recovery codes with new ones and returns them (the only time they can be seen). */
export async function issueRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, makeRecoveryCode)
  await db.transaction(async (tx: any) => {
    await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId))
    await tx.insert(userRecoveryCodes).values(codes.map((code) => ({ userId, codeHash: sha256(normalizeRecovery(code)) })))
  })
  return codes
}

/** Takes a code from the authenticator app; true only once per 30-second step. */
async function consumeCode(userId: string, typed: string): Promise<boolean> {
  const [row] = await db.select().from(userMfa).where(eq(userMfa.userId, userId)).limit(1)
  if (!row) return false
  const step = verifyCode(decryptSecret(row.secretEnc), typed, Date.now(), row.lastUsedStep)
  if (step === null) return false
  // Only one request can move the step forward; a second use of the same code finds the step already taken.
  const moved = await db.update(userMfa).set({ lastUsedStep: step, updatedAt: new Date() }).where(and(eq(userMfa.userId, userId), lt(userMfa.lastUsedStep, step))).returning({ userId: userMfa.userId })
  return moved.length === 1
}

async function consumeRecovery(userId: string, typed: string): Promise<boolean> {
  const normalized = normalizeRecovery(typed)
  if (normalized.length !== 10) return false
  const used = await db.update(userRecoveryCodes).set({ usedAt: new Date() })
    .where(and(eq(userRecoveryCodes.userId, userId), eq(userRecoveryCodes.codeHash, sha256(normalized)), isNull(userRecoveryCodes.usedAt))).returning({ id: userRecoveryCodes.id })
  return used.length === 1
}

export interface SecondFactor { code?: string; recoveryCode?: string }

/** Checks a typed code or recovery code for an account that has two-step sign-in on. Reports which kind worked. */
export async function checkSecondFactor(userId: string, factor: SecondFactor): Promise<'code' | 'recovery' | null> {
  const row = await enabledRow(userId)
  if (!row) return null
  // Locked after too many wrong codes: nothing is even looked at until the lock ends.
  if (row.lockedUntil && row.lockedUntil > new Date()) return null
  let method: 'code' | 'recovery' | null = null
  if (factor.code && await consumeCode(userId, factor.code)) method = 'code'
  else if (factor.recoveryCode && await consumeRecovery(userId, factor.recoveryCode)) method = 'recovery'
  if (method) {
    if (row.failedAttempts > 0) await db.update(userMfa).set({ failedAttempts: 0 }).where(eq(userMfa.userId, userId))
    return method
  }
  const [after] = await db.update(userMfa).set({ failedAttempts: sql`${userMfa.failedAttempts} + 1` }).where(eq(userMfa.userId, userId)).returning({ failedAttempts: userMfa.failedAttempts })
  if (after && after.failedAttempts >= MAX_FAILED_CODES) {
    await db.update(userMfa).set({ failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MS) }).where(eq(userMfa.userId, userId))
  }
  return null
}

/** Confirms the first code from the new authenticator, turns two-step sign-in on and returns the recovery codes. */
export async function confirmSetup(userId: string, typed: string): Promise<string[]> {
  const [row] = await db.select().from(userMfa).where(eq(userMfa.userId, userId)).limit(1)
  if (!row) throw new MfaError(409, 'Start the setup first.')
  if (row.enabledAt) throw new MfaError(409, 'Two-step sign-in is already on.')
  const step = verifyCode(decryptSecret(row.secretEnc), typed, Date.now(), 0)
  if (step === null) throw new MfaError(400, 'That code is not right. Check the 6-digit code in your authenticator app and try again.')
  await db.update(userMfa).set({ enabledAt: new Date(), lastUsedStep: step, updatedAt: new Date() }).where(eq(userMfa.userId, userId))
  forgetMfaState(userId)
  return issueRecoveryCodes(userId)
}

export async function disableMfa(userId: string) {
  await db.transaction(async (tx: any) => {
    await tx.delete(userMfa).where(eq(userMfa.userId, userId))
    await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId))
  })
  forgetMfaState(userId)
}

/** Opens the second step after a correct password. The token is returned once; only its hash is kept. */
export async function createChallenge(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  await db.insert(mfaChallenges).values({ userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) })
  // Tidy up old ones now and then.
  if (Math.random() < 0.05) await db.delete(mfaChallenges).where(lt(mfaChallenges.expiresAt, new Date(Date.now() - 3_600_000))).catch(() => undefined)
  return token
}

/** Spends one try on the challenge and checks the code. Returns the person's id when it is right; null otherwise. */
export async function completeChallenge(token: string, factor: SecondFactor): Promise<{ userId: string; method: 'code' | 'recovery' } | null> {
  if (!token) return null
  const tokenHash = sha256(token)
  // The try is counted before the code is looked at, so a flood of guesses cannot outrun the limit.
  const [challenge] = await db.update(mfaChallenges).set({ attempts: sql`${mfaChallenges.attempts} + 1` })
    .where(and(eq(mfaChallenges.tokenHash, tokenHash), isNull(mfaChallenges.usedAt), gt(mfaChallenges.expiresAt, new Date()), lt(mfaChallenges.attempts, MAX_CHALLENGE_ATTEMPTS)))
    .returning({ id: mfaChallenges.id, userId: mfaChallenges.userId })
  if (!challenge) return null
  const method = await checkSecondFactor(challenge.userId, factor)
  if (!method) return null
  const closed = await db.update(mfaChallenges).set({ usedAt: new Date() }).where(and(eq(mfaChallenges.id, challenge.id), isNull(mfaChallenges.usedAt))).returning({ id: mfaChallenges.id })
  return closed.length === 1 ? { userId: challenge.userId, method } : null
}

/** Who a challenge belongs to, even when it is used up or expired. Only for the audit trail. */
export async function challengeOwner(token: string): Promise<string | null> {
  if (!token) return null
  const [row] = await db.select({ userId: mfaChallenges.userId }).from(mfaChallenges).where(eq(mfaChallenges.tokenHash, sha256(token))).limit(1)
  return row?.userId ?? null
}

export { stepAt }
