import { asc, eq, isNotNull, sql } from 'drizzle-orm'
import { db } from '../db'
import { users } from '../db/app-schema'
import { isMfaEnabled } from '../auth/mfa'
import { appendPlatformEvent } from './audit'
import { PLATFORM_ROLES, type PlatformRole } from './access'

/**
 * Giving and taking away platform roles. Only the server command (scripts/platformAdmin.ts) calls this: there is deliberately no API
 * for it, so nobody can promote themselves or anybody else from inside the product. Each change and its audit record commit together.
 */

export class PlatformGrantError extends Error {}

const normaliseEmail = (email: string) => email.trim().toLowerCase()

async function findUser(tx: any, email: string) {
  const [row] = await tx.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status, platformRole: users.platformRole }).from(users).where(sql`lower(${users.email}) = ${normaliseEmail(email)}`).limit(1)
  if (!row) throw new PlatformGrantError(`No account with the email ${email.trim()}. The person must register first.`)
  return row as { id: string; email: string; displayName: string; status: string; platformRole: string | null }
}

export async function grantPlatformRole(email: string, role: string, note?: string) {
  if (!PLATFORM_ROLES.includes(role as PlatformRole)) throw new PlatformGrantError(`Role must be one of: ${PLATFORM_ROLES.join(', ')}`)
  return db.transaction(async (tx: any) => {
    const user = await findUser(tx, email)
    if (user.status !== 'active') throw new PlatformGrantError('That account is not active')
    if (user.platformRole === role) return { ...user, platformRole: role, changed: false, mfaEnabled: await isMfaEnabled(user.id) }
    await tx.update(users).set({ platformRole: role, updatedAt: new Date() }).where(eq(users.id, user.id))
    await appendPlatformEvent({ actorUserId: null, action: 'platform.role_granted', targetType: 'user', targetId: user.id, details: { email: user.email, role, previousRole: user.platformRole }, reason: note ?? null, source: 'cli' }, tx)
    return { ...user, platformRole: role, changed: true, mfaEnabled: await isMfaEnabled(user.id) }
  })
}

export async function revokePlatformRole(email: string, note?: string) {
  return db.transaction(async (tx: any) => {
    const user = await findUser(tx, email)
    if (!user.platformRole) throw new PlatformGrantError('That account has no platform role')
    if (user.platformRole === 'platform_admin') {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.platformRole, 'platform_admin'))
      if (n <= 1) throw new PlatformGrantError('That is the last platform administrator. Grant the role to someone else first.')
    }
    await tx.update(users).set({ platformRole: null, updatedAt: new Date() }).where(eq(users.id, user.id))
    await appendPlatformEvent({ actorUserId: null, action: 'platform.role_revoked', targetType: 'user', targetId: user.id, details: { email: user.email, previousRole: user.platformRole }, reason: note ?? null, source: 'cli' }, tx)
    return { ...user, platformRole: null }
  })
}

export async function listPlatformStaff() {
  const rows = await db.select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status, platformRole: users.platformRole }).from(users).where(isNotNull(users.platformRole)).orderBy(asc(users.email))
  return Promise.all((rows as Array<{ id: string; email: string; displayName: string; status: string; platformRole: string | null }>).map(async (row) => ({ ...row, mfaEnabled: await isMfaEnabled(row.id) })))
}
