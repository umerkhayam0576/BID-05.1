import { AlertTriangle, BellRing, BriefcaseBusiness, MessageCircle, ShieldAlert } from 'lucide-react';
import { canOversee, chatUnread, chatsFor, getPerson, jobsFor, remindersFor, usePortalState } from './portalStore';

/** "Needs your attention" digest for the overview page. Every row jumps to the right page. */
export function PortalAttention({ onNavigate, onOpenJob }: { onNavigate: (page: string) => void; onOpenJob: (jobId: string) => void }) {
  const { reminders, jobs, chats, chatReads, alerts, notifications, currentUserId, policy } = usePortalState();
  const me = getPerson(currentUserId);
  const rows: Array<{ key: string; icon: typeof BellRing; tone: string; text: string; action: () => void }> = [];

  for (const job of jobsFor(currentUserId, jobs, policy)) {
    if (job.status === 'change_requested' && job.assigneeId === currentUserId) rows.push({ key: `job-${job.id}`, icon: BriefcaseBusiness, tone: 'text-red-300', text: `Changes requested: ${job.name}`, action: () => onOpenJob(job.id) });
    if (job.status === 'submitted' && job.approverId === currentUserId) rows.push({ key: `job-${job.id}`, icon: BriefcaseBusiness, tone: 'text-[#f0b44d]', text: `Awaiting your approval: ${job.name}`, action: () => onOpenJob(job.id) });
  }
  const overdue = remindersFor(currentUserId, reminders).filter((reminder) => !reminder.doneBy.includes(currentUserId) && new Date(reminder.dueAt).getTime() < Date.now() + 24 * 3600_000);
  for (const reminder of overdue) rows.push({ key: `rem-${reminder.id}`, icon: BellRing, tone: new Date(reminder.dueAt).getTime() < Date.now() ? 'text-red-300' : 'text-[#f0b44d]', text: `Reminder due soon: ${reminder.title}`, action: () => onNavigate('reminders') });
  const unreadChats = chatsFor(currentUserId, chats).reduce((sum, chat) => sum + chatUnread(chat, currentUserId, chatReads), 0);
  if (unreadChats > 0) rows.push({ key: 'chats', icon: MessageCircle, tone: 'text-[#7db2ff]', text: `${unreadChats} unread team message${unreadChats === 1 ? '' : 's'}`, action: () => onNavigate('messages') });
  const openAlerts = canOversee(me, policy) ? alerts.filter((alert) => alert.status === 'open').length : 0;
  if (openAlerts > 0) rows.push({ key: 'alerts', icon: ShieldAlert, tone: 'text-red-300', text: `${openAlerts} open security alert${openAlerts === 1 ? '' : 's'} to review`, action: () => onNavigate('oversight') });
  const unread = notifications.filter((n) => n.recipientId === currentUserId && !n.read).length;
  if (unread > 0) rows.push({ key: 'notifs', icon: AlertTriangle, tone: 'text-[#4edea3]', text: `${unread} unread notification${unread === 1 ? '' : 's'}`, action: () => onNavigate('notifications') });

  return (
    <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Today</p>
      <h2 className="mt-1 text-lg font-semibold text-white">Needs your attention</h2>
      <ul className="mt-4 space-y-2">
        {rows.length === 0 && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">You are all caught up.</li>}
        {rows.map(({ key, icon: Icon, tone, text, action }) => (
          <li key={key}><button type="button" onClick={action} className="flex w-full items-center gap-3 rounded-xl bg-[#0a1220] p-3 text-left text-xs text-[#dae2fd] hover:bg-[#131b2e]"><Icon className={`h-4 w-4 shrink-0 ${tone}`} />{text}</button></li>
        ))}
      </ul>
    </section>
  );
}
