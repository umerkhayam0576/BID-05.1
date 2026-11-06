import { sql } from 'drizzle-orm'
import { db } from '../db'

/** Which area of the company's data a kind of record belongs to. */
const AREAS: Array<{ area: string; prefixes: string[]; any: string[]; client?: boolean }> = [
  { area: 'projects', prefixes: ['project', 'task', 'deliverable', 'rfi', 'contract', 'qa', 'service', 'client', 'delivery'], any: ['projects.view', 'projects.manage'], client: true },
  { area: 'finance', prefixes: ['invoice', 'payment', 'budget', 'loan', 'expense', 'journal', 'ledger', 'reserve', 'bank', 'distribution', 'charity', 'advance', 'finance'], any: ['finance.view', 'finance.manage'] },
  { area: 'people', prefixes: ['employee', 'leave', 'attendance', 'payroll', 'time', 'compensation', 'offboarding', 'invitation', 'department', 'hr', 'role', 'contractor'], any: ['hr.employees.view', 'hr.employees.manage', 'people.view', 'people.manage'] },
  { area: 'sales', prefixes: ['sales', 'telephony', 'commission', 'lead', 'quote', 'bid'], any: ['sales.view', 'sales.manage', 'clients.view', 'clients.manage'] },
  { area: 'approvals', prefixes: ['approval'], any: ['approvals.request', 'governance.manage'] },
]

const cache = new Map<string, { at: number; rows: Array<{ entity_type: string; at: string }> }>()

/** The newest few hundred changes of a company, newest first, kept for a few seconds so many people polling cost one look. */
async function recentChanges(workspaceId: string) {
  const hit = cache.get(workspaceId)
  if (hit && Date.now() - hit.at < 3000) return hit.rows
  const result = await db.execute(sql`select entity_type, max(created_at) as at from (select entity_type, created_at from app_audit_logs where workspace_id = ${workspaceId} order by sequence desc nulls last limit 300) t group by entity_type`)
  const rows = ((result as { rows?: Array<{ entity_type: string; at: string }> }).rows ?? (result as unknown as Array<{ entity_type: string; at: string }>))
  cache.set(workspaceId, { at: Date.now(), rows })
  if (cache.size > 500) for (const [key, value] of cache) if (Date.now() - value.at > 30_000) cache.delete(key)
  return rows
}

/** For each area the person may see, the time of its latest change. An area they may not see is simply absent, so nothing leaks. */
export async function dataDomainOf(workspaceId: string, permissionCodes: string[], isClient: boolean): Promise<Record<string, string>> {
  const rows = await recentChanges(workspaceId)
  const out: Record<string, string> = {}
  for (const area of AREAS) {
    if (isClient ? !area.client : !area.any.some((p) => permissionCodes.includes(p))) continue
    let latest: number | null = null
    for (const r of rows) {
      if (!area.prefixes.some((p) => r.entity_type === p || r.entity_type.startsWith(`${p}_`) || r.entity_type.startsWith(p))) continue
      const t = new Date(r.at).getTime()
      if (latest === null || t > latest) latest = t
    }
    if (latest !== null) out[area.area] = new Date(latest).toISOString()
  }
  return out
}

export const resetPulseCache = () => cache.clear()
