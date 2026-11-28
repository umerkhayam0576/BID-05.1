import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { and, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm'
import { db } from '../db'
import { backupRuns } from '../db/app-schema'
import { safeError } from '../jobs/queue'

/**
 * Automatic backups. Once a day (and on request) the database is dumped, the stored files and uploaded photos are archived, the dump is read back to
 * check it, everything is encrypted when a key is set, old backups are removed, and an optional command copies the result somewhere else. Each attempt
 * is recorded (status and sizes only). Off unless BACKUP_DIR is set. A backup protects against the server or its disk being lost, but ONLY if a copy also
 * lives somewhere else: see docs/DEPLOY_WEBAPP.md.
 *
 *   BACKUP_DIR                 where backups go (a folder on a different disk or volume from the database is best)
 *   BACKUP_KEEP_DAYS           how long to keep them (default 14; the three newest good ones are always kept)
 *   BACKUP_HOUR_UTC            hour of the day the daily backup starts (default 2)
 *   BACKUP_ENCRYPTION_KEY      32 random bytes, base64: encrypts every file (strongly recommended: backups hold every company's data)
 *   BACKUP_AFTER_COMMAND       optional command run after a good backup to copy it off the server; it sees BACKUP_FOLDER, BACKUP_DB_FILE and BACKUP_RUN_ID
 *   PG_DUMP_PATH, PG_RESTORE_PATH   the PostgreSQL tools if they are not on the PATH
 */

const MAGIC = Buffer.from('RFYBK1')
const STALE_AFTER_MS = 36 * 3_600_000
const RUNNING_STALE_MS = 3 * 3_600_000
const MAX_DAILY_FAILURES = 3

export const backupDir = () => process.env.BACKUP_DIR?.trim() || ''
export const backupConfigured = () => backupDir() !== ''
const keepDays = () => { const n = Number(process.env.BACKUP_KEEP_DAYS); return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : 14 }
const startHour = () => { const n = Number(process.env.BACKUP_HOUR_UTC); return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 2 }

function encryptionKey(): Buffer | null {
  const raw = process.env.BACKUP_ENCRYPTION_KEY?.trim()
  if (!raw) return null
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes, base64 or 64 hex characters')
  return key
}
export const backupEncrypted = () => { try { return encryptionKey() !== null } catch { return false } }

/** Hides any password in a message that quotes a connection address. */
const scrub = (text: string) => safeError(text).replace(/:\/\/[^:@\s/]+:[^@\s]+@/g, '://[hidden]@')

// ---- encryption: RFYBK1 | iv(12) | AES-256-GCM ciphertext | tag(16)
export async function encryptFile(source: string, target: string, key: Buffer): Promise<void> {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const out = createWriteStream(target)
  out.write(Buffer.concat([MAGIC, iv]))
  await pipeline(createReadStream(source), cipher, out, { end: false })
  out.end(cipher.getAuthTag())
  await new Promise<void>((resolve, reject) => { out.on('finish', resolve); out.on('error', reject) })
}

export async function decryptFile(source: string, target: string, key: Buffer): Promise<void> {
  const size = statSync(source).size
  const headerLength = MAGIC.length + 12
  if (size < headerLength + 16) throw new Error('That is not a backup file')
  const handle = await open(source, 'r')
  try {
    const header = Buffer.alloc(headerLength); await handle.read(header, 0, headerLength, 0)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('That is not a backup file made by this system')
    const tag = Buffer.alloc(16); await handle.read(tag, 0, 16, size - 16)
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length))
    decipher.setAuthTag(tag)
    await pipeline(createReadStream(source, { start: headerLength, end: size - 17 }), decipher, createWriteStream(target))
  } finally { await handle.close() }
}

