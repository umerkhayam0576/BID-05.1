import { and, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { salesLeads } from '../db/app-schema'

/**
 * Duplicate detection for leads. Matching is deliberately conservative and explainable:
 *  - email: exact match after trimming and lower-casing (strong)
 *  - phone: exact E.164 match (strong)
 *  - company: same name after lower-casing and removing everything except letters and digits (weak)
 * Company names are not stripped of legal suffixes ("Acme Inc" vs "Acme") because that guesses.
 */

export const normalizeEmail = (value: string) => value.trim().toLowerCase()
export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254
export const companyKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

export type DuplicateReason = 'email' | 'phone' | 'company'

export interface DuplicateCandidate {
  id: string
  companyName: string
  clientName: string
  email: string | null
  phone: string | null
  ownerUserId: string
  stage: string
  matchedOn: DuplicateReason[]
  strength: 'strong' | 'weak'
}

export async function findDuplicateLeads(
  workspaceId: string,
  probe: { email?: string | null; phone?: string | null; companyName?: string | null },
  excludeLeadId?: string,
): Promise<DuplicateCandidate[]> {
  const key = probe.companyName ? companyKey(probe.companyName) : ''
  const clauses = []
  if (probe.email) clauses.push(eq(salesLeads.email, probe.email))
  if (probe.phone) clauses.push(eq(salesLeads.phone, probe.phone))
  if (key.length >= 3) clauses.push(sql`regexp_replace(lower(${salesLeads.companyName}), '[^a-z0-9]', '', 'g') = ${key}`)
  if (!clauses.length) return []
  const conditions = [eq(salesLeads.workspaceId, workspaceId), isNull(salesLeads.mergedIntoLeadId), or(...clauses)]
  if (excludeLeadId) conditions.push(ne(salesLeads.id, excludeLeadId))
  const rows: Array<typeof salesLeads.$inferSelect> = await db.select().from(salesLeads).where(and(...conditions)).limit(20)
  return rows.map((row) => {
    const matchedOn: DuplicateReason[] = []
    if (probe.email && row.email === probe.email) matchedOn.push('email')
    if (probe.phone && row.phone === probe.phone) matchedOn.push('phone')
    if (key.length >= 3 && companyKey(row.companyName) === key) matchedOn.push('company')
    return {
      id: row.id, companyName: row.companyName, clientName: row.clientName, email: row.email, phone: row.phone,
      ownerUserId: row.ownerUserId, stage: row.stage, matchedOn,
      strength: matchedOn.includes('email') || matchedOn.includes('phone') ? 'strong' as const : 'weak' as const,
    }
  })
}
