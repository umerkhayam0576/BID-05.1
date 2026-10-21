import { Router } from 'express'
import type { Request } from 'express'
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import {
  chatMembers, chatMessages, chats, employees, memberships, messagePolicies, notifications,
  reminderTargets, reminders, securityAlerts, users, workspaces,
} from '../db/app-schema'
import { pushToUsers } from '../mobile/push'
import { PreferenceError, deliveryPlan, preferencesFor, savePreferences } from './preferences'
import { dataDomainOf } from './pulse'
import { DEFAULT_RULES, POLICY_RULES, ruleLabels, scanWithRules, severityOf, type RuleId, type RuleToggles } from '../../src/shared/messagePolicy'

/**
 * Reminders (personal, tagged, company-wide), notifications and team chat, all scoped to a workspace.
 * Every route verifies the caller's active membership of the requested workspace.
 */
export const communicationRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function statusFor(error: any): number {
  const message: string = error?.message || ''
  if (message === 'Authentication required') return 401
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' || message === 'No active RBAC role is assigned to this workspace membership') return 403
  if (error?.status && error.status < 500) return error.status
  return 500
}

function fail(res: import('express').Response, error: any, fallback: string) {
  const status = statusFor(error)
  return res.status(status).json({ error: status === 500 ? fallback : error.message })
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function workspaceOf(req: Request): string {
  const value = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = value.trim()
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new HttpError(403, 'Active workspace membership required')
  return workspaceId
}

function idParam(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(id)) throw new HttpError(404, 'Not found')
  return id
}

/** Active, non-client members of a workspace with their display names. */
async function internalMembers(workspaceId: string) {
  return db.select({ userId: memberships.userId, role: memberships.role, name: users.displayName })
    .from(memberships)
    .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), ne(memberships.role, 'client')))
}

async function nameMap(workspaceId: string): Promise<Map<string, string>> {
  const rows = await db.select({ userId: memberships.userId, name: users.displayName })
    .from(memberships)
    .innerJoin(users, sql`${users.id}::text = ${memberships.userId}`)
    .where(eq(memberships.workspaceId, workspaceId))
  return new Map(rows.map((row: { userId: string; name: string }) => [row.userId, row.name]))
}

/**
 * Who a notice is meant for. 'staff' (the default) goes only to people inside the company, never to a client, so an internal notice can never
 * reach a client portal by mistake. 'client' goes only to client contacts. 'any' is for a notice that may go either way (for example the answer
 * to an RFI goes to whoever asked it). Whatever the audience, only ACTIVE members of this company receive anything.
 */
export type NoticeAudience = 'staff' | 'client' | 'any'

export async function notifyUsers(workspaceId: string, userIds: string[], notification: { type: string; title: string; body: string; entityType?: string; entityId?: string; audience?: NoticeAudience }) {
  const wanted = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id)))
  if (wanted.length === 0) return
  const audience = notification.audience ?? 'staff'
  const members = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), inArray(memberships.userId, wanted)))
  const audienceOk = members.filter((m: { role: string }) => audience === 'any' || (audience === 'client' ? m.role === 'client' : m.role !== 'client')).map((m: { userId: string }) => m.userId)
  // Each person's own choices: someone who turned this kind of notice off in the app does not get it at all.
  const plan = await deliveryPlan(workspaceId, audienceOk, notification.type)
  const unique = plan.inApp
  if (unique.length === 0) return
  await db.insert(notifications).values(unique.map((recipientUserId: string) => ({
    workspaceId,
    recipientUserId,
    type: notification.type,
    title: notification.title.slice(0, 200),
    body: notification.body.slice(0, 500),
    entityType: notification.entityType ?? null,
    entityId: notification.entityId && UUID.test(notification.entityId) ? notification.entityId : null,
  })))
  await pushToUsers(plan.push, { title: notification.title, type: notification.type, entityType: notification.entityType })
}

/* ------------------------------------------------------------------ summary */

