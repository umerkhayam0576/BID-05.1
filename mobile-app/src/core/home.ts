/** What the server's home page returns (see server/home/routes.ts). Money is text so cents are never lost. */
export interface HomeData {
  today: string
  company: string
  unreadNotifications: number
  deliveries: { counts: { overdue: number; dueToday: number; inReview: number; awaitingClient: number; revision: number; deliveredThisWeek: number; acceptedThisMonth: number }; items: DeliveryItem[] }
  projects: { byStatus: Record<string, number>; late: Array<{ id: string; name: string; dueDate: string; daysLate: number }> }
  reminders: Array<{ id: string; title: string; dueAt: string; overdue: boolean }>
  finance: Finance | null
  can: { seeMoney: boolean; manageProjects: boolean }
}
export interface DeliveryItem { id: string; title: string; status: string; bucket: string; dueDate: string | null; projectId: string; projectName: string; projectNumber: string | null; responsible: string | null; deliveredAt: string | null }
export interface MonthFlow { month: string; moneyIn: string; moneyOut: string; net: string }
export interface CurrencyFinance {
  currency: string; cash: string; months: MonthFlow[]
  thisMonth: { moneyIn: string; moneyOut: string; net: string }; lastMonth: { moneyIn: string; moneyOut: string; net: string }
  spendingByCategory: Array<{ category: string; amount: string }>; incomeByCategory: Array<{ category: string; amount: string }>
  receivables: { total: string; overdue: string; ageing: { current: string; days1to30: string; days31to60: string; days61plus: string }; topClients: Array<{ client: string; amount: string; overdue: string }> }
  agreedToPay: string; loansOutstanding: string; runwayMonths: number | null
}
export interface Finance { mainCurrency: string; accounts: Array<{ id: string; name: string; type: string; currency: string; balance: string }>; currencies: CurrencyFinance[] }

export function fmtMoney(value: string | number, currency: string): string {
  const n = Number(value)
  if (!Number.isFinite(n)) return `${currency} ${value}`
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
}

/** 12400 → "12.4k", 2500000 → "2.5M": for chart labels where space is tight. */
export function shortMoney(value: string | number): string {
  const n = Math.abs(Number(value))
  if (!Number.isFinite(n)) return String(value)
  const sign = Number(value) < 0 ? '−' : ''
  if (n >= 1_000_000) return `${sign}${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${sign}${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return `${sign}${Math.round(n)}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const monthLabel = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1] ?? key

/** Bar heights (0..maxHeight) so the biggest value fills the space; a non-zero value always shows at least a sliver. */
export function barHeights(values: number[], maxHeight: number): number[] {
  const top = Math.max(0, ...values)
  if (top <= 0) return values.map(() => 0)
  return values.map((v) => (v <= 0 ? 0 : Math.max(3, Math.round((v / top) * maxHeight))))
}

/** Share of the whole as a whole-number percentage, never above 100 and never negative. */
export const share = (part: number, total: number) => (total > 0 ? Math.max(0, Math.min(100, Math.round((part / total) * 100))) : 0)

/** Change from last month to this one, in words a person can read at a glance. */
export function trendText(now: string, before: string, goodWhenUp: boolean): { text: string; good: boolean | null } {
  const a = Number(now)
  const b = Number(before)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { text: '', good: null }
  if (b === 0 && a === 0) return { text: 'same as last month', good: null }
  if (b === 0) return { text: 'new this month', good: null }
  const change = Math.round(((a - b) / Math.abs(b)) * 100)
  if (change === 0) return { text: 'same as last month', good: null }
  return { text: `${change > 0 ? '▲' : '▼'} ${Math.abs(change)}% vs last month`, good: goodWhenUp ? change > 0 : change < 0 }
}

export const BUCKETS: Record<string, { label: string; tone: 'danger' | 'warn' | 'info' | 'ok' | 'muted' }> = {
  overdue: { label: 'overdue', tone: 'danger' }, due_today: { label: 'due today', tone: 'warn' }, revision: { label: 'revision asked', tone: 'warn' },
  awaiting_client: { label: 'with the client', tone: 'info' }, in_review: { label: 'in review', tone: 'info' }, upcoming: { label: 'upcoming', tone: 'muted' }, accepted: { label: 'accepted', tone: 'ok' },
}
