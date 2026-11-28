import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestUser } from '../testing/fixtures'
import { codeForStep, stepAt } from '../auth/totp'
import { resetRateLimits } from '../middleware/rateLimit'

/** Automatic backups, run for real: pg_dump, pg_restore (to read the copy back), tar, encryption and the optional copy command. Skipped where PostgreSQL's own tools are not installed. */
const TOOLS = ['C:/Program Files/PostgreSQL/18/bin', 'C:/Program Files/PostgreSQL/17/bin', 'C:/Program Files/PostgreSQL/16/bin', '/usr/lib/postgresql/16/bin', '/usr/bin']
const exe = process.platform === 'win32' ? '.exe' : ''
const toolDir = TOOLS.find((d) => existsSync(path.join(d, `pg_dump${exe}`)) && existsSync(path.join(d, `pg_restore${exe}`)))
const maybe = describe.skipIf(!toolDir)

let app: import('express').Express
let db: typeof import('../db').db
let schema: typeof import('../db/app-schema')
let grant: typeof import('../platform/grant')
let backup: typeof import('./backup')
let createSessionToken: () => string
let hashSessionToken: (token: string) => string
let SESSION_COOKIE_NAME: string
let admin: TestUser
let support: TestUser
let workdir = ''
let backups = ''
let storage = ''
const KEY = randomBytes(32).toString('base64')
const keep: Record<string, string | undefined> = {}
const NAMES = ['BACKUP_DIR', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_AFTER_COMMAND', 'BACKUP_KEEP_DAYS', 'BACKUP_HOUR_UTC', 'PG_DUMP_PATH', 'PG_RESTORE_PATH', 'FILE_STORAGE_ROOT', 'INTEGRATION_ENCRYPTION_KEY', 'MARKER']

const emailOf = async (user: TestUser) => (await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, user.id)))[0].email as string
async function turnOnMfa(userId: string) {
  const token = createSessionToken()
  await db.insert(schema.userSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) })
  const cookie = `${SESSION_COOKIE_NAME}=${token}`
  const setup = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie)
  expect((await request(app).post('/api/auth/mfa/enable').set('Cookie', cookie).send({ code: codeForStep(setup.body.secret, stepAt(Date.now())) })).status).toBe(200)
}
const get = (p: string, who: TestUser = admin) => request(app).get(`/api/platform${p}`).set(bearer(who))
const post = (p: string, who: TestUser = admin) => request(app).post(`/api/platform${p}`).set(bearer(who)).send({})
const folderOf = (name: string) => path.join(backups, name)
const lastRun = async () => (await db.select().from(schema.backupRuns).orderBy(schema.backupRuns.startedAt)).slice(-1)[0]
const clearRuns = async () => { await db.delete(schema.backupRuns); for (const f of readdirSync(backups)) rmSync(folderOf(f), { recursive: true, force: true }) }

beforeAll(async () => {
  assertTestDatabase()
  for (const n of NAMES) keep[n] = process.env[n]
  workdir = mkdtempSync(path.join(os.tmpdir(), 'refay-backup-test-'))
  backups = path.join(workdir, 'backups'); mkdirSync(backups)
  storage = path.join(workdir, 'private-storage'); mkdirSync(path.join(storage, 'ws1'), { recursive: true })
  writeFileSync(path.join(storage, 'ws1', 'drawing.txt'), 'a stored deliverable')
  process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  process.env.BACKUP_DIR = backups
  process.env.BACKUP_ENCRYPTION_KEY = KEY
  process.env.FILE_STORAGE_ROOT = storage
  delete process.env.BACKUP_AFTER_COMMAND
  if (toolDir) { process.env.PG_DUMP_PATH = path.join(toolDir, `pg_dump${exe}`); process.env.PG_RESTORE_PATH = path.join(toolDir, `pg_restore${exe}`) }
  ;({ db } = await import('../db'))
  schema = await import('../db/app-schema')
  grant = await import('../platform/grant')
  backup = await import('./backup')
  ;({ createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } = await import('../auth/service'))
  const { createApp } = await import('../../server')
  app = createApp()
  const staff = await createTenant('Backup Staff Co', { boss: 'OWNER', admin: 'EMPLOYEE', support: 'EMPLOYEE' })
  ;({ admin, support } = staff.users)
  await grant.grantPlatformRole(await emailOf(admin), 'platform_admin')
  await grant.grantPlatformRole(await emailOf(support), 'platform_support')
  await turnOnMfa(admin.id)
  await turnOnMfa(support.id)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await db.delete(schema.backupRuns)
  for (const n of NAMES) { if (keep[n] === undefined) delete process.env[n]; else process.env[n] = keep[n] }
  try { rmSync(workdir, { recursive: true, force: true }) } catch { /* briefly held on Windows */ }
})

