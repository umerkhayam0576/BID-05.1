import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * One-time codes from an authenticator app (RFC 6238 time-based codes over RFC 4226): HMAC-SHA1, 30-second steps, 6 digits.
 * This is the format Google Authenticator, Microsoft Authenticator, Authy, 1Password and the like all use. Nothing here talks to a network.
 */
export const STEP_SECONDS = 30
export const DIGITS = 6

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(bytes: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of clean) {
    const index = ALPHABET.indexOf(char)
    if (index < 0) throw new Error('Not a valid secret')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}

/** A new random secret: 20 bytes (160 bits), as base32 text for the authenticator app. */
export const newSecret = () => base32Encode(randomBytes(20))

/** The code for one 30-second step (RFC 4226 dynamic truncation). */
export function codeForStep(secret: string, step: number, digits = DIGITS): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3]
  return String(binary % 10 ** digits).padStart(digits, '0')
}

export const stepAt = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_SECONDS)

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/**
 * Checks a typed code. One step either side is accepted for clock drift. Returns the step the code belongs to, or null.
 * `afterStep` is the last step already used: a code for that step or an earlier one is refused, so a code seen once cannot be replayed.
 */
export function verifyCode(secret: string, typed: string, nowMs = Date.now(), afterStep = 0, window = 1): number | null {
  const code = typed.replace(/\s/g, '')
  if (!/^\d{6}$/.test(code)) return null
  const now = stepAt(nowMs)
  let matched: number | null = null
  // Every step is compared, so how long the check takes does not reveal which one was close.
  for (let step = now - window; step <= now + window; step++) {
    if (sameText(codeForStep(secret, step), code) && step > afterStep && matched === null) matched = step
  }
  return matched
}

/** The address an authenticator app reads (shown as a QR code). */
export function otpauthUrl(label: string, issuer: string, secret: string): string {
  const name = encodeURIComponent(`${issuer}:${label}`)
  return `otpauth://totp/${name}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`
}
