import { randomUUID } from 'node:crypto'
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { db } from '../db'
import { recordSystemAudit } from '../audit/auditLog'
import { bankLinks, paymentConnections } from '../db/app-schema'
import { ingestMovements } from '../payments/feeds/service'
import type { NormalizedMovement } from '../payments/feeds/adapters'
import { decryptSecret, encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { PlaidError, plaid, plaidConfigured, toMovement } from './plaid'

export class BankLinkError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

type Link = typeof bankLinks.$inferSelect

export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const base = (process.env.APP_URL || '').replace(/\/+$/, '')
  if (value.startsWith('bidexact://')) return value.slice(0, 300)
  if (base && (value === base || value.startsWith(`${base}/`))) return value.slice(0, 300)
  return undefined
}

/** Step 1: ask Plaid for a hosted sign-in page for this company's bank. The person finishes it in the phone's own browser. */
export async function startLink(input: { workspaceId: string; userId: string; redirect?: string }) {
  if (!plaidConfigured()) throw new BankLinkError(503, 'Bank connections are not set up on this server yet', 'provider_not_configured')
  if (!secretStorageAvailable()) throw new BankLinkError(503, 'Secure storage for secrets is not set up on this server', 'storage_not_configured')
  const countries = (process.env.PLAID_COUNTRY_CODES || 'US').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)
  let created: Record<string, any>
  try {
    created = await plaid('/link/token/create', {
      client_name: 'Refay Management', language: 'en', country_codes: countries, products: ['transactions'], user: { client_user_id: input.userId },
      hosted_link: { is_mobile_app: true, ...(input.redirect ? { completion_redirect_uri: input.redirect } : {}) },
    })
  } catch (error) { throw asBankError(error) }
  const linkToken = String(created.link_token ?? '')
  const hostedLinkUrl = String(created.hosted_link_url ?? '')
  if (!linkToken || !hostedLinkUrl) throw new BankLinkError(502, 'The bank connection service did not return a sign-in page')
  const [row] = await db.insert(bankLinks).values({ workspaceId: input.workspaceId, linkTokenEnc: encryptSecret(linkToken), status: 'pending', createdByUserId: input.userId }).returning()
  return { linkId: row.id as string, hostedLinkUrl }
}

/** Step 2: the person came back. Ask Plaid how it went; if the bank was connected, trade the one-time token for a lasting one and start the payment history. */
export async function completeLink(link: Link, userId: string) {
  if (link.status === 'active') return { link, connected: true }
  if (link.status !== 'pending' || !link.linkTokenEnc) throw new BankLinkError(409, 'This connection is not waiting to be completed')
  let result: Record<string, any>
  try { result = await plaid('/link/token/get', { link_token: decryptSecret(link.linkTokenEnc) }) } catch (error) { throw asBankError(error) }
  const sessions = (result.link_sessions ?? []) as Array<Record<string, any>>
  const finished = sessions.map((s) => ({ add: (s.results?.item_add_results ?? [])[0] ?? s.on_success ?? null })).find((s) => s.add?.public_token)
  const publicToken = finished?.add?.public_token as string | undefined
  if (!publicToken) return { link, connected: false }
  let exchanged: Record<string, any>
  try { exchanged = await plaid('/item/public_token/exchange', { public_token: publicToken }) } catch (error) { throw asBankError(error) }
  const accessToken = String(exchanged.access_token ?? '')
  if (!accessToken) throw new BankLinkError(502, 'The bank connection service did not return access')
  const institution = String(finished?.add?.institution?.name ?? finished?.add?.metadata?.institution?.name ?? 'Bank').slice(0, 120)
  const [connection] = await db.insert(paymentConnections).values({ workspaceId: link.workspaceId, provider: 'bank', label: `${institution} (live bank feed)`, createdByUserId: userId }).returning()
  const [saved] = await db.update(bankLinks).set({
    status: 'active', accessTokenEnc: encryptSecret(accessToken), itemId: String(exchanged.item_id ?? ''), linkTokenEnc: null, institutionName: institution, connectionId: connection.id, lastError: null, updatedAt: new Date(),
  }).where(and(eq(bankLinks.id, link.id), eq(bankLinks.status, 'pending'))).returning()
  await recordSystemAudit({ workspaceId: link.workspaceId, action: 'bank_link.connected', entityType: 'bank_link', entityId: link.id, after: { institution, byUserId: userId } })
  return { link: saved ?? link, connected: true }
}

