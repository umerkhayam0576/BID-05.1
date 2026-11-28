import { jsPDF } from 'jspdf'
import { csvCell } from '../reports/routes'
import { monthName } from './figures'
import type { Line } from './figures'
import type { PersonalFigures } from './personalFigures'

/** The personal statement drawn three ways: email text (totals only), CSV (every transaction) and PDF (totals, then every transaction). */

type Detail = { rows: Array<{ date: string; account: string; currency: string; type: string; category: string; description: string; amount: string }>; truncated: boolean }

const num = (v: string) => {
  const [whole, frac = '00'] = v.replace('-', '').split('.')
  return `${v.startsWith('-') ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`
}
const money = (v: string, c: string) => `${num(v)} ${c}`

export const personalSubject = (f: PersonalFigures) => `Your monthly statement: ${monthName(f.period)}`

export function personalText(f: PersonalFigures, id: string, hash: string, opts: { protectedPdf: boolean; link?: string }): string {
  const lines: string[] = [`Personal monthly statement for ${f.person.name}`, `Period: ${monthName(f.period)} (${f.from} to ${f.to})`, '']
  if (!f.currencies.length) lines.push('There was no money activity this month.', '')
  for (const c of f.currencies) {
    const cur = c.currency
    lines.push(`=== ${cur} ===`, `Cash at the start of the month: ${money(c.cash.opening, cur)}`, `Cash at the end of the month:   ${money(c.cash.closing, cur)}  (change ${money(c.cash.change, cur)})`)
    for (const a of c.accounts) lines.push(`  - ${a.label}: ${money(a.amount, cur)}`)
    lines.push('', `Money in:    ${money(c.income.total, cur)}`)
    for (const l of c.income.lines) lines.push(`  - ${l.label}: ${money(l.amount, cur)}`)
    lines.push(`Money out:   ${money(c.spending.total, cur)}`)
    for (const l of c.spending.lines) lines.push(`  - ${l.label}: ${money(l.amount, cur)}`)
    lines.push(`Saved:       ${money(c.saved, cur)}`)
    const co = c.fromCompanies
    if (co.distributionsPaid !== '0.00' || co.capitalPutIn !== '0.00' || co.loansRepaid !== '0.00') {
      lines.push('', 'With your companies this month:', `  - Paid to you (distributions): ${money(co.distributionsPaid, cur)}`, `  - Put in by you (capital): ${money(co.capitalPutIn, cur)}`, `  - Repaid to you (loans): ${money(co.loansRepaid, cur)}`)
    }
    const p = c.position
    lines.push('', 'What you own and owe (as recorded on the day this statement was made):', `  - Investments and other assets: ${money(p.investmentsAndOtherAssets, cur)}`, `  - Property: ${money(p.property, cur)}`, `  - Your stake in companies: ${money(p.companyStakes, cur)}`, `  - Mortgages: ${money(p.mortgages, cur)}`, `  - Debts: ${money(p.debts, cur)}`, `  - Net worth: ${money(p.netWorth, cur)}`, '')
  }
  lines.push(opts.protectedPdf ? 'The attached PDF holds every transaction. It is password protected with the password set in your statement settings.' : 'The attached PDF holds the summary and every transaction; the CSV holds every transaction for a spreadsheet.')
  lines.push('', 'Keep this email. If you ever need to check your records, compare these figures with the statement of the same month in the app.', `Statement ID: ${id}`, `Fingerprint (SHA-256 of the figures): ${hash}`)
  if (opts.link) lines.push('', `Open the app: ${opts.link}`)
  lines.push('', 'You can turn this off or add another address in the Personal Finance settings.', '', 'Refay Management')
  return lines.join('\n')
}

export function personalCsv(f: PersonalFigures, detail: Detail, id: string, hash: string): string {
  const out: string[] = []
  const row = (...cells: Array<string | number>) => out.push(cells.map((c) => csvCell(c)).join(','))
  row('Personal monthly statement', f.person.name, monthName(f.period)); row('Statement ID', id); row('Fingerprint (SHA-256)', hash); row()
  for (const c of f.currencies) {
    row('Currency', c.currency); row('Cash at start', c.cash.opening); row('Cash at end', c.cash.closing); row('Money in', c.income.total); row('Money out', c.spending.total); row('Saved', c.saved)
    for (const [t, ls] of [['Account at end', c.accounts], ['Money in', c.income.lines], ['Money out', c.spending.lines]] as Array<[string, Line[]]>) for (const l of ls) row(t, l.label, l.amount)
    row('Paid to you by companies', c.fromCompanies.distributionsPaid); row('Put in by you', c.fromCompanies.capitalPutIn); row('Loans repaid to you', c.fromCompanies.loansRepaid)
    for (const [k, v] of Object.entries(c.position)) row(`Position: ${k}`, v)
    row()
  }
  row('Every transaction of the month'); row('Date', 'Account', 'Currency', 'Type', 'Category', 'Description', 'Amount')
  for (const r of detail.rows) row(r.date, r.account, r.currency, r.type, r.category, r.description, r.amount)
  if (detail.truncated) row('The list was cut at its limit; the app holds the rest.')
  return `﻿${out.join('\r\n')}\r\n`
}

