import { BellRing, MessageCircle, ShieldAlert, AlertTriangle } from 'lucide-react'
import type { Summary } from './liveApi'

/** "Needs your attention" digest for the live overview, driven by the server's badge counts. */
export function LiveAttention({ summary, onNavigate }: { summary: Summary | null; onNavigate: (page: string) => void }) {
  const rows: Array<{ key: string; icon: typeof BellRing; tone: string; text: string; page: string }> = []
  if (summary) {
    if (summary.openAlerts > 0) rows.push({ key: 'alerts', icon: ShieldAlert, tone: 'text-red-300', text: `${summary.openAlerts} open security alert${summary.openAlerts === 1 ? '' : 's'} to review`, page: 'oversight' })
    if (summary.unreadChats > 0) rows.push({ key: 'chats', icon: MessageCircle, tone: 'text-[#7db2ff]', text: `${summary.unreadChats} unread team message${summary.unreadChats === 1 ? '' : 's'}`, page: 'messages' })
    if (summary.openReminders > 0) rows.push({ key: 'reminders', icon: BellRing, tone: 'text-[#f0b44d]', text: `${summary.openReminders} open reminder${summary.openReminders === 1 ? '' : 's'}`, page: 'reminders' })
    if (summary.unreadNotifications > 0) rows.push({ key: 'notifs', icon: AlertTriangle, tone: 'text-[#4edea3]', text: `${summary.unreadNotifications} unread notification${summary.unreadNotifications === 1 ? '' : 's'}`, page: 'notifications' })
  }
  return (
    <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Today</p>
      <h2 className="mt-1 text-lg font-semibold text-white">Needs your attention</h2>
      <ul className="mt-4 space-y-2">
        {rows.length === 0 && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">{summary ? 'You are all caught up.' : 'Loading…'}</li>}
        {rows.map(({ key, icon: Icon, tone, text, page }) => (
          <li key={key}><button type="button" onClick={() => onNavigate(page)} className="flex w-full items-center gap-3 rounded-xl bg-[#0a1220] p-3 text-left text-xs text-[#dae2fd] hover:bg-[#131b2e]"><Icon className={`h-4 w-4 shrink-0 ${tone}`} />{text}</button></li>
        ))}
      </ul>
    </section>
  )
}
