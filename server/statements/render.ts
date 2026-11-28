import { jsPDF } from 'jspdf'
import { csvCell } from '../reports/routes'
import { monthName } from './figures'
import type { CurrencyFigures, Line, StatementFigures } from './figures'

/** The same figures drawn three ways: the email text (totals only), the CSV (every line), and the PDF (totals, then every line). */

const num = (v: string) => {
  const [whole, frac = '00'] = v.replace('-', '').split('.')
  return `${v.startsWith('-') ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`
}
const money = (v: string, c: string) => `${num(v)} ${c}`

export function emailSubject(f: StatementFigures) {
  return `Monthly statement: ${f.company.name}, ${monthName(f.period)}`
}

export function emailText(f: StatementFigures, id: string, hash: string, opts: { protectedPdf: boolean; link?: string }): string {
  const lines: string[] = [`Monthly statement for ${f.company.name}`, `Period: ${monthName(f.period)} (${f.from} to ${f.to})`, '']
  if (!f.currencies.length) lines.push('There was no money activity this month.', '')
  for (const c of f.currencies) {
    lines.push(`=== ${c.currency} ===`)
    lines.push(`Cash at the start of the month: ${money(c.cash.opening, c.currency)}`)
    lines.push(`Cash at the end of the month:   ${money(c.cash.closing, c.currency)}  (change ${money(c.cash.change, c.currency)})`)
    lines.push('', `Revenue earned:   ${money(c.revenue.total, c.currency)}`)
    lines.push(`Expenses:         ${money(c.expenses.total, c.currency)}`)
    lines.push(`Net result:       ${money(c.netResult, c.currency)}`)
    lines.push('', `Money received:   ${money(c.moneyIn.total, c.currency)}`)
    for (const l of c.moneyIn.lines) lines.push(`  - ${l.label}: ${money(l.amount, c.currency)}`)
    lines.push(`Money paid out:   ${money(c.moneyOut.total, c.currency)}`)
    for (const l of c.moneyOut.lines) lines.push(`  - ${l.label}: ${money(l.amount, c.currency)}`)
    if (c.invoicing) {
      lines.push('', `Invoiced this month (${c.invoicing.invoicedCount}): ${money(c.invoicing.invoiced, c.currency)}`)
      lines.push(`Still owed by clients (when this was made): ${money(c.invoicing.outstanding, c.currency)}, of which overdue ${money(c.invoicing.overdue, c.currency)}`)
    }
    if (c.reserve) {
      lines.push('', `Emergency fund (${c.reserve.accountName}): added ${money(c.reserve.added, c.currency)}, taken out ${money(c.reserve.withdrawn, c.currency)}, balance at month end ${money(c.reserve.closing, c.currency)}`)
    }
    lines.push('')
  }
  lines.push(opts.protectedPdf ? 'The attached PDF holds the full detail, line by line. It is password protected with the password set in Settings.' : 'The attached PDF holds the summary and every line; the CSV holds every line for a spreadsheet.')
  lines.push('', 'Keep this email. If the portal is ever unavailable, or you want to check it, compare these figures with the statement of the same month in the portal.', `Statement ID: ${id}`, `Fingerprint (SHA-256 of the figures): ${hash}`)
  if (opts.link) lines.push('', `Open the portal: ${opts.link}`)
  lines.push('', 'You can change who receives this, or turn it off, under Settings > Monthly statements.', '', 'Refay Management')
  return lines.join('\n')
}

export function toCsv(f: StatementFigures, detail: { rows: Array<{ date: string; number: number; currency: string; source: string; memo: string; account_code: string; account: string; debit: string; credit: string }>; truncated: boolean }, id: string, hash: string): string {
  const out: string[] = []
  const row = (...cells: Array<string | number>) => out.push(cells.map((c) => csvCell(c)).join(','))
  row('Monthly statement', f.company.name, monthName(f.period)); row('Statement ID', id); row('Fingerprint (SHA-256)', hash); row()
  for (const c of f.currencies) {
    row('Currency', c.currency)
    row('Cash at start', c.cash.opening); row('Cash at end', c.cash.closing); row('Revenue', c.revenue.total); row('Expenses', c.expenses.total); row('Net result', c.netResult)
    for (const [title, lines] of [['Revenue', c.revenue.lines], ['Expenses', c.expenses.lines], ['Money received', c.moneyIn.lines], ['Money paid out', c.moneyOut.lines]] as Array<[string, Line[]]>) for (const l of lines) row(title, l.label, l.amount)
    if (c.invoicing) { row('Invoiced this month', c.invoicing.invoiced); row('Still owed by clients', c.invoicing.outstanding); row('Of which overdue', c.invoicing.overdue) }
    if (c.reserve) { row('Emergency fund added', c.reserve.added); row('Emergency fund taken out', c.reserve.withdrawn); row('Emergency fund balance at end', c.reserve.closing) }
    row()
  }
  row('Every ledger line of the month')
  row('Date', 'Entry', 'Currency', 'Source', 'Memo', 'Account code', 'Account', 'Debit', 'Credit')
  for (const r of detail.rows) row(r.date, r.number, r.currency, r.source, r.memo, r.account_code, r.account, r.debit, r.credit)
  if (detail.truncated) row('The list was cut at its limit; the portal holds the rest.')
  return `﻿${out.join('\r\n')}\r\n`
}

