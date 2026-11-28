import { eq } from 'drizzle-orm'
import { db } from '../db'
import { platformSettings, workspaces } from '../db/app-schema'

/**
 * Whether a company has been approved to go live, and the platform setting that decides if new companies need approval.
 *
 * A pending company can sign in and set itself up, but cannot reach outside itself: no client invitations, no outgoing email or
 * text, no bank connection. Those are what a bad actor would use first, so they wait for a person at the platform to say yes.
 */

export type CompanyStatus = 'pending' | 'active' | 'suspended' | 'rejected'
export const COMPANY_STATUSES: readonly CompanyStatus[] = ['pending', 'active', 'suspended', 'rejected']

export type RegistrationMode = 'approval' | 'open'

/** Thrown when a company that is not live tries something that reaches outside it. Routes turn it into a 403 with this code. */
export class CompanyNotApprovedError extends Error {
  readonly status = 403
  readonly code: string
  constructor(status: CompanyStatus | null, doing: string) {
    const why = status === 'suspended'
      ? 'This company is suspended.'
      : status === 'rejected'
        ? 'This company\'s registration was not approved.'
        : 'This company is waiting for approval.'
    super(`${why} You cannot ${doing} until it is approved. Contact Refay Management support if you have questions.`)
    this.code = status === 'pending' || status === null ? 'company_pending_approval' : `company_${status}`
  }
}

export async function companyStatusOf(workspaceId: string): Promise<CompanyStatus | null> {
  const [row] = await db.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  if (!row) return null
  return COMPANY_STATUSES.includes(row.status as CompanyStatus) ? (row.status as CompanyStatus) : null
}

/** Throws unless the company is live. `doing` completes "You cannot ...", for example "invite clients". */
export async function assertCompanyActive(workspaceId: string, doing: string): Promise<void> {
  const status = await companyStatusOf(workspaceId)
  if (status !== 'active') throw new CompanyNotApprovedError(status, doing)
}

/** Registration mode: the platform setting if set, else the REGISTRATION_MODE environment variable, else approval (the safe default). */
export async function getRegistrationMode(): Promise<RegistrationMode> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, 'registration_mode')).limit(1)
  const stored = (row?.value as { mode?: string } | undefined)?.mode
  if (stored === 'open' || stored === 'approval') return stored
  return process.env.REGISTRATION_MODE?.trim().toLowerCase() === 'open' ? 'open' : 'approval'
}

/** The status a company registered right now starts with. */
export async function statusForNewCompany(): Promise<CompanyStatus> {
  return (await getRegistrationMode()) === 'open' ? 'active' : 'pending'
}

// A suspended company is shut out of every route that checks membership, so the answer is needed on every request. A few seconds of
// memory keeps that cheap; suspending or reactivating clears it at once on this server (another server catches up within the TTL).
const suspendedMemory = new Map<string, { at: number; suspended: boolean }>()
const SUSPENDED_TTL_MS = 5_000
export const forgetCompanyStatus = (workspaceId: string) => { suspendedMemory.delete(workspaceId) }

export async function isCompanySuspended(workspaceId: string): Promise<boolean> {
  const hit = suspendedMemory.get(workspaceId)
  if (hit && Date.now() - hit.at < SUSPENDED_TTL_MS) return hit.suspended
  const suspended = (await companyStatusOf(workspaceId)) === 'suspended'
  if (suspendedMemory.size > 5_000) suspendedMemory.clear()
  suspendedMemory.set(workspaceId, { at: Date.now(), suspended })
  return suspended
}

/** Throws (as a 403 "Permission denied") when the company is suspended. Starts with the words most routes already turn into a 403. */
export async function assertCompanyNotSuspended(workspaceId: string): Promise<void> {
  if (await isCompanySuspended(workspaceId)) throw new Error('Permission denied: this company is suspended. Contact Refay Management support.')
}
