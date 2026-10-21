import { useLive } from '../employee/live/liveApi'

export interface Dashboard {
  year: number
  company: { id: string; name: string; legalStructure: string; industryType: string; industryLabel: string | null; country: string | null; currency: string; status: string; createdAt: string; taxId: string | null }
  you: { userId: string; role: string; ownershipPercent: string; profitSharePercent: string; entityRole: string | null }
  can: { seeMoney: boolean; seeOwners: boolean; govern: boolean; editDetails: boolean }
  valuation: { amount: string; currency: string; asOf: string; method: string; note: string | null; yourEquityValue: string } | null
  owners: { rows: Array<{ userId: string; name: string | null; email: string | null; ownershipPercent: string; profitSharePercent: string; role: string }>; ownedPercent: string; unallocatedPercent: string } | null
  profitAndLoss?: Array<{ currency: string; income: string; expenses: string; netIncome: string; months: Array<{ month: string; income: string; expenses: string; net: string }>; accounts: Array<{ code: string; name: string; type: string; amount: string }> }>
  position?: Array<{ currency: string; cash: string; clientsOwe: string; clientsOweOverdue: string; assets: string; liabilities: string; equity: string }>
  yourProfit?: Array<{ currency: string; netIncome: string; attributed: string }>
  distributions: { yours: Array<{ currency: string; paid: string; pending: string }>; company: Array<{ currency: string; paid: string; pending: string }> | null; count: number }
  work: { projects: Record<string, number>; contracts: Array<{ status: string; currency: string; count: number; value: string }> }
  governance?: { approvalsWaiting: number; ownershipChangesOpen: number; agreements: Record<string, number>; documents: { total: number; expiringSoon: number; expired: number } }
}

/** One request to the company's own routes, with the sign-in cookie, returning the server's plain-words error if it refuses. */
export async function companyCall<T>(path: string, init: { method?: string; body?: Record<string, unknown> } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? 'GET', credentials: 'include', headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const payload = await response.json().catch(() => null) as { error?: string } | null
  if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

/** The company dashboard for a year, refreshed by itself every half minute and whenever something changes elsewhere. */
export function useDashboard(workspaceId: string, year?: number) {
  return useLive<Dashboard>(() => companyCall<Dashboard>(`/api/entities/${encodeURIComponent(workspaceId)}/dashboard${year ? `?year=${year}` : ''}`), [workspaceId, year], 30_000)
}

export function fmt(value: string | number | null | undefined, currency: string): string {
  const n = Number(value ?? 0)
  if (!Number.isFinite(n)) return `${currency} ${value}`
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n) } catch { return `${currency} ${n.toFixed(2)}` }
}

export const LEGAL_STRUCTURES: Array<[string, string]> = [['llc', 'Limited Liability Company (LLC)'], ['corporation', 'Corporation'], ['partnership', 'Partnership'], ['sole_proprietorship', 'Sole proprietorship'], ['other', 'Other']]
export const INDUSTRIES: Array<[string, string]> = [['services', 'Services'], ['construction_management', 'Construction management'], ['agriculture', 'Agriculture'], ['logistics', 'Logistics'], ['manufacturing', 'Manufacturing'], ['other', 'Other']]
export const VALUATION_METHODS: Array<[string, string]> = [['owner_estimate', 'Owners\' estimate'], ['independent_appraisal', 'Independent appraisal'], ['investment_round', 'Investment round'], ['formula', 'Formula (e.g. revenue multiple)'], ['book_value', 'Book value']]
export const label = (list: Array<[string, string]>, key: string) => list.find(([k]) => k === key)?.[1] ?? key.replace(/_/g, ' ')

export const card = 'rounded-lg border border-[#222a3d] bg-[#131b2e] p-5'
export const inner = 'rounded-lg border border-[#222a3d] bg-[#0b1326] p-4'
export const input = 'rounded-lg border border-[#2b3851] bg-[#0b1326] px-3 py-2 text-xs text-white placeholder:text-[#667085]'
export const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs font-semibold text-[#dae2fd] hover:border-[#4edea3] disabled:opacity-50'
export const btnPrimary = 'inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-bold text-[#003824] disabled:opacity-50'