/** One call for the portal shell: who I am, what I can do, and the badge counts. */
communicationRoutes.get('/summary', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const internal = context.membershipRole !== 'client'
    const auditor = context.permissions.includes('security.audit')
    const names = await nameMap(workspaceId)
    const [workspaceRow] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const workspaceName = workspaceRow?.name ?? 'Your company'

    const [{ unreadNotifications }] = await db.select({ unreadNotifications: sql<number>`count(*)::int` }).from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId), sql`${notifications.readAt} is null`))
    const [{ openReminders }] = await db.select({ openReminders: sql<number>`count(*)::int` }).from(reminderTargets)
      .where(and(eq(reminderTargets.workspaceId, workspaceId), eq(reminderTargets.userId, context.userId), sql`${reminderTargets.doneAt} is null`))
    const [{ unreadChats }] = await db.select({ unreadChats: sql<number>`count(*)::int` }).from(chatMessages)
      .innerJoin(chatMembers, and(eq(chatMembers.chatId, chatMessages.chatId), eq(chatMembers.userId, context.userId)))
      .where(and(
        eq(chatMessages.workspaceId, workspaceId),
        ne(chatMessages.authorUserId, context.userId),
        sql`(${chatMembers.lastReadAt} is null or ${chatMessages.createdAt} > ${chatMembers.lastReadAt})`,
      ))
    let openAlerts = 0
    if (auditor) {
      const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(securityAlerts)
        .where(and(eq(securityAlerts.workspaceId, workspaceId), eq(securityAlerts.status, 'open')))
      openAlerts = row.n
    }
    return res.json({
      me: { userId: context.userId, name: names.get(context.userId) ?? 'You', role: context.role.name },
      workspace: { id: workspaceId, name: workspaceName },
      unreadNotifications, openReminders, unreadChats, openAlerts,
      canAudit: auditor,
      canEditPolicy: context.permissions.includes('roles.manage'),
      canManageProjects: context.permissions.includes('projects.manage'),
      canBroadcast: ['people.manage', 'hr.employees.manage', 'finance.manage'].some((permission) => context.permissions.includes(permission)),
      internal,
    })
  } catch (error) { return fail(res, error, 'Failed to load the summary') }
})

/* ------------------------------------------------------------------ notifications */

/**
 * "Has anything changed?" A tiny answer the website and the phone ask every few seconds: when the newest notice arrived, how many are unread, and the
 * time of the latest change in each area the person is allowed to see (projects, finance, people, sales, approvals). A screen that sees an area's
 * time move loads that area again, so a change made on the website shows on the phone and the other way round without anyone pressing refresh.
 * It carries no details: only times and counts.
 */
communicationRoutes.get('/pulse', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const isClient = context.membershipRole === 'client'
    const [mine] = await db.select({ unread: sql<number>`count(*) filter (where ${notifications.readAt} is null)::int`, latest: sql<string | null>`max(${notifications.createdAt})` }).from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId)))
    const [chatState] = isClient ? [{ latest: null }] : await db.select({ latest: sql<string | null>`max(${chatMessages.createdAt})` }).from(chatMessages)
      .innerJoin(chatMembers, and(eq(chatMembers.chatId, chatMessages.chatId), eq(chatMembers.userId, context.userId))).where(eq(chatMessages.workspaceId, workspaceId))
    const domains = await dataDomainOf(workspaceId, context.permissions, isClient)
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ serverTime: new Date().toISOString(), notifications: { unread: mine?.unread ?? 0, latestAt: mine?.latest ? new Date(mine.latest).toISOString() : null }, chats: { latestAt: chatState?.latest ? new Date(chatState.latest).toISOString() : null }, domains })
  } catch (error) { return fail(res, error, 'Failed to check for changes') }
})

/** The signed-in person's choices about which notices they get and how (in the app, push to the phone, email). */
communicationRoutes.get('/notification-preferences', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    return res.json({ categories: await preferencesFor(workspaceId, context.userId, context.membershipRole === 'client') })
  } catch (error) { return fail(res, error, 'Failed to load your notification settings') }
})

communicationRoutes.put('/notification-preferences', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    return res.json({ categories: await savePreferences(workspaceId, context.userId, context.membershipRole === 'client', req.body?.categories) })
  } catch (error) {
    if (error instanceof PreferenceError) return res.status(400).json({ error: error.message })
    return fail(res, error, 'Failed to save your notification settings')
  }
})

