import { defineConfig } from 'vitest/config'

// Integration tests run the real Express app against a disposable PostgreSQL server
// (see server/testing/startTestDb.ts). Run with: npm run test:int
export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/**/*.int.test.ts'],
    globalSetup: ['server/testing/globalSetup.ts'],
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
