import type { NextFunction, Request, Response } from 'express'

/**
 * Safety net for server errors. Many handlers return `error.message` for failures, which for
 * database errors contains SQL text, table names and parameters. Any 5xx JSON response with an
 * `error` string, and any response (any status) whose message is raw database error text, is
 * replaced by a generic message; the original is written to the server log.
 * Client errors (4xx) are left alone because their messages are written for the user.
 */
export function sanitizeServerErrors(req: Request, res: Response, next: NextFunction) {
  const originalJson = res.json.bind(res)
  res.json = ((body?: unknown) => {
    const message = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
    const leaksDatabase = typeof message === 'string' && /^Failed query|params: /i.test(message)
    // "This server is not set up for that yet" is written for the person to read and holds no data. Without letting it through, they could
    // only be told "Internal server error" for something the person running the server can fix in a minute.
    const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined
    const isSetupMessage = res.statusCode === 503 && code === 'storage_not_configured' && !leaksDatabase
    if ((res.statusCode >= 500 || leaksDatabase) && typeof message === 'string' && !isSetupMessage) {
      console.error(`[server] ${req.method} ${req.originalUrl} -> ${res.statusCode}: ${(body as { error: string }).error}`)
      return originalJson({ ...(body as object), error: res.statusCode >= 500 ? 'Internal server error' : 'Request could not be processed' })
    }
    return originalJson(body)
  }) as typeof res.json
  next()
}
