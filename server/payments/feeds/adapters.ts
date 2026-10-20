import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import Stripe from 'stripe'

/**
 * What each provider can do for us, and how we know a webhook really came from it.
 *
 *  - stripe:           native webhook, verified with Stripe's own library (signature + 5 minute tolerance).          Status: built to Stripe's docs, tested with signed simulated events.
 *  - airwallex:        native webhook. HMAC-SHA256 (hex) over the x-timestamp value immediately followed by the raw body, header x-signature. Status: built to
 *                      Airwallex's documented scheme as described in several guides; tested with simulated deliveries; NOT run against Airwallex.
 *  - generic_webhook:  OUR format, for anything else that can send a signed HTTP request (a relay, an automation tool, a bank-feed service). Documented below.
 *  - mercury, wise, paypal, payoneer, bank, manual: no webhook adapter yet. Their signing schemes could not be confirmed from the providers' own documentation,
 *                      and a guessed scheme would either reject real events or accept forged ones. Use statement import, manual entry, or the generic webhook.
 *
 * A verifier only decides authenticity. Nothing here trusts a payload before its signature checks out.
 */

export type Direction = 'in' | 'out'
export type MovementKind = 'payment' | 'refund' | 'payout' | 'transfer' | 'fee' | 'adjustment'
export type MovementStatus = 'pending' | 'succeeded' | 'failed' | 'refunded'

export interface NormalizedMovement {
  externalId: string
  direction: Direction
  kind: MovementKind
  amount: string
  feeAmount: string
  currency: string
  status: MovementStatus
  method: string | null
  counterpartyName: string | null
  reference: string | null
  description: string | null
  occurredAt: Date
  details: Record<string, unknown>
}

export class FeedError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const PROVIDERS = ['stripe', 'airwallex', 'generic_webhook', 'paypal', 'wise', 'mercury', 'payoneer', 'bank', 'manual'] as const
export type Provider = typeof PROVIDERS[number]
export const WEBHOOK_PROVIDERS: readonly Provider[] = ['stripe', 'airwallex', 'generic_webhook']

export const PROVIDER_INFO: Record<Provider, { name: string; webhook: boolean; summary: string; status: string }> = {
  stripe: { name: 'Stripe', webhook: true, summary: 'Successful card and bank payments arrive as they happen. Paste the signing secret Stripe shows for the webhook endpoint.', status: 'Built to Stripe\'s documentation and tested with signed simulated events; not yet run against a live Stripe account. Fees are not in the payment event, so they are 0 until entered or imported.' },
  airwallex: { name: 'Airwallex', webhook: true, summary: 'Successful payments arrive as they happen. Paste the webhook secret from the Airwallex web app.', status: 'Built to the documented signature scheme and tested with simulated deliveries; not run against Airwallex.' },
  generic_webhook: { name: 'Signed webhook (any source)', webhook: true, summary: 'Anything that can send a signed HTTP request (an automation tool, a bank-feed service) can push movements in our documented format. Use this for Mercury, Wise, PayPal, Payoneer and bank feeds until a native connection exists.', status: 'Our own format, fully tested.' },
  paypal: { name: 'PayPal', webhook: false, summary: 'Import the activity report (CSV) or enter movements by hand.', status: 'No live connection. PayPal verifies webhooks through an authenticated API call that needs real credentials, which this project does not have.' },
  wise: { name: 'Wise', webhook: false, summary: 'Import the statement (CSV) or enter movements by hand.', status: 'No live connection: the webhook signing scheme could not be confirmed from Wise\'s own documentation.' },
  mercury: { name: 'Mercury', webhook: false, summary: 'Import the statement (CSV) or enter movements by hand.', status: 'No live connection: the webhook signing scheme could not be confirmed from Mercury\'s own documentation.' },
  payoneer: { name: 'Payoneer', webhook: false, summary: 'Import the statement (CSV) or enter movements by hand.', status: 'No live connection.' },
  bank: { name: 'Bank account', webhook: false, summary: 'Import the bank statement (CSV) or enter movements by hand.', status: 'No live bank connection (that needs an open-banking provider and its credentials).' },
  manual: { name: 'Manual entries', webhook: false, summary: 'Movements typed in by finance for cash and anything without a feed.', status: 'Built in.' },
}

const TOLERANCE_MS = 5 * 60 * 1000

const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y)
}
const hmacHex = (secret: string, message: string | Buffer) => createHmac('sha256', secret).update(message).digest('hex')

/** Unix seconds or milliseconds → milliseconds. */
function toMillis(value: string): number | null {
  if (!/^\d{9,14}$/.test(value)) return null
  const n = Number(value)
  return n < 100_000_000_000 ? n * 1000 : n
}

/* ------------------------------------------------------------------------------- amounts */

const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

