import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import {
  memberships, salesActivities, salesLeads, telephonyCalls, telephonyConnections, telephonyDoNotCall, telephonyWebhookEvents,
} from '../db/app-schema'
import { ADAPTERS, getAdapter, normalizePhone, PROVIDER_IDS } from './adapters'
import type { CallStatus, NormalizedCallEvent } from './adapters'
import { decryptSecret, encryptSecret, hashToken, newWebhookToken, secretStorageAvailable } from './crypto'

/** Authenticated telephony API, mounted at /api/telephony. */
export const telephonyRoutes = Router()
/** Public provider webhook receiver, mounted at /api/telephony-webhooks (no session; token + signature). */
export const telephonyWebhookRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CALL_STATUSES: readonly CallStatus[] = ['initiated', 'ringing', 'in_progress', 'completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled']
const DISPOSITIONS = ['connected', 'interested', 'callback_requested', 'not_interested', 'no_answer', 'voicemail', 'wrong_number', 'do_not_call', 'other'] as const
// Terminal states are never downgraded by a late or out-of-order "ringing" event.
const FINAL: readonly CallStatus[] = ['completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled']

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

type Permission = 'sales.view' | 'sales.manage' | 'integrations.manage'

function workspaceIdFrom(req: Request): string {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId
    : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const id = raw.trim()
  if (!id) throw new HttpError(400, 'workspaceId is required')
  if (!UUID.test(id)) throw new HttpError(403, 'Active workspace membership required')
  return id
}

async function authorize(req: Request, permission: Permission) {
  const workspaceId = workspaceIdFrom(req)
  const context = await resolveAuthorizationContext(req, workspaceId)
  assertPermission(context, permission)
  return { workspaceId, context, canSeeAll: context.permissions.includes('sales.calls.view_all') }
}

function errorResponse(res: Response, error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string }
  const message = err?.message ?? ''
  if (message === 'Authentication required') return res.status(401).json({ error: message })
  if (message.startsWith('Permission denied') || message === 'Active workspace membership required' ||
      message === 'No active RBAC role is assigned to this workspace membership') {
    return res.status(403).json({ error: message })
  }
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: message })
  return res.status(500).json({ error: fallback })
}

const idParam = (value: unknown, label: string) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(id)) throw new HttpError(404, label)
  return id
}

