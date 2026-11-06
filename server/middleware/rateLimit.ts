import type { Request, RequestHandler } from 'express'

/**
 * Fixed-window, in-memory rate limiter for the unauthenticated auth endpoints (login, register, password reset).
 * State lives in this process only: with several server instances each one counts separately, so the real limit
 * is the configured one times the number of instances. Behind a reverse proxy, set Express "trust proxy" so
 * req.ip is the client address and not the proxy's.
 */
interface Options {
  name: string
  windowMs: number
  max: number
  /** Extra part of the key, for example the email in the body, so one address cannot be hammered from many IPs. */
  keyOf?: (req: Request) => string
  /** Count every address together. With keyOf this limits one account no matter how many addresses are used. */
  ignoreIp?: boolean
}

const buckets = new Map<string, { count: number; resetAt: number }>()

export const resetRateLimits = () => buckets.clear()

export function rateLimit({ name, windowMs, max, keyOf, ignoreIp }: Options): RequestHandler {
  return (req, res, next) => {
    const now = Date.now()
    if (buckets.size > 10_000) for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key)
    const key = `${name}|${ignoreIp ? '' : (req.ip ?? 'unknown')}|${keyOf?.(req) ?? ''}`
    const bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      return next()
    }
    bucket.count += 1
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))))
      return res.status(429).json({ error: 'Too many attempts. Please wait and try again.' })
    }
    next()
  }
}

export const bodyEmail = (req: Request) => (typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '')
