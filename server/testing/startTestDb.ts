import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'
import { drizzle } from 'drizzle-orm/node-postgres'
import { pushSchema } from 'drizzle-kit/api'
import { Client } from 'pg'
import * as financeSchema from '../db/schema'
import * as appSchema from '../db/app-schema'

/**
 * Starts a disposable PostgreSQL server in a temp directory on a free port, applies every
 * schema (the Drizzle definitions, exactly what `npm run db:push` would create) and returns its
 * connection string. It never touches the database configured in .env.
 *
 * The SQL files in drizzle/ are NOT used: they cover only 20 of the ~60 tables (see docs/PROJECT_STATUS.md, OPS-01).
 */

/** Both schema files export some of the same names (users, financeAccounts, financeTransactions), so prefix to keep every table. */
function allTables(): Record<string, unknown> {
  const tables: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(financeSchema)) tables[`finance_${key}`] = value
  for (const [key, value] of Object.entries(appSchema)) tables[`app_${key}`] = value
  return tables
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

export interface TestDatabase {
  connectionString: string
  stop: () => Promise<void>
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'bidexact-testdb-'))
  const port = await freePort()
  const server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'test', password: 'test', port, persistent: false, onLog: () => {}, onError: () => {} })
  await server.initialise()
  await server.start()
  await server.createDatabase('bidexact_test')
  const connectionString = `postgresql://test:test@127.0.0.1:${port}/bidexact_test`

  const client = new Client({ connectionString })
  await client.connect()
  try {
    const { apply, warnings } = await pushSchema(allTables(), drizzle(client))
    if (warnings.length > 0) console.warn('[testdb] schema warnings:', warnings.join('; '))
    await apply()
  } finally {
    await client.end()
  }

  return {
    connectionString,
    stop: async () => {
      await server.stop()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}
