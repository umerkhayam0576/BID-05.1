/**
 * Message policy rules shared by the server (authoritative) and the browser demo store.
 * Pattern based: it catches common ways of moving a client conversation off the platform or
 * leaking credentials, and it can miss obfuscated text.
 */

export type RuleId = 'phone' | 'email' | 'social' | 'link' | 'credentials' | 'payment' | 'identity' | 'name'
export type Severity = 'high' | 'medium'
export interface PolicyRule { id: RuleId; label: string; description: string; severity: Severity; internal: boolean }
export type RuleToggles = Record<RuleId, boolean>

export const POLICY_RULES: PolicyRule[] = [
  { id: 'phone', label: 'Phone numbers', description: 'A personal phone number shared in a client message.', severity: 'high', internal: false },
  { id: 'email', label: 'Email addresses', description: 'An email address, which could move the client off-platform.', severity: 'high', internal: false },
  { id: 'social', label: 'Messaging apps & handles', description: 'WhatsApp, Telegram, Skype, @handles and similar channels.', severity: 'high', internal: false },
  { id: 'credentials', label: 'Passwords & credentials', description: 'Passwords, OTPs, API keys or logins. Also checked in internal chats.', severity: 'high', internal: true },
  { id: 'payment', label: 'Payment & bank details', description: 'Bank details, IBAN, PayPal or requests to be paid directly. Also checked in internal chats.', severity: 'high', internal: true },
  { id: 'identity', label: 'Personal identity details', description: 'Home address, ID/passport numbers or other personal information.', severity: 'high', internal: true },
  { id: 'link', label: 'External links', description: 'Links to outside websites or file shares.', severity: 'medium', internal: false },
  { id: 'name', label: 'Employee name disclosure', description: 'The employee signs or introduces themselves by name to the client.', severity: 'medium', internal: false },
]

export const DEFAULT_RULES: RuleToggles = { phone: true, email: true, social: true, link: true, credentials: true, payment: true, identity: true, name: true }

const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3}[\s.-]?\d{3,4}\b|\b(?:my|personal|cell|mobile)\s+(?:number|phone|cell)\b|\b(?:call|text|ring)\s+me\b/i
const PATTERNS: Partial<Record<RuleId, RegExp>> = {
  phone: PHONE,
  email: /[\w.+-]+@[\w-]+\.[\w.-]+/,
  social: /\b(?:whats\s?app|telegram|signal app|snapchat|instagram|facebook|messenger|wechat|skype|discord|linkedin)\b|(?:^|\s)@\w{3,}/i,
  link: /\bhttps?:\/\/\S+|\bwww\.\S+/i,
  credentials: /\b(?:password|passcode|otp|one[-\s]time (?:code|password)|api[-\s]?key|secret key|login id|username)\b/i,
  payment: /\b(?:iban|swift code|routing number|account number|paypal|venmo|cash\s?app|bank details|bitcoin|crypto|pay me directly|wire me)\b/i,
  identity: /\b(?:home address|my address|ssn|social security|passport|cnic|national id|date of birth)\b/i,
}

export function scanWithRules(text: string, authorName: string, scope: 'client' | 'internal', rules: RuleToggles): RuleId[] {
  const hits: RuleId[] = []
  for (const rule of POLICY_RULES) {
    if (!rules[rule.id]) continue
    if (scope === 'internal' && !rule.internal) continue
    if (rule.id === 'name') {
      const names = authorName.split(/\s+/).filter((part) => part.length > 2).map((part) => part.toLowerCase())
      const lower = text.toLowerCase()
      if (names.some((part) => new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower))) hits.push('name')
      continue
    }
    const pattern = PATTERNS[rule.id]
    if (pattern && pattern.test(text)) hits.push(rule.id)
  }
  return hits
}

export function severityOf(ruleIds: RuleId[]): Severity {
  return ruleIds.some((id) => POLICY_RULES.find((rule) => rule.id === id)?.severity === 'high') ? 'high' : 'medium'
}

export function ruleLabels(ids: RuleId[]): string {
  return ids.map((id) => POLICY_RULES.find((rule) => rule.id === id)?.label ?? id).join(', ')
}
