import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { companySubscriptions, deliverableVersions, memberships, platformPlans, platformSettings, workspaceInvitations, workspaces } from '../db/app-schema'
import { workspaceQuotaBytes } from '../projects/fileStorage'
import { appendPlatformEvent } from './audit'
import { PlatformActionError } from './companies'
import type { PlatformIdentity } from './access'

/**
 * What each company uses (people and stored files) against what its plan allows. With "limits" off the numbers are only shown, with a warning as a
 * company nears them. With limits on, they are applied: a company at its seat limit cannot invite another employee, and its stored files are held to
 * its plan's storage limit. Counts and sizes only; nothing inside a company is read.
 */

const SETTING = 'enforce_limits'
const MB = 1024 * 1024
const NEAR = 0.8

export async function limitsEnforced(): Promise<boolean> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, SETTING)).limit(1)
  return (row?.value as { enabled?: boolean } | undefined)?.enabled === true
}

export async function setLimitsEnforced(actor: PlatformIdentity, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new PlatformActionError(400, 'Say whether limits are on or off')
  const before = await limitsEnforced()
  await db.transaction(async (tx: any) => {
    const now = new Date()
    await tx.insert(platformSettings).values({ key: SETTING, value: { enabled }, updatedByUserId: actor.userId, updatedAt: now })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: { enabled }, updatedByUserId: actor.userId, updatedAt: now } })
    await appendPlatformEvent({ actorUserId: actor.userId, actorRole: actor.role, action: 'platform.limits_enforcement_changed', targetType: 'setting', targetId: SETTING, details: { from: before, to: enabled } }, tx)
  })
  return { enabled }
}

/** The plan a company is currently on, unless that subscription has ended. */
async function planOf(workspaceId: string) {
  const [row] = await db.select({ seatLimit: platformPlans.seatLimit, storageLimitMb: platformPlans.storageLimitMb, name: platformPlans.name, status: companySubscriptions.status })
    .from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).where(eq(companySubscriptions.workspaceId, workspaceId)).limit(1)
  return row && row.status !== 'cancelled' ? row as { seatLimit: number | null; storageLimitMb: number | null; name: string; status: string } : null
}

/** The stored-files limit that applies to a company now: its plan's, when limits are on and the plan sets one; otherwise the server's default. */
export async function storageQuotaFor(workspaceId: string): Promise<number> {
  const plan = await planOf(workspaceId)
  if (plan?.storageLimitMb && await limitsEnforced()) return plan.storageLimitMb * MB
  return workspaceQuotaBytes()
}

/** Throws (409) when limits are on and the company has no free seat for one more employee. Counts people already in and invitations still waiting. */
export async function assertSeatAvailable(workspaceId: string): Promise<void> {
  if (!(await limitsEnforced())) return
  const plan = await planOf(workspaceId)
  if (!plan?.seatLimit) return
  const [{ n: staff }] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), sql`${memberships.role} <> 'client'`))
  const [{ n: waiting }] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaceInvitations)
    .where(and(eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.status, 'pending'), eq(workspaceInvitations.role, 'employee'), sql`${workspaceInvitations.expiresAt} > now()`))
  if (staff + waiting >= plan.seatLimit) {
    throw Object.assign(new Error(`Your ${plan.name} plan has ${plan.seatLimit} seat${plan.seatLimit === 1 ? '' : 's'} and all are used (including invitations still waiting). Ask Refay Management to move you to a larger plan.`), { status: 409 })
  }
}

type State = 'none' | 'ok' | 'near' | 'full' | 'over'
const stateOf = (used: number, limit: number | null): State => (limit === null ? 'none' : used > limit ? 'over' : used === limit ? 'full' : used >= limit * NEAR ? 'near' : 'ok')
const RANK: Record<State, number> = { over: 0, full: 1, near: 2, ok: 3, none: 4 }

