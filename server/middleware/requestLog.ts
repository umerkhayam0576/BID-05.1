import type { NextFunction, Request, Response } from 'express'

/**
 * An optional, one-line-per-request log, for finding out whether a request reached the server and how it was answered.
 * Off unless REQUEST_LOG=on. It records only: time, method, path, status, milliseconds and the visitor's address.
 * It never records the query string, the body, headers or cookies (so no passwords, sign-in codes or tokens), and any path
 * piece that looks like a secret token or an id is replaced.
 */

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The path with every id and token-like piece hidden: /api/projects/<id>/files stays readable, /invitations/<long secret>/accept does not leak. */
export function safePath(url: string): string {
  const path = url.split('?')[0].slice(0, 300)
  return path.split('/').map((piece) => {
    if (ID.test(piece)) return ':id'
    if (/^[A-Za-z0-9_-]{20,}$/.test(piece) && /[0-9]/.test(piece) && /[A-Za-z]/.test(piece)) return ':token'
    return piece.slice(0, 80)
  }).join('/')
}

export const requestLogEnabled = () => process.env.REQUEST_LOG?.trim().toLowerCase() === 'on'

export function requestLog(write: (line: string) => void = (line) => console.log(line)) {
  return (req: Request, res: Response, next: NextFunction) => {
    const started = Date.now()
    res.on('finish', () => {
      // Static page assets are noise; the interesting traffic is the page itself and the API.
      const path = safePath(req.originalUrl || req.url)
      if (!path.startsWith('/api') && path.includes('.')) return
      write(`[request] ${new Date().toISOString()} ${req.method} ${path} -> ${res.statusCode} ${Date.now() - started}ms ${req.ip ?? '-'}`)
    })
    next()
  }
}
