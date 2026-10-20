import type { RequestHandler } from 'express'
import { SESSION_COOKIE_NAME } from '../auth/service'

/**
 * Defence in depth against cross-site request forgery. The session cookie is already HttpOnly and SameSite=Lax, which stops browsers
 * sending it on cross-site POSTs. This adds a second, independent check: a state-changing request that carries the session cookie must
 * come from an allowed origin or from the server's own host. Requests with no Origin header (servers, scripts, webhooks) and requests
 * that authenticate with a Bearer token instead of the cookie are not affected, because a forged browser request cannot add either.
 */
export function rejectCrossSiteWrites(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins.map((origin) => origin.replace(/\/+$/, '')))
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
    const origin = req.header('origin')
    if (!origin) return next()
    if (req.header('authorization')?.startsWith('Bearer ')) return next()
    if (!(req.header('cookie') ?? '').includes(`${SESSION_COOKIE_NAME}=`)) return next()
    if (allowed.has(origin.replace(/\/+$/, ''))) return next()
    try {
      if (new URL(origin).host === req.header('host')) return next()
    } catch { /* an unparseable Origin is treated as foreign */ }
    return res.status(403).json({ error: 'Cross-site request refused' })
  }
}