function text(value: unknown, label: string, max: number, required = false): string | null {
  if (value == null || value === '') {
    if (required) throw new HttpError(400, `${label} is required`)
    return null
  }
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text`)
  const result = value.trim()
  if (!result) {
    if (required) throw new HttpError(400, `${label} is required`)
    return null
  }
  if (result.length > max) throw new HttpError(400, `${label} is too long`)
  return result
}

function dateValue(value: unknown, label: string): Date | null {
  if (value == null || value === '') return null
  const date = typeof value === 'string' ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, `${label} must be a valid date`)
  return date
}

function phoneValue(value: unknown, label: string): string {
  const phone = normalizePhone(value)
  if (!phone) throw new HttpError(400, `${label} must be an international number such as +15551234567`)
  return phone
}

function publicConnection(row: typeof telephonyConnections.$inferSelect) {
  const adapter = getAdapter(row.provider)
  return {
    id: row.id,
    provider: row.provider,
    providerLabel: adapter?.label ?? row.provider,
    label: row.label,
    status: row.status,
    hasSigningSecret: Boolean(row.webhookSecretEncrypted),
    defaultOwnerUserId: row.defaultOwnerUserId,
    lastWebhookAt: row.lastWebhookAt,
    lastWebhookError: row.lastWebhookError,
    createdAt: row.createdAt,
    // Honest connection state: "active" only means configured; lastWebhookAt proves traffic was verified.
    verifiedTraffic: Boolean(row.lastWebhookAt) && !row.lastWebhookError,
  }
}

function webhookUrl(req: Request, token: string) {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '')
  return `${base}/api/telephony-webhooks/${token}`
}

async function isDoNotCall(workspaceId: string, e164: string) {
  const [row] = await db.select({ id: telephonyDoNotCall.id }).from(telephonyDoNotCall)
    .where(and(eq(telephonyDoNotCall.workspaceId, workspaceId), eq(telephonyDoNotCall.phoneE164, e164))).limit(1)
  return Boolean(row)
}

// -------------------------------------------------------------------------- providers

telephonyRoutes.get('/providers', async (req, res) => {
  try {
    await authorize(req, 'sales.view')
    res.json({
      secretStorageAvailable: secretStorageAvailable(),
      providers: PROVIDER_IDS.map((id) => {
        const a = ADAPTERS[id]
        return { id, label: a.label, capabilities: a.capabilities, verification: a.verification, setupSteps: a.setupSteps, limitations: a.limitations }
      }),
    })
  } catch (error) { return errorResponse(res, error, 'Could not load providers') }
})

// -------------------------------------------------------------------------- connections

telephonyRoutes.get('/connections', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'integrations.manage')
    const rows = await db.select().from(telephonyConnections)
      .where(eq(telephonyConnections.workspaceId, workspaceId)).orderBy(desc(telephonyConnections.createdAt))
    res.json({ connections: rows.map(publicConnection) })
  } catch (error) { return errorResponse(res, error, 'Could not load connections') }
})

telephonyRoutes.post('/connections', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'integrations.manage')
    const provider = text(req.body?.provider, 'provider', 40, true)!
    const adapter = getAdapter(provider)
    if (!adapter) throw new HttpError(400, 'Unsupported telephony provider')
    const label = text(req.body?.label, 'label', 80) ?? adapter.label
    const secret = text(req.body?.signingSecret, 'signingSecret', 500)
    if (secret && !secretStorageAvailable()) {
      throw new HttpError(503, 'Secret storage is not configured on the server (INTEGRATION_ENCRYPTION_KEY)')
    }
    if (provider === 'quo' && !secret?.startsWith('whsec_')) {
      throw new HttpError(400, 'Quo requires its signing secret (starts with whsec_)')
    }
    const defaultOwnerUserId = text(req.body?.defaultOwnerUserId, 'defaultOwnerUserId', 100)
    if (defaultOwnerUserId) {
      const [member] = await db.select({ role: memberships.role }).from(memberships).where(and(
        eq(memberships.workspaceId, workspaceId), eq(memberships.userId, defaultOwnerUserId), eq(memberships.status, 'active'),
      )).limit(1)
      if (!member || member.role === 'client') throw new HttpError(400, 'defaultOwnerUserId must be an active internal member')
    }
    const token = newWebhookToken()
    const [row] = await db.insert(telephonyConnections).values({
      workspaceId,
      provider,
      label,
      status: adapter.capabilities.inboundWebhooks ? 'active' : 'active',
      webhookTokenHash: hashToken(token),
      webhookSecretEncrypted: secret ? encryptSecret(secret) : null,
      defaultOwnerUserId,
      createdByUserId: context.userId,
    }).returning()
    await recordAudit(req, {
      workspaceId, action: 'telephony.connection.create', entityType: 'telephony_connection', entityId: row.id,
      after: { provider, label, hasSigningSecret: Boolean(secret) },
    })
    // The webhook URL contains the secret token and is shown only now; it cannot be recovered later.
    res.status(201).json({
      connection: publicConnection(row),
      webhookUrl: adapter.capabilities.inboundWebhooks ? webhookUrl(req, token) : null,
      webhookUrlShownOnce: true,
    })
  } catch (error) { return errorResponse(res, error, 'Could not create the connection') }
})

async function ownedConnection(workspaceId: string, id: string) {
  const [row] = await db.select().from(telephonyConnections)
    .where(and(eq(telephonyConnections.workspaceId, workspaceId), eq(telephonyConnections.id, id))).limit(1)
  if (!row) throw new HttpError(404, 'Connection not found')
  return row
}

telephonyRoutes.patch('/connections/:id', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'integrations.manage')
    const existing = await ownedConnection(workspaceId, idParam(req.params.id, 'Connection not found'))
    const updates: Partial<typeof telephonyConnections.$inferInsert> = { updatedAt: new Date() }
    if (req.body?.label !== undefined) updates.label = text(req.body.label, 'label', 80, true)!
    if (req.body?.status !== undefined) {
      if (req.body.status !== 'active' && req.body.status !== 'disabled') throw new HttpError(400, 'status must be active or disabled')
      updates.status = req.body.status
    }
    if (req.body?.signingSecret !== undefined) {
      const secret = text(req.body.signingSecret, 'signingSecret', 500, true)!
      if (!secretStorageAvailable()) throw new HttpError(503, 'Secret storage is not configured on the server (INTEGRATION_ENCRYPTION_KEY)')
      if (existing.provider === 'quo' && !secret.startsWith('whsec_')) throw new HttpError(400, 'Quo requires its signing secret (starts with whsec_)')
      updates.webhookSecretEncrypted = encryptSecret(secret)
    }
    if (Object.keys(updates).length === 1) throw new HttpError(400, 'Nothing to update')
    const [row] = await db.update(telephonyConnections).set(updates)
      .where(and(eq(telephonyConnections.id, existing.id), eq(telephonyConnections.workspaceId, workspaceId))).returning()
    await recordAudit(req, {
      workspaceId, action: 'telephony.connection.update', entityType: 'telephony_connection', entityId: existing.id,
      before: { label: existing.label, status: existing.status },
      after: { label: row.label, status: row.status, signingSecretChanged: req.body?.signingSecret !== undefined },
    })
    res.json({ connection: publicConnection(row) })
  } catch (error) { return errorResponse(res, error, 'Could not update the connection') }
})

// Rotating invalidates the previous URL immediately; use it if the webhook URL leaked.
telephonyRoutes.post('/connections/:id/rotate-url', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'integrations.manage')
    const existing = await ownedConnection(workspaceId, idParam(req.params.id, 'Connection not found'))
    const adapter = getAdapter(existing.provider)
    if (!adapter?.capabilities.inboundWebhooks) throw new HttpError(400, 'This provider has no webhook')
    const token = newWebhookToken()
    await db.update(telephonyConnections).set({ webhookTokenHash: hashToken(token), updatedAt: new Date() })
      .where(and(eq(telephonyConnections.id, existing.id), eq(telephonyConnections.workspaceId, workspaceId)))
    await recordAudit(req, { workspaceId, action: 'telephony.connection.rotate_url', entityType: 'telephony_connection', entityId: existing.id })
    res.json({ webhookUrl: webhookUrl(req, token), webhookUrlShownOnce: true })
  } catch (error) { return errorResponse(res, error, 'Could not rotate the webhook URL') }
})

// -------------------------------------------------------------------------- calls

type CallRow = typeof telephonyCalls.$inferSelect

function publicCall(row: CallRow, viewerUserId: string, canSeeAll: boolean) {
  const mayHear = canSeeAll || row.ownerUserId === viewerUserId
  return { ...row, recordingUrl: mayHear ? row.recordingUrl : null, errorDetail: mayHear ? row.errorDetail : null }
}

async function leadFor(workspaceId: string, leadId: string) {
  const [lead] = await db.select().from(salesLeads)
    .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId), isNull(salesLeads.mergedIntoLeadId))).limit(1)
  if (!lead) throw new HttpError(404, 'Lead not found')
  return lead
}

// Click-to-call: records the attempt and hands back a dial link for the user's own phone/softphone.
// No provider API is called, so the call is only "initiated" until a webhook or the user logs the outcome.
telephonyRoutes.post('/calls/dial', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const leadId = req.body?.leadId ? idParam(req.body.leadId, 'Lead not found') : null
    const lead = leadId ? await leadFor(workspaceId, leadId) : null
    // Dialing a lead uses its saved number unless the caller supplies another one.
    const toNumber = req.body?.toNumber ? phoneValue(req.body.toNumber, 'toNumber') : lead?.phone
    if (!toNumber) throw new HttpError(400, 'toNumber is required because the lead has no phone number')
    if (await isDoNotCall(workspaceId, toNumber)) throw new HttpError(409, 'This number is on the do-not-call list')
    const connection = req.body?.connectionId
      ? await ownedConnection(workspaceId, idParam(req.body.connectionId, 'Connection not found'))
      : null
    if (connection && connection.status !== 'active') throw new HttpError(409, 'This connection is disabled')
    const provider = connection?.provider ?? 'manual'
    const adapter = getAdapter(provider)!
    const [call] = await db.insert(telephonyCalls).values({
      workspaceId, connectionId: connection?.id ?? null, leadId, ownerUserId: context.userId, provider,
      direction: 'outbound', toNumber, externalNumber: toNumber, status: 'initiated', source: 'dial_link', startedAt: new Date(),
    }).returning()
    await recordAudit(req, { workspaceId, action: 'telephony.call.dial', entityType: 'telephony_call', entityId: call.id, after: { leadId, provider } })
    res.status(201).json({
      call: publicCall(call, context.userId, true),
      dialLink: adapter.buildDialLink(toNumber),
      mode: 'dial_link',
      notice: 'Call not placed by the server. Open the dial link on your phone or softphone; the outcome is recorded by the provider webhook or by you.',
    })
  } catch (error) { return errorResponse(res, error, 'Could not start the call') }
})

// Manual call log (Google Voice, any phone, or correcting a missing webhook).
telephonyRoutes.post('/calls', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const direction = req.body?.direction
    if (direction !== 'inbound' && direction !== 'outbound') throw new HttpError(400, 'direction must be inbound or outbound')
    const externalNumber = phoneValue(req.body?.externalNumber, 'externalNumber')
    const status = req.body?.status
    if (!CALL_STATUSES.includes(status)) throw new HttpError(400, 'Invalid status')
    if (!FINAL.includes(status)) throw new HttpError(400, 'A logged call must have a final status')
    const disposition = req.body?.disposition ?? null
    if (disposition !== null && !DISPOSITIONS.includes(disposition)) throw new HttpError(400, 'Invalid disposition')
    const startedAt = dateValue(req.body?.startedAt, 'startedAt') ?? new Date()
    if (startedAt.getTime() > Date.now() + 5 * 60_000) throw new HttpError(400, 'startedAt cannot be in the future')
    const durationRaw = req.body?.durationSeconds
    const durationSeconds = durationRaw == null || durationRaw === '' ? null : Number(durationRaw)
    if (durationSeconds !== null && (!Number.isInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 86_400)) {
      throw new HttpError(400, 'durationSeconds must be a whole number between 0 and 86400')
    }
    if (status !== 'completed' && durationSeconds) throw new HttpError(400, 'Only a completed call can have a duration')
    const notes = text(req.body?.notes, 'notes', 4000)
    const followUpAt = dateValue(req.body?.followUpAt, 'followUpAt')
    if (followUpAt && followUpAt.getTime() <= Date.now()) throw new HttpError(400, 'followUpAt must be in the future')
    const leadId = req.body?.leadId ? idParam(req.body.leadId, 'Lead not found') : null
    if (leadId) await leadFor(workspaceId, leadId)
    const endedAt = durationSeconds ? new Date(startedAt.getTime() + durationSeconds * 1000) : startedAt

    const call = await db.transaction(async (tx: any) => {
      const [created] = await tx.insert(telephonyCalls).values({
        workspaceId, leadId, ownerUserId: context.userId, provider: 'manual', direction,
        fromNumber: direction === 'inbound' ? externalNumber : null, toNumber: direction === 'outbound' ? externalNumber : null,
        externalNumber, status, source: 'manual', startedAt, endedAt, durationSeconds, disposition, notes,
      }).returning()
      if (leadId) {
        // The lead timeline reuses the existing activity record so managers see calls where they already look.
        await tx.insert(salesActivities).values({
          workspaceId, leadId, ownerUserId: context.userId, activityType: 'call',
          subject: `${direction === 'inbound' ? 'Inbound' : 'Outbound'} call (${status.replace('_', ' ')})`,
          notes, completedAt: startedAt, outcome: disposition,
        })
        if (followUpAt) {
          await tx.update(salesLeads).set({ nextFollowUpAt: followUpAt, updatedAt: new Date() })
            .where(and(eq(salesLeads.workspaceId, workspaceId), eq(salesLeads.id, leadId)))
        }
      }
      if (disposition === 'do_not_call') {
        await tx.insert(telephonyDoNotCall).values({ workspaceId, phoneE164: externalNumber, reason: 'Marked during call', addedByUserId: context.userId })
          .onConflictDoNothing()
      }
      return created
    })
    await recordAudit(req, { workspaceId, action: 'telephony.call.log', entityType: 'telephony_call', entityId: call.id, after: { leadId, status, disposition } })
    res.status(201).json({ call: publicCall(call, context.userId, true) })
  } catch (error) { return errorResponse(res, error, 'Could not log the call') }
})

telephonyRoutes.get('/calls', async (req, res) => {
  try {
    const { workspaceId, context, canSeeAll } = await authorize(req, 'sales.view')
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
    const offset = Math.max(Number(req.query.offset) || 0, 0)
    const conditions = [eq(telephonyCalls.workspaceId, workspaceId)]
    // Salespeople see their own calls; the full history needs sales.calls.view_all.
    if (!canSeeAll) conditions.push(eq(telephonyCalls.ownerUserId, context.userId))
    if (typeof req.query.leadId === 'string' && req.query.leadId) conditions.push(eq(telephonyCalls.leadId, idParam(req.query.leadId, 'Lead not found')))
    const rows = await db.select().from(telephonyCalls).where(and(...conditions))
      .orderBy(desc(sql`coalesce(${telephonyCalls.startedAt}, ${telephonyCalls.createdAt})`)).limit(limit).offset(offset)
    res.json({ calls: rows.map((row: CallRow) => publicCall(row, context.userId, canSeeAll)), canSeeAll })
  } catch (error) { return errorResponse(res, error, 'Could not load calls') }
})

// Add notes, a disposition or a corrected status to a call you own (managers with view_all may too).
telephonyRoutes.patch('/calls/:id', async (req, res) => {
  try {
    const { workspaceId, context, canSeeAll } = await authorize(req, 'sales.manage')
    const id = idParam(req.params.id, 'Call not found')
    const [existing] = await db.select().from(telephonyCalls)
      .where(and(eq(telephonyCalls.workspaceId, workspaceId), eq(telephonyCalls.id, id))).limit(1)
    if (!existing || (!canSeeAll && existing.ownerUserId !== context.userId)) throw new HttpError(404, 'Call not found')
    const updates: Partial<typeof telephonyCalls.$inferInsert> = { updatedAt: new Date() }
    if (req.body?.notes !== undefined) updates.notes = text(req.body.notes, 'notes', 4000)
    if (req.body?.disposition !== undefined) {
      if (req.body.disposition !== null && !DISPOSITIONS.includes(req.body.disposition)) throw new HttpError(400, 'Invalid disposition')
      updates.disposition = req.body.disposition
    }
    if (req.body?.status !== undefined) {
      // Only a call the system has not already finalised from provider data can be settled by hand.
      if (!CALL_STATUSES.includes(req.body.status) || !FINAL.includes(req.body.status)) throw new HttpError(400, 'Invalid status')
      if (existing.source === 'webhook' && FINAL.includes(existing.status as CallStatus)) throw new HttpError(409, 'Provider-recorded outcomes cannot be edited')
      updates.status = req.body.status
    }
    if (Object.keys(updates).length === 1) throw new HttpError(400, 'Nothing to update')
    const [row] = await db.update(telephonyCalls).set(updates)
      .where(and(eq(telephonyCalls.id, id), eq(telephonyCalls.workspaceId, workspaceId))).returning()
    if (row.disposition === 'do_not_call' && row.externalNumber) {
      await db.insert(telephonyDoNotCall).values({ workspaceId, phoneE164: row.externalNumber, reason: 'Marked during call', addedByUserId: context.userId }).onConflictDoNothing()
    }
    await recordAudit(req, {
      workspaceId, action: 'telephony.call.update', entityType: 'telephony_call', entityId: id,
      before: { status: existing.status, disposition: existing.disposition }, after: { status: row.status, disposition: row.disposition },
    })
    res.json({ call: publicCall(row, context.userId, canSeeAll) })
  } catch (error) { return errorResponse(res, error, 'Could not update the call') }
})

// -------------------------------------------------------------------------- do-not-call

telephonyRoutes.get('/do-not-call', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'sales.view')
    const rows = await db.select().from(telephonyDoNotCall)
      .where(eq(telephonyDoNotCall.workspaceId, workspaceId)).orderBy(desc(telephonyDoNotCall.createdAt)).limit(500)
    res.json({ numbers: rows })
  } catch (error) { return errorResponse(res, error, 'Could not load the do-not-call list') }
})

telephonyRoutes.post('/do-not-call', async (req, res) => {
  try {
    const { workspaceId, context } = await authorize(req, 'sales.manage')
    const phoneE164 = phoneValue(req.body?.phone, 'phone')
    const reason = text(req.body?.reason, 'reason', 300)
    const [row] = await db.insert(telephonyDoNotCall).values({ workspaceId, phoneE164, reason, addedByUserId: context.userId })
      .onConflictDoNothing().returning()
    if (!row) throw new HttpError(409, 'This number is already on the list')
    await recordAudit(req, { workspaceId, action: 'telephony.dnc.add', entityType: 'telephony_dnc', entityId: row.id, after: { phoneE164, reason } })
    res.status(201).json({ entry: row })
  } catch (error) { return errorResponse(res, error, 'Could not add the number') }
})

// Removing a number reverses a compliance restriction, so it needs the stronger permission.
telephonyRoutes.delete('/do-not-call/:id', async (req, res) => {
  try {
    const { workspaceId } = await authorize(req, 'integrations.manage')
    const id = idParam(req.params.id, 'Entry not found')
    const [row] = await db.delete(telephonyDoNotCall)
      .where(and(eq(telephonyDoNotCall.workspaceId, workspaceId), eq(telephonyDoNotCall.id, id))).returning()
    if (!row) throw new HttpError(404, 'Entry not found')
    await recordAudit(req, { workspaceId, action: 'telephony.dnc.remove', entityType: 'telephony_dnc', entityId: id, before: { phoneE164: row.phoneE164 } })
    res.json({ ok: true })
  } catch (error) { return errorResponse(res, error, 'Could not remove the number') }
})

// -------------------------------------------------------------------------- webhook receiver

async function applyEvent(tx: any, connection: typeof telephonyConnections.$inferSelect, event: NormalizedCallEvent) {
  const inserted = await tx.insert(telephonyWebhookEvents).values({
    workspaceId: connection.workspaceId, connectionId: connection.id, eventKey: event.eventKey, eventType: event.eventType,
  }).onConflictDoNothing().returning({ id: telephonyWebhookEvents.id })
  if (!inserted.length) return 'duplicate' as const

  // Serialise concurrent events for one call so ringing/completed arriving together cannot interleave.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${connection.id + ':' + event.providerCallId}))`)
  const [existing] = await tx.select().from(telephonyCalls).where(and(
    eq(telephonyCalls.workspaceId, connection.workspaceId),
    eq(telephonyCalls.provider, connection.provider),
    eq(telephonyCalls.providerCallId, event.providerCallId),
  )).limit(1)

  const direction = event.direction ?? existing?.direction ?? 'inbound'
  const finalExisting = existing && FINAL.includes(existing.status as CallStatus)
  const nextStatus = event.status && !(finalExisting && !FINAL.includes(event.status)) ? event.status : existing?.status ?? event.status ?? 'ringing'
  const externalNumber = event.externalNumber ?? existing?.externalNumber ?? null

  // Link to a lead by its saved phone number (exact E.164), else through a number already attached to a call on a lead.
  let leadId: string | null = existing?.leadId ?? null
  let ownerUserId: string | null = existing?.ownerUserId ?? null
  if (!leadId && externalNumber) {
    const matches = await tx.select({ id: salesLeads.id, ownerUserId: salesLeads.ownerUserId }).from(salesLeads).where(and(
      eq(salesLeads.workspaceId, connection.workspaceId), eq(salesLeads.phone, externalNumber), isNull(salesLeads.mergedIntoLeadId),
    )).limit(2)
    // Only an unambiguous match is used; two leads sharing a number are left for a person to resolve.
    if (matches.length === 1) { leadId = matches[0].id; ownerUserId = matches[0].ownerUserId }
  }
  if (!leadId && externalNumber) {
    const [prior] = await tx.select({ leadId: telephonyCalls.leadId, ownerUserId: telephonyCalls.ownerUserId }).from(telephonyCalls).where(and(
      eq(telephonyCalls.workspaceId, connection.workspaceId),
      eq(telephonyCalls.externalNumber, externalNumber),
      sql`${telephonyCalls.leadId} is not null`,
    )).orderBy(desc(telephonyCalls.createdAt)).limit(1)
    if (prior) { leadId = prior.leadId; ownerUserId = ownerUserId ?? prior.ownerUserId }
  }
  ownerUserId = ownerUserId ?? connection.defaultOwnerUserId

  const values = {
    leadId, ownerUserId, direction, externalNumber, status: nextStatus,
    fromNumber: direction === 'inbound' ? externalNumber : event.workspaceNumber ?? existing?.fromNumber ?? null,
    toNumber: direction === 'outbound' ? externalNumber : event.workspaceNumber ?? existing?.toNumber ?? null,
    startedAt: existing?.startedAt ?? event.startedAt ?? null,
    answeredAt: event.answeredAt ?? existing?.answeredAt ?? null,
    endedAt: event.endedAt ?? existing?.endedAt ?? null,
    durationSeconds: event.durationSeconds ?? existing?.durationSeconds ?? null,
    recordingUrl: event.recordingUrl ?? existing?.recordingUrl ?? null,
    updatedAt: new Date(),
  }
  if (existing) await tx.update(telephonyCalls).set(values).where(eq(telephonyCalls.id, existing.id))
  else await tx.insert(telephonyCalls).values({
    workspaceId: connection.workspaceId, connectionId: connection.id, provider: connection.provider,
    providerCallId: event.providerCallId, source: 'webhook', ...values,
  })
  return 'applied' as const
}

