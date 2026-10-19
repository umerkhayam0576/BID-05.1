import { startTestDatabase, type TestDatabase } from './startTestDb'

let database: TestDatabase | null = null

export async function setup() {
  database = await startTestDatabase()
  // Set before any worker imports server/db, which reads DATABASE_URL at import time.
  process.env.DATABASE_URL = database.connectionString
  process.env.NODE_ENV = 'test'
  process.env.AUTH_SECRET = 'integration-test-secret-integration-test-secret'
  process.env.ALLOW_DEV_HEADER_AUTH = 'false'
}

export async function teardown() {
  await database?.stop()
}
