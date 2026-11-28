/**
 * Rules for choosing a password. Length matters more than symbols, so the rule is a minimum length plus a refusal of the passwords people
 * (and attackers) try first, and of a password built from the person's own email address. This is a local check: no password or part of it
 * is sent anywhere.
 */
export const MIN_PASSWORD_LENGTH = 10

// The most common passwords and keyboard patterns, compared after removing spaces and punctuation and ignoring case.
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'pa55word', 'letmein', 'letmein123', 'welcome', 'welcome1', 'welcome123',
  'admin', 'admin123', 'administrator', 'root', 'toor', 'changeme', 'changeme123', 'default', 'secret', 'iloveyou', 'monkey', 'dragon', 'football', 'baseball', 'superman',
  'batman', 'master', 'shadow', 'sunshine', 'princess', 'trustno1', 'qwerty', 'qwerty123', 'qwertyuiop', 'qwertyuiop123', 'asdfghjkl', 'asdfghjkl123', 'zxcvbnm', 'zxcvbnm123',
  '1q2w3e4r', '1q2w3e4r5t', '1qaz2wsx', '1qaz2wsx3edc', 'abc123', 'abcd1234', 'abc12345', '123456', '1234567', '12345678', '123456789', '1234567890', '0123456789', '0987654321',
  '111111', '11111111', '1111111111', '000000', '0000000000', 'aaaaaaaaaa', 'bidexact', 'bidexact123', 'bidexact2024', 'bidexact2025', 'bidexact2026', 'refay', 'refay123', 'refaymanagement', 'refaymanagement123', 'refaymanagement2025', 'refaymanagement2026', 'company123', 'company1234',
])

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Returns what is wrong with the password in plain words, or null when it is acceptable. */
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
  if (password.length > 200) return 'Password is too long'
  const flat = squash(password)
  if (COMMON.has(flat) || COMMON.has(password.toLowerCase())) return 'That password is too common. Choose something harder to guess.'
  if (/^(.)\1+$/.test(flat)) return 'That password is too simple. Choose something harder to guess.'
  if (new Set(flat).size < 4) return 'That password is too simple. Choose something harder to guess.'
  const local = email ? squash(email.split('@')[0] ?? '') : ''
  if (local.length >= 4 && flat.includes(local)) return 'Your password should not contain your email address'
  return null
}
