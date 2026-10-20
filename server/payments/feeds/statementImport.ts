import { createHash } from 'node:crypto'
import { FeedError, currencyCode, hashOf, majorAmount, occurredAt } from './adapters'
import type { NormalizedMovement } from './adapters'

/**
 * Statement import: the way any bank or provider that can export a CSV gets into the books, without live credentials.
 * It is strict on purpose. A file with ANY bad line is refused as a whole, with the line numbers, so the books never hold half a statement.
 * Dates must be ISO (2026-03-31 or 2026-03-31T10:00:00Z): ambiguous formats like 03/04/2026 are refused rather than guessed.
 * A line without its own id gets a fingerprint of its content (plus its position among identical lines), so importing the same file twice adds nothing.
 */

export const MAX_STATEMENT_BYTES = 2 * 1024 * 1024
export const MAX_STATEMENT_ROWS = 5000

const ALIASES: Record<string, string[]> = {
  id: ['id', 'transaction id', 'transaction_id', 'txn id', 'external id', 'reference id', 'transfer id'],
  date: ['date', 'booking date', 'posted date', 'created', 'created on', 'occurred at', 'occurredat', 'time', 'timestamp', 'value date'],
  amount: ['amount', 'net amount', 'net', 'value'],
  debit: ['debit', 'money out', 'withdrawal', 'withdrawals', 'paid out'],
  credit: ['credit', 'money in', 'deposit', 'deposits', 'paid in'],
  currency: ['currency', 'ccy', 'currency code'],
  description: ['description', 'details', 'memo', 'narrative', 'note', 'notes'],
  counterparty: ['counterparty', 'name', 'payee', 'payer', 'merchant', 'beneficiary', 'from/to'],
  reference: ['reference', 'payment reference', 'ref', 'invoice', 'invoice number'],
  fee: ['fee', 'fees', 'charge', 'charges'],
  method: ['method', 'payment method', 'channel'],
  direction: ['direction'],
}

/** A minimal RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF, a leading byte-order mark. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some((f) => f.trim() !== '')) rows.push(row)
      row = []
    } else field += c
  }
  if (quoted) throw new FeedError(422, 'The file has a quote that is never closed')
  row.push(field)
  if (row.some((f) => f.trim() !== '')) rows.push(row)
  return rows
}

interface Columns { [key: string]: number | undefined }

function columnsOf(header: string[]): Columns {
  const names = header.map((h) => h.trim().toLowerCase())
  const out: Columns = {}
  for (const [key, aliases] of Object.entries(ALIASES)) {
    const index = names.findIndex((n) => aliases.includes(n))
    if (index >= 0) out[key] = index
  }
  return out
}

/** "1,234.50" → "1234.50"; "(12.00)" or "-12.00" → negative. Anything else with letters or odd separators is refused. */
function signedAmount(raw: string): { value: string; negative: boolean } {
  let s = raw.trim().replace(/^[+]/, '')
  let negative = false
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1) }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1) }
  s = s.replace(/^[A-Za-z$€£]{1,3}\s*/, '')
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '')
  return { value: majorAmount(s, 'amount', false), negative }
}

function isoDate(raw: string): Date {
  const s = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) throw new FeedError(422, `"${s}" is not an ISO date (YYYY-MM-DD). Export the statement with ISO dates`)
  return occurredAt(s.replace(' ', 'T'))
}

export interface ImportResult { movements: NormalizedMovement[]; errors: Array<{ line: number; message: string }>; rows: number }

export function parseStatement(csv: string, options: { defaultCurrency?: string; defaultMethod?: string } = {}): ImportResult {
  if (Buffer.byteLength(csv, 'utf8') > MAX_STATEMENT_BYTES) throw new FeedError(413, 'The statement is larger than 2 MB. Split it into smaller files')
  const rows = parseCsv(csv)
  if (rows.length < 2) throw new FeedError(422, 'The file needs a header line and at least one transaction')
  if (rows.length - 1 > MAX_STATEMENT_ROWS) throw new FeedError(422, `At most ${MAX_STATEMENT_ROWS} transactions per file`)
  const cols = columnsOf(rows[0])
  if (cols.date === undefined) throw new FeedError(422, 'No date column found. Expected a header such as "Date"')
  if (cols.amount === undefined && cols.debit === undefined && cols.credit === undefined) throw new FeedError(422, 'No amount column found. Expected "Amount", or "Debit" and "Credit"')
  if (cols.currency === undefined && !options.defaultCurrency) throw new FeedError(422, 'No currency column found. Add a "Currency" column or say which currency the statement is in')
  const fallbackCurrency = options.defaultCurrency ? currencyCode(options.defaultCurrency) : null

  const errors: ImportResult['errors'] = []
  const movements: NormalizedMovement[] = []
  const seen = new Map<string, number>()
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2
    const cell = (key: string) => (cols[key] === undefined ? '' : (cells[cols[key]!] ?? '').trim())
    try {
      let direction: 'in' | 'out'
      let amount: string
      if (cols.amount !== undefined && cell('amount') !== '') {
        const a = signedAmount(cell('amount'))
        const stated = cell('direction').toLowerCase()
        direction = stated === 'in' || stated === 'out' ? stated : (a.negative ? 'out' : 'in')
        amount = a.value
      } else if (cell('credit') !== '' && cell('debit') === '') { direction = 'in'; amount = signedAmount(cell('credit')).value }
      else if (cell('debit') !== '' && cell('credit') === '') { direction = 'out'; amount = signedAmount(cell('debit')).value }
      else throw new FeedError(422, 'Needs exactly one of amount, debit or credit')
      const currency = cols.currency !== undefined && cell('currency') !== '' ? currencyCode(cell('currency')) : fallbackCurrency
      if (!currency) throw new FeedError(422, 'The currency is missing')
      const date = isoDate(cell('date'))
      const feeAmount = cell('fee') === '' ? '0.00' : signedAmount(cell('fee')).value
      const description = cell('description') || null
      const counterparty = cell('counterparty') || null
      const reference = cell('reference') || null
      let externalId = cell('id')
      if (!externalId) {
        const fingerprint = createHash('sha256').update([date.toISOString(), direction, amount, currency, description ?? '', counterparty ?? '', reference ?? ''].join('|')).digest('hex').slice(0, 24)
        const n = (seen.get(fingerprint) ?? 0) + 1
        seen.set(fingerprint, n)
        externalId = `row-${fingerprint}-${n}`
      }
      movements.push({
        externalId: externalId.slice(0, 200), direction, kind: 'payment', amount, feeAmount, currency, status: 'succeeded', method: (cell('method') || options.defaultMethod || null)?.slice(0, 40) ?? null,
        counterpartyName: counterparty?.slice(0, 200) ?? null, reference: reference?.slice(0, 200) ?? null, description: description?.slice(0, 500) ?? null, occurredAt: date,
        details: { feeReported: cols.fee !== undefined, line, rowHash: hashOf(cells.join(',')) },
      })
    } catch (error) {
      errors.push({ line, message: error instanceof Error ? error.message : 'Unreadable line' })
    }
  })
  // The same id twice in one file is a mistake in the file, not a duplicate to quietly drop.
  const ids = new Map<string, number>()
  for (const m of movements) {
    const first = ids.get(m.externalId)
    if (first !== undefined) errors.push({ line: (m.details.line as number), message: `The id "${m.externalId}" already appears on line ${first}` })
    else ids.set(m.externalId, m.details.line as number)
  }
  return { movements, errors, rows: rows.length - 1 }
}
