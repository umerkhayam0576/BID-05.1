import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { once } from 'node:events'
import path from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { and, desc, eq, lt, sql } from 'drizzle-orm'
import { db } from '../db'
import { companyExports, memberships, users, workspaces } from '../db/app-schema'
import { safeError } from '../jobs/queue'
import { companyTables, NEVER_EXPORT, safeIdentifier, SENSITIVE_COLUMN } from './tables'

/**
 * A copy of everything a company has stored, as one ZIP: every table as a spreadsheet-ready CSV file, every stored file, a manifest with the row counts and a
 * plain README. Secrets (tokens, keys, encrypted credentials) are left out and listed as left out. Made in the background, kept a few days for the owner to
 * download, then removed. It is the company's own data, so only its owner can ask for it, and every request and download is recorded.
 */

export class DataRightsError extends Error { constructor(public status: number, message: string) { super(message) } }

export const exportDir = () => path.resolve(process.env.EXPORT_DIR?.trim() || path.join(process.cwd(), 'private-exports'))
export const exportKeepDays = () => { const n = Number(process.env.EXPORT_KEEP_DAYS); return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 7 }
const storageRoot = () => path.resolve(process.env.FILE_STORAGE_ROOT || path.join(process.cwd(), 'private-storage'))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PAGE = 2000

// ---- CSV
function cell(value: unknown): string {
  let text: string
  if (value === null || value === undefined) text = ''
  else if (value instanceof Date) text = value.toISOString()
  else if (Buffer.isBuffer(value)) text = `[binary data, ${value.length} bytes]`
  else if (typeof value === 'object') text = JSON.stringify(value)
  else text = String(value)
  // A cell that starts like a formula could run in a spreadsheet; an apostrophe in front keeps it plain text.
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

// ---- a ZIP written to disk without holding it in memory, waiting for the disk when it falls behind
class ZipFile {
  private zip = new Zip()
  private out: import('node:fs').WriteStream
  private hash = createHash('sha256')
  bytes = 0
  constructor(public target: string) {
    this.out = createWriteStream(target)
    this.zip.ondata = (err, chunk) => { if (err) throw err; this.hash.update(chunk); this.bytes += chunk.length; this.out.write(chunk) }
  }
  private async settle() { if (this.out.writableNeedDrain) await once(this.out, 'drain') }
  async addText(name: string, text: string) {
    const entry = new ZipDeflate(name, { level: 6 })
    this.zip.add(entry)
    entry.push(Buffer.from(text, 'utf8'), true)
    await this.settle()
  }
  /** An entry written in pieces: `write` is called with a function that appends text. */
  async addStream(name: string, produce: (append: (text: string) => Promise<void>) => Promise<void>, compress = true) {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name)
    this.zip.add(entry)
    await produce(async (text) => { entry.push(Buffer.from(text, 'utf8'), false); await this.settle() })
    entry.push(new Uint8Array(0), true)
    await this.settle()
  }
  async addFile(name: string, source: string) {
    const entry = new ZipPassThrough(name)
    this.zip.add(entry)
    const stream = createReadStream(source)
    let pending: Buffer | null = null
    for await (const chunk of stream) {
      if (pending) entry.push(pending, false)
      pending = chunk as Buffer
      await this.settle()
    }
    entry.push(pending ?? new Uint8Array(0), true)
    await this.settle()
  }
  async finish(): Promise<{ bytes: number; sha256: string }> {
    this.zip.end()
    await new Promise<void>((resolve, reject) => { this.out.end(() => resolve()); this.out.on('error', reject) })
    return { bytes: this.bytes, sha256: this.hash.digest('hex') }
  }
}

const safeName = (value: unknown) => String(value ?? 'file').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/^\.+/, '').slice(0, 90) || 'file'

export interface ExportSummary {
  generatedAt: string
  company: { id: string; name: string }
  tables: Record<string, number>
  files: { count: number; bytes: number; missing: number }
  leftOut: { tables: string[]; columns: string[] }
}

