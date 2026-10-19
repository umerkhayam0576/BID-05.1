import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/**/*.test.ts', 'src/**/*.test.ts'],
    // Integration tests need the disposable database: run them with `npm run test:int`.
    exclude: ['**/node_modules/**', 'server/**/*.int.test.ts'],
  },
})
