import { useLive } from '../employee/live/liveApi';

/** Everything the platform console reads and changes. Counts and totals only: nothing from inside a company. */

export type PlatformRole = 'platform_admin' | 'platform_support';
export type CompanyStatus = 'pending' | 'active' | 'suspended' | 'rejected';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'cancelled';

export class PlatformError extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number) { super(message); }
}

export async function platformCall<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(`/api/platform${path}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
  if (!response.ok) throw new PlatformError(payload?.error || `Request failed (${response.status})`, payload?.code, response.status);
  return payload as T;
}

export interface PlatformMe { userId: string; email: string; displayName: string; role: PlatformRole }

export interface CompanyRow {
  id: string; name: string; country: string | null; currency: string; status: CompanyStatus; statusReason: string | null; statusChangedAt: string | null;
  createdAt: string; owner: { userId: string; name: string; email: string } | null; members: number; lastActiveAt: string; quiet: boolean;
  subscription: { planName: string; status: SubscriptionStatus; priceAmount: string; currency: string; billingInterval: 'month' | 'year' } | null;
}
export interface CompanyList { companies: CompanyRow[]; counts: Record<CompanyStatus, number> }

export interface MoneyLine { currency: string; invoiced: string; collected: string; outstanding: string }
export interface RevenueLine { currency: string; monthlyRecurring: string; yearlyRecurring: string; pastDueMonthly: string }

/** One plan with how many companies are in each state and what its paying companies add up to per month. */
export interface PlanSummary {
  planId: string; name: string; code: string; planStatus: 'active' | 'retired'; price: string; currency: string; interval: 'month' | 'year';
  active: number; trialing: number; pastDue: number; cancelled: number; monthly: Array<{ currency: string; amount: string }>;
}

export type FeedKind = 'company_registered' | 'person_joined' | 'client_joined' | 'employee_added' | 'employee_left';
export interface FeedEvent { id: string; kind: FeedKind; workspaceId: string | null; companyName: string | null; title: string; body: string | null; createdAt: string; unread: boolean }
export interface FeedPage { events: FeedEvent[]; more: boolean; unread: number }

export interface Member { userId: string; name: string; email: string; role: string; since: string; accountStatus: string }

export interface PlatformStats {
  companies: Record<CompanyStatus, number> & { total: number; registeredLast7Days: number; registeredLast30Days: number; quiet: number; quietDays: number };
  users: { total: number; active: number; platformStaff: number; registeredLast7Days: number; registeredLast30Days: number; twoStepOn: number };
  usage: { staffSeats: number; clientLogins: number; clientRecords: number; projects: number };
  companyMoney: MoneyLine[];
  subscriptions: { counts: Record<SubscriptionStatus, number>; payingCompanies: number; companiesWithoutPlan: number; revenue: RevenueLine[]; byPlan: PlanSummary[] };
  signups: { users: Array<{ week: string; count: number }>; companies: Array<{ week: string; count: number }> };
}

export interface Plan {
  id: string; code: string; name: string; description: string | null; priceAmount: string; currency: string; billingInterval: 'month' | 'year';
  seatLimit: number | null; storageLimitMb: number | null; status: 'active' | 'retired'; companies: number;
}

export interface Subscription {
  id: string; planId: string; planName: string; planCode: string; seatLimit: number | null; status: SubscriptionStatus; priceAmount: string; currency: string;
  billingInterval: 'month' | 'year'; startedOn: string; trialEndsOn: string | null; renewsOn: string | null; cancelledOn: string | null; note: string | null; seatsUsed?: number;
}

export interface HistoryEvent { sequence: number; createdAt: string; action: string; actorUserId: string | null; actorRole: string | null; reason: string | null; details: Record<string, unknown> | null }

export interface CompanyDetail {
  id: string; name: string; country: string | null; currency: string; legalStructure: string; industryType: string; status: CompanyStatus; statusReason: string | null;
  statusChangedAt: string | null; createdAt: string; lastActiveAt: string; quiet: boolean; owners: Array<{ userId: string; name: string; email: string }>;
  people: { staff: number; clientLogins: number; byRole: Record<string, number> };
  members: Member[];
  usage: { clientRecords: number; projects: number; issuedInvoices: number };
  money: MoneyLine[]; subscription: Subscription | null; history: HistoryEvent[];
}

export interface PersonRow {
  id: string; email: string; name: string; status: string; platformRole: PlatformRole | null; createdAt: string; twoStepOn: boolean; lastSignIn: string | null;
  companyCount: number; companies: Array<{ id: string; name: string; role: string }>;
}

export type DirectoryKind = 'staff' | 'client' | 'platform' | 'none';
/** One person in the directory: phone, email, which companies and roles, and whether they use two-step sign-in. */
export interface DirectoryRow {
  id: string; name: string; email: string; phone: string | null; status: string; platformRole: PlatformRole | null; kind: DirectoryKind;
  createdAt: string; twoStepOn: boolean; lastSignIn: string | null; companies: Array<{ id: string; name: string; role: string }>;
}
export interface DirectoryPage {
  total: number; rows: DirectoryRow[];
  counts: { people: number; withPhone: number; staff: number; client: number; platform: number; none: number };
}

export interface AuditEvent {
  id: string; sequence: number; createdAt: string; actorUserId: string | null; actorRole: string | null; action: string; targetType: string | null; targetId: string | null;
  details: Record<string, unknown> | null; reason: string | null; source: string;
}

export const useStats = () => useLive(() => platformCall<PlatformStats>('/stats'), [], 30_000);
export const useCompanies = (status: string) => useLive(() => platformCall<CompanyList>(`/companies?limit=200${status ? `&status=${status}` : ''}`), [status], 30_000);
export const useCompany = (id: string | null) => useLive(() => (id ? platformCall<CompanyDetail>(`/companies/${id}`) : Promise.resolve(null)), [id], 30_000);
export const usePlans = () => useLive(() => platformCall<{ plans: Plan[] }>('/plans'), [], 60_000);
export const usePeople = (search: string) => useLive(() => platformCall<{ total: number; users: PersonRow[] }>(`/users?limit=100&search=${encodeURIComponent(search)}`), [search], 60_000);
export const DIRECTORY_PAGE = 50;
export const useDirectory = (search: string, kind: DirectoryKind | '', offset: number) =>
  useLive(() => platformCall<DirectoryPage>(`/directory?limit=${DIRECTORY_PAGE}&offset=${offset}&kind=${kind}&search=${encodeURIComponent(search)}`), [search, kind, offset], 60_000);

/** Downloads the directory (or the filtered part of it) as a spreadsheet. The server records every export. */
export async function downloadDirectory(search: string, kind: DirectoryKind | ''): Promise<void> {
  const response = await fetch(`/api/platform/directory.csv?kind=${kind}&search=${encodeURIComponent(search)}`, { credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `Export failed (${response.status})`);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url; link.download = 'people-directory.csv';
  document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(url);
}

export const useFeed = () => useLive(() => platformCall<FeedPage>('/feed?limit=100'), [], 30_000);
/** Just the number for the badge in the menu. */
export const useUnread = () => useLive(() => platformCall<{ unread: number }>('/feed/unread'), [], 30_000);
export const useRegistrationMode =() => useLive(() => platformCall<{ registrationMode: 'approval' | 'open'; dailySummary: { enabled: boolean; hourUtc: number } }>('/settings'), [], 60_000);

/** After the platform changes something, tell every open screen to load again. */
export const announceChange = () => window.dispatchEvent(new Event('bidexact:data-changed'));

export function money(amount: string | number, currency: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value); } catch { return `${value.toFixed(2)} ${currency}`; }
}

export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
export const dayTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