describe('the encryption', () => {
  it('round-trips a file, refuses the wrong key, and detects tampering', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'refay-enc-'))
    const plain = path.join(dir, 'a.bin'); writeFileSync(plain, randomBytes(300_000))
    const key = randomBytes(32)
    await backup.encryptFile(plain, `${plain}.enc`, key)
    expect(readFileSync(`${plain}.enc`).subarray(0, 6).toString()).toBe('RFYBK1')
    await backup.decryptFile(`${plain}.enc`, path.join(dir, 'back.bin'), key)
    expect(readFileSync(path.join(dir, 'back.bin')).equals(readFileSync(plain))).toBe(true)
    await expect(backup.decryptFile(`${plain}.enc`, path.join(dir, 'x.bin'), randomBytes(32))).rejects.toThrow()
    const tampered = readFileSync(`${plain}.enc`); tampered[100] ^= 1; writeFileSync(path.join(dir, 't.enc'), tampered)
    await expect(backup.decryptFile(path.join(dir, 't.enc'), path.join(dir, 'y.bin'), key)).rejects.toThrow()
    writeFileSync(path.join(dir, 'junk.enc'), 'not a backup')
    await expect(backup.decryptFile(path.join(dir, 'junk.enc'), path.join(dir, 'z.bin'), key)).rejects.toThrow()
    rmSync(dir, { recursive: true, force: true })
  })
})

