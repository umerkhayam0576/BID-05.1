import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Client } from 'pg'
import { verifyAuditChain } from '../audit/auditLog'

/**
 * Post-restore verification. A backup is only proven when it has been restored and checked; this is the check. Run it against the
 * database the application points to (DATABASE_URL), ideally right after restoring a backup into an empty database, BEFORE people use it.
 *
 * It reads and never writes. "fail" means the data is not trustworthy as it stands; "warn" means look at it; "info" is a count.
 *   - every table in database/schema.sql exists, and the database-level protections (append-only audit log and ledger, balanced entries)
 *   - every ledger entry balances to the cent and has lines
 *   - every company's audit chain is intact
 *   - money states agree with the ledger: a paid payroll run, a disbursed advance and a reimbursed claim each have their ledger entry
 *   - every stored file (deliverable versions, expense receipts) is present in file storage (when its folder is given)
 */

export type Severity = 'fail' | 'warn' | 'info'
export interface Check { name: string; ok: boolean; severity: Severity; detail: string }
export interface VerifyReport { ok: boolean; checks: Check[] }

const REQUIRED_TRIGGERS = [
  'app_audit_logs_no_change', 'app_audit_logs_no_truncate', 'app_platform_audit_logs_no_change', 'app_platform_audit_logs_no_truncate',
  'app_journal_lines_balanced', 'app_journal_entries_balanced', 'app_journal_entries_no_change', 'app_journal_lines_no_change',
  'app_journal_entries_no_truncate', 'app_journal_lines_no_truncate',
]

/** Which of these stored-file references have no file under the storage folder. */
export const findMissingFiles = (root: string, refs: string[]): string[] => refs.filter((ref) => !existsSync(path.join(root, ref)))

