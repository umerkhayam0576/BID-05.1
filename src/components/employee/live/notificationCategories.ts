/** Groups the many notice types into a few headings people can scan: what needs a decision, what is work, what is money, and so on. */
export interface NoticeCategory { id: string; label: string; types: string[] }

export const NOTICE_CATEGORIES: NoticeCategory[] = [
  { id: 'approvals', label: 'Approvals', types: ['approval'] },
  { id: 'work', label: 'Projects & work', types: ['job', 'deadline', 'delivery', 'time'] },
  { id: 'messages', label: 'Messages', types: ['message'] },
  { id: 'sales', label: 'Sales', types: ['sales', 'follow_up'] },
  { id: 'money', label: 'Money', types: ['expense', 'advance', 'loan', 'payment', 'ledger', 'distribution', 'charity'] },
  { id: 'reminders', label: 'Reminders', types: ['reminder'] },
  { id: 'security', label: 'Security & access', types: ['security', 'invitation'] },
]

export function categoryOf(type: string): NoticeCategory {
  return NOTICE_CATEGORIES.find((c) => c.types.includes(type)) ?? { id: 'other', label: 'Other', types: [] }
}

/** Today, Yesterday, or the date: the heading a notice sits under. */
export function dayHeading(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 86_400_000)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  if (diff < 7) return 'Earlier this week'
  return 'Older'
}