maybe('a backup run', () => {
  it('dumps the database, archives the files, checks the copy, and encrypts everything', async () => {
    await clearRuns()
    const result = await backup.runBackup('manual', admin.id)
    if (result.status !== 'succeeded') throw new Error(`backup failed: ${result.error}`)
    const run = await lastRun()
    expect(run).toMatchObject({ status: 'succeeded', encrypted: true, verified: true, trigger: 'manual', copyStatus: 'none', error: null })
    const names = (run.artifacts as Array<{ name: string }>).map((a) => a.name)
    expect(names).toContain('database.dump.enc')
    expect(names).toContain('files.tar.gz.enc')
    expect(readdirSync(folderOf(run.folder!)).sort()).toEqual([...names].sort())
    expect(readdirSync(folderOf(run.folder!)).some((f) => !f.endsWith('.enc'))).toBe(false)
  })

  it('can be restored: the decrypted dump lists the tables and the decrypted archive holds the stored file', async () => {
    const run = await lastRun()
    const out = path.join(workdir, 'restored'); mkdirSync(out)
    const key = Buffer.from(KEY, 'base64')
    await backup.decryptFile(path.join(folderOf(run.folder!), 'database.dump.enc'), path.join(out, 'database.dump'), key)
    const list = spawnSync(process.env.PG_RESTORE_PATH!, ['--list', path.join(out, 'database.dump')], { encoding: 'utf8' })
    expect(list.status).toBe(0)
    expect(list.stdout).toContain('app_users')
    expect(list.stdout).toContain('app_platform_invoices')
    await backup.decryptFile(path.join(folderOf(run.folder!), 'files.tar.gz.enc'), path.join(out, 'files.tar.gz'), key)
    const tar = spawnSync('tar', ['-tzf', 'files.tar.gz'], { encoding: 'utf8', cwd: out })
    expect(tar.stdout).toContain('drawing.txt')
  })

  it('is reported: last good backup, its age, and not stale', async () => {
    const s = await backup.backupStatus()
    expect(s).toMatchObject({ configured: true, encrypted: true, stale: false, ageHours: 0, lastCopyFailed: false })
    expect(s.runs[0]).toMatchObject({ status: 'succeeded', verified: true })
    expect(s.runs[0].files).toBeGreaterThanOrEqual(2)
    expect(s.runs[0].totalBytes).toBeGreaterThan(0)
  })

  it('without a key the files are not encrypted, and it says so', async () => {
    delete process.env.BACKUP_ENCRYPTION_KEY
    try {
      expect((await backup.runBackup('manual', admin.id)).status).toBe('succeeded')
      const run = await lastRun()
      expect(run.encrypted).toBe(false)
      expect((run.artifacts as Array<{ name: string }>).map((a) => a.name)).toContain('database.dump')
      expect((await backup.backupStatus()).encrypted).toBe(false)
    } finally { process.env.BACKUP_ENCRYPTION_KEY = KEY }
  })

  it('records a failure with a clear reason, leaves no half-made folder, and never shows the database password', async () => {
    const before = readdirSync(backups).length
    const was = process.env.PG_DUMP_PATH
    process.env.PG_DUMP_PATH = path.join(workdir, 'no-such-tool')
    try {
      const result = await backup.runBackup('manual', admin.id)
      expect(result.status).toBe('failed')
      expect(result.error).toContain('could not run')
      expect(result.error).not.toContain('test:test')
      const run = await lastRun()
      expect(run).toMatchObject({ status: 'failed' })
      expect(readdirSync(backups).length).toBe(before)
    } finally { process.env.PG_DUMP_PATH = was }
  })

  it('runs only one at a time', async () => {
    const results = await Promise.allSettled([backup.runBackup('manual', admin.id), backup.runBackup('manual', admin.id)])
    const ok = results.filter((r) => r.status === 'fulfilled').length
    const refused = results.filter((r) => r.status === 'rejected' && /already running/.test(String((r as PromiseRejectedResult).reason?.message))).length
    expect(ok).toBe(1)
    expect(refused).toBe(1)
  })

  it('runs the copy command afterwards and records whether it worked, without failing the backup', async () => {
    process.env.MARKER = path.join(workdir, 'marker.txt')
    process.env.BACKUP_AFTER_COMMAND = `node -e "require('fs').writeFileSync(process.env.MARKER, process.env.BACKUP_RUN_ID + '|' + process.env.BACKUP_DB_FILE)"`
    const ok = await backup.runBackup('manual', admin.id)
    const run = await lastRun()
    expect(ok.status).toBe('succeeded')
    expect(run.copyStatus).toBe('ok')
    expect(readFileSync(process.env.MARKER, 'utf8')).toContain(run.id)
    expect(readFileSync(process.env.MARKER, 'utf8')).toContain('database.dump')

    process.env.BACKUP_AFTER_COMMAND = `node -e "process.stderr.write('remote said no'); process.exit(3)"`
    const bad = await backup.runBackup('manual', admin.id)
    const badRun = await lastRun()
    expect(bad.status).toBe('succeeded')
    expect(badRun).toMatchObject({ status: 'succeeded', copyStatus: 'failed' })
    expect(badRun.error).toContain('remote said no')
    expect((await backup.backupStatus()).lastCopyFailed).toBe(true)
    delete process.env.BACKUP_AFTER_COMMAND
  })
})