const DETAIL_LIMIT_IN_PDF = 1500

export function toPdf(f: StatementFigures, detail: { rows: Array<{ date: string; number: number; currency: string; memo: string; account: string; debit: string; credit: string }>; truncated: boolean }, id: string, hash: string, password?: string): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', ...(password ? { encryption: { userPassword: password, ownerPassword: `${password}:${id}`, userPermissions: ['print'] as Array<'print'> } } : {}) })
  const W = 595, H = 842, M = 40
  let y = M
  const ensure = (need: number) => { if (y + need > H - M) { doc.addPage(); y = M } }
  const text = (s: string, x: number, size = 10, style: 'normal' | 'bold' = 'normal', align: 'left' | 'right' = 'left') => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.text(s, x, y, { align }) }
  const rowOf = (label: string, value: string, bold = false) => { ensure(14); text(label, M + 8, 10, bold ? 'bold' : 'normal'); text(value, W - M, 10, bold ? 'bold' : 'normal', 'right'); y += 14 }

  text(f.company.name, M, 18, 'bold'); y += 20
  text(`Monthly statement: ${monthName(f.period)} (${f.from} to ${f.to})`, M, 11); y += 14
  text(`Statement ID ${id}`, M, 8); y += 11
  text(`Fingerprint (SHA-256) ${hash}`, M, 7); y += 18
  if (!f.currencies.length) { text('There was no money activity this month.', M); y += 14 }
  for (const c of f.currencies) {
    ensure(120)
    doc.setDrawColor(180); doc.line(M, y, W - M, y); y += 16
    text(c.currency, M, 13, 'bold'); y += 16
    rowOf('Cash at the start of the month', money(c.cash.opening, c.currency))
    rowOf('Cash at the end of the month', money(c.cash.closing, c.currency))
    rowOf('Change in cash', money(c.cash.change, c.currency)); y += 4
    const section = (title: string, total: string, lines: Line[]) => { ensure(28); text(title, M, 11, 'bold'); y += 14; for (const l of lines) rowOf(l.label, money(l.amount, c.currency)); rowOf(`Total ${title.toLowerCase()}`, money(total, c.currency), true); y += 4 }
    section('Revenue', c.revenue.total, c.revenue.lines)
    section('Expenses', c.expenses.total, c.expenses.lines)
    rowOf('Net result (revenue less expenses)', money(c.netResult, c.currency), true); y += 6
    section('Money received', c.moneyIn.total, c.moneyIn.lines)
    section('Money paid out', c.moneyOut.total, c.moneyOut.lines)
    if (c.invoicing) {
      ensure(60); text('Invoicing', M, 11, 'bold'); y += 14
      rowOf(`Invoiced this month (${c.invoicing.invoicedCount})`, money(c.invoicing.invoiced, c.currency))
      rowOf('Still owed by clients when this was made', money(c.invoicing.outstanding, c.currency))
      rowOf('Of which overdue', money(c.invoicing.overdue, c.currency)); y += 4
    }
    if (c.reserve) {
      ensure(60); text(`Emergency fund (${c.reserve.accountName})`, M, 11, 'bold'); y += 14
      rowOf('Added this month', money(c.reserve.added, c.currency)); rowOf('Taken out this month', money(c.reserve.withdrawn, c.currency)); rowOf('Balance at the end of the month', money(c.reserve.closing, c.currency), true); y += 4
    }
  }
  if (detail.rows.length) {
    doc.addPage(); y = M
    text('Every ledger line of the month', M, 12, 'bold'); y += 16
    const shown = detail.rows.slice(0, DETAIL_LIMIT_IN_PDF)
    const header = () => { text('Date', M, 8, 'bold'); text('Entry', M + 58, 8, 'bold'); text('Account / memo', M + 92, 8, 'bold'); text('Debit', W - M - 70, 8, 'bold', 'right'); text('Credit', W - M, 8, 'bold', 'right'); y += 11 }
    header()
    for (const r of shown) {
      if (y + 11 > H - M) { doc.addPage(); y = M; header() }
      text(r.date, M, 7); text(String(r.number), M + 58, 7); text(`${r.account}: ${r.memo}`.slice(0, 70), M + 92, 7)
      if (r.debit !== '0.00') text(`${num(r.debit)} ${r.currency}`, W - M - 70, 7, 'normal', 'right')
      if (r.credit !== '0.00') text(`${num(r.credit)} ${r.currency}`, W - M, 7, 'normal', 'right')
      y += 10
    }
    if (detail.truncated || detail.rows.length > DETAIL_LIMIT_IN_PDF) { y += 6; ensure(12); text('This list is cut at its limit. The portal holds every line.', M, 8) }
  }
  return Buffer.from(doc.output('arraybuffer'))
}
