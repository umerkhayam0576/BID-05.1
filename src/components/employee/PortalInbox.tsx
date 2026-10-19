import { useEffect } from 'react';
import { LiveMessages } from './live/LiveMessages';
import { LiveNotifications } from './live/LiveNotifications';
import { LiveOversight } from './live/LiveOversight';
import { LiveReminders } from './live/LiveReminders';
import { useSummary } from './live/liveApi';
import { PortalMessages } from './PortalMessages';
import { PortalNotifications } from './PortalNotifications';
import { PortalPersonaSwitcher } from './PortalPersonaSwitcher';
import { PortalReminders } from './PortalReminders';
import { setCurrentUser } from './portalStore';

/**
 * Reminders + notifications + team messages for portals that do not have their own (HR, Finance...).
 * With a workspace it talks to the server for that company; otherwise (role preview) it shows demo data.
 */
export function PortalInbox({ personaHint, workspaceId = null, readOnlyPreview = false }: { personaHint?: string; workspaceId?: string | null; readOnlyPreview?: boolean }) {
  const live = !!workspaceId && !readOnlyPreview;
  const summaryState = useSummary(live ? workspaceId : null);
  const summary = summaryState.data;

  useEffect(() => {
    if (!live && personaHint && !readOnlyPreview) setCurrentUser(personaHint);
  }, [live, personaHint, readOnlyPreview]);

  const refresh = () => void summaryState.reload();

  return (
    <fieldset disabled={readOnlyPreview} className="min-w-0 border-0 p-0">
      <div className="bg-[#080d18] p-4 text-[#dae2fd] md:p-8">
        <div className="mx-auto max-w-6xl space-y-6">
          {live ? (
            <>
              <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
                <LiveNotifications workspaceId={workspaceId!} onChanged={refresh} />
                <LiveReminders workspaceId={workspaceId!} canBroadcast={!!summary?.canBroadcast} myUserId={summary?.me.userId ?? ''} onChanged={refresh} />
              </div>
              <LiveMessages workspaceId={workspaceId!} myUserId={summary?.me.userId ?? ''} onChanged={refresh} />
              {summary?.canAudit && <LiveOversight workspaceId={workspaceId!} onChanged={refresh} />}
            </>
          ) : (
            <>
              <PortalPersonaSwitcher />
              <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
                <PortalNotifications />
                <PortalReminders readOnlyPreview={readOnlyPreview} />
              </div>
              <PortalMessages />
            </>
          )}
        </div>
      </div>
    </fieldset>
  );
}