communicationRoutes.get('/notifications', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50))
    const conditions = [eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId)]
    if (req.query.unread === '1') conditions.push(sql`${notifications.readAt} is null`)
    const rows = await db.select().from(notifications).where(and(...conditions)).orderBy(desc(notifications.createdAt)).limit(limit)
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId), sql`${notifications.readAt} is null`))
    return res.json({ notifications: rows, unreadCount: count })
  } catch (error) { return fail(res, error, 'Failed to load notifications') }
})

communicationRoutes.post('/notifications/read-all', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    // Optionally only some kinds (for example just "Money"), so a person can clear one heading without losing sight of the rest.
    const types: string[] = Array.isArray(req.body?.types) ? req.body.types.filter((t: unknown): t is string => typeof t === 'string').slice(0, 30) : []
    await db.update(notifications).set({ readAt: new Date() })
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId), sql`${notifications.readAt} is null`, types.length ? inArray(notifications.type, types) : undefined))
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to update notifications') }
})

communicationRoutes.post('/notifications/:id/read', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const id = idParam(req.params.id)
    const [row] = await db.update(notifications).set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.workspaceId, workspaceId), eq(notifications.recipientUserId, context.userId)))
      .returning({ id: notifications.id })
    if (!row) throw new HttpError(404, 'Notification not found')
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to update notification') }
})

/* ------------------------------------------------------------------ reminders */

type AudienceMode = 'none' | 'all' | 'department' | 'specific'

communicationRoutes.post('/reminders', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const title = text(req.body?.title, 140)
    const note = text(req.body?.note, 500)
    const dueAt = new Date(String(req.body?.dueAt ?? ''))
    if (!title) throw new HttpError(400, 'A reminder needs a title')
    if (Number.isNaN(dueAt.getTime())) throw new HttpError(400, 'A valid due date is required')

    const audienceInput = req.body?.audience ?? {}
    const mode: AudienceMode = ['none', 'all', 'department', 'specific'].includes(audienceInput.mode) ? audienceInput.mode : 'none'
    const departmentIds: string[] = Array.isArray(audienceInput.departmentIds) ? audienceInput.departmentIds.filter((v: unknown): v is string => typeof v === 'string' && UUID.test(v)).slice(0, 50) : []
    const requestedUserIds: string[] = Array.isArray(audienceInput.userIds) ? audienceInput.userIds.filter((v: unknown): v is string => typeof v === 'string').slice(0, 200) : []

    const canBroadcast = ['people.manage', 'hr.employees.manage', 'finance.manage'].some((permission) => context.permissions.includes(permission))
    if ((mode === 'all' || mode === 'department') && !canBroadcast) {
      throw new HttpError(403, 'Permission denied: only HR, finance and administrators can address reminders to everyone or to departments')
    }

    const members = await internalMembers(workspaceId)
    const memberIds = new Set<string>(members.map((member: { userId: string }) => member.userId))
    let recipientIds: string[] = []
    if (mode === 'all') recipientIds = [...memberIds]
    else if (mode === 'specific') recipientIds = requestedUserIds.filter((id) => memberIds.has(id))
    else if (mode === 'department') {
      if (departmentIds.length === 0) throw new HttpError(400, 'Choose at least one department')
      const rows = await db.select({ userId: employees.userId }).from(employees)
        .where(and(eq(employees.workspaceId, workspaceId), eq(employees.status, 'active'), inArray(employees.department, departmentIds)))
      recipientIds = rows.map((row: { userId: string | null }) => row.userId).filter((id: string | null): id is string => !!id && memberIds.has(id))
    }
    if (mode === 'specific' && recipientIds.length === 0) throw new HttpError(400, 'Choose at least one person from this company')

    const targets = Array.from(new Set([context.userId, ...recipientIds]))
    const reminder = await db.transaction(async (tx: any) => {
      const [created] = await tx.insert(reminders).values({
        workspaceId, title, description: note || null, dueAt, createdBy: context.userId, assignedTo: null,
        audience: { mode, departmentIds: mode === 'department' ? departmentIds : [], userIds: mode === 'specific' ? recipientIds : [] },
      }).returning()
      await tx.insert(reminderTargets).values(targets.map((userId) => ({ workspaceId, reminderId: created.id, userId })))
      return created
    })

    const creatorName = (await nameMap(workspaceId)).get(context.userId) ?? 'A colleague'
    await notifyUsers(workspaceId, recipientIds.filter((id) => id !== context.userId), {
      type: 'reminder',
      title: mode === 'all' ? 'New company reminder' : 'You were tagged in a reminder',
      body: `${creatorName}: ${title}`,
      entityType: 'reminder',
      entityId: reminder.id,
    })
    if (mode === 'all' || mode === 'department') {
      await recordAudit(req, { workspaceId, action: 'reminder.broadcast', entityType: 'reminder', entityId: reminder.id, after: { mode, recipients: recipientIds.length } })
    }
    return res.status(201).json({ id: reminder.id, recipients: recipientIds.length })
  } catch (error) { return fail(res, error, 'Failed to create reminder') }
})

