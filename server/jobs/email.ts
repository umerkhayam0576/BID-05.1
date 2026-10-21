import nodemailer from 'nodemailer'

/**
 * Outgoing email over SMTP, configured from the server environment:
 *   SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for implicit TLS, usually port 465),
 *   SMTP_USER, SMTP_PASS, SMTP_FROM (required), SMTP_ALLOW_INSECURE ("true" lets mail go without TLS: for local testing only).
 *
 * "Configured" only means the settings exist. A provider is reported as working only after a real test message
 * succeeded (see POST /api/system/test-email).
 */

export interface EmailAttachment { filename: string; content: Buffer; contentType?: string }
export interface EmailMessage { to: string; subject: string; text: string; replyTo?: string; attachments?: EmailAttachment[] }

/** The biggest file that is attached to a message. Larger files stay in the portal. */
export const MAX_EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024

export const emailConfigured = () => Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_FROM?.trim())

const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/

export const isDeliverableAddress = (value: string) => ADDRESS.test(value) && value.length <= 254

export async function sendEmail(message: EmailMessage): Promise<{ messageId: string }> {
  if (!emailConfigured()) throw new Error('Email is not configured on the server (SMTP_HOST and SMTP_FROM)')
  // A recipient or subject that smuggles a line break could add headers (header injection), so both are validated.
  if (!isDeliverableAddress(message.to)) throw new Error('The recipient address is not valid')
  const subject = message.subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
  const secure = process.env.SMTP_SECURE === 'true'
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST!.trim(),
    port: Number(process.env.SMTP_PORT) || (secure ? 465 : 587),
    secure,
    requireTLS: !secure && process.env.SMTP_ALLOW_INSECURE !== 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
  try {
    const replyTo = message.replyTo && isDeliverableAddress(message.replyTo) ? message.replyTo : undefined
    const result = await transport.sendMail({ from: process.env.SMTP_FROM!.trim(), to: message.to, subject, text: message.text, replyTo, attachments: message.attachments?.map((a) => ({ filename: a.filename.replace(/[\r\n"]+/g, '_'), content: a.content, contentType: a.contentType })) })
    return { messageId: String(result.messageId ?? '') }
  } finally {
    transport.close()
  }
}
