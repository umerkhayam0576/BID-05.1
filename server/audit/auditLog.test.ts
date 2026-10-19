import { describe, expect, it } from 'vitest'
import { redactForAudit } from './auditLog'

describe('redactForAudit', () => {
  it('removes credentials and payment details at any depth', () => {
    const result = redactForAudit({
      email: 'a@b.com',
      password: 'hunter2',
      inviteToken: 'abc',
      nested: { tokenHash: 'x', bankAccountNumber: '123', iban: 'GB00', fine: 1 },
      list: [{ apiKey: 'k', ok: true }],
    })
    expect(result).toEqual({
      email: 'a@b.com',
      password: '[redacted]',
      inviteToken: '[redacted]',
      nested: { tokenHash: '[redacted]', bankAccountNumber: '[redacted]', iban: '[redacted]', fine: 1 },
      list: [{ apiKey: '[redacted]', ok: true }],
    })
  })
  it('keeps null, dates and numbers, and truncates very long text and deep nesting', () => {
    expect(redactForAudit(null)).toBeNull()
    expect(redactForAudit(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00.000Z')
    expect(redactForAudit(5)).toBe(5)
    expect(String(redactForAudit('x'.repeat(5000))).length).toBeLessThan(2100)
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } }
    expect(JSON.stringify(redactForAudit(deep))).toContain('[truncated]')
  })
})