communicationRoutes.get('/reminders', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const names = await nameMap(workspaceId)
    const rows = await db.select({
      id: reminders.id,
      title: reminders.title,
      note: reminders.description,
      dueAt: reminders.dueAt,
      createdBy: reminders.createdBy,
      audience: reminders.audience,
      doneAt: reminderTargets.doneAt,
    }).from(reminderTargets)
      .innerJoin(reminders, eq(reminders.id, reminderTargets.reminderId))
      .where(and(eq(reminderTargets.workspaceId, workspaceId), eq(reminders.workspaceId, workspaceId), eq(reminderTargets.userId, context.userId)))
      .orderBy(asc(reminders.dueAt))
    return res.json({
      reminders: rows.map((row: any) => ({
        id: row.id,
        title: row.title,
        note: row.note ?? '',
        dueAt: row.dueAt,
        createdBy: row.createdBy,
        createdByName: names.get(row.createdBy) ?? 'Unknown',
        mine: row.createdBy === context.userId,
        audienceMode: row.audience?.mode ?? 'none',
        done: !!row.doneAt,
        doneAt: row.doneAt,
      })),
    })
  } catch (error) { return fail(res, error, 'Failed to load reminders') }
})

communicationRoutes.post('/reminders/:id/done', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const id = idParam(req.params.id)
    const done = req.body?.done !== false
    const [row] = await db.update(reminderTargets).set({ doneAt: done ? new Date() : null })
      .where(and(eq(reminderTargets.reminderId, id), eq(reminderTargets.workspaceId, workspaceId), eq(reminderTargets.userId, context.userId)))
      .returning({ id: reminderTargets.id })
    if (!row) throw new HttpError(404, 'Reminder not found')
    return res.json({ ok: true, done })
  } catch (error) { return fail(res, error, 'Failed to update reminder') }
})

communicationRoutes.delete('/reminders/:id', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const id = idParam(req.params.id)
    const [row] = await db.delete(reminders)
      .where(and(eq(reminders.id, id), eq(reminders.workspaceId, workspaceId), eq(reminders.createdBy, context.userId)))
      .returning({ id: reminders.id })
    if (!row) throw new HttpError(404, 'Reminder not found')
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to delete reminder') }
})

/* ------------------------------------------------------------------ message policy and alerts */

async function loadPolicy(workspaceId: string) {
  const [row] = await db.select().from(messagePolicies).where(eq(messagePolicies.workspaceId, workspaceId)).limit(1)
  return {
    rules: { ...DEFAULT_RULES, ...((row?.rules ?? {}) as Partial<RuleToggles>) } as RuleToggles,
    mode: (row?.mode === 'block' ? 'block' : 'flag') as 'flag' | 'block',
    alertRecipientUserIds: ((row?.alertRecipientUserIds ?? []) as string[]).filter((id) => typeof id === 'string'),
  }
}

