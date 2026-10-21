import { FeedError, majorAmount } from '../payments/feeds/adapters'
import type { NormalizedMovement } from '../payments/feeds/adapters'

/**
 * Plaid, the open-banking service, used through its documented HTTP API.
 *
 * Status: built to Plaid's documentation (link/token/create with hosted link, link/token/get, item/public_token/exchange, transactions/sync, item/remove).
 * Tested against a stand-in that answers in Plaid's shapes. NOT yet run against Plaid itself: that needs a Plaid account (the sandbox is free), and is
 * part of the pre-deploy testing.
 */
export class PlaidError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

export const plaidConfigured = () => Boolean(process.env.PLAID_CLIENT_ID?.trim() && process.env.PLAID_SECRET?.trim())

function baseUrl(): string {
  if (process.env.NODE_ENV !== 'production' && process.env.PLAID_BASE_URL) return process.env.PLAID_BASE_URL.replace(/\/+$/, '')
  return process.env.PLAID_ENV === 'production' ? 'https://production.plaid.com' : 'https://sandbox.plaid.com'
}

export async function plaid<T = Record<string, any>>(path: string, body: Record<string, unknown>): Promise<T> {
  if (!plaidConfigured()) throw new PlaidError(503, 'Bank connections are not set up on this server yet', 'provider_not_configured')
  let response: Response
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ client_id: process.env.PLAID_CLIENT_ID, secret: process.env.PLAID_SECRET, ...body }),
    })
  } catch {
    throw new PlaidError(502, 'The bank connection service could not be reached')
  }
  const payload = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) {
    const code = String(payload.error_code ?? '')
    throw new PlaidError(code === 'ITEM_LOGIN_REQUIRED' ? 409 : 502, String(payload.error_message ?? 'The bank connection service refused the request'), code || undefined)
  }
  return payload as T
}

interface PlaidTransaction {
  transaction_id: string; account_id?: string; amount: number; iso_currency_code?: string | null; unofficial_currency_code?: string | null
  date: string; authorized_date?: string | null; name?: string | null; merchant_name?: string | null; pending?: boolean; payment_channel?: string | null
  personal_finance_category?: { primary?: string } | null
}

/** Plaid reports money OUT as a positive amount and money IN as negative. Pending items are not stored: the posted version arrives later as its own item. */
export function toMovement(t: PlaidTransaction): NormalizedMovement | null {
  if (t.pending) return null
  const currency = (t.iso_currency_code || '').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new FeedError(422, `Transaction ${t.transaction_id} has no standard currency`)
  if (!Number.isFinite(t.amount) || t.amount === 0) return null
  const direction = t.amount > 0 ? 'out' : 'in'
  const occurred = new Date(`${(t.authorized_date || t.date)}T00:00:00.000Z`)
  if (Number.isNaN(occurred.getTime())) throw new FeedError(422, `Transaction ${t.transaction_id} has no valid date`)
  return {
    externalId: t.transaction_id, direction, kind: 'payment', amount: majorAmount(Math.abs(t.amount).toFixed(2)), feeAmount: '0.00', currency, status: 'succeeded',
    method: t.payment_channel ?? null, counterpartyName: (t.merchant_name || t.name || null)?.slice(0, 200) ?? null, reference: null, description: (t.name ?? null)?.slice(0, 500) ?? null,
    occurredAt: occurred, details: { source: 'plaid', accountId: t.account_id ?? null, category: t.personal_finance_category?.primary ?? null },
  }
}
