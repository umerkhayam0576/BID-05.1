import { describe, expect, it } from 'vitest'
import { commissionCents, commissionableBaseCents, fromCents, toCents, toThousandths } from './engine'

describe('commission money math', () => {
  it('parses and prints exact cents', () => {
    expect(toCents('1234.5')).toBe(123450n)
    expect(toCents('0.07')).toBe(7n)
    expect(fromCents(5n)).toBe('0.05')
    expect(fromCents(123456n)).toBe('1234.56')
    expect(() => toCents('-1')).toThrow()
    expect(() => toCents('1.234')).toThrow()
    expect(() => toCents('abc')).toThrow()
  })
  it('parses percentages to thousandths', () => {
    expect(toThousandths('10.000')).toBe(10000n)
    expect(toThousandths('1')).toBe(1000n)
    expect(toThousandths('0.125')).toBe(125n)
    expect(() => toThousandths('10.0001')).toThrow()
  })
  it('10% and 1% of round amounts are exact', () => {
    expect(fromCents(commissionCents(toCents('1000.00'), toThousandths('10')))).toBe('100.00')
    expect(fromCents(commissionCents(toCents('1000.00'), toThousandths('1')))).toBe('10.00')
  })
  it('rounds half up to the cent and never drifts on awkward amounts', () => {
    // 1% of 0.50 = 0.005 -> 0.01 (half up)
    expect(fromCents(commissionCents(50n, 1000n))).toBe('0.01')
    // 10% of 0.04 = 0.004 -> 0.00
    expect(fromCents(commissionCents(4n, 10000n))).toBe('0.00')
    // 7.5% of 333.33 = 24.99975 -> 25.00
    expect(fromCents(commissionCents(toCents('333.33'), toThousandths('7.5')))).toBe('25.00')
    // 12.345% of 99999999999999.99 stays exact (no floating point)
    expect(commissionCents(9999999999999999n, 12345n)).toBe((9999999999999999n * 12345n * 2n + 200000n) / 200000n)
  })
  it('excludes the tax share from the base, proportionally for a partial payment', () => {
    // invoice 100 + 20 tax = 120. Full payment 120 -> base 100.
    expect(fromCents(commissionableBaseCents(12000n, 10000n, 12000n))).toBe('100.00')
    // half paid (60) -> base 50
    expect(fromCents(commissionableBaseCents(6000n, 10000n, 12000n))).toBe('50.00')
    // no tax -> the whole payment
    expect(fromCents(commissionableBaseCents(10000n, 10000n, 10000n))).toBe('100.00')
    // degenerate invoices never inflate the base
    expect(commissionableBaseCents(5000n, 20000n, 10000n)).toBe(5000n)
    expect(commissionableBaseCents(5000n, 0n, 0n)).toBe(5000n)
  })
})