// ---- running the tools
function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv; shell?: boolean; timeoutMs?: number; cwd?: string } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...options.env }, shell: options.shell, windowsHide: true, cwd: options.cwd })
    let out = '', err = ''
    child.stdout.on('data', (d) => { out += d; if (out.length > 200_000) out = out.slice(-100_000) })
    child.stderr.on('data', (d) => { err += d; if (err.length > 20_000) err = err.slice(-10_000) })
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${path.basename(command)} took too long and was stopped`)) }, options.timeoutMs ?? 3_600_000)
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`could not run ${path.basename(command)}: ${e.message}`)) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out, err }) })
  })
}

/** pg_dump gets the connection as separate settings and the password in its environment, never on its command line where other users could read it. */
function connection(): { args: string[]; env: NodeJS.ProcessEnv } {
  const raw = process.env.DATABASE_URL
  if (!raw) throw new Error('DATABASE_URL is not set')
  const url = new URL(raw)
  const env: NodeJS.ProcessEnv = { PGPASSWORD: decodeURIComponent(url.password) }
  const sslmode = url.searchParams.get('sslmode'); if (sslmode) env.PGSSLMODE = sslmode
  return { args: ['--host', url.hostname, '--port', url.port || '5432', '--username', decodeURIComponent(url.username), '--dbname', decodeURIComponent(url.pathname.slice(1))], env }
}

interface Artifact { name: string; kind: 'database' | 'files' | 'uploads'; bytes: number }
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')

async function make(folder: string, id: string): Promise<{ artifacts: Artifact[]; verified: boolean; encrypted: boolean }> {
  const key = encryptionKey()
  const artifacts: Artifact[] = []
  const pgDump = process.env.PG_DUMP_PATH?.trim() || 'pg_dump'
  const pgRestore = process.env.PG_RESTORE_PATH?.trim() || 'pg_restore'
  const conn = connection()

  const dump = path.join(folder, 'database.dump')
  const made = await run(pgDump, ['--format=custom', '--no-owner', '--file', dump, ...conn.args], { env: conn.env })
  if (made.code !== 0) throw new Error(`pg_dump failed: ${made.err.trim().split('\n').slice(-2).join(' ')}`)
  // Read the copy back: a dump that cannot be listed cannot be restored.
  const listing = await run(pgRestore, ['--list', dump])
  if (listing.code !== 0 || !/app_users/.test(listing.out)) throw new Error('The database copy could not be read back, so it was not trusted')
  artifacts.push({ name: 'database.dump', kind: 'database', bytes: statSync(dump).size })

  const archives: Array<[string, Artifact['kind'], string]> = [['files.tar.gz', 'files', path.resolve(process.env.FILE_STORAGE_ROOT || path.join(process.cwd(), 'private-storage'))], ['uploads.tar.gz', 'uploads', path.resolve(process.cwd(), 'uploads')]]
  for (const [name, kind, root] of archives) {
    if (!existsSync(root)) continue
    const target = path.join(folder, name)
    // The archive is named relative to its folder: some tar programs read a drive letter (C:) as a remote host name.
    const tar = await run('tar', ['-czf', name, '-C', root, '.'], { cwd: folder })
    if (tar.code !== 0) throw new Error(`could not archive ${kind}: ${tar.err.trim().split('\n').slice(-1)[0]}`)
    artifacts.push({ name, kind, bytes: statSync(target).size })
  }

  if (key) {
    for (const a of artifacts) {
      const plain = path.join(folder, a.name)
      await encryptFile(plain, `${plain}.enc`, key)
      await rm(plain)
      a.name = `${a.name}.enc`; a.bytes = statSync(path.join(folder, a.name)).size
    }
  }
  void id
  return { artifacts, verified: true, encrypted: key !== null }
}

/** Starts one backup and records how it went. Returns when it is finished. Never throws: a failure is the recorded result. */
export async function runBackup(trigger: 'scheduled' | 'manual', userId: string | null = null, now = new Date()): Promise<{ id: string; status: 'succeeded' | 'failed'; error?: string }> {
  if (!backupConfigured()) throw Object.assign(new Error('Backups are not set up on this server (BACKUP_DIR is empty)'), { status: 409 })
  // Read once, before anything is awaited, so a setting changed while the backup runs cannot send it somewhere else.
  const root = backupDir()
  // One at a time. A run that started long ago and never finished (the server stopped) is written off.
  await db.update(backupRuns).set({ status: 'failed', finishedAt: now, error: 'The server stopped before this backup finished' }).where(and(eq(backupRuns.status, 'running'), lt(backupRuns.startedAt, new Date(now.getTime() - RUNNING_STALE_MS))))
  const [busy] = await db.select({ id: backupRuns.id }).from(backupRuns).where(eq(backupRuns.status, 'running')).limit(1)
  if (busy) throw Object.assign(new Error('A backup is already running'), { status: 409 })

  let row: typeof backupRuns.$inferSelect
  try { [row] = await db.insert(backupRuns).values({ trigger, triggeredByUserId: userId, startedAt: now }).returning() } catch (error: any) {
    if (error?.cause?.code === '23505' || /unique/i.test(String(error?.cause?.message ?? error?.message))) throw Object.assign(new Error('A backup is already running'), { status: 409 })
    throw error
  }
  const folderName = `${stamp(now)}-${row.id.slice(0, 8)}`
  const folder = path.join(root, folderName)
  try {
    mkdirSync(folder, { recursive: true })
    const result = await make(folder, row.id)
    let copyStatus: 'none' | 'ok' | 'failed' = 'none'
    let copyError: string | null = null
    const after = process.env.BACKUP_AFTER_COMMAND?.trim()
    if (after) {
      try {
        const r = await run(after, [], { shell: true, timeoutMs: 3_600_000, env: { BACKUP_FOLDER: folder, BACKUP_DB_FILE: path.join(folder, result.artifacts[0].name), BACKUP_RUN_ID: row.id } })
        copyStatus = r.code === 0 ? 'ok' : 'failed'
        if (r.code !== 0) copyError = `The copy command failed: ${scrub(r.err.trim().split('\n').slice(-1)[0] || `exit code ${r.code}`)}`
      } catch (e) { copyStatus = 'failed'; copyError = scrub(e instanceof Error ? e.message : String(e)) }
    }
    await db.update(backupRuns).set({ status: 'succeeded', finishedAt: new Date(), folder: folderName, artifacts: result.artifacts, encrypted: result.encrypted, verified: result.verified, copyStatus, error: copyError }).where(eq(backupRuns.id, row.id))
    await purgeOld(now, root)
    return { id: row.id, status: 'succeeded' }
  } catch (error) {
    const message = scrub(error instanceof Error ? error.message : String(error))
    try { rmSync(folder, { recursive: true, force: true }) } catch { /* leave it for the next purge */ }
    await db.update(backupRuns).set({ status: 'failed', finishedAt: new Date(), error: message }).where(eq(backupRuns.id, row.id))
    return { id: row.id, status: 'failed', error: message }
  }
}

/** Removes backups older than the keep time, but always leaves the three newest good ones. */
export async function purgeOld(now = new Date(), root = backupDir()): Promise<number> {
  const good = await db.select({ id: backupRuns.id }).from(backupRuns).where(and(eq(backupRuns.status, 'succeeded'), isNull(backupRuns.purgedAt))).orderBy(desc(backupRuns.startedAt)) as Array<{ id: string }>
  const protectedIds = new Set(good.slice(0, 3).map((g) => g.id))
  const old = await db.select().from(backupRuns).where(and(eq(backupRuns.status, 'succeeded'), isNull(backupRuns.purgedAt), lt(backupRuns.startedAt, new Date(now.getTime() - keepDays() * 86_400_000)))) as Array<typeof backupRuns.$inferSelect>
  let removed = 0
  for (const run of old) {
    if (protectedIds.has(run.id) || !run.folder) continue
    try { rmSync(path.join(root, run.folder), { recursive: true, force: true }); await db.update(backupRuns).set({ purgedAt: now }).where(eq(backupRuns.id, run.id)); removed++ } catch { /* tried again next time */ }
  }
  return removed
}

export async function backupStatus(now = new Date()) {
  const configured = backupConfigured()
  const runs = await db.select().from(backupRuns).orderBy(desc(backupRuns.startedAt)).limit(30) as Array<typeof backupRuns.$inferSelect>
  const lastGood = runs.find((r) => r.status === 'succeeded') ?? null
  const ageMs = lastGood ? now.getTime() - new Date(lastGood.startedAt).getTime() : null
  const stale = configured && (ageMs === null || ageMs > STALE_AFTER_MS)
  let encryptionOk = true
  try { encryptionKey() } catch { encryptionOk = false }
  return {
    configured, encrypted: backupEncrypted(), encryptionKeyProblem: !encryptionOk, keepDays: keepDays(), hourUtc: startHour(), copyCommandSet: Boolean(process.env.BACKUP_AFTER_COMMAND?.trim()),
    lastSuccessAt: lastGood?.startedAt ?? null, ageHours: ageMs === null ? null : Math.round(ageMs / 3_600_000), stale,
    lastCopyFailed: lastGood?.copyStatus === 'failed',
    runs: runs.map((r) => ({ id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt, trigger: r.trigger, status: r.status, totalBytes: (r.artifacts as Artifact[]).reduce((t, a) => t + a.bytes, 0), files: (r.artifacts as Artifact[]).length, encrypted: r.encrypted, verified: r.verified, copyStatus: r.copyStatus, error: r.error, purged: Boolean(r.purgedAt) })),
  }
}

/** Run by the scheduler every minute: starts the day's backup once its hour has come, retrying a failure a few times a day. Does not wait for it to finish. */
export async function scanBackups(now: Date): Promise<number> {
  if (!backupConfigured() || now.getUTCHours() < startHour()) return 0
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const today = await db.select({ status: backupRuns.status }).from(backupRuns).where(and(gte(backupRuns.startedAt, dayStart), inArray(backupRuns.status, ['running', 'succeeded', 'failed']))) as Array<{ status: string }>
  if (today.some((r) => r.status === 'running' || r.status === 'succeeded') || today.filter((r) => r.status === 'failed').length >= MAX_DAILY_FAILURES) return 0
  void runBackup('scheduled', null, now).catch((e) => console.error('[backup]', scrub(e instanceof Error ? e.message : String(e))))
  return 1
}