/** A provider's whole-number minor-unit amount (cents) → "12.34". Currencies with three decimals are refused: our books keep two. */
export function minorToMajor(minor: number, currency: string): string {
  if (THREE_DECIMAL.has(currency)) throw new FeedError(422, `${currency} has three decimal places, which these books do not support`)
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new FeedError(422, 'The amount must be a positive whole number of minor units')
  if (ZERO_DECIMAL.has(currency)) return `${minor}.00`
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`
}

/** A decimal amount as text or number → "12.34" with at most two decimals, above zero. */
export function majorAmount(value: unknown, label = 'amount', allowZero = false): string {
  const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : typeof value === 'string' ? value.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) throw new FeedError(422, `${label} must be a number with at most two decimals`)
  const n = Number(text)
  if (n < 0 || (!allowZero && n === 0)) throw new FeedError(422, `${label} must be above zero`)
  return n.toFixed(2)
}

export function currencyCode(value: unknown): string {
  const code = (typeof value === 'string' ? value.trim() : '').toUpperCase()
  if (!/^[A-Z]{3}$/.test(code)) throw new FeedError(422, 'currency must be a three-letter code such as USD')
  if (THREE_DECIMAL.has(code)) throw new FeedError(422, `${code} has three decimal places, which these books do not support`)
  return code
}

const clip = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)
const STATUSES: MovementStatus[] = ['pending', 'succeeded', 'failed', 'refunded']
const KINDS: MovementKind[] = ['payment', 'refund', 'payout', 'transfer', 'fee', 'adjustment']

export function occurredAt(value: unknown): Date {
  if (value === undefined || value === null || value === '') throw new FeedError(422, 'occurredAt is required')
  const d = new Date(typeof value === 'number' ? (value < 100_000_000_000 ? value * 1000 : value) : String(value))
  if (Number.isNaN(d.getTime())) throw new FeedError(422, 'occurredAt must be an ISO date or timestamp')
  if (d.getTime() > Date.now() + 86_400_000) throw new FeedError(422, 'occurredAt cannot be in the future')
  if (d.getUTCFullYear() < 2000) throw new FeedError(422, 'occurredAt is too far in the past')
  return d
}

export const hashOf = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

/* ------------------------------------------------------------------------------- adapters */

export interface VerifyInput { rawBody: Buffer; headers: Record<string, string | undefined>; secret: string }
export type ParseResult = { movements: NormalizedMovement[]; ignored?: string }

export interface FeedAdapter {
  provider: Provider
  verify(input: VerifyInput): void
  parse(rawBody: Buffer): ParseResult
}

const stripeAdapter: FeedAdapter = {
  provider: 'stripe',
  verify({ rawBody, headers, secret }) {
    const signature = headers['stripe-signature']
    if (!signature) throw new FeedError(400, 'Missing signature')
    try { Stripe.webhooks.constructEvent(rawBody, signature, secret) } catch { throw new FeedError(400, 'Invalid signature') }
  },
  parse(rawBody) {
    const event = JSON.parse(rawBody.toString('utf8')) as { id?: string; type?: string; created?: number; data?: { object?: Record<string, unknown> } }
    if (event.type !== 'payment_intent.succeeded') return { movements: [], ignored: `Event type ${event.type ?? 'unknown'} is not recorded` }
    const o = (event.data?.object ?? {}) as { id?: string; amount_received?: number; currency?: string; description?: string; receipt_email?: string; metadata?: Record<string, string>; payment_method_types?: string[]; created?: number }
    if (!o.id) throw new FeedError(422, 'The payment has no id')
    const currency = currencyCode(o.currency)
    return {
      movements: [{
        externalId: o.id, direction: 'in', kind: 'payment', amount: minorToMajor(Number(o.amount_received), currency), feeAmount: '0.00', currency, status: 'succeeded',
        method: o.payment_method_types?.includes('card') ? 'card' : (o.payment_method_types?.[0] ?? null),
        counterpartyName: clip(o.receipt_email, 200), reference: clip(o.metadata?.referenceId ?? o.metadata?.invoiceNumber, 200) ?? clip(o.description, 200),
        description: clip(o.description, 500), occurredAt: occurredAt(o.created ?? event.created), details: { eventId: event.id ?? null, feeReported: false },
      }],
    }
  },
}

const airwallexAdapter: FeedAdapter = {
  provider: 'airwallex',
  verify({ rawBody, headers, secret }) {
    const timestamp = headers['x-timestamp']
    const signature = headers['x-signature']
    if (!timestamp || !signature) throw new FeedError(400, 'Missing signature')
    const at = toMillis(timestamp)
    if (at === null || Math.abs(Date.now() - at) > TOLERANCE_MS) throw new FeedError(400, 'The signature timestamp is missing or too old')
    // The signed value is the timestamp string followed directly by the exact body that was received.
    if (!safeEqualHex(hmacHex(secret, `${timestamp}${rawBody.toString('utf8')}`), signature.trim().toLowerCase())) throw new FeedError(400, 'Invalid signature')
  },
  parse(rawBody) {
    const event = JSON.parse(rawBody.toString('utf8')) as { id?: string; name?: string; createdAt?: string; data?: { object?: Record<string, unknown> } }
    if (event.name !== 'payment_intent.succeeded') return { movements: [], ignored: `Event type ${event.name ?? 'unknown'} is not recorded` }
    const o = (event.data?.object ?? {}) as { id?: string; amount?: number | string; currency?: string; merchant_order_id?: string; descriptor?: string }
    if (!o.id) throw new FeedError(422, 'The payment has no id')
    return {
      movements: [{
        externalId: o.id, direction: 'in', kind: 'payment', amount: majorAmount(o.amount), feeAmount: '0.00', currency: currencyCode(o.currency), status: 'succeeded', method: null,
        counterpartyName: null, reference: clip(o.merchant_order_id, 200), description: clip(o.descriptor, 500), occurredAt: occurredAt(event.createdAt ?? Date.now()),
        details: { eventId: event.id ?? null, feeReported: false },
      }],
    }
  },
}

/** Our own contract. Headers: x-timestamp (seconds or ms) and x-signature = hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`). */
export function genericMovement(raw: unknown, index = 0): NormalizedMovement {
  const o = (raw ?? {}) as Record<string, unknown>
  const label = `movement ${index + 1}`
  const wrap = <T,>(fn: () => T): T => { try { return fn() } catch (e) { throw e instanceof FeedError ? new FeedError(e.status, `${label}: ${e.message}`) : e } }
  const id = clip(o.id, 200)
  if (!id) throw new FeedError(422, `${label}: id is required`)
  if (o.direction !== 'in' && o.direction !== 'out') throw new FeedError(422, `${label}: direction must be "in" or "out"`)
  const kind = (o.kind ?? 'payment') as MovementKind
  if (!KINDS.includes(kind)) throw new FeedError(422, `${label}: kind must be one of ${KINDS.join(', ')}`)
  const status = (o.status ?? 'succeeded') as MovementStatus
  if (!STATUSES.includes(status)) throw new FeedError(422, `${label}: status must be one of ${STATUSES.join(', ')}`)
  return {
    externalId: id, direction: o.direction, kind, amount: wrap(() => majorAmount(o.amount)), feeAmount: wrap(() => majorAmount(o.fee ?? 0, 'fee', true)), currency: wrap(() => currencyCode(o.currency)), status,
    method: clip(o.method, 40), counterpartyName: clip(o.counterparty, 200), reference: clip(o.reference, 200), description: clip(o.description, 500), occurredAt: wrap(() => occurredAt(o.occurredAt)),
    details: { feeReported: o.fee !== undefined && o.fee !== null },
  }
}