/** Pulls new transactions since the last time and stores each once. A bank that needs the person to sign in again is marked, not retried forever. */
export async function syncLink(link: Link): Promise<{ added: number; skipped: number }> {
  if (link.status !== 'active' || !link.accessTokenEnc || !link.connectionId) throw new BankLinkError(409, 'This bank connection is not active')
  const [connection] = await db.select().from(paymentConnections).where(eq(paymentConnections.id, link.connectionId)).limit(1)
  if (!connection) throw new BankLinkError(409, 'The payment history for this bank connection is missing')
  const accessToken = decryptSecret(link.accessTokenEnc)
  let cursor = link.cursor ?? undefined
  const movements: NormalizedMovement[] = []
  let skipped = 0
  try {
    for (let page = 0; page < 50; page++) {
      const data = await plaid('/transactions/sync', { access_token: accessToken, ...(cursor ? { cursor } : {}), count: 200 })
      for (const t of [...((data.added ?? []) as Array<Record<string, any>>), ...((data.modified ?? []) as Array<Record<string, any>>)]) {
        try { const m = toMovement(t as never); if (m) movements.push(m); else skipped++ } catch { skipped++ }
      }
      cursor = String(data.next_cursor ?? cursor ?? '')
      if (!data.has_more) break
    }
  } catch (error) {
    const failure = asBankError(error)
    await db.update(bankLinks).set({ status: failure.code === 'ITEM_LOGIN_REQUIRED' ? 'needs_reconnect' : link.status, lastError: failure.message.slice(0, 300), updatedAt: new Date() }).where(eq(bankLinks.id, link.id))
    throw failure
  }
  // Stored whole or not at all, and the position is saved in the same step, so a failure half-way repeats nothing and loses nothing.
  const batchId = randomUUID()
  const result = movements.length ? await ingestMovements(connection, dedupe(movements), 'import', batchId) : { created: 0, duplicates: 0, updated: 0, createdIds: [] as string[] }
  await db.update(bankLinks).set({ cursor: cursor ?? null, lastSyncAt: new Date(), lastError: null, lastAdded: result.created, updatedAt: new Date() }).where(eq(bankLinks.id, link.id))
  return { added: result.created, skipped }
}

const dedupe = (list: NormalizedMovement[]) => [...new Map(list.map((m) => [m.externalId, m])).values()]

export async function disconnectLink(link: Link, userId: string) {
  if (link.accessTokenEnc) {
    // Tell Plaid to stop; if that fails the token is still deleted here, which is what matters for us.
    try { await plaid('/item/remove', { access_token: decryptSecret(link.accessTokenEnc) }) } catch { /* removed locally regardless */ }
  }
  await db.update(bankLinks).set({ status: 'disconnected', accessTokenEnc: null, linkTokenEnc: null, updatedAt: new Date() }).where(eq(bankLinks.id, link.id))
  if (link.connectionId) await db.update(paymentConnections).set({ status: 'disabled', updatedAt: new Date() }).where(eq(paymentConnections.id, link.connectionId))
  await recordSystemAudit({ workspaceId: link.workspaceId, action: 'bank_link.disconnected', entityType: 'bank_link', entityId: link.id, after: { institution: link.institutionName, byUserId: userId } })
}

/** Links due for a refresh: never synced, or not in the last three hours. */
export async function linksDueForSync(now: Date, limit = 100): Promise<Link[]> {
  return db.select().from(bankLinks).where(and(eq(bankLinks.status, 'active'), or(isNull(bankLinks.lastSyncAt), lt(bankLinks.lastSyncAt, new Date(now.getTime() - 3 * 3_600_000))))).limit(limit)
}

function asBankError(error: unknown): BankLinkError {
  if (error instanceof BankLinkError) return error
  if (error instanceof PlaidError) return new BankLinkError(error.status === 409 ? 409 : error.status, error.status === 409 ? 'This bank needs you to sign in again' : error.message, error.code)
  return new BankLinkError(500, 'Something went wrong with the bank connection')
}
