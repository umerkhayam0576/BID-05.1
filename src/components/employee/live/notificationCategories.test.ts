import { describe, expect, it } from 'vitest'
import { categoryOf, dayHeading } from './notificationCategories'

describe('notice categories', () => {
  it('puts each known type under one heading and the rest under Other', () => {
    expect(categoryOf('approval').id).toBe('approvals')
    expect(categoryOf('loan').id).toBe('money')
    expect(categoryOf('hiring').id).toBe('people')
    expect(categoryOf('hr').id).toBe('people')
    expect(categoryOf('follow_up').id).toBe('sales')
    expect(categoryOf('something_new').label).toBe('Other')
  })
  it('groups by day', () => {
    const now = new Date(2026, 9, 21, 12)
    expect(dayHeading(new Date(2026, 9, 21, 1).toISOString(), now)).toBe('Today')
    expect(dayHeading(new Date(2026, 9, 20, 23).toISOString(), now)).toBe('Yesterday')
    expect(dayHeading(new Date(2026, 9, 17).toISOString(), now)).toBe('Earlier this week')
    expect(dayHeading(new Date(2026, 8, 1).toISOString(), now)).toBe('Older')
  })
})
