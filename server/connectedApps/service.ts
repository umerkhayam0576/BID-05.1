import { createHash, randomBytes } from 'node:crypto'
import { and, eq, isNull, lt } from 'drizzle-orm'
import { db } from '../db'
import { connectedAccounts, oauthStates } from '../db/app-schema'
import { decryptSecret, encryptSecret, secretStorageAvailable } from '../telephony/crypto'
import { FEATURES, PROVIDERS, callbackUrl, credentials, endpoints, featuresFromScopes, scopesFor } from './providers'
import type { Feature, Provider } from './providers'

export class ConnectError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message) }
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
const b64url = (b: Buffer) => b.toString('base64url')
const STATE_TTL_MS = 10 * 60_000

export const parseProvider = (v: unknown): Provider => {
  if (!PROVIDERS.includes(v as Provider)) throw new ConnectError(400, 'provider must be google or microsoft')
  return v as Provider
}
export const parseFeatures = (v: unknown): Feature[] => {
  const list = Array.isArray(v) ? v : []
  if (!list.length || !list.every((f) => FEATURES.includes(f as Feature))) throw new ConnectError(400, 'Choose what to connect: email, files, or both')
  return [...new Set(list as Feature[])]
}

/** Only the app's own address scheme, or this site, may be where the person is sent back to. */
export function safeAppRedirect(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  if (value.startsWith('bidexact://')) return value.slice(0, 300)
  const base = (process.env.APP_URL || '').replace(/\/+$/, '')
  if (base && (value === base || value.startsWith(`${base}/`))) return value.slice(0, 300)
  return null
}

/** Step 1: builds the provider's sign-in page address. Nothing is stored at the provider yet. */
export async function startConnect(input: { workspaceId: string; userId: string; provider: Provider; features: Feature[]; appRedirect: string | null }) {
  const creds = credentials(input.provider)
  if (!creds) throw new ConnectError(503, `${input.provider === 'google' ? 'Google' : 'Microsoft'} sign-in is not set up on this server yet`, 'provider_not_configured')
  if (!secretStorageAvailable()) throw new ConnectError(503, 'Secure storage for secrets is not set up on this server', 'storage_not_configured')
  if (!process.env.APP_URL) throw new ConnectError(503, 'APP_URL is not configured, so the provider cannot send the person back', 'storage_not_configured')
  const state = b64url(randomBytes(32))
  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  await db.insert(oauthStates).values({
    stateHash: sha256(state), workspaceId: input.workspaceId, userId: input.userId, provider: input.provider, features: input.features,
    codeVerifierEnc: encryptSecret(verifier), appRedirect: input.appRedirect, expiresAt: new Date(Date.now() + STATE_TTL_MS),
  })
  const url = new URL(endpoints(input.provider).authorize)
  url.searchParams.set('client_id', creds.clientId)
  url.searchParams.set('redirect_uri', callbackUrl())
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', scopesFor(input.provider, input.features).join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (input.provider === 'google') { url.searchParams.set('access_type', 'offline'); url.searchParams.set('prompt', 'consent'); url.searchParams.set('include_granted_scopes', 'false') }
  else url.searchParams.set('prompt', 'select_account')
  return { authorizeUrl: url.toString() }
}

async function postForm(url: string, body: Record<string, string>) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(body) })
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw new ConnectError(response.status === 400 || response.status === 401 ? 401 : 502, String(payload.error_description ?? payload.error ?? 'The provider refused the request'), String(payload.error ?? ''))
  return payload
}

