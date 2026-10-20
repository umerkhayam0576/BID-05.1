import 'dotenv/config'
import { pathToFileURL } from 'node:url'
import { verifyDatabase } from '../server/ops/verifyDatabase'

/**
 * Checks the database the app points to (DATABASE_URL), typically right after restoring a backup. Read-only.
 *   npm run db:verify                 checks tables, protections, ledger, audit chains, money-vs-ledger, and files in FILE_STORAGE_ROOT
 *   npm run db:verify -- --no-files   skips the file check (for example when only the database was restored so far)
 * Exit code 1 if anything failed.
 */
async function main() {
  const skipFiles = process.argv.includes('--no-files')
  const report = await verifyDatabase({ storageRoot: skipFiles ? null : undefined })
  for (const check of report.checks) {
    const mark = check.ok ? (check.severity === 'warn' ? 'WARN' : 'PASS') : 'FAIL'
    console.log(`${mark}  ${check.name}: ${check.detail}`)
  }
  console.log(report.ok ? '\nThe database passed every check.' : '\nThe database FAILED verification. Do not put it into use.')
  process.exit(report.ok ? 0 : 1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(2) })
}
