import type { NextFunction, Request, Response } from 'express'
import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { recordAudit } from '../audit/auditLog'
import { isCompanySuspended } from '../platform/companyStatus'
import { memberships, securityEvents } from '../db/app-schema'

/**
 * Failed-authorization record. When a signed-in person is refused (HTTP 403):
 *  - if they ARE a member of the company they were acting in, the denial goes into THAT company's audit trail
 *    (action "security.access_denied"), so the company can see who tried to do what they were not allowed to;
 *  - if they are NOT a member (probing another company, or a route that needs a platform role), it goes into a separate platform-level
 *    table (app_security_events) and never into the target company's log: an outsider must not be able to write into, or learn about, a
 *    company they do not belong to.
 * Nothing sensitive is stored: only the method, the route with long or secret-looking segments masked, the status and the network address.
 * Repeats of the same denial by the same person within a minute are recorded once, so a script cannot flood the logs.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const THROTTLE_MS = 60_000
const recent = new Map<string, number>()

export function maskPath(url: string): string {
  const path = url.split('?')[0]
  return path.split('/').map((seg) => (seg.length > 40 || (/^[A-Za-z0-9_-]{24,}$/.test(seg) && !UUID_ONLY.test(seg)) ? '[masked]' : seg)).join('/').slice(0, 200)
}

function workspaceOf(req: Request): string | null {
  const candidates = [req.query?.workspaceId, req.body?.workspaceId, req.params?.workspaceId]
  for (const c of candidates) if (typeof c === 'string' && UUID_ONLY.test(c.trim())) return c.trim()
  const fromPath = req.originalUrl.split('?')[0].match(UUID)
  return fromPath && UUID_ONLY.test(fromPath[0]) ? fromPath[0] : null
}

export async function recordDenial(req: Request, status: number): Promise<void> {
  const userId = req.auth?.userId
  if (!userId) return
  const workspaceId = workspaceOf(req)
  // A suspended company refuses everyone in it by design. That is not somebody probing, so it is neither logged nor counted towards alerts.
  if (workspaceId && (await isCompanySuspended(workspaceId))) return
  const route = maskPath(req.originalUrl)
  const key = `${userId}|${workspaceId ?? '-'}|${req.method}|${route}`
  const now = Date.now()
  if ((recent.get(key) ?? 0) > now - THROTTLE_MS) return
  if (recent.size > 5000) for (const [k, t] of recent) if (t < now - THROTTLE_MS) recent.delete(k)
  recent.set(key, now)
  let member = false
  if (workspaceId) {
    const [row] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), eq(memberships.status, 'active'))).limit(1)
    member = Boolean(row)
  }
  if (member && workspaceId) {
    await recordAudit(req, { workspaceId, action: 'security.access_denied', entityType: 'http_request', after: { method: req.method, route, status }, reason: 'The signed-in person was refused: they lack the permission for this action' })
  } else {
    await db.insert(securityEvents).values({ userId, workspaceAttempted: workspaceId, eventType: 'access_denied', method: req.method, route, status, ip: (req.ip ?? '').slice(0, 64) || null })
  }
}

/** Mount once, before the routes. Runs after the response is sent, so it never slows or changes a request. */
export function denialLogger(req: Request, res: Response, next: NextFunction) {
  res.on('finish', () => {
    if (res.statusCode !== 403) return
    void recordDenial(req, res.statusCode).catch((error) => console.error('[security] could not record a denial:', error instanceof Error ? error.message : error))
  })
  next()
}
