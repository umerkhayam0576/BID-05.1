import React, { useEffect } from 'react';
import {
  Search,
  Bell,
  Menu,
  CalendarClock
} from 'lucide-react';
import { NotificationBell } from './notifications/NotificationBell';

interface TopNavProps {
  onOpenCommandPalette: () => void;
  /** The company whose notices the bell shows; without one the bell stays quiet. */
  workspaceId?: string | null;
  /** Who is signed in, and their role in this company. */
  userName?: string;
  userRole?: string;
  onToggleMobileMenu?: () => void;
  onNavigateToReminders?: () => void;
  /** Open reminders for the badge next to the bell. */
  urgentReminderCount?: number;
}

const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0][0]}${words[words.length - 1][0]}` : name.trim().slice(0, 2)).toUpperCase() || '·';
};

export const TopNav: React.FC<TopNavProps> = ({
  onOpenCommandPalette,
  workspaceId = null,
  userName = '',
  userRole = '',
  onToggleMobileMenu,
  onNavigateToReminders,
  urgentReminderCount = 0,
}) => {
  // Close menus on click outside
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenCommandPalette();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onOpenCommandPalette]);

  return (
    <header
      id="app-top-header"
      className="h-14 min-w-0 overflow-visible border-b border-[#222a3d] bg-[#0b1326] px-3 sm:px-6 flex items-center justify-between sticky top-0 z-50 select-none gap-2 sm:gap-4"
    >
      {/* Left Area: Mobile Menu Toggle & Search Bar */}
      <div className="flex items-center gap-2 sm:gap-3 flex-1 max-w-xl">
        {onToggleMobileMenu && (
          <button
            id="btn-mobile-sidebar-toggle"
            onClick={onToggleMobileMenu}
            className="lg:hidden p-2 text-[#86948a] hover:text-white bg-[#131b2e] hover:bg-[#171f33] border border-[#222a3d] rounded-md transition-colors shrink-0"
            aria-label="Open navigation menu"
          >
            <Menu className="w-4 h-4" />
          </button>
        )}

        {/* Search Bar with Cmd+K */}
        <button
          id="btn-search-command-palette"
          onClick={onOpenCommandPalette}
          className="flex-1 h-9 bg-[#131b2e] hover:bg-[#171f33] border border-[#222a3d] hover:border-[#3c4a42] rounded-md px-2.5 sm:px-3 flex items-center justify-between text-xs text-[#86948a] transition-colors group cursor-pointer overflow-hidden"
        >
          <div className="flex items-center gap-2 truncate">
            <Search className="w-3.5 h-3.5 text-[#86948a] group-hover:text-[#4edea3] transition-colors shrink-0" />
            <span className="text-[#86948a] group-hover:text-[#bbcabf] truncate hidden sm:inline">
              Search transactions, RFIs, projects (Cmd+K)...
            </span>
            <span className="text-[#86948a] group-hover:text-[#bbcabf] truncate sm:hidden">
              Search (⌘K)...
            </span>
          </div>
          <kbd className="hidden sm:inline-flex items-center gap-1 font-mono text-[10px] bg-[#0b1326] text-[#86948a] px-1.5 py-0.5 rounded border border-[#222a3d] shrink-0 ml-1">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
        {/* Company Reminders shortcut */}
        {onNavigateToReminders && (
          <button
            id="btn-nav-to-reminders-from-notifs"
            onClick={onNavigateToReminders}
            className="h-9 px-2.5 rounded-md bg-[#131b2e] hover:bg-[#171f33] border border-[#222a3d] flex items-center gap-1.5 text-xs font-semibold text-[#4edea3] transition-colors cursor-pointer"
            title="Company reminders"
            aria-label="Company reminders"
          >
            <CalendarClock className="w-4 h-4" />
            {urgentReminderCount > 0 && <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#ff7886]/20 text-[#ffb4ab]">{urgentReminderCount}</span>}
          </button>
        )}

        {/* Notification Bell: the company's real notices */}
        {workspaceId ? (
          <NotificationBell workspaceId={workspaceId} />
        ) : (
          <button
            id="btn-notification-bell"
            disabled
            className="w-9 h-9 rounded-md bg-[#131b2e] border border-[#222a3d] flex items-center justify-center text-[#86948a] opacity-60"
            title="Open a company workspace to see its notices"
            aria-label="Notifications"
          >
            <Bell className="w-4 h-4" />
          </button>
        )}

        {/* User Profile Pill */}
        {userName && (
          <div
            id="user-profile-pill"
            className="flex items-center gap-2 pl-2 border-l border-[#222a3d]"
          >
            <div className="w-8 h-8 rounded-full bg-[#4edea3]/15 border border-[#4edea3]/40 flex items-center justify-center font-mono font-bold text-xs text-[#4edea3]" aria-hidden="true">
              {initialsOf(userName)}
            </div>
            <div className="hidden lg:block text-left leading-tight">
              <div className="text-xs font-semibold text-[#dae2fd]">{userName}</div>
              {userRole && <div className="mt-0.5 max-w-32 truncate text-[10px] font-mono tracking-wider text-[#86948a] uppercase">{userRole}</div>}
            </div>
          </div>
        )}
      </div>
    </header>
  );
};