const genericAdapter: FeedAdapter = {
  provider: 'generic_webhook',
  verify({ rawBody, headers, secret }) {
    const timestamp = headers['x-timestamp']
    const signature = headers['x-signature']
    if (!timestamp || !signature) throw new FeedError(400, 'Missing signature')
    const at = toMillis(timestamp)
    if (at === null || Math.abs(Date.now() - at) > TOLERANCE_MS) throw new FeedError(400, 'The signature timestamp is missing or too old')
    if (!safeEqualHex(hmacHex(secret, `${timestamp}.${rawBody.toString('utf8')}`), signature.trim().toLowerCase())) throw new FeedError(400, 'Invalid signature')
  },
  parse(rawBody) {
    const body = JSON.parse(rawBody.toString('utf8')) as unknown
    const list = Array.isArray((body as { movements?: unknown })?.movements) ? (body as { movements: unknown[] }).movements : [body]
    if (list.length === 0) throw new FeedError(422, 'There are no movements in the request')
    if (list.length > 100) throw new FeedError(422, 'At most 100 movements per request')
    return { movements: list.map((item, i) => genericMovement(item, i)) }
  },
}

const ADAPTERS: Partial<Record<Provider, FeedAdapter>> = { stripe: stripeAdapter, airwallex: airwallexAdapter, generic_webhook: genericAdapter }
export const adapterFor = (provider: string): FeedAdapter | null => ADAPTERS[provider as Provider] ?? null

/** For tests and for people setting up a relay: the exact signature our generic format expects. */
export const genericSignature = (secret: string, timestamp: string, rawBody: string) => hmacHex(secret, `${timestamp}.${rawBody}`)
export const airwallexSignature = (secret: string, timestamp: string, rawBody: string) => hmacHex(secret, `${timestamp}${rawBody}`)