async function raiseAlert(workspaceId: string, input: { chatId: string; messageId: string | null; authorUserId: string; ruleIds: RuleId[]; excerpt: string; blocked: boolean; locationName: string }) {
  const policy = await loadPolicy(workspaceId)
  const [alert] = await db.insert(securityAlerts).values({
    workspaceId, source: 'chat', chatId: input.chatId, messageId: input.messageId, authorUserId: input.authorUserId,
    ruleIds: input.ruleIds, severity: severityOf(input.ruleIds), excerpt: input.excerpt.slice(0, 300), blocked: input.blocked,
  }).returning()
  const owners = await db.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.status, 'active'), eq(memberships.role, 'owner')))
  const recipients = Array.from(new Set([...owners.map((row: { userId: string }) => row.userId), ...policy.alertRecipientUserIds])).filter((id) => id !== input.authorUserId)
  const author = (await nameMap(workspaceId)).get(input.authorUserId) ?? 'A colleague'
  await notifyUsers(workspaceId, recipients, {
    type: 'security',
    title: `${input.blocked ? 'Blocked' : 'Flagged'} message: ${ruleLabels(input.ruleIds)}`,
    body: `${author} in ${input.locationName}`,
    entityType: 'security_alert',
    entityId: alert.id,
  })
  return alert
}

communicationRoutes.get('/message-policy', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const policy = await loadPolicy(workspaceId)
    const auditor = context.permissions.includes('security.audit')
    return res.json({
      rules: policy.rules,
      ruleCatalog: POLICY_RULES,
      mode: auditor ? policy.mode : undefined,
      alertRecipientUserIds: auditor ? policy.alertRecipientUserIds : undefined,
      canEdit: context.permissions.includes('roles.manage'),
    })
  } catch (error) { return fail(res, error, 'Failed to load the message policy') }
})

communicationRoutes.put('/message-policy', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'roles.manage')
    const current = await loadPolicy(workspaceId)

    const rules: RuleToggles = { ...current.rules }
    if (req.body?.rules && typeof req.body.rules === 'object') {
      for (const rule of POLICY_RULES) {
        if (typeof req.body.rules[rule.id] === 'boolean') rules[rule.id] = req.body.rules[rule.id]
      }
    }
    let mode = current.mode
    if (req.body?.mode !== undefined) {
      if (req.body.mode !== 'flag' && req.body.mode !== 'block') throw new HttpError(400, 'mode must be flag or block')
      mode = req.body.mode
    }
    let alertRecipientUserIds = current.alertRecipientUserIds
    if (Array.isArray(req.body?.alertRecipientUserIds)) {
      const members = new Set((await internalMembers(workspaceId)).map((member: { userId: string }) => member.userId))
      alertRecipientUserIds = req.body.alertRecipientUserIds.filter((id: unknown): id is string => typeof id === 'string' && members.has(id))
    }

    await db.insert(messagePolicies).values({ workspaceId, rules, mode, alertRecipientUserIds, updatedByUserId: context.userId })
      .onConflictDoUpdate({ target: messagePolicies.workspaceId, set: { rules, mode, alertRecipientUserIds, updatedByUserId: context.userId, updatedAt: new Date() } })
    await recordAudit(req, { workspaceId, action: 'message_policy.updated', entityType: 'message_policy', before: current, after: { rules, mode, alertRecipientUserIds } })
    return res.json({ rules, mode, alertRecipientUserIds })
  } catch (error) { return fail(res, error, 'Failed to update the message policy') }
})

communicationRoutes.get('/security-alerts', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'security.audit')
    const status = typeof req.query.status === 'string' ? req.query.status : ''
    const conditions = [eq(securityAlerts.workspaceId, workspaceId)]
    if (['open', 'reviewed', 'dismissed'].includes(status)) conditions.push(eq(securityAlerts.status, status))
    const rows = await db.select().from(securityAlerts).where(and(...conditions)).orderBy(desc(securityAlerts.createdAt)).limit(200)
    const names = await nameMap(workspaceId)
    return res.json({ alerts: rows.map((row: any) => ({ ...row, authorName: names.get(row.authorUserId) ?? 'Unknown' })) })
  } catch (error) { return fail(res, error, 'Failed to load security alerts') }
})

