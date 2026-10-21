/**
 * The kinds of notice, shared by the server (to apply each person's on/off choices) and the website (to group the inbox and draw the settings).
 * A notice has a `type` set where it is created; each type belongs to exactly one category. The person turns categories on or off, separately for
 * the in-app list, push to their phone, and email.
 */
export interface NoticeCategory {
  id: string
  label: string
  description: string
  types: string[]
  /** Cannot be turned off in the app (push and email still can): the person must always be able to see it. */
  locked?: boolean
  /** Clients (people from outside the company) can choose these. */
  clientVisible?: boolean
}

export const NOTICE_CATEGORIES: NoticeCategory[] = [
  { id: 'approvals', label: 'Approvals', description: 'Requests waiting for your decision, and the outcome of yours.', types: ['approval'] },
  { id: 'work', label: 'Projects & work', description: 'Assignments, deliverables, RFIs, deadlines.', types: ['job', 'deadline', 'delivery'], clientVisible: true },
  { id: 'messages', label: 'Messages', description: 'Chat and project messages.', types: ['message'], clientVisible: true },
  { id: 'sales', label: 'Sales', description: 'Leads, follow-ups and quotations.', types: ['sales', 'follow_up', 'client_onboarded'], clientVisible: true },
  { id: 'money', label: 'Money & finance', description: 'Payments and transactions arriving, expenses, invoices, loans, distributions.', types: ['payment', 'expense', 'loan', 'ledger', 'distribution', 'charity'] },
  { id: 'people', label: 'People & hiring', description: 'New team members, leave, time, advances.', types: ['hr', 'hiring', 'time', 'advance', 'leave'] },
  { id: 'reminders', label: 'Reminders', description: 'Reminders that fall due.', types: ['reminder'] },
  { id: 'security', label: 'Security & access', description: 'Sign-ins, invitations and alerts. Always shown in the app.', types: ['security', 'invitation'], locked: true },
]

export function categoryOf(type: string): NoticeCategory {
  return NOTICE_CATEGORIES.find((c) => c.types.includes(type)) ?? { id: 'other', label: 'Other', description: '', types: [] }
}
