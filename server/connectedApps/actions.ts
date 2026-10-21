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

/** Sends a plain-text email from the person's own mailbox. The company's server never sees their mailbox, only sends. */
export async function sendEmail(account: Account, message: { to: string[]; subject: string; text: string }) {
  if (!(account.features as string[]).includes('email')) throw new ConnectError(409, 'Email was not connected for this account')
  const token = await accessTokenFor(account)
  const ep = endpoints(account.provider as Provider)
  if (account.provider === 'google') {
    const raw = [`To: ${message.to.join(', ')}`, `Subject: ${encodeHeader(message.subject)}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(message.text, 'utf8').toString('base64')].join('\r\n')
    await call(`${ep.api}/gmail/v1/users/me/messages/send`, token, { method: 'POST', json: { raw: Buffer.from(raw).toString('base64url') } })
  } else {
    await call(`${ep.api}/me/sendMail`, token, { method: 'POST', json: { message: { subject: message.subject, body: { contentType: 'Text', content: message.text }, toRecipients: message.to.map((address) => ({ emailAddress: { address } })) }, saveToSentItems: true } })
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