communicationRoutes.post('/security-alerts/:id/review', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'security.audit')
    const id = idParam(req.params.id)
    const status = req.body?.status
    if (!['reviewed', 'dismissed', 'open'].includes(status)) throw new HttpError(400, 'status must be reviewed, dismissed or open')
    const [row] = await db.update(securityAlerts)
      .set({ status, reviewedByUserId: status === 'open' ? null : context.userId, reviewedAt: status === 'open' ? null : new Date() })
      .where(and(eq(securityAlerts.id, id), eq(securityAlerts.workspaceId, workspaceId)))
      .returning({ id: securityAlerts.id })
    if (!row) throw new HttpError(404, 'Alert not found')
    await recordAudit(req, { workspaceId, action: `security_alert.${status}`, entityType: 'security_alert', entityId: id })
    return res.json({ ok: true, status })
  } catch (error) { return fail(res, error, 'Failed to review the alert') }
})

/* ------------------------------------------------------------------ team chat */

async function addChatMembers(workspaceId: string, chatId: string, userIds: string[]) {
  if (userIds.length === 0) return
  await db.insert(chatMembers).values(userIds.map((userId) => ({ workspaceId, chatId, userId }))).onConflictDoNothing()
}

/** Every company has a default "General" channel that all internal members belong to. */
async function ensureDefaultChannel(workspaceId: string, userId: string, isInternal: boolean) {
  let [general] = await db.select().from(chats).where(and(eq(chats.workspaceId, workspaceId), eq(chats.isDefault, true))).limit(1)
  if (!general) {
    const [created] = await db.insert(chats).values({ workspaceId, kind: 'channel', name: 'General', isDefault: true, createdByUserId: null }).returning()
    general = created
    await addChatMembers(workspaceId, general.id, (await internalMembers(workspaceId)).map((m: { userId: string }) => m.userId))
  } else if (isInternal) {
    await addChatMembers(workspaceId, general.id, [userId])
  }
}

async function requireChatMember(workspaceId: string, chatId: string, userId: string) {
  const [membership] = await db.select({ id: chatMembers.id }).from(chatMembers)
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.workspaceId, workspaceId), eq(chatMembers.userId, userId))).limit(1)
  if (!membership) throw new HttpError(404, 'Conversation not found')
  const [chat] = await db.select().from(chats).where(and(eq(chats.id, chatId), eq(chats.workspaceId, workspaceId))).limit(1)
  if (!chat) throw new HttpError(404, 'Conversation not found')
  return chat
}

communicationRoutes.get('/chats', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    await ensureDefaultChannel(workspaceId, context.userId, context.membershipRole !== 'client')
    const names = await nameMap(workspaceId)

    const mine = await db.select({ chat: chats, lastReadAt: chatMembers.lastReadAt }).from(chatMembers)
      .innerJoin(chats, eq(chats.id, chatMembers.chatId))
      .where(and(eq(chatMembers.workspaceId, workspaceId), eq(chatMembers.userId, context.userId)))
    const result = []
    for (const { chat, lastReadAt } of mine as Array<{ chat: any; lastReadAt: Date | null }>) {
      const [last] = await db.select().from(chatMessages).where(eq(chatMessages.chatId, chat.id)).orderBy(desc(chatMessages.createdAt)).limit(1)
      const unreadConditions = [eq(chatMessages.chatId, chat.id), ne(chatMessages.authorUserId, context.userId)]
      if (lastReadAt) unreadConditions.push(gt(chatMessages.createdAt, lastReadAt))
      const [{ unread }] = await db.select({ unread: sql<number>`count(*)::int` }).from(chatMessages).where(and(...unreadConditions))
      let title = chat.name ?? 'Channel'
      let counterpartUserId: string | null = null
      if (chat.kind === 'dm') {
        const members = await db.select({ userId: chatMembers.userId }).from(chatMembers).where(eq(chatMembers.chatId, chat.id))
        counterpartUserId = members.map((m: { userId: string }) => m.userId).find((id: string) => id !== context.userId) ?? null
        title = counterpartUserId ? (names.get(counterpartUserId) ?? 'Colleague') : 'Direct message'
      }
      result.push({
        id: chat.id, kind: chat.kind, title, isDefault: chat.isDefault, counterpartUserId, unread,
        lastMessage: last ? { body: String(last.body).slice(0, 120), at: last.createdAt, authorName: names.get(last.authorUserId) ?? 'Unknown' } : null,
      })
    }
    result.sort((a, b) => String(b.lastMessage?.at ?? '').localeCompare(String(a.lastMessage?.at ?? '')))
    return res.json({ chats: result })
  } catch (error) { return fail(res, error, 'Failed to load conversations') }
})

