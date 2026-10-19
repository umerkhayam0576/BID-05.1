import type { Request, Response } from 'express'
import { getAuthenticatedUserId } from '../auth/middleware'

export type FinanceScope = 'personal' | 'company'

export function getScope(value: unknown): FinanceScope {
  if (value !== 'personal' && value !== 'company') throw new Error('scope must be personal or company')
  return value
}

export function positiveInteger(value: unknown, name: string) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`)
  return parsed
}

export function money(value: unknown, name: string) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative number`)
  return parsed.toFixed(2)
}

/** Like money(), but zero is not allowed (payments, principals and requested amounts must move money). */
export function positiveMoney(value: unknown, name: string) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be greater than zero`)
  return parsed.toFixed(2)
}

/** Adds two money amounts in whole cents so floating point never leaks into balances. */
export function addMoney(a: unknown, b: unknown): string {
  return ((Math.round(Number(a) * 100) + Math.round(Number(b) * 100)) / 100).toFixed(2)
}

export function requiredText(value: unknown, name: string, maxLength?: number) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${name} is required`)
  if (maxLength !== undefined && text.length > maxLength) throw new Error(`${name} must be at most ${maxLength} characters`)
  return text
}

export function getUserId(req: Request) {
  return getAuthenticatedUserId(req)
}

/** Database and driver failures carry SQL text, table names or parameters and must never reach the browser. */
function isInternalError(error: unknown): boolean {
  if (!(error instanceof Error)) return true
  const candidate = error as Error & { code?: unknown; cause?: unknown; query?: unknown }
  return (
    error.name === 'DrizzleQueryError' ||
    candidate.cause !== undefined ||
    candidate.query !== undefined ||
    typeof candidate.code === 'string' ||
    /^Failed query/i.test(error.message)
  )
}

export function handleRouteError(res: Response, error: unknown) {
  const pgCode = (error as { code?: unknown; cause?: { code?: unknown } })?.code ?? (error as { cause?: { code?: unknown } })?.cause?.code
  if (pgCode === '23505') return res.status(409).json({ error: 'A record with the same unique value already exists' })
  const explicitStatus = Number((error as { status?: number })?.status)
  if (explicitStatus && explicitStatus < 500) {
    return res.status(explicitStatus).json({ error: error instanceof Error ? error.message : 'Request failed' })
  }
  if (isInternalError(error) || explicitStatus >= 500) {
    console.error('[finance] request failed', error)
    return res.status(500).json({ error: 'Request failed' })
  }
  return res.status(400).json({ error: (error as Error).message })
}
