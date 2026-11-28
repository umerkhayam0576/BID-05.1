import { describe, expect, it } from 'vitest'
import { MIN_PASSWORD_LENGTH, passwordProblem } from './passwordPolicy'

describe('password policy', () => {
  it('requires a minimum length', () => {
    expect(passwordProblem('a1b2c3d4e')).toContain(String(MIN_PASSWORD_LENGTH))
    expect(passwordProblem('x'.repeat(201))).toBe('Password is too long')
  })

  it('refuses common and trivial passwords, however they are spaced or capitalised', () => {
    for (const bad of ['password', 'Password123', 'QWERTYUIOP', '1234567890', 'p@ssw0rd', 'Refay Management 2026', 'aaaaaaaaaaaa', 'abababababab']) {
      expect(passwordProblem(bad), bad).not.toBeNull()
    }
  })

  it('refuses a password built from the email address, but not an unrelated one', () => {
    expect(passwordProblem('maryanne.longname1', 'maryanne.longname@example.test')).toContain('email')
    expect(passwordProblem('Maryanne-Longname!', 'maryanne.longname@example.test')).toContain('email')
    expect(passwordProblem('correct horse battery staple 7', 'maryanne.longname@example.test')).toBeNull()
  })

  it('accepts a long passphrase', () => {
    expect(passwordProblem('three green rivers cross the old stone bridge')).toBeNull()
  })
})