communicationRoutes.get('/directory', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    if (context.membershipRole === 'client') throw new HttpError(403, 'Permission denied: internal directory')
    const members = await internalMembers(workspaceId)
    return res.json({ people: members.map((m: { userId: string; name: string; role: string }) => ({ userId: m.userId, name: m.name, role: m.role })) })
  } catch (error) { return fail(res, error, 'Failed to load the directory') }
})

communicationRoutes.post('/chats', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'people.manage')
    const name = text(req.body?.name, 80)
    if (!name) throw new HttpError(400, 'A channel needs a name')
    const internal = await internalMembers(workspaceId)
    const everyone = req.body?.allMembers === true
    const memberIds = new Set<string>(internal.map((m: { userId: string }) => m.userId))
    const requested: string[] = Array.isArray(req.body?.memberUserIds) ? req.body.memberUserIds.filter((id: unknown): id is string => typeof id === 'string' && memberIds.has(id)) : []
    const members = Array.from(new Set([context.userId, ...(everyone ? [...memberIds] : requested)]))
    const [chat] = await db.insert(chats).values({ workspaceId, kind: 'channel', name, createdByUserId: context.userId }).returning()
    await addChatMembers(workspaceId, chat.id, members)
    await recordAudit(req, { workspaceId, action: 'chat.channel_created', entityType: 'chat', entityId: chat.id, after: { name, members: members.length } })
    return res.status(201).json({ id: chat.id })
  } catch (error) { return fail(res, error, 'Failed to create the channel') }
})

communicationRoutes.post('/chats/:id/members', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    assertPermission(context, 'people.manage')
    const chat = await requireChatMember(workspaceId, idParam(req.params.id), context.userId).catch(async () => {
      const [found] = await db.select().from(chats).where(and(eq(chats.id, idParam(req.params.id)), eq(chats.workspaceId, workspaceId))).limit(1)
      if (!found) throw new HttpError(404, 'Conversation not found')
      return found
    })
    if (chat.kind !== 'channel') throw new HttpError(400, 'Members can only be added to channels')
    const internal = new Set((await internalMembers(workspaceId)).map((m: { userId: string }) => m.userId))
    const ids: string[] = Array.isArray(req.body?.userIds) ? req.body.userIds.filter((id: unknown): id is string => typeof id === 'string' && internal.has(id)) : []
    await addChatMembers(workspaceId, chat.id, ids)
    return res.json({ ok: true, added: ids.length })
  } catch (error) { return fail(res, error, 'Failed to add members') }
})

communicationRoutes.post('/chats/dm', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    if (context.membershipRole === 'client') throw new HttpError(403, 'Permission denied: internal messaging')
    const otherId = text(req.body?.userId, 100)
    if (!otherId || otherId === context.userId) throw new HttpError(400, 'Choose a colleague to message')
    const internal = new Set((await internalMembers(workspaceId)).map((m: { userId: string }) => m.userId))
    if (!internal.has(otherId)) throw new HttpError(404, 'That person is not in this company')
    const dmKey = [context.userId, otherId].sort().join(':')
    let [chat] = await db.select().from(chats).where(and(eq(chats.workspaceId, workspaceId), eq(chats.dmKey, dmKey))).limit(1)
    if (!chat) {
      ;[chat] = await db.insert(chats).values({ workspaceId, kind: 'dm', dmKey, createdByUserId: context.userId }).onConflictDoNothing().returning()
      if (!chat) [chat] = await db.select().from(chats).where(and(eq(chats.workspaceId, workspaceId), eq(chats.dmKey, dmKey))).limit(1)
      await addChatMembers(workspaceId, chat.id, [context.userId, otherId])
    }
    return res.json({ id: chat.id })
  } catch (error) { return fail(res, error, 'Failed to open the conversation') }
})