const list = (items: string[], max = 5) => (items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`)

export async function verifyDatabase(options: { connectionString?: string; storageRoot?: string | null; schemaFile?: string } = {}): Promise<VerifyReport> {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is not set')
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string, severity: Severity = 'fail') => checks.push({ name, ok, severity: ok && severity === 'fail' ? 'info' : severity, detail })
  const client = new Client({ connectionString })
  await client.connect()
  try {
    // 1. Tables
    const schemaFile = options.schemaFile ?? path.resolve(process.cwd(), 'database/schema.sql')
    const expected = Array.from(readFileSync(schemaFile, 'utf8').matchAll(/CREATE TABLE "([^"]+)"/g), (m) => m[1])
    const present = new Set((await client.query(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name as string))
    const missingTables = expected.filter((t) => !present.has(t))
    add('All tables exist', missingTables.length === 0, missingTables.length === 0 ? `${expected.length} tables present` : `Missing: ${list(missingTables)}`)

    // 2. Database-level protections
    const triggers = new Set((await client.query(`select tgname from pg_trigger where not tgisinternal`)).rows.map((r) => r.tgname as string))
    const missingTriggers = REQUIRED_TRIGGERS.filter((t) => !triggers.has(t))
    add('Audit log and ledger protections are in place', missingTriggers.length === 0, missingTriggers.length === 0 ? 'The audit log and ledger refuse edits and deletes, and unbalanced entries' : `Missing triggers: ${list(missingTriggers)}. Apply database/audit_immutability.sql and database/ledger_integrity.sql`)
    // The application should connect as an ordinary account, never as a superuser, so a mistake or an injection cannot drop tables or switch off the protections above.
    const role = (await client.query(`select current_user as name, r.rolsuper from pg_roles r where r.rolname = current_user`)).rows[0] as { name: string; rolsuper: boolean } | undefined
    if (role) add('The database account is not a superuser', !role.rolsuper, role.rolsuper ? `${role.name} is a superuser. Connect the application as an ordinary account that owns only its own tables.` : `${role.name} is an ordinary account`, 'warn')
    if (missingTables.length > 0) return { ok: false, checks }

    // 3. Ledger
    const unbalanced = (await client.query(`select entry_id::text from app_journal_lines group by entry_id having sum(debit) <> sum(credit)`)).rows.map((r) => r.entry_id as string)
    add('Every ledger entry balances', unbalanced.length === 0, unbalanced.length === 0 ? 'Debits equal credits in every entry' : `Unbalanced entries: ${list(unbalanced)}`)
    const empty = (await client.query(`select e.id::text from app_journal_entries e where not exists (select 1 from app_journal_lines l where l.entry_id = e.id)`)).rows.map((r) => r.id as string)
    add('Every ledger entry has lines', empty.length === 0, empty.length === 0 ? 'No empty entries' : `Entries without lines: ${list(empty)}`)

    // 4. Audit chains
    const workspaces = (await client.query(`select distinct workspace_id::text as id from app_audit_logs where sequence is not null`)).rows.map((r) => r.id as string)
    const broken: string[] = []
    let events = 0
    let unchained = 0
    for (const id of workspaces) {
      const report = await verifyAuditChain(id)
      events += report.checked
      unchained += report.unchained
      if (!report.ok) broken.push(`${id} (event ${report.firstBadSequence}: ${report.problem})`)
    }
    add('Every audit chain is intact', broken.length === 0, broken.length === 0 ? `${events} chained events across ${workspaces.length} compan${workspaces.length === 1 ? 'y' : 'ies'} verified` : `Broken: ${list(broken, 3)}`)
    if (unchained > 0) add('Older audit events are not covered by the chain', false, `${unchained} events were written before the chain existed and cannot be proven unaltered`, 'warn')

    // 5. Money states agree with the ledger
    const agrees = async (name: string, sql: string, what: string) => {
      const ids = (await client.query(sql)).rows.map((r) => r.id as string)
      add(name, ids.length === 0, ids.length === 0 ? `Every ${what} has its ledger entry` : `${ids.length} ${what}${ids.length === 1 ? '' : 's'} marked done without a ledger entry: ${list(ids)}`)
    }
    await agrees('Paid payroll runs are in the ledger', `select r.id::text as id from app_hr_payroll_runs r where r.status = 'paid' and not exists (select 1 from app_journal_entries e where e.source_type = 'payroll_run' and e.source_id = r.id::text)`, 'paid payroll run')
    await agrees('Disbursed advances are in the ledger', `select a.id::text as id from app_hr_advances a where a.status in ('disbursed', 'repaid', 'written_off') and not exists (select 1 from app_journal_entries e where e.source_type = 'employee_advance' and e.source_id = a.id::text)`, 'disbursed advance')
    await agrees('Reimbursed expense claims are in the ledger', `select x.id::text as id from app_finance_expenses x where x.status = 'reimbursed' and not exists (select 1 from app_journal_entries e where e.source_type = 'expense_claim' and e.source_id = x.id::text)`, 'reimbursed claim')

    // 6. Files
    const refs = (await client.query(`select storage_ref from app_deliverable_versions where storage_ref is not null union all select storage_ref from app_expense_receipts`)).rows.map((r) => r.storage_ref as string)
    const root = options.storageRoot === undefined ? (process.env.FILE_STORAGE_ROOT ? path.resolve(process.env.FILE_STORAGE_ROOT) : path.resolve(process.cwd(), 'private-storage')) : options.storageRoot
    if (root === null) add('Stored files are present', true, `${refs.length} file references; file storage was not checked`, 'info')
    else if (refs.length === 0) add('Stored files are present', true, 'No stored files are referenced', 'info')
    else {
      const missing = findMissingFiles(root, refs)
      add('Stored files are present', missing.length === 0, missing.length === 0 ? `All ${refs.length} referenced files exist in ${root}` : `${missing.length} of ${refs.length} referenced files are missing from ${root}: ${list(missing, 3)}. Restore the file storage from the same point in time as the database`)
    }

    // 7. Information: counts, and bank accounts whose books differ from the ledger (expected for flows that are not journaled yet)
    const count = async (table: string) => Number((await client.query(`select count(*)::int as n from ${table}`)).rows[0].n)
    add('Record counts', true, `${await count('app_users')} users, ${await count('app_workspaces')} companies, ${await count('app_journal_entries')} ledger entries, ${refs.length} stored files`, 'info')
  } finally {
    await client.end()
  }
  return { ok: checks.every((c) => c.ok || c.severity !== 'fail'), checks }
}