// Public endpoint: the secret URL token selects the connection, then the provider signature (when the
// provider has one) authenticates the body. Unknown tokens always get the same 404.
telephonyWebhookRoutes.post('/:token', async (req, res) => {
  const token = typeof req.params.token === 'string' ? req.params.token : ''
  const [connection] = token.length >= 20 && token.length <= 100
    ? await db.select().from(telephonyConnections).where(eq(telephonyConnections.webhookTokenHash, hashToken(token))).limit(1)
    : []
  if (!connection) return res.status(404).json({ error: 'Not found' })
  if (connection.status !== 'active') return res.status(410).json({ error: 'Connection disabled' })

  const adapter = getAdapter(connection.provider)
  if (!adapter?.capabilities.inboundWebhooks) return res.status(404).json({ error: 'Not found' })
  const rawBody: Buffer = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0)
  const request = { rawBody, headers: req.headers, body: req.body }

  let secret: string | null = null
  if (connection.webhookSecretEncrypted) {
    try { secret = decryptSecret(connection.webhookSecretEncrypted) } catch {
      await db.update(telephonyConnections).set({ lastWebhookError: 'Signing secret cannot be decrypted' }).where(eq(telephonyConnections.id, connection.id))
      return res.status(503).json({ error: 'Connection misconfigured' })
    }
  }
  if (!adapter.verifyWebhook(request, secret)) {
    await db.update(telephonyConnections).set({ lastWebhookError: 'Rejected delivery with an invalid signature', updatedAt: new Date() })
      .where(eq(telephonyConnections.id, connection.id))
    return res.status(401).json({ error: 'Invalid signature' })
  }

  try {
    const events = adapter.parseWebhook(request)
    // One transaction per delivery: a failure rolls back the dedup keys too, so the provider's retry is processed.
    const results: string[] = await db.transaction(async (tx: any) => {
      const out: string[] = []
      for (const event of events) out.push(await applyEvent(tx, connection, event))
      return out
    })
    await db.update(telephonyConnections).set({ lastWebhookAt: new Date(), lastWebhookError: null })
      .where(eq(telephonyConnections.id, connection.id))
    return res.json({ received: events.length, applied: results.filter((r) => r === 'applied').length, duplicates: results.filter((r) => r === 'duplicate').length })
  } catch (error) {
    console.error('[telephony] webhook processing failed:', error instanceof Error ? error.message : error)
    await db.update(telephonyConnections).set({ lastWebhookError: 'Last delivery failed to process', updatedAt: new Date() })
      .where(eq(telephonyConnections.id, connection.id))
    return res.status(500).json({ error: 'Could not process the event' })
  }
})
