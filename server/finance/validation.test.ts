import { describe, expect, it, vi } from 'vitest'
import { addMoney, handleRouteError, positiveMoney } from './validation'

function capture() {
  const out: { status?: number; body?: unknown } = {}
  const res = { status: (s: number) => { out.status = s; return res }, json: (b: unknown) => { out.body = b; return res } }
  return { res: res as never, out }
}

describe('handleRouteError', () => {
  it('shows validation messages with 400', () => {
    const { res, out } = capture()
    handleRouteError(res, new Error('amount must be a non-negative number'))
    expect(out).toEqual({ status: 400, body: { error: 'amount must be a non-negative number' } })
  })
  it('respects an explicit client-error status', () => {
    const { res, out } = capture()
    handleRouteError(res, Object.assign(new Error('Finance access denied'), { status: 403 }))
    expect(out.status).toBe(403)
  })
  it('hides database errors behind a generic 500', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const error of [
      Object.assign(new Error('Failed query: select * from "app_company_loans" where id = $1'), { name: 'DrizzleQueryError' }),
      Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: '22P02' }),
      new Error('wrapper', { cause: new Error('relation "app_x" does not exist') }),
    ]) {
      const { res, out } = capture()
      handleRouteError(res, error)
      expect(out.status).toBe(500)
      expect(JSON.stringify(out.body)).not.toMatch(/select|app_|uuid|relation/i)
    }
    spy.mockRestore()
  })
  it('treats non-Error throws as internal', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { res, out } = capture()
    handleRouteError(res, 'boom')
    expect(out.status).toBe(500)
    spy.mockRestore()
  })
})

describe('money helpers', () => {
  it('adds in whole cents without floating point drift', () => {
    expect(addMoney('0.1', '0.2')).toBe('0.30')
    expect(addMoney('100.00', '-33.33')).toBe('66.67')
    expect(addMoney(1000.1, -0.1)).toBe('1000.00')
  })
  it('positiveMoney rejects zero, negatives and junk', () => {
    expect(positiveMoney('12.345', 'x')).toBe('12.35')
    for (const bad of [0, '0', -1, 'abc', null, undefined, Infinity]) expect(() => positiveMoney(bad, 'x')).toThrow(/greater than zero/)
  })
})

describe('handleRouteError duplicates', () => {
  it('maps unique-constraint violations to 409, including when wrapped by the driver layer', () => {
    for (const error of [Object.assign(new Error('x'), { code: '23505' }), new Error('wrapped', { cause: { code: '23505' } })]) {
      const { res, out } = capture()
      handleRouteError(res, error)
      expect(out.status).toBe(409)
    }
  })
})