communicationRoutes.get('/chats/:id/messages', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const chat = await requireChatMember(workspaceId, idParam(req.params.id), context.userId)
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50))
    const conditions = [eq(chatMessages.chatId, chat.id)]
    if (typeof req.query.before === 'string' && !Number.isNaN(new Date(req.query.before).getTime())) conditions.push(lt(chatMessages.createdAt, new Date(req.query.before)))
    const rows = await db.select().from(chatMessages).where(and(...conditions)).orderBy(desc(chatMessages.createdAt)).limit(limit + 1)
    const hasMore = rows.length > limit
    const page = (hasMore ? rows.slice(0, limit) : rows).reverse()
    const names = await nameMap(workspaceId)
    return res.json({
      messages: page.map((m: any) => ({ id: m.id, authorUserId: m.authorUserId, authorName: names.get(m.authorUserId) ?? 'Unknown', body: m.body, createdAt: m.createdAt, mine: m.authorUserId === context.userId })),
      nextBefore: hasMore ? page[0].createdAt : null,
    })
  } catch (error) { return fail(res, error, 'Failed to load messages') }
})

communicationRoutes.post('/chats/:id/messages', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const chat = await requireChatMember(workspaceId, idParam(req.params.id), context.userId)
    const body = text(req.body?.body, 2000)
    if (!body) throw new HttpError(400, 'Write a message first')

    const policy = await loadPolicy(workspaceId)
    const names = await nameMap(workspaceId)
    const authorName = names.get(context.userId) ?? ''
    const flagged = scanWithRules(body, authorName, 'internal', policy.rules)
    const locationName = chat.kind === 'dm' ? 'a direct message' : `#${chat.name ?? 'channel'}`

    if (flagged.length > 0 && policy.mode === 'block') {
      await raiseAlert(workspaceId, { chatId: chat.id, messageId: null, authorUserId: context.userId, ruleIds: flagged, excerpt: body, blocked: true, locationName })
      throw new HttpError(422, `Not sent. Company policy does not allow sharing ${ruleLabels(flagged).toLowerCase()} in chat. The owner has been notified.`)
    }

    const [message] = await db.insert(chatMessages).values({ workspaceId, chatId: chat.id, authorUserId: context.userId, body }).returning()
    await db.update(chatMembers).set({ lastReadAt: new Date() }).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.userId, context.userId)))
    if (flagged.length > 0) await raiseAlert(workspaceId, { chatId: chat.id, messageId: message.id, authorUserId: context.userId, ruleIds: flagged, excerpt: body, blocked: false, locationName })

    if (chat.kind === 'dm') {
      const members = await db.select({ userId: chatMembers.userId }).from(chatMembers).where(eq(chatMembers.chatId, chat.id))
      await notifyUsers(workspaceId, members.map((m: { userId: string }) => m.userId).filter((id: string) => id !== context.userId), {
        type: 'message', title: `New message from ${authorName || 'a colleague'}`, body: body.slice(0, 120), entityType: 'chat', entityId: chat.id,
      })
    }
    return res.status(201).json({ id: message.id, flagged: flagged.length > 0 })
  } catch (error) { return fail(res, error, 'Failed to send the message') }
})

communicationRoutes.post('/chats/:id/read', async (req, res) => {
  try {
    const workspaceId = workspaceOf(req)
    const context = await resolveAuthorizationContext(req, workspaceId)
    const chat = await requireChatMember(workspaceId, idParam(req.params.id), context.userId)
    await db.update(chatMembers).set({ lastReadAt: new Date() }).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.userId, context.userId)))
    return res.json({ ok: true })
  } catch (error) { return fail(res, error, 'Failed to mark the conversation as read') }
})