/** Builds the ZIP at `target` and returns what went in. */
export async function buildExport(workspaceId: string, target: string): Promise<{ summary: ExportSummary; bytes: number; sha256: string }> {
  const [company] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  if (!company) throw new DataRightsError(404, 'Company not found')
  const zip = new ZipFile(target)
  const tables = await companyTables()
  const counts: Record<string, number> = {}
  const leftOutColumns = new Set<string>()
  const storageRefs: Array<{ table: string; ref: string; name: string }> = []

  const csvOf = async (file: string, columns: string[], fetchPage: (last: string | null) => Promise<{ rows: Array<Record<string, unknown>>; last: string | null }>) => {
    let total = 0
    await zip.addStream(file, async (append) => {
      await append(`﻿${columns.map((c) => cell(c)).join(',')}\r\n`)
      let last: string | null = null
      for (;;) {
        const page = await fetchPage(last)
        if (page.rows.length === 0) break
        await append(page.rows.map((r) => `${columns.map((c) => cell(r[c])).join(',')}\r\n`).join(''))
        total += page.rows.length
        last = page.last
        if (page.rows.length < PAGE) break
      }
    })
    return total
  }

  // The company itself, and the people in it (name, email, role: never a password or a sign-in secret).
  await zip.addText('data/company.csv', `﻿${['id', 'name', 'country', 'currency', 'legal_structure', 'industry', 'tax_id', 'status', 'created_at'].join(',')}\r\n${[company.id, company.name, company.country, company.currency, company.legalStructure, company.industryLabel ?? company.industryType, company.taxId, company.status, company.createdAt].map(cell).join(',')}\r\n`)
  counts.company = 1
  const people = await db.select({ name: users.displayName, email: users.email, role: memberships.role, status: memberships.status, since: memberships.createdAt }).from(memberships).innerJoin(users, sql`${users.id}::text = ${memberships.userId}`).where(eq(memberships.workspaceId, workspaceId)) as Array<Record<string, unknown>>
  await zip.addText('data/people.csv', `﻿${['name', 'email', 'role', 'status', 'since'].join(',')}\r\n${people.map((p) => ['name', 'email', 'role', 'status', 'since'].map((k) => cell(p[k])).join(',')).join('\r\n')}${people.length ? '\r\n' : ''}`)
  counts.people = people.length

  const leftOutTables: string[] = []
  for (const table of tables) {
    if (NEVER_EXPORT.has(table.name)) { leftOutTables.push(table.name.replace(/^app_/, '')); continue }
    const columns = table.columns.filter((c) => { if (SENSITIVE_COLUMN.test(c)) { leftOutColumns.add(`${table.name.replace(/^app_/, '')}.${c}`); return false } return true })
    const id = safeIdentifier(table.name)
    const select = sql.raw(columns.map(safeIdentifier).join(', '))
    const total = await csvOf(`data/${table.name.replace(/^app_/, '')}.csv`, columns, async (last) => {
      const res = await db.execute(sql`select ${select}, ctid::text as "__tid" from ${sql.raw(id)} where workspace_id = ${workspaceId} ${last ? sql`and ctid > ${last}::tid` : sql``} order by ctid limit ${PAGE}`) as unknown as { rows?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
      const rows = Array.isArray(res) ? res : res.rows ?? []
      return { rows, last: rows.length ? String(rows[rows.length - 1].__tid) : null }
    })
    counts[table.name.replace(/^app_/, '')] = total
    if (table.columns.includes('storage_ref')) {
      const refs = await db.execute(sql`select storage_ref as ref, ${sql.raw(table.columns.includes('file_name') ? 'file_name' : "''")} as name from ${sql.raw(id)} where workspace_id = ${workspaceId} and storage_ref is not null`) as unknown as { rows?: Array<{ ref: string; name: string }> } | Array<{ ref: string; name: string }>
      for (const r of Array.isArray(refs) ? refs : refs.rows ?? []) storageRefs.push({ table: table.name.replace(/^app_/, ''), ref: r.ref, name: r.name })
    }
  }

  // The stored files: a name a person can read, and a list of which file belongs to which record.
  const files = { count: 0, bytes: 0, missing: 0 }
  const index: string[] = [['file', 'from', 'storage_ref', 'original_name', 'status'].join(',')]
  for (const f of storageRefs) {
    const match = /^([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(f.ref)
    const source = match && match[1].toLowerCase() === workspaceId.toLowerCase() ? path.join(storageRoot(), match[1], match[2]) : null
    if (!source || !existsSync(source)) { files.missing++; index.push([cell(''), cell(f.table), cell(f.ref), cell(f.name), 'missing from storage'].join(',')); continue }
    const name = `files/${f.table}/${match![2].slice(0, 8)}-${safeName(f.name)}`
    await zip.addFile(name, source)
    files.count++; files.bytes += statSync(source).size
    index.push([cell(name), cell(f.table), cell(f.ref), cell(f.name), 'included'].join(','))
  }
  await zip.addText('files/index.csv', `﻿${index.join('\r\n')}\r\n`)

  const leftOut = { tables: leftOutTables, columns: [...leftOutColumns].sort() }
  const summary: ExportSummary = { generatedAt: new Date().toISOString(), company: { id: company.id, name: company.name }, tables: counts, files, leftOut }
  await zip.addText('manifest.json', JSON.stringify(summary, null, 2))
  await zip.addText('README.txt', readme(company.name, summary))
  const done = await zip.finish()
  return { summary, ...done }
}

function readme(name: string, s: ExportSummary): string {
  return [
    `A copy of the data ${name} keeps with Refay Management`, `Made ${s.generatedAt}`, '',
    'WHAT IS HERE',
    '  data/      one spreadsheet file (CSV) for each kind of record: open them in Excel or Google Sheets (they use UTF-8).',
    '  files/     every stored file (deliverables, receipts), with its original name; files/index.csv says which record each belongs to.',
    '  manifest.json   how many rows of each kind and how many files are included.', '',
    'WHAT IS LEFT OUT, ON PURPOSE',
    '  Secrets are never exported: sign-in tokens, encrypted connection credentials (banks, email, payment and phone providers), invitation tokens and',
    '  webhook secrets. The list is in manifest.json under "leftOut". Passwords and two-step secrets belong to each person, not to the company, and are not here.', '',
    'GOOD TO KNOW',
    '  A value that starts with = + - or @ has an apostrophe in front of it so a spreadsheet shows it as text instead of running it as a formula.',
    '  Dates and times are in UTC. Amounts are plain numbers in the currency stored beside them.',
    '  This file is yours to keep safe: it contains your company\'s records, including people\'s details. Delete it when you no longer need it.', '',
  ].join('\n')
}

// ---- requesting, listing, downloading, expiring

export async function startExport(workspaceId: string, userId: string) {
  let row: typeof companyExports.$inferSelect
  try { [row] = await db.insert(companyExports).values({ workspaceId, requestedByUserId: userId }).returning() } catch (error: any) {
    if (error?.cause?.code === '23505' || /unique/i.test(String(error?.cause?.message ?? error?.message))) throw new DataRightsError(409, 'A copy of your data is already being made. It will appear here when it is ready.')
    throw error
  }
  // Runs in the background; the page shows "being made" until it finishes.
  void generate(row.id, workspaceId).catch((e) => console.error('[export]', safeError(e)))
  return row
}

export async function generate(exportId: string, workspaceId: string) {
  mkdirSync(exportDir(), { recursive: true })
  const fileName = `refay-data-${exportId.slice(0, 8)}.zip`
  const target = path.join(exportDir(), fileName)
  try {
    const built = await buildExport(workspaceId, target)
    await db.update(companyExports).set({ status: 'ready', fileName, bytes: String(built.bytes), sha256: built.sha256, summary: built.summary, finishedAt: new Date(), expiresAt: new Date(Date.now() + exportKeepDays() * 86_400_000) }).where(eq(companyExports.id, exportId))
  } catch (error) {
    try { rmSync(target, { force: true }) } catch { /* nothing to remove */ }
    await db.update(companyExports).set({ status: 'failed', error: safeError(error).slice(0, 300), finishedAt: new Date() }).where(eq(companyExports.id, exportId))
  }
}

export async function listExports(workspaceId: string) {
  const rows = await db.select().from(companyExports).where(eq(companyExports.workspaceId, workspaceId)).orderBy(desc(companyExports.createdAt)).limit(20) as Array<typeof companyExports.$inferSelect>
  return rows.map((r) => ({ id: r.id, status: r.status, bytes: r.bytes === null ? null : Number(r.bytes), sha256: r.sha256, createdAt: r.createdAt, finishedAt: r.finishedAt, expiresAt: r.expiresAt, downloadedAt: r.downloadedAt, error: r.status === 'failed' ? 'The copy could not be made. Please try again.' : null, summary: r.status === 'ready' ? r.summary : null }))
}

/** The file for a ready, unexpired export of this company, or an error. */
export async function openExport(workspaceId: string, id: string) {
  const [row] = UUID.test(id) ? await db.select().from(companyExports).where(and(eq(companyExports.id, id), eq(companyExports.workspaceId, workspaceId))).limit(1) : []
  if (!row) throw new DataRightsError(404, 'That copy was not found')
  if (row.status !== 'ready' || !row.fileName) throw new DataRightsError(409, row.status === 'working' ? 'The copy is still being made' : row.status === 'expired' ? 'That copy has expired. Ask for a new one.' : 'That copy is not available')
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) throw new DataRightsError(410, 'That copy has expired. Ask for a new one.')
  const file = path.join(exportDir(), path.basename(row.fileName))
  if (!existsSync(file)) throw new DataRightsError(410, 'That copy is no longer on the server. Ask for a new one.')
  await db.update(companyExports).set({ downloadedAt: new Date() }).where(eq(companyExports.id, row.id))
  return { file, name: `${safeName(`refay-data-${row.createdAt.toISOString().slice(0, 10)}`)}.zip`, row }
}

/** Removes copies past their keep time (and anything left "being made" for hours: the server stopped). */
export async function purgeExports(now = new Date()): Promise<number> {
  const old = await db.select().from(companyExports).where(and(eq(companyExports.status, 'ready'), lt(companyExports.expiresAt, now))) as Array<typeof companyExports.$inferSelect>
  for (const r of old) {
    if (r.fileName) { try { rmSync(path.join(exportDir(), path.basename(r.fileName)), { force: true }) } catch { /* tried again next time */ } }
    await db.update(companyExports).set({ status: 'expired' }).where(eq(companyExports.id, r.id))
  }
  await db.update(companyExports).set({ status: 'failed', error: 'The server stopped before the copy was finished', finishedAt: now }).where(and(eq(companyExports.status, 'working'), lt(companyExports.createdAt, new Date(now.getTime() - 3 * 3_600_000))))
  return old.length
}