/** Step 2: the provider sent the person back with a one-time code. Trade it for tokens and keep them encrypted. */
export async function completeConnect(input: { state: string; code: string }) {
  const [row] = await db.select().from(oauthStates).where(eq(oauthStates.stateHash, sha256(input.state))).limit(1)
  if (!row || row.usedAt || row.expiresAt <= new Date()) throw new ConnectError(400, 'This connection attempt expired or was already used. Start again.', 'state_invalid')
  // Used up before anything else happens, so the same code can never be replayed.
  const [claimed] = await db.update(oauthStates).set({ usedAt: new Date() }).where(and(eq(oauthStates.id, row.id), isNull(oauthStates.usedAt))).returning({ id: oauthStates.id })
  if (!claimed) throw new ConnectError(400, 'This connection attempt was already used. Start again.', 'state_invalid')
  const provider = row.provider as Provider
  const creds = credentials(provider)
  if (!creds) throw new ConnectError(503, 'Sign-in is not set up on this server', 'provider_not_configured')
  const ep = endpoints(provider)
  const tokens = await postForm(ep.token, {
    grant_type: 'authorization_code', code: input.code, redirect_uri: callbackUrl(), client_id: creds.clientId, client_secret: creds.clientSecret, code_verifier: decryptSecret(row.codeVerifierEnc),
  })
  const accessToken = String(tokens.access_token ?? '')
  if (!accessToken) throw new ConnectError(502, 'The provider did not return a token')
  const profile = await (await fetch(ep.profile, { headers: { Authorization: `Bearer ${accessToken}` } })).json().catch(() => ({})) as Record<string, string>
  const accountEmail = String(profile.email ?? profile.mail ?? profile.userPrincipalName ?? '').toLowerCase()
  if (!accountEmail) throw new ConnectError(502, 'The provider did not say which account this is')
  const requested = row.features as Feature[]
  const granted = String(tokens.scope ?? scopesFor(provider, requested).join(' '))
  // The person may untick a permission on the provider's page; keep only what was actually granted.
  const features = featuresFromScopes(provider, granted).filter((f) => requested.includes(f))
  if (!features.length) throw new ConnectError(400, 'The permissions needed were not granted', 'permission_denied')
  const refresh = tokens.refresh_token ? encryptSecret(String(tokens.refresh_token)) : null
  const values = {
    workspaceId: row.workspaceId, userId: row.userId, provider, accountEmail, features, scopes: granted, accessTokenEnc: encryptSecret(accessToken),
    accessExpiresAt: new Date(Date.now() + (Number(tokens.expires_in) || 3600) * 1000), status: 'active', lastError: null, disconnectedAt: null, updatedAt: new Date(),
  }
  const [saved] = await db.insert(connectedAccounts).values({ ...values, refreshTokenEnc: refresh })
    .onConflictDoUpdate({ target: [connectedAccounts.workspaceId, connectedAccounts.userId, connectedAccounts.provider, connectedAccounts.accountEmail], set: { ...values, ...(refresh ? { refreshTokenEnc: refresh } : {}) } }).returning()
  return { account: saved, appRedirect: row.appRedirect as string | null }
}

/** A usable access token for the account; refreshed when close to expiring. A revoked or broken connection is marked so the person is asked to reconnect. */
export async function accessTokenFor(account: typeof connectedAccounts.$inferSelect): Promise<string> {
  if (account.status === 'disconnected') throw new ConnectError(409, 'This account is disconnected')
  if (account.accessTokenEnc && account.accessExpiresAt && account.accessExpiresAt.getTime() - Date.now() > 60_000) return decryptSecret(account.accessTokenEnc)
  if (!account.refreshTokenEnc) return needReconnect(account, 'No refresh permission was granted')
  const provider = account.provider as Provider
  const creds = credentials(provider)
  if (!creds) throw new ConnectError(503, 'Sign-in is not set up on this server', 'provider_not_configured')
  try {
    const t = await postForm(endpoints(provider).token, { grant_type: 'refresh_token', refresh_token: decryptSecret(account.refreshTokenEnc), client_id: creds.clientId, client_secret: creds.clientSecret })
    const token = String(t.access_token ?? '')
    if (!token) throw new ConnectError(502, 'The provider did not return a token')
    await db.update(connectedAccounts).set({
      accessTokenEnc: encryptSecret(token), accessExpiresAt: new Date(Date.now() + (Number(t.expires_in) || 3600) * 1000), ...(t.refresh_token ? { refreshTokenEnc: encryptSecret(String(t.refresh_token)) } : {}), updatedAt: new Date(),
    }).where(eq(connectedAccounts.id, account.id))
    return token
  } catch (error) {
    if (error instanceof ConnectError && error.status === 401) return needReconnect(account, 'The provider no longer accepts this connection (it may have been removed in the account settings)')
    throw error
  }
}

async function needReconnect(account: typeof connectedAccounts.$inferSelect, why: string): Promise<never> {
  await db.update(connectedAccounts).set({ status: 'needs_reconnect', lastError: why, accessTokenEnc: null, updatedAt: new Date() }).where(eq(connectedAccounts.id, account.id))
  throw new ConnectError(409, 'This account needs to be connected again', 'needs_reconnect')
}

/** Removes the tokens here and asks the provider to cancel them too (best effort). */
export async function disconnect(account: typeof connectedAccounts.$inferSelect) {
  const ep = endpoints(account.provider as Provider)
  if (ep.revoke) {
    for (const enc of [account.refreshTokenEnc, account.accessTokenEnc]) {
      if (!enc) continue
      try { await fetch(ep.revoke, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: decryptSecret(enc) }) }) } catch { /* the tokens are removed here regardless */ }
    }
  }
  await db.update(connectedAccounts).set({ status: 'disconnected', accessTokenEnc: null, refreshTokenEnc: null, accessExpiresAt: null, disconnectedAt: new Date(), updatedAt: new Date() }).where(eq(connectedAccounts.id, account.id))
}

export async function expireOldStates() {
  await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date(Date.now() - 86_400_000)))
}
