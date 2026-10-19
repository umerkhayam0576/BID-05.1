import { Bell, BriefcaseBusiness, CheckCheck, MessageSquare, ShieldAlert, ShieldCheck, BellRing } from 'lucide-react';
import { NotificationType, PortalNotification, markAllNotificationsRead, markNotificationRead, usePortalState } from './portalStore';

const icons: Record<NotificationType, typeof Bell> = {
  reminder: BellRing,
  job: BriefcaseBusiness,
  message: MessageSquare,
  approval: ShieldCheck,
  security: ShieldAlert,
  system: Bell,
};

function timeAgo(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1440)}d ago`;
}

export function useUnreadNotificationCount(): number {
  const { notifications, currentUserId } = usePortalState();
  return notifications.filter((n) => n.recipientId === currentUserId && !n.read).length;
}

export function PortalNotifications({ onOpen, className = '' }: { onOpen?: (notification: PortalNotification) => void; className?: string }) {
  const { notifications, currentUserId } = usePortalState();
  const mine = notifications.filter((n) => n.recipientId === currentUserId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const unread = mine.filter((n) => !n.read).length;

  return (
    <section id="employee-notifications" className={`scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5 ${className}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Inbox</p>
          <h2 className="mt-1 text-lg font-semibold text-white">Notifications {unread > 0 && <span className="ml-1 rounded-full bg-[#4edea3] px-2 py-0.5 align-middle text-[10px] font-bold text-[#07101f]">{unread}</span>}</h2>
        </div>
        {unread > 0 && <button type="button" onClick={() => markAllNotificationsRead(currentUserId)} className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#7db2ff]"><CheckCheck className="h-3.5 w-3.5" />Mark all read</button>}
      </div>
      <ul className="mt-4 max-h-80 space-y-2 overflow-y-auto">
        {mine.length === 0 && <li className="rounded-xl bg-[#0a1220] p-3 text-xs text-[#86948a]">No notifications yet.</li>}
        {mine.map((n) => {
          const Icon = icons[n.type];
          return (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => { markNotificationRead(n.id); onOpen?.(n); }}
                className={`flex w-full items-start gap-3 rounded-xl p-3 text-left ${n.read ? 'bg-[#0a1220]' : 'border border-[#4edea3]/20 bg-[#4edea3]/5'}`}
              >
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${n.read ? 'text-[#667085]' : n.type === 'security' ? 'text-red-300' : 'text-[#4edea3]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-xs ${n.read ? 'text-[#aeb8c8]' : 'font-semibold text-white'}`}>{n.title}</span>
                  <span className="mt-0.5 block text-[10px] text-[#86948a]">{n.body}</span>
                </span>
                <span className="shrink-0 text-[10px] text-[#667085]">{timeAgo(n.createdAt)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