const DETAIL_LIMIT_IN_PDF = 1500

export function personalPdf(f: PersonalFigures, detail: Detail, id: string, hash: string, password?: string): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', ...(password ? { encryption: { userPassword: password, ownerPassword: `${password}:${id}`, userPermissions: ['print'] as Array<'print'> } } : {}) })
  const W = 595, H = 842, M = 40
  let y = M
  const ensure = (need: number) => { if (y + need > H - M) { doc.addPage(); y = M } }
  const text = (s: string, x: number, size = 10, style: 'normal' | 'bold' = 'normal', align: 'left' | 'right' = 'left') => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.text(s, x, y, { align }) }
  const rowOf = (label: string, value: string, bold = false) => { ensure(14); text(label, M + 8, 10, bold ? 'bold' : 'normal'); text(value, W - M, 10, bold ? 'bold' : 'normal', 'right'); y += 14 }
  text(f.person.name, M, 18, 'bold'); y += 20
  text(`Personal monthly statement: ${monthName(f.period)} (${f.from} to ${f.to})`, M, 11); y += 14
  text(`Statement ID ${id}`, M, 8); y += 11
  text(`Fingerprint (SHA-256) ${hash}`, M, 7); y += 18
  if (!f.currencies.length) { text('There was no money activity this month.', M); y += 14 }
  for (const c of f.currencies) {
    const cur = c.currency
    ensure(120); doc.setDrawColor(180); doc.line(M, y, W - M, y); y += 16
    text(cur, M, 13, 'bold'); y += 16
    rowOf('Cash at the start of the month', money(c.cash.opening, cur)); rowOf('Cash at the end of the month', money(c.cash.closing, cur), true)
    for (const a of c.accounts) rowOf(`  ${a.label}`, money(a.amount, cur)); y += 4
    const section = (title: string, total: string, ls: Line[]) => { ensure(28); text(title, M, 11, 'bold'); y += 14; for (const l of ls) rowOf(l.label, money(l.amount, cur)); rowOf(`Total ${title.toLowerCase()}`, money(total, cur), true); y += 4 }
    section('Money in', c.income.total, c.income.lines); section('Money out', c.spending.total, c.spending.lines)
    rowOf('Saved this month', money(c.saved, cur), true); y += 6
    ensure(60); text('With your companies this month', M, 11, 'bold'); y += 14
    rowOf('Paid to you (distributions)', money(c.fromCompanies.distributionsPaid, cur)); rowOf('Put in by you (capital)', money(c.fromCompanies.capitalPutIn, cur)); rowOf('Repaid to you (loans)', money(c.fromCompanies.loansRepaid, cur)); y += 4
    ensure(100); text('What you own and owe (as recorded when this was made)', M, 11, 'bold'); y += 14
    const p = c.position
    rowOf('Investments and other assets', money(p.investmentsAndOtherAssets, cur)); rowOf('Property', money(p.property, cur)); rowOf('Your stake in companies', money(p.companyStakes, cur)); rowOf('Mortgages', money(p.mortgages, cur)); rowOf('Debts', money(p.debts, cur)); rowOf('Net worth', money(p.netWorth, cur), true)
  }
  if (detail.rows.length) {
    doc.addPage(); y = M
    text('Every transaction of the month', M, 12, 'bold'); y += 16
    const header = () => { text('Date', M, 8, 'bold'); text('Account / description', M + 62, 8, 'bold'); text('Amount', W - M, 8, 'bold', 'right'); y += 11 }
    header()
    for (const r of detail.rows.slice(0, DETAIL_LIMIT_IN_PDF)) {
      if (y + 11 > H - M) { doc.addPage(); y = M; header() }
      text(r.date, M, 7); text(`${r.account}: ${r.category ? `${r.category}, ` : ''}${r.description}`.slice(0, 80), M + 62, 7)
      text(`${r.type === 'expense' ? '-' : ''}${num(r.amount)} ${r.currency}`, W - M, 7, 'normal', 'right'); y += 10
    }
    if (detail.truncated || detail.rows.length > DETAIL_LIMIT_IN_PDF) { y += 6; ensure(12); text('This list is cut at its limit. The app holds every transaction.', M, 8) }
  }
  return Buffer.from(doc.output('arraybuffer'))
}