export async function usageOverview(only?: string) {
  const enforced = await limitsEnforced()
  const companies = await db.select({ id: workspaces.id, name: workspaces.name, status: workspaces.status }).from(workspaces).where(and(inArray(workspaces.status, ['active', 'pending', 'suspended']), only ? eq(workspaces.id, only) : sql`true`)).limit(500) as Array<{ id: string; name: string; status: string }>
  if (companies.length === 0) return { enforced, defaultStorageBytes: workspaceQuotaBytes(), companies: [] }
  const ids = companies.map((c) => c.id)
  const people = await db.select({ workspaceId: memberships.workspaceId, staff: sql<number>`count(*) filter (where ${memberships.role} <> 'client')::int`, clients: sql<number>`count(*) filter (where ${memberships.role} = 'client')::int` })
    .from(memberships).where(and(inArray(memberships.workspaceId, ids), eq(memberships.status, 'active'))).groupBy(memberships.workspaceId) as Array<{ workspaceId: string; staff: number; clients: number }>
  const files = await db.select({ workspaceId: deliverableVersions.workspaceId, bytes: sql<string>`coalesce(sum(${deliverableVersions.fileSizeBytes}), 0)::text`, count: sql<number>`count(*)::int` })
    .from(deliverableVersions).where(and(inArray(deliverableVersions.workspaceId, ids), sql`${deliverableVersions.storageRef} is not null`)).groupBy(deliverableVersions.workspaceId) as Array<{ workspaceId: string; bytes: string; count: number }>
  const plans = await db.select({ workspaceId: companySubscriptions.workspaceId, plan: platformPlans.name, seatLimit: platformPlans.seatLimit, storageLimitMb: platformPlans.storageLimitMb, status: companySubscriptions.status })
    .from(companySubscriptions).innerJoin(platformPlans, eq(platformPlans.id, companySubscriptions.planId)).where(inArray(companySubscriptions.workspaceId, ids)) as Array<{ workspaceId: string; plan: string; seatLimit: number | null; storageLimitMb: number | null; status: string }>
  const waiting = await db.select({ workspaceId: workspaceInvitations.workspaceId, n: sql<number>`count(*)::int` }).from(workspaceInvitations)
    .where(and(inArray(workspaceInvitations.workspaceId, ids), eq(workspaceInvitations.status, 'pending'), eq(workspaceInvitations.role, 'employee'), sql`${workspaceInvitations.expiresAt} > now()`)).groupBy(workspaceInvitations.workspaceId) as Array<{ workspaceId: string; n: number }>
  const by = <T extends { workspaceId: string }>(rows: T[]) => new Map(rows.map((r) => [r.workspaceId, r]))
  const p = by(people), f = by(files), s = by(plans), w = by(waiting)
  const defaultBytes = workspaceQuotaBytes()

  const rows = companies.map((c) => {
    const plan = s.get(c.id)
    const live = plan && plan.status !== 'cancelled' ? plan : undefined
    const staff = p.get(c.id)?.staff ?? 0
    const seatLimit = live?.seatLimit ?? null
    const usedBytes = Number(f.get(c.id)?.bytes ?? 0)
    // The limit shown is the one that would apply: the plan's when it sets one, else the default.
    const planBytes = live?.storageLimitMb ? live.storageLimitMb * MB : null
    const limitBytes = planBytes ?? defaultBytes
    const seatState = stateOf(staff, seatLimit)
    const storageState = stateOf(usedBytes, limitBytes)
    return {
      id: c.id, name: c.name, status: c.status, plan: live?.plan ?? null,
      seats: { used: staff, waiting: w.get(c.id)?.n ?? 0, limit: seatLimit, state: seatState },
      clients: p.get(c.id)?.clients ?? 0,
      storage: { usedBytes, fileCount: f.get(c.id)?.count ?? 0, limitBytes, fromPlan: planBytes !== null, state: storageState },
      worst: ([seatState, storageState] as State[]).sort((a, b) => RANK[a] - RANK[b])[0] === 'none' ? 'ok' : ([seatState, storageState] as State[]).sort((a, b) => RANK[a] - RANK[b])[0],
    }
  })
  rows.sort((a, b) => RANK[a.worst as State] - RANK[b.worst as State] || a.name.localeCompare(b.name))
  return { enforced, defaultStorageBytes: defaultBytes, companies: rows }
}
