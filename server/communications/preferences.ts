import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { notificationPreferences } from '../db/app-schema'
import { NOTICE_CATEGORIES, categoryOf } from '../../src/shared/notificationCategories'

/**
 * Who hears about what. Every notice has a type; each type belongs to a category; each person can turn a category off for the app, for push to
 * their phone, and for email. A category marked locked (security and access) always shows in the app, whatever the person chose.
 * A push only goes where the notice is also shown in the app, so tapping it always lands on something.
 */
export interface Plan { inApp: string[]; push: string[]; email: string[] }

export async function deliveryPlan(workspaceId: string, userIds: string[], type: string): Promise<Plan> {
  const unique = [...new Set(userIds)]
  if (!unique.length) return { inApp: [], push: [], email: [] }
  const category = categoryOf(type)
  const rows = await db.select().from(notificationPreferences)
    .where(and(eq(notificationPreferences.workspaceId, workspaceId), eq(notificationPreferences.category, category.id), inArray(notificationPreferences.userId, unique)))
  const byUser = new Map<string, typeof notificationPreferences.$inferSelect>(rows.map((r: typeof notificationPreferences.$inferSelect) => [r.userId, r] as const))
  const plan: Plan = { inApp: [], push: [], email: [] }
  for (const userId of unique) {
    const pref = byUser.get(userId)
    const inApp = category.locked ? true : pref ? pref.inApp : true
    if (inApp) plan.inApp.push(userId)
    if (inApp && (pref ? pref.push : true)) plan.push.push(userId)
    if (pref ? pref.email : true) plan.email.push(userId)
  }
  return plan
}

export interface PreferenceRow { id: string; label: string; description: string; locked: boolean; inApp: boolean; push: boolean; email: boolean }

export async function preferencesFor(workspaceId: string, userId: string, isClient: boolean): Promise<PreferenceRow[]> {
  const rows = await db.select().from(notificationPreferences).where(and(eq(notificationPreferences.workspaceId, workspaceId), eq(notificationPreferences.userId, userId)))
  const byCategory = new Map<string, typeof notificationPreferences.$inferSelect>(rows.map((r: typeof notificationPreferences.$inferSelect) => [r.category, r] as const))
  return NOTICE_CATEGORIES.filter((c) => !isClient || c.clientVisible).map((c) => {
    const pref = byCategory.get(c.id)
    return { id: c.id, label: c.label, description: c.description, locked: !!c.locked, inApp: c.locked ? true : pref ? pref.inApp : true, push: pref ? pref.push : true, email: pref ? pref.email : true }
  })
}

/** Saves the choices that were sent (others are left alone). Unknown categories are refused; a locked category cannot be hidden from the app. */
export async function savePreferences(workspaceId: string, userId: string, isClient: boolean, input: unknown): Promise<PreferenceRow[]> {
  if (!input || typeof input !== 'object') throw new PreferenceError('categories must be an object')
  const allowed = new Map(NOTICE_CATEGORIES.filter((c) => !isClient || c.clientVisible).map((c) => [c.id, c]))
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    const category = allowed.get(id)
    if (!category) throw new PreferenceError(`Unknown kind of notice: ${id}`)
    const v = (raw ?? {}) as Record<string, unknown>
    for (const key of ['inApp', 'push', 'email']) if (v[key] !== undefined && typeof v[key] !== 'boolean') throw new PreferenceError(`${key} must be on or off`)
    const [current] = await db.select().from(notificationPreferences).where(and(eq(notificationPreferences.workspaceId, workspaceId), eq(notificationPreferences.userId, userId), eq(notificationPreferences.category, id))).limit(1)
    const next = {
      inApp: category.locked ? true : typeof v.inApp === 'boolean' ? v.inApp : current?.inApp ?? true,
      push: typeof v.push === 'boolean' ? v.push : current?.push ?? true,
      email: typeof v.email === 'boolean' ? v.email : current?.email ?? true,
    }
    await db.insert(notificationPreferences).values({ workspaceId, userId, category: id, ...next })
      .onConflictDoUpdate({ target: [notificationPreferences.workspaceId, notificationPreferences.userId, notificationPreferences.category], set: { ...next, updatedAt: new Date() } })
  }
  return preferencesFor(workspaceId, userId, isClient)
}

export class PreferenceError extends Error {}
