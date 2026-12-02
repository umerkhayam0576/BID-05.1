import { sql } from 'drizzle-orm'
import { db } from '../db'

/**
 * Which tables hold a company's data, found from the database itself (every table with a workspace_id column), so a table added later is covered
 * without anyone remembering to list it. Three short lists say what is treated differently.
 */

/** Kept when a company is deleted, because they are the platform's own records or the record that the deletion happened. */
export const KEEP_ON_DELETE = new Set(['app_workspaces', 'app_platform_invoices', 'app_company_subscriptions', 'app_company_deletions'])
/** Belong to a person or to the platform, and only mention the company: the link is cut, the row stays. */
export const UNLINK_ON_DELETE = new Set(['app_personal_wealth_events', 'app_platform_announcements'])
/** Never included in an export: sign-in handshakes, and exports themselves. */
export const NEVER_EXPORT = new Set(['app_oauth_states', 'app_company_exports'])
/** Columns that hold a secret (a token, a key, an encrypted credential). They are left out of an export and said so. */
export const SENSITIVE_COLUMN = /token_hash|token_enc|_enc$|_encrypted$|secret|password|code_verifier|state_hash|webhook_token/i

export interface CompanyTable { name: string; columns: string[] }

let cache: CompanyTable[] | null = null

export async function companyTables(): Promise<CompanyTable[]> {
  if (cache) return cache
  const result = await db.execute(sql`
    select c.table_name as name, array_agg(c.column_name::text order by c.ordinal_position) as columns
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public'
    group by c.table_name
    having bool_or(c.column_name = 'workspace_id')
    order by c.table_name`) as unknown as { rows?: Array<{ name: string; columns: string[] }> } | Array<{ name: string; columns: string[] }>
  const rows = Array.isArray(result) ? result : result.rows ?? []
  cache = rows.map((r) => ({ name: r.name, columns: r.columns }))
  return cache
}

export const resetTableCache = () => { cache = null }

/** A table name is only ever one of those found above, but is checked anyway before it goes into a statement. */
export const safeIdentifier = (name: string) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected table or column name: ${name}`)
  return `"${name}"`
}
