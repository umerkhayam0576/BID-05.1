import { describe, expect, it } from 'vitest'
import { base32Decode, base32Encode, codeForStep, newSecret, otpauthUrl, stepAt, verifyCode } from './totp'

// RFC 6238 appendix B test secret ("12345678901234567890"), whose 8-digit codes are published; the last 6 digits are the 6-digit codes.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'))

describe('one-time codes', () => {
  it('match the published RFC 6238 test values', () => {
    for (const [seconds, eight] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037']] as const) {
      expect(codeForStep(RFC_SECRET, Math.floor(seconds / 30), 8)).toBe(eight)
      expect(codeForStep(RFC_SECRET, Math.floor(seconds / 30))).toBe(eight.slice(2))
    }
  })

  it('round-trips base32 and rejects text that is not base32', () => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'hello world, this is a secret']) {
      expect(base32Decode(base32Encode(Buffer.from(text))).toString()).toBe(text)
    }
    expect(() => base32Decode('not*base32!')).toThrow()
    expect(newSecret()).toMatch(/^[A-Z2-7]{32}$/)
  })

  it('accepts the current code and one step of clock drift, but nothing further away', () => {
    const now = 1_700_000_000_000
    const step = stepAt(now)
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step), now)).toBe(step)
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step - 1), now)).toBe(step - 1)
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step + 1), now)).toBe(step + 1)
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step - 2), now)).toBeNull()
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step + 2), now)).toBeNull()
  })

  it('refuses a code that was already used, and wrong or badly formed input', () => {
    const now = 1_700_000_000_000
    const step = stepAt(now)
    const code = codeForStep(RFC_SECRET, step)
    expect(verifyCode(RFC_SECRET, code, now, step)).toBeNull()
    expect(verifyCode(RFC_SECRET, code, now, step - 1)).toBe(step)
    expect(verifyCode(RFC_SECRET, '000000', now)).toBeNull()
    expect(verifyCode(RFC_SECRET, '12345', now)).toBeNull()
    expect(verifyCode(RFC_SECRET, 'abcdef', now)).toBeNull()
    expect(verifyCode(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now)).toBe(step)
  })

  it('builds the address an authenticator app reads', () => {
    const url = otpauthUrl('pat@example.test', 'Refay Management', 'ABCDEF')
    expect(url).toBe('otpauth://totp/Refay%20Management%3Apat%40example.test?secret=ABCDEF&issuer=Refay%20Management&algorithm=SHA1&digits=6&period=30')
  })
})
