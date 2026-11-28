/**
 * A rehearsal of what a deployment does, without Docker: an empty PostgreSQL gets its database the way deploy/initdb/00_create_database.sh does
 * (an ordinary account that owns the tables, then schema.sql, audit_immutability.sql and ledger_integrity.sql), and the BUILT server
 * (server-build/server.cjs, NODE_ENV=production) is started against it with the settings docker-compose.yml passes.
 * Needs `npm run build` first. Run: `npx tsx scripts/deployRehearsal.ts`.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import EmbeddedPostgres from 'embedded-postgres'
import { Client } from 'pg'

const results: Array<{ ok: boolean; name: string }> = []
const check = (name: string, ok: boolean, detail = '') => { results.push({ ok, name }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise<number>((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) }); s.on('error', reject) })

async function main() {
  for (const f of ['server-build/server.cjs', 'dist/index.html']) if (!existsSync(f)) throw new Error(`${f} is missing: run npm run build first`)
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'refay-deploy-'))
  const storage = mkdtempSync(path.join(os.tmpdir(), 'refay-files-'))
  const pgPort = await freePort()
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'admin-pass', port: pgPort, persistent: false, onLog: () => {}, onError: () => {} })
  await pg.initialise(); await pg.start(); await pg.createDatabase('refay')
  let server: ReturnType<typeof spawn> | null = null
  try {
    // What 00_create_database.sh does.
    const admin = new Client({ connectionString: `postgresql://postgres:admin-pass@127.0.0.1:${pgPort}/refay` })
    await admin.connect()
    await admin.query(`CREATE ROLE app_user LOGIN PASSWORD 'app-pass' NOSUPERUSER NOCREATEDB NOCREATEROLE`)
    await admin.query('ALTER DATABASE refay OWNER TO app_user')
    await admin.query('ALTER SCHEMA public OWNER TO app_user')
    await admin.end()
    const appUrl = `postgresql://app_user:app-pass@127.0.0.1:${pgPort}/refay`
    const app = new Client({ connectionString: appUrl })
    await app.connect()
    await app.query('BEGIN')
    try { for (const file of ['schema.sql', 'audit_immutability.sql', 'ledger_integrity.sql']) await app.query(readFileSync(path.join('database', file), 'utf8')); await app.query('COMMIT') } catch (error) { await app.query('ROLLBACK'); throw error }
    const tables = (await app.query("select count(*)::int as n from information_schema.tables where table_schema = 'public'")).rows[0].n
    const superuser = (await app.query("select rolsuper from pg_roles where rolname = current_user")).rows[0].rolsuper
    check('database: tables and safety rules applied by an ordinary (non-superuser) account', tables > 60 && superuser === false, `tables=${tables} superuser=${superuser}`)
    await app.query("insert into app_users (email, display_name) values ('t@example.test', 'T')")
    await app.end()

    // What docker-compose.yml starts.
    const port = await freePort()
    const env = {
      ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: appUrl, APP_URL: 'https://portal.example.test', ALLOWED_ORIGINS: 'https://portal.example.test',
      AUTH_SECRET: randomBytes(48).toString('base64'), INTEGRATION_ENCRYPTION_KEY: randomBytes(32).toString('base64'), FILE_STORAGE_ROOT: storage, TRUST_PROXY: '1', SMTP_HOST: '', SMTP_FROM: '', VIRUS_SCAN: 'off', // no ClamAV daemon in this rehearsal
    } as NodeJS.ProcessEnv
    delete env.ALLOW_DEV_HEADER_AUTH
    let log = ''
    server = spawn(process.execPath, ['server-build/server.cjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    server.stdout?.on('data', (d) => { log += d }); server.stderr?.on('data', (d) => { log += d })
    const base = `http://127.0.0.1:${port}`
    let ready = false
    for (let i = 0; i < 80 && !ready; i++) { try { ready = (await fetch(`${base}/api/health/ready`)).status === 200 } catch { /* starting */ } if (!ready) await sleep(500) }
    check('server: the built server starts in production and /api/health/ready answers 200 (database reachable)', ready, log.split(/\r?\n/).filter((l) => l.includes('[server]') || l.includes('Error')).slice(0, 3).join(' | ').slice(0, 400))
    if (ready) {
      const home = await fetch(`${base}/`)
      const html = await home.text()
      check('server: serves the website, titled Refay Management, with a Content-Security-Policy', home.status === 200 && html.includes('Refay Management') && Boolean(home.headers.get('content-security-policy')))
      check('server: the API refuses people who are not signed in', (await fetch(`${base}/api/auth/me`)).status === 401)
      check('server: the old development sign-in header is not accepted', (await fetch(`${base}/api/auth/me`, { headers: { 'x-user-id': '00000000-0000-0000-0000-000000000001' } })).status === 401)
      const health = await (await fetch(`${base}/api/health`)).json() as { service?: string }
      check('server: identifies itself so the desktop app accepts it', health.service === 'bid-exact-erp')
    }
    // The operator's own check of the finished database.
    const verify = spawn(process.execPath, ['--import', 'tsx', 'scripts/verifyDatabase.ts'], { env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''; verify.stdout?.on('data', (d) => { out += d }); verify.stderr?.on('data', (d) => { out += d })
    const code: number = await new Promise((r) => verify.on('exit', (c) => r(c ?? 1)))
    check('operator: npm run db:verify passes on the new database', code === 0, out.slice(-300))
  } finally {
    server?.kill()
    await pg.stop().catch(() => undefined)
    await sleep(1000)
    for (const d of [dataDir, storage]) { try { rmSync(d, { recursive: true, force: true }) } catch { /* briefly held */ } }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length ? 1 : 0)
}
main().catch((error) => { console.error(error); process.exit(1) })