maybe('keeping and removing old backups', () => {
  it('removes backups older than the keep time but always leaves the three newest good ones', async () => {
    await clearRuns()
    process.env.BACKUP_KEEP_DAYS = '14'
    const mk = async (daysAgo: number) => {
      const folder = `old-${daysAgo}-${randomBytes(3).toString('hex')}`
      mkdirSync(folderOf(folder)); writeFileSync(path.join(folderOf(folder), 'database.dump'), 'x')
      await db.insert(schema.backupRuns).values({ startedAt: new Date(Date.now() - daysAgo * 86_400_000), finishedAt: new Date(), status: 'succeeded', folder, artifacts: [{ name: 'database.dump', kind: 'database', bytes: 1 }] })
      return folder
    }
    const folders = { d1: await mk(1), d20: await mk(20), d30: await mk(30), d40: await mk(40), d50: await mk(50) }
    expect(await backup.purgeOld()).toBe(2)
    expect(existsSync(folderOf(folders.d1))).toBe(true)
    expect(existsSync(folderOf(folders.d20))).toBe(true)
    expect(existsSync(folderOf(folders.d30))).toBe(true)
    expect(existsSync(folderOf(folders.d40))).toBe(false)
    expect(existsSync(folderOf(folders.d50))).toBe(false)
    expect(await backup.purgeOld()).toBe(0)
  })

  it('reports a backup that is too old, or missing, as stale', async () => {
    await clearRuns()
    expect((await backup.backupStatus()).stale).toBe(true)
    await db.insert(schema.backupRuns).values({ startedAt: new Date(Date.now() - 40 * 3_600_000), finishedAt: new Date(), status: 'succeeded', folder: 'x', artifacts: [] })
    expect(await backup.backupStatus()).toMatchObject({ stale: true, ageHours: 40 })
  })
})

maybe('the daily schedule', () => {
  it('starts once a day, after its hour, and not again once one has worked', async () => {
    await clearRuns()
    process.env.BACKUP_HOUR_UTC = '2'
    const early = new Date(Date.UTC(2030, 5, 10, 1, 30))
    expect(await backup.scanBackups(early)).toBe(0)
    const due = new Date()
    due.setUTCHours(Math.max(2, due.getUTCHours()))
    process.env.BACKUP_HOUR_UTC = '0'
    expect(await backup.scanBackups(due)).toBe(1)
    // The run starts in the background: wait until it has been recorded and has finished.
    for (let i = 0; i < 80; i++) {
      const all = await db.select().from(schema.backupRuns)
      if (all.length > 0 && all.every((r: { status: string }) => r.status !== 'running')) break
      await new Promise((r) => setTimeout(r, 500))
    }
    expect((await lastRun()).status).toBe('succeeded')
    expect(await backup.scanBackups(due)).toBe(0)
  })

  it('does nothing when backups are not set up', async () => {
    const dir = process.env.BACKUP_DIR
    delete process.env.BACKUP_DIR
    try { expect(await backup.scanBackups(new Date())).toBe(0); expect((await backup.backupStatus()).configured).toBe(false) } finally { process.env.BACKUP_DIR = dir }
  })
})

maybe('the console', () => {
  it('lets support look, lets only an administrator start a backup, and records it', async () => {
    await clearRuns()
    expect((await get('/backups', support)).status).toBe(200)
    expect((await post('/backups/run', support)).status).toBe(403)
    const started = await post('/backups/run')
    expect(started.status).toBe(201)
    expect((await get('/backups')).body.runs[0]).toMatchObject({ status: 'succeeded', trigger: 'manual' })
    const events = (await get('/audit-logs')).body.events as Array<{ action: string }>
    expect(events.some((e) => e.action === 'platform.backup_started_by_hand')).toBe(true)
  })

  it('says plainly when backups are not set up', async () => {
    const dir = process.env.BACKUP_DIR
    delete process.env.BACKUP_DIR
    try {
      expect((await get('/backups')).body).toMatchObject({ configured: false, stale: false })
      expect((await post('/backups/run')).status).toBe(409)
    } finally { process.env.BACKUP_DIR = dir }
  })
})
