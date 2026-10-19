import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Provider-independent telephony adapters.
 *
 * Every adapter declares only what has been verified against the provider's published
 * documentation. Where a capability is not documented (for example placing a call through the
 * provider's API) it is reported as unavailable, and the application falls back to a dial link
 * plus manual or webhook logging. Nothing here ever pretends that a call was placed.
 *
 * Adding a provider = implement TelephonyAdapter and register it in ADAPTERS.
 */

export type ProviderId = 'quo' | 'callhippo' | 'google_voice' | 'generic_webhook' | 'manual'

export type CallStatus = 'initiated' | 'ringing' | 'in_progress' | 'completed' | 'missed' | 'no_answer' | 'busy' | 'voicemail' | 'failed' | 'cancelled'

export interface NormalizedCallEvent {
  /** Stable id of the delivery or event, used for duplicate protection. */
  eventKey: string
  eventType: string
  providerCallId: string
  direction?: 'inbound' | 'outbound'
  externalNumber?: string | null
  workspaceNumber?: string | null
  status?: CallStatus
  startedAt?: Date | null
  answeredAt?: Date | null
  endedAt?: Date | null
  durationSeconds?: number | null
  recordingUrl?: string | null
}

export interface WebhookRequest {
  rawBody: Buffer
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

export interface AdapterCapabilities {
  /** 'dial_link' opens the user's own softphone or phone app; 'api' = server places the call (none verified yet). */
  clickToCall: 'dial_link' | 'api' | 'none'
  inboundWebhooks: boolean
  webhookAuth: 'hmac_signature' | 'secret_url_only' | 'none'
  recordings: boolean
}

export interface TelephonyAdapter {
  id: ProviderId
  label: string
  capabilities: AdapterCapabilities
  /** 'documented' = payload and signature rules were checked against the provider's public docs. */
  verification: 'documented' | 'partially_documented' | 'not_applicable'
  setupSteps: string[]
  limitations: string[]
  /** Returns true when the request is authentic. Only called when inboundWebhooks is true. */
  verifyWebhook(request: WebhookRequest, secret: string | null, now?: Date): boolean
  parseWebhook(request: WebhookRequest): NormalizedCallEvent[]
  buildDialLink(e164: string): string | null
}

const header = (headers: WebhookRequest['headers'], name: string): string | null => {
  const value = headers[name.toLowerCase()]
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null)
}

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

const asDate = (value: unknown): Date | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const asInt = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

const asText = (value: unknown, max = 200): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null

/** Normalises a phone number to E.164, or null when that cannot be done without guessing a country. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let value = raw.trim().replace(/[\s().-]/g, '')
  if (value.startsWith('00')) value = `+${value.slice(2)}`
  return /^\+[1-9]\d{6,14}$/.test(value) ? value : null
}

const dialLink = (e164: string) => `tel:${e164}`

// ---------------------------------------------------------------- Quo (formerly OpenPhone)
// Verified against quo.com/docs (webhooks, API version 2026-03-30): Standard Webhooks headers
// webhook-id / webhook-timestamp / webhook-signature, HMAC-SHA256 over "{id}.{timestamp}.{rawBody}",
// key = base64 decode of the secret after the "whsec_" prefix, events call.ringing / call.completed /
// call.recording.completed. Placing calls through the API was NOT found in the docs.
const QUO_TOLERANCE_SECONDS = 300

const quoAdapter: TelephonyAdapter = {
  id: 'quo',
  label: 'Quo (formerly OpenPhone)',
  capabilities: { clickToCall: 'dial_link', inboundWebhooks: true, webhookAuth: 'hmac_signature', recordings: true },
  verification: 'documented',
  setupSteps: [
    'In Quo, create a webhook (Settings > Integrations > Webhooks, or through the API) and use the webhook URL shown after you create this connection.',
    'Subscribe to call.ringing, call.completed and call.recording.completed.',
    'Copy the signing secret (starts with whsec_) into this connection exactly as Quo shows it.',
    'Make a test call and confirm it appears in call history.',
  ],
  limitations: [
    'Calls are placed in the Quo app or softphone; the platform records them from webhooks. Server-initiated calls are not available.',
    'Quo recording URLs may expire; treat them as temporary.',
  ],
  verifyWebhook({ rawBody, headers }, secret, now = new Date()) {
    if (!secret?.startsWith('whsec_')) return false
    const id = header(headers, 'webhook-id')
    const timestamp = header(headers, 'webhook-timestamp')
    const signatures = header(headers, 'webhook-signature')
    if (!id || !timestamp || !signatures) return false
    const ts = Number(timestamp)
    if (!Number.isFinite(ts) || Math.abs(now.getTime() / 1000 - ts) > QUO_TOLERANCE_SECONDS) return false
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
    const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest('base64')
    return signatures.split(' ').some((entry) => {
      const [version, value] = entry.split(',')
      return version === 'v1' && !!value && safeEqual(value, expected)
    })
  },
  parseWebhook({ headers, body }) {
    const event = body as { id?: unknown; type?: unknown; data?: { resource?: Record<string, unknown>; context?: Record<string, unknown> } }
    const type = asText(event?.type)
    if (!type?.startsWith('call.')) return []
    const resource = event.data?.resource ?? {}
    const callId = asText(resource.id)
    if (!callId) return []
    const participants = (event.data?.context?.participants ?? {}) as { workspace?: unknown; external?: unknown }
    const first = (v: unknown) => (Array.isArray(v) ? normalizePhone(v[0]) : null)
    const direction = resource.direction === 'incoming' ? 'inbound' : resource.direction === 'outgoing' ? 'outbound' : undefined
    const answeredAt = asDate(resource.answeredAt)
    let status: CallStatus | undefined
    if (type === 'call.ringing') status = 'ringing'
    else if (type === 'call.completed') status = answeredAt || resource.status === 'answered' ? 'completed' : 'missed'
    const recordings = Array.isArray(resource.recordings) ? (resource.recordings as Array<Record<string, unknown>>) : []
    return [{
      // webhook-id is stable across retries of one delivery; fall back to the event id.
      eventKey: header(headers, 'webhook-id') ?? asText(event.id) ?? `${type}:${callId}`,
      eventType: type,
      providerCallId: callId,
      direction,
      externalNumber: first(participants.external),
      workspaceNumber: first(participants.workspace),
      status,
      startedAt: asDate(resource.createdAt),
      answeredAt,
      endedAt: asDate(resource.completedAt),
      durationSeconds: asInt(resource.duration),
      recordingUrl: asText(recordings[0]?.url, 2000),
    }]
  },
  buildDialLink: dialLink,
}

// ---------------------------------------------------------------- CallHippo
// Help-centre documentation shows a "Call Status" webhook posting JSON with fields such as
// from, to, callType, duration, status, callSid, startTime, endTime and recordingUrl. No request
// signature is documented, so authenticity rests on the secret, unguessable webhook URL only.
// Click-to-call through CallHippo's API could not be confirmed, so it is not offered.
const callhippoAdapter: TelephonyAdapter = {
  id: 'callhippo',
  label: 'CallHippo',
  capabilities: { clickToCall: 'dial_link', inboundWebhooks: true, webhookAuth: 'secret_url_only', recordings: true },
  verification: 'partially_documented',
  setupSteps: [
    'In CallHippo, open Integrations > Webhook and paste the webhook URL shown after you create this connection.',
    'Enable Call Status (and Calling Activity if you want call logs).',
    'Make a test call and confirm it appears in call history.',
    'Field names were taken from CallHippo help pages; confirm them with a real delivery before relying on this connection.',
  ],
  limitations: [
    'CallHippo documents no webhook signature, so anyone holding the webhook URL could post events. Keep the URL secret and rotate it if exposed.',
    'Calls are placed in the CallHippo app or dialer; server-initiated calls are not available.',
  ],
  verifyWebhook: () => true, // authenticity is the unguessable URL token, checked before the adapter is reached
  parseWebhook({ body }) {
    const payload = body as Record<string, unknown>
    const callId = asText(payload?.callSid) ?? asText(payload?.callId)
    if (!callId) return []
    const callType = String(payload.callType ?? '').toLowerCase()
    const direction = callType.includes('incoming') || callType.includes('inbound') ? 'inbound'
      : callType.includes('outgoing') || callType.includes('outbound') ? 'outbound' : undefined
    const raw = String(payload.status ?? '').toLowerCase()
    const status: CallStatus | undefined =
      /miss/.test(raw) ? 'missed' : /no.?answer/.test(raw) ? 'no_answer' : /busy/.test(raw) ? 'busy'
        : /voicemail/.test(raw) ? 'voicemail' : /fail/.test(raw) ? 'failed' : /cancel/.test(raw) ? 'cancelled'
          : /ring/.test(raw) ? 'ringing' : /(complet|ended|hangup)/.test(raw) ? 'completed'
            : /(progress|connected|answer)/.test(raw) ? 'in_progress' : undefined
    const remote = direction === 'inbound' ? payload.from : payload.to
    const local = direction === 'inbound' ? payload.to : payload.from
    const endedAt = asDate(payload.endTime)
    return [{
      eventKey: `${callId}:${raw || 'event'}:${endedAt?.toISOString() ?? ''}`,
      eventType: `call.${raw || 'update'}`,
      providerCallId: callId,
      direction,
      externalNumber: normalizePhone(remote),
      workspaceNumber: normalizePhone(local),
      status,
      startedAt: asDate(payload.startTime),
      endedAt,
      durationSeconds: asInt(payload.duration),
      recordingUrl: asText(payload.recordingUrl, 2000),
    }]
  },
  buildDialLink: dialLink,
}

// ---------------------------------------------------------------- Google Voice
// Google publishes no public API for placing calls, receiving call events or reading call logs
// (the Workspace Admin SDK only provisions users and numbers). It is therefore a manual-logging
// provider: the dial link opens the user's phone or the Google Voice app and the salesperson
// records the outcome by hand.
const googleVoiceAdapter: TelephonyAdapter = {
  id: 'google_voice',
  label: 'Google Voice',
  capabilities: { clickToCall: 'dial_link', inboundWebhooks: false, webhookAuth: 'none', recordings: false },
  verification: 'not_applicable',
  setupSteps: [
    'No server connection is possible. Use Dial to open your phone or the Google Voice app, then log the call outcome here.',
  ],
  limitations: [
    'Google does not offer a public API for calls or call history, so calls are never recorded automatically and recordings are not available.',
    'Unofficial libraries exist but can break without notice and may violate Google terms, so they are not used.',
  ],
  verifyWebhook: () => false,
  parseWebhook: () => [],
  buildDialLink: dialLink,
}

// ---------------------------------------------------------------- Generic webhook (any other provider)
// A documented JSON contract so any provider (or our own middleware) can feed calls in.
// Optional signature: header x-signature-sha256 = hex HMAC-SHA256(rawBody, secret).
const genericAdapter: TelephonyAdapter = {
  id: 'generic_webhook',
  label: 'Custom / other provider (generic webhook)',
  capabilities: { clickToCall: 'dial_link', inboundWebhooks: true, webhookAuth: 'hmac_signature', recordings: true },
  verification: 'documented',
  setupSteps: [
    'POST JSON to the webhook URL shown after you create this connection: { "eventId", "callId", "direction": "inbound|outbound", "from", "to", "status", "startedAt", "answeredAt", "endedAt", "durationSeconds", "recordingUrl" }.',
    'Numbers must be E.164 (+15551234567). status is one of ringing, in_progress, completed, missed, no_answer, busy, voicemail, failed, cancelled.',
    'Set a signing secret and send header x-signature-sha256 = hex HMAC-SHA256 of the raw body. Without a secret, only the secret URL protects the endpoint.',
  ],
  limitations: ['Only as trustworthy as the system that sends it. Use a signing secret.'],
  verifyWebhook({ rawBody, headers }, secret) {
    if (!secret) return true // URL-token-only mode; the connection list reports this as a weaker setup
    const provided = header(headers, 'x-signature-sha256')
    if (!provided) return false
    return safeEqual(provided, createHmac('sha256', secret).update(rawBody).digest('hex'))
  },
  parseWebhook({ body }) {
    const payload = body as Record<string, unknown>
    const callId = asText(payload?.callId)
    if (!callId) return []
    const statuses: CallStatus[] = ['initiated', 'ringing', 'in_progress', 'completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled']
    const status = statuses.find((s) => s === payload.status)
    const direction = payload.direction === 'inbound' || payload.direction === 'outbound' ? payload.direction : undefined
    const remote = direction === 'inbound' ? payload.from : payload.to
    const local = direction === 'inbound' ? payload.to : payload.from
    return [{
      eventKey: asText(payload.eventId) ?? `${callId}:${String(payload.status ?? '')}:${String(payload.endedAt ?? '')}`,
      eventType: `call.${status ?? 'update'}`,
      providerCallId: callId,
      direction,
      externalNumber: normalizePhone(remote),
      workspaceNumber: normalizePhone(local),
      status,
      startedAt: asDate(payload.startedAt),
      answeredAt: asDate(payload.answeredAt),
      endedAt: asDate(payload.endedAt),
      durationSeconds: asInt(payload.durationSeconds),
      recordingUrl: asText(payload.recordingUrl, 2000),
    }]
  },
  buildDialLink: dialLink,
}

const manualAdapter: TelephonyAdapter = {
  id: 'manual',
  label: 'Manual logging (no provider)',
  capabilities: { clickToCall: 'dial_link', inboundWebhooks: false, webhookAuth: 'none', recordings: false },
  verification: 'not_applicable',
  setupSteps: ['Nothing to connect. Dial from any phone and log the outcome here.'],
  limitations: ['No automatic call capture.'],
  verifyWebhook: () => false,
  parseWebhook: () => [],
  buildDialLink: dialLink,
}

export const ADAPTERS: Record<ProviderId, TelephonyAdapter> = {
  quo: quoAdapter,
  callhippo: callhippoAdapter,
  google_voice: googleVoiceAdapter,
  generic_webhook: genericAdapter,
  manual: manualAdapter,
}

export const PROVIDER_IDS = Object.keys(ADAPTERS) as ProviderId[]
export const getAdapter = (id: string): TelephonyAdapter | null =>
  (PROVIDER_IDS as string[]).includes(id) ? ADAPTERS[id as ProviderId] : null
