import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import type { Express, RequestHandler } from 'express'

/**
 * Headers that apply to every response: stop MIME sniffing, framing and referrer leaks, refuse powerful browser features this app never
 * uses, and (in production, over HTTPS) tell browsers to keep using HTTPS.
 */
export const baseSecurityHeaders: RequestHandler = (_req, res, next) => {
  res.header('X-Content-Type-Options', 'nosniff')
  res.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.header('X-Frame-Options', 'DENY')
  res.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()')
  res.header('Cross-Origin-Opener-Policy', 'same-origin')
  if (process.env.NODE_ENV === 'production') res.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  next()
}

/** sha256 of every inline <script> in the built page, in CSP form, so the page's own inline script runs and any injected one does not. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = []
  const pattern = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi
  for (const match of html.matchAll(pattern)) {
    if (match[1].trim()) hashes.push(`'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`)
  }
  return hashes
}

/**
 * The Content-Security-Policy for the web page. Scripts: only this site's own files plus the page's own inline script (by hash); no eval.
 * Styles allow inline because the UI library writes style attributes. Images allow https and data/blob (avatars, uploaded previews).
 * Connections, frames, forms and plugins are limited to this site; nothing may frame the page.
 */
export function contentSecurityPolicy(html: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptHashes(html).join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** Serves the built front end (dist/) with its policy. Used by the real server and by the browser test, so the test exercises what ships. */
export function serveFrontend(app: Express, distPath: string) {
  const indexPath = path.join(distPath, 'index.html')
  if (!existsSync(indexPath)) throw new Error(`The front end has not been built: ${indexPath} is missing`)
  const policy = contentSecurityPolicy(readFileSync(indexPath, 'utf8'))
  // Defence in depth: whatever ends up in the public folder, source maps and the server bundle are never sent to a visitor.
  app.use((req, res, next) => (/\.map$|(^|\/)server\.cjs/i.test(req.path) ? res.status(404).end() : next()))
  app.use(express.static(distPath, { setHeaders: (res, filePath) => { if (filePath.endsWith('.html')) res.setHeader('Content-Security-Policy', policy) } }))
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.setHeader('Content-Security-Policy', policy)
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(indexPath)
  })
}
