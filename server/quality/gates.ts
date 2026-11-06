import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  deliverableDefects, deliverableReviews, deliveries, deliveryEvents, projectDeliverables, projectSettings, users, workspaces,
} from '../db/app-schema'
import { enqueue } from '../jobs/queue'
import { moneyText, owingOnProject, queueClientTexts } from '../payments/links'

/**
 * Rules and records for quality review and delivery. Kept free of HTTP so the project routes, the quality routes and the
 * background scanners all apply exactly the same rules.
 */

export class QualityError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export interface QualitySettings {
  qaRequired: boolean
  notifyClientsByEmail: boolean
  acceptanceReminderDays: number | null
  remindClients: boolean
  smsClients: boolean
}

export const DEFAULT_QUALITY_SETTINGS: QualitySettings = { qaRequired: false, notifyClientsByEmail: true, acceptanceReminderDays: null, remindClients: false, smsClients: false }

export async function qualitySettings(workspaceId: string): Promise<QualitySettings> {
  const [row] = await db.select().from(projectSettings).where(eq(projectSettings.workspaceId, workspaceId)).limit(1)
  if (!row) return DEFAULT_QUALITY_SETTINGS
  return { qaRequired: row.qaRequired, notifyClientsByEmail: row.notifyClientsByEmail, acceptanceReminderDays: row.acceptanceReminderDays, remindClients: row.remindClients, smsClients: row.smsClients }
}

type DeliverableRow = typeof projectDeliverables.$inferSelect

async function defectCounts(deliverableId: string) {
  const rows = await db.select({ status: deliverableDefects.status, n: sql<number>`count(*)::int` }).from(deliverableDefects)
    .where(eq(deliverableDefects.deliverableId, deliverableId)).groupBy(deliverableDefects.status)
  const by: Record<string, number> = {}
  for (const row of rows as Array<{ status: string; n: number }>) by[row.status] = row.n
  return { open: by.open ?? 0, fixed: by.fixed ?? 0, verified: by.verified ?? 0, waived: by.waived ?? 0 }
}

/** Sending back for review is only allowed once every defect found earlier has been dealt with in a new version. */
export async function assertReadyForReview(deliverable: DeliverableRow) {
  const counts = await defectCounts(deliverable.id)
  if (counts.open > 0) throw new QualityError(409, `${counts.open} defect${counts.open === 1 ? '' : 's'} found in an earlier review ${counts.open === 1 ? 'is' : 'are'} still open. Fix ${counts.open === 1 ? 'it' : 'them'} in a new version and mark ${counts.open === 1 ? 'it' : 'them'} fixed first.`)
}

/** Approving needs every defect verified by the reviewer (or waived by a manager with a reason), and, if the company requires it, a passed checklist for this version. */
export async function assertReadyToApprove(deliverable: DeliverableRow, settings: QualitySettings) {
  const counts = await defectCounts(deliverable.id)
  if (counts.open > 0) throw new QualityError(409, `${counts.open} defect${counts.open === 1 ? ' is' : 's are'} still open, so this cannot be approved.`)
  if (counts.fixed > 0) throw new QualityError(409, `${counts.fixed} fixed defect${counts.fixed === 1 ? ' has' : 's have'} not been checked yet. Verify ${counts.fixed === 1 ? 'it' : 'them'} (or reopen ${counts.fixed === 1 ? 'it' : 'them'}) before approving.`)
  if (settings.qaRequired) {
    const [review] = await db.select().from(deliverableReviews)
      .where(and(eq(deliverableReviews.deliverableId, deliverable.id), eq(deliverableReviews.version, deliverable.currentVersion))).limit(1)
    if (!review) throw new QualityError(409, 'This company requires a completed review checklist. Start the review and complete the checklist before approving.')
    if (review.status !== 'passed') throw new QualityError(409, review.status === 'failed' ? 'The review checklist for this version failed. Return it for changes instead of approving.' : 'The review checklist for this version is not finished yet.')
  }
}

export interface DefectInput { description: string; severity: 'minor' | 'major' | 'critical' }

export function parseDefects(value: unknown): DefectInput[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 50) throw new QualityError(400, 'defects must be a list of at most 50 findings')
  return value.map((raw) => {
    const item = raw as { description?: unknown; severity?: unknown }
    const description = typeof item?.description === 'string' ? item.description.trim() : ''
    if (!description || description.length > 1000) throw new QualityError(400, 'Each defect needs a description of at most 1000 characters')
    const severity = item.severity === undefined ? 'major' : item.severity
    if (severity !== 'minor' && severity !== 'major' && severity !== 'critical') throw new QualityError(400, 'Defect severity must be minor, major or critical')
    return { description, severity }
  })
}

/** Writes findings against the version that was reviewed, linked to its checklist review when there is one. */
export async function recordDefects(workspaceId: string, deliverable: DeliverableRow, foundByUserId: string, defects: DefectInput[]) {
  if (!defects.length) return 0
  const [review] = await db.select({ id: deliverableReviews.id }).from(deliverableReviews)
    .where(and(eq(deliverableReviews.deliverableId, deliverable.id), eq(deliverableReviews.version, deliverable.currentVersion))).limit(1)
  await db.insert(deliverableDefects).values(defects.map((d) => ({
    workspaceId, deliverableId: deliverable.id, reviewId: review?.id ?? null, foundInVersion: deliverable.currentVersion, description: d.description, severity: d.severity, foundByUserId,
  })))
  return defects.length
}

