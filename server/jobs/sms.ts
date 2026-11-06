/**
 * Text messages (SMS) through Twilio, configured from the server environment:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and either TWILIO_FROM (a number you own, +15551234567) or TWILIO_MESSAGING_SERVICE_SID.
 *
 * "Configured" only means the settings exist. Nothing here pretends a text was sent: a failure from Twilio is thrown to the job queue,
 * which retries it and shows it to administrators.
 */

export const smsConfigured = () => Boolean(
  process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim()
  && (process.env.TWILIO_FROM?.trim() || process.env.TWILIO_MESSAGING_SERVICE_SID?.trim()),
)

const E164 = /^\+[1-9]\d{7,14}$/

/** A phone number as people type it ("+1 (555) 123-4567") → "+15551234567", or null when it is not an international number. */
export function toE164(value: string | null | undefined): string | null {
  const cleaned = (value ?? '').replace(/[\s().-]/g, '')
  return E164.test(cleaned) ? cleaned : null
}

export async function sendSms(to: string, text: string): Promise<{ id: string }> {
  if (!smsConfigured()) throw new Error('Text messages are not configured on the server (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM)')
  const number = toE164(to)
  if (!number) throw new Error('The phone number is not a valid international number')
  const sid = process.env.TWILIO_ACCOUNT_SID!.trim()
  const body = new URLSearchParams({ To: number, Body: text.slice(0, 600) })
  if (process.env.TWILIO_MESSAGING_SERVICE_SID?.trim()) body.set('MessagingServiceSid', process.env.TWILIO_MESSAGING_SERVICE_SID.trim())
  else body.set('From', process.env.TWILIO_FROM!.trim())
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN!.trim()}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  })
  const result = await response.json().catch(() => ({})) as { sid?: string; message?: string }
  if (!response.ok) throw new Error(`The text message was refused: ${result.message ?? response.status}`)
  return { id: String(result.sid ?? '') }
}
