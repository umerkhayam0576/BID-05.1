import { connectedAccounts } from '../db/app-schema'
import type { Report } from '../reports/routes'
import { toCsv } from '../reports/routes'
import { ConnectError, accessTokenFor } from './service'
import { endpoints } from './providers'
import type { Provider } from './providers'

type Account = typeof connectedAccounts.$inferSelect

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/

/** Addresses and subjects must be on one line: a line break would let someone add hidden recipients or headers. */
export function cleanLine(value: unknown, max: number): string {
  return (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function parseMessage(body: Record<string, unknown>) {
  const to = (Array.isArray(body.to) ? body.to : [body.to]).map((v) => cleanLine(v, 254).toLowerCase()).filter(Boolean)
  if (!to.length || to.length > 10) throw new ConnectError(400, 'Choose between 1 and 10 recipients')
  const bad = to.find((a) => !EMAIL.test(a))
  if (bad) throw new ConnectError(400, `"${bad}" is not an email address`)
  const subject = cleanLine(body.subject, 200)
  const text = typeof body.text === 'string' ? body.text.slice(0, 20_000) : ''
  if (!subject || !text.trim()) throw new ConnectError(400, 'A subject and a message are required')
  return { to: [...new Set(to)], subject, text }
}

const encodeHeader = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`)

async function call(url: string, token: string, init: { method?: string; json?: unknown; body?: string | Uint8Array; headers?: Record<string, string> } = {}) {
  const response = await fetch(url, {
    method: init.method ?? 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    body: (init.json !== undefined ? JSON.stringify(init.json) : init.body) as BodyInit | undefined,
  })
  const payload = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) {
    const message = String(payload?.error?.message ?? payload?.error_description ?? payload?.error ?? 'The provider refused the request')
    throw new ConnectError(response.status === 401 || response.status === 403 ? 409 : 502, response.status === 401 ? 'This account needs to be connected again' : message, response.status === 401 ? 'needs_reconnect' : undefined)
  }
  return payload
}

export interface MailAttachment { name: string; contentType: string; content: Buffer }
/** Microsoft's simple send call carries files inside the request, which it limits to about 4 MB, so a file above this goes another way. */
export const MICROSOFT_ATTACHMENT_LIMIT = 3 * 1024 * 1024
export const GOOGLE_ATTACHMENT_LIMIT = 20 * 1024 * 1024

const safeName = (value: string) => value.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file'
const wrap64 = (buffer: Buffer) => (buffer.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')

/** Sends an email from the person's own mailbox, with files attached if given. The company's server never sees their mailbox, only sends. */
export async function sendEmail(account: Account, message: { to: string[]; subject: string; text: string; attachments?: MailAttachment[] }) {
  if (!(account.features as string[]).includes('email')) throw new ConnectError(409, 'Email was not connected for this account')
  const files = message.attachments ?? []
  const total = files.reduce((n, f) => n + f.content.length, 0)
  const limit = account.provider === 'google' ? GOOGLE_ATTACHMENT_LIMIT : MICROSOFT_ATTACHMENT_LIMIT
  if (total > limit) throw new ConnectError(413, `This file is too large to send from ${account.provider === 'google' ? 'Gmail' : 'Outlook'} here (limit ${Math.round(limit / 1048576)} MB). Send it with the company's mail instead, or share it from the portal.`, 'too_large')
  const token = await accessTokenFor(account)
  const ep = endpoints(account.provider as Provider)
  if (account.provider === 'google') {
    const head = [`To: ${message.to.join(', ')}`, `Subject: ${encodeHeader(message.subject)}`, 'MIME-Version: 1.0']
    const body = (text: string) => ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(text, 'utf8').toString('base64')]
    let raw: string
    if (!files.length) raw = [...head, ...body(message.text)].join('\r\n')
    else {
      const boundary = `bx_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
      const parts = [`--${boundary}`, ...body(message.text)]
      for (const f of files) parts.push(`--${boundary}`, `Content-Type: ${f.contentType}; name="${safeName(f.name)}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${safeName(f.name)}"`, '', wrap64(f.content))
      parts.push(`--${boundary}--`)
      raw = [...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts].join('\r\n')
    }
    await call(`${ep.api}/gmail/v1/users/me/messages/send`, token, { method: 'POST', json: { raw: Buffer.from(raw).toString('base64url') } })
  } else {
    const attachments = files.map((f) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: safeName(f.name), contentType: f.contentType, contentBytes: f.content.toString('base64') }))
    await call(`${ep.api}/me/sendMail`, token, { method: 'POST', json: { message: { subject: message.subject, body: { contentType: 'Text', content: message.text }, toRecipients: message.to.map((address) => ({ emailAddress: { address } })), ...(attachments.length ? { attachments } : {}) }, saveToSentItems: true } })
  }
}

/** Saves a report to the person's own storage: a new Google Sheet, or a CSV file in the app's folder on OneDrive. Returns where to find it. */
export async function exportReport(account: Account, report: Report, title: string) {
  if (!(account.features as string[]).includes('files')) throw new ConnectError(409, 'Files were not connected for this account')
  const token = await accessTokenFor(account)
  const ep = endpoints(account.provider as Provider)
  if (account.provider === 'google') {
    const created = await call(`${ep.sheets}/v4/spreadsheets`, token, { method: 'POST', json: { properties: { title } } })
    const id = String(created.spreadsheetId ?? '')
    if (!id) throw new ConnectError(502, 'The provider did not create the spreadsheet')
    const header = report.columns.map((c) => c.label)
    // RAW: every cell is stored as the text it is, so nothing in a report can run as a formula.
    const values = [header, ...report.rows.map((r) => report.columns.map((c) => (r[c.key] ?? '') as string | number)), ...(report.totals.length ? [[], ...report.totals.map((t) => [t.label, t.value])] : [])]
    await call(`${ep.sheets}/v4/spreadsheets/${encodeURIComponent(id)}/values/A1?valueInputOption=RAW`, token, { method: 'PUT', json: { range: 'A1', majorDimension: 'ROWS', values } })
    return { url: String(created.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${id}`), name: title }
  }
  const name = `${title.replace(/[^\w .-]+/g, '_')}.csv`
  const uploaded = await call(`${ep.api}/me/drive/special/approot:/${encodeURIComponent(name)}:/content`, token, { method: 'PUT', body: new Uint8Array(Buffer.from(toCsv(report), "utf8")), headers: { 'Content-Type': 'text/csv' } })
  return { url: String(uploaded.webUrl ?? ''), name }
}