/** Records that a deliverable was handed to the client and queues the client email. The in-app notice is sent by the caller. */
export async function recordDelivery(args: {
  workspaceId: string; projectId: string; projectName: string; projectNumber: string | null; deliverable: DeliverableRow; publishedByUserId: string; clientUserIds: string[]
}) {
  const { workspaceId, deliverable } = args
  const [delivery] = await db.insert(deliveries).values({
    workspaceId, projectId: args.projectId, deliverableId: deliverable.id, version: deliverable.currentVersion, publishedByUserId: args.publishedByUserId,
  }).returning()
  await db.insert(deliveryEvents).values({ workspaceId, deliveryId: delivery.id, eventType: 'published', actorUserId: args.publishedByUserId, detail: { version: deliverable.currentVersion } })
  const settings = await qualitySettings(workspaceId)
  // If money is still owing on this project the client is told so in the same message; a project that is paid up gets no payment wording at all.
  const owing = await owingOnProject(workspaceId, args.projectId)
  const owingLines = owing.map((o) => `Still to pay: ${moneyText(o.amount, o.currency)} (invoice ${o.invoices.join(', ')})`)
  if (settings.smsClients && args.clientUserIds.length) {
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const balance = owing.length ? ` ${owing.map((o) => moneyText(o.amount, o.currency)).join(' and ')} is still to be paid.` : ''
    await queueClientTexts(workspaceId, args.clientUserIds, `${company?.name ?? 'Your supplier'}: your deliverable "${deliverable.title}" for ${args.projectName} has been sent to your email.${balance}`.slice(0, 320), `sms:delivery:${delivery.id}`)
  }
  if (settings.notifyClientsByEmail && args.clientUserIds.length) {
    const [company] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    const [publisher] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, args.publishedByUserId)).limit(1)
    const when = delivery.publishedAt.toISOString().replace('T', ' ').slice(0, 16)
    const reference = args.projectNumber ? `${args.projectName} (${args.projectNumber})` : args.projectName
    for (const userId of args.clientUserIds) {
      await enqueue({
        workspaceId, kind: 'client_notify', dedupeKey: `client-notify:delivery:${delivery.id}:${userId}`,
        payload: {
          recipientUserIds: [userId], projectId: args.projectId, inApp: false, email: true, deliveryId: delivery.id, eventType: 'email_sent',
          emailSubject: `${company?.name ?? 'Your supplier'}: a delivery is ready for your review`,
          // The delivered file is attached when it is small enough (the job decides); otherwise the contact signs in to the portal to download it. Never a permanent link, never a password.
          attach: { deliverableId: deliverable.id, version: deliverable.currentVersion },
          emailText: [
            `${company?.name ?? 'Your supplier'} has delivered work for your review.`, '',
            `Project: ${reference}`, `Delivery: ${deliverable.title} (version ${deliverable.currentVersion})`, `Delivered: ${when} UTC`,
            `Status: waiting for your review`, ...(owingLines.length ? ['', ...owingLines] : []), '',
            `Contact: ${publisher?.name ?? 'your project contact'} at ${company?.name ?? 'the company'}`,
          ].join('\n'),
        },
      })
    }
  }
  return delivery
}

/** The delivery a client is currently looking at: the latest one for this deliverable. */
export async function currentDelivery(workspaceId: string, deliverableId: string) {
  const [row] = await db.select().from(deliveries).where(and(eq(deliveries.workspaceId, workspaceId), eq(deliveries.deliverableId, deliverableId))).orderBy(desc(deliveries.publishedAt)).limit(1)
  return row ?? null
}

export async function recordDeliveryEvent(workspaceId: string, deliverableId: string, eventType: string, actorUserId: string | null, detail: Record<string, unknown> = {}, oncePerActor = false) {
  const delivery = await currentDelivery(workspaceId, deliverableId)
  if (!delivery) return null
  if (oncePerActor && actorUserId) {
    const [existing] = await db.select({ id: deliveryEvents.id }).from(deliveryEvents).where(and(
      eq(deliveryEvents.deliveryId, delivery.id), eq(deliveryEvents.eventType, eventType), eq(deliveryEvents.actorUserId, actorUserId),
    )).limit(1)
    if (existing) return delivery
  }
  await db.insert(deliveryEvents).values({ workspaceId, deliveryId: delivery.id, eventType, actorUserId, detail })
  return delivery
}

export async function deliveryEventsFor(workspaceId: string, deliveryIds: string[]) {
  if (!deliveryIds.length) return []
  return db.select().from(deliveryEvents).where(and(eq(deliveryEvents.workspaceId, workspaceId), inArray(deliveryEvents.deliveryId, deliveryIds))).orderBy(deliveryEvents.createdAt)
}
