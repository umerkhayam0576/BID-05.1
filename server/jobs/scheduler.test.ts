import { describe, expect, it } from 'vitest'
import { backoffMs, safeError } from './queue'
import { startScheduler } from './scheduler'

describe('scheduler safety', () => {
  it('never starts itself in the test environment, so tests cannot send real notifications', () => {
    expect(process.env.NODE_ENV).toBe('test')
    expect(startScheduler()).toBe(false)
  })
  it('backs off exponentially but never beyond an hour', () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000])
    expect(backoffMs(50)).toBe(3_600_000)
  })
  it('strips anything that looks like a credential from stored error text, and caps its length', () => {
    expect(safeError(new Error('535 auth failed password=hunter2'))).toBe('535 auth failed password=[redacted]')
    expect(safeError(new Error('Authorization: Bearer abc'))).not.toMatch(/abc/)
    expect(safeError(new Error('x'.repeat(2000))).length).toBe(500)
    expect(safeError('plain string')).toBe('plain string')
  })
})
