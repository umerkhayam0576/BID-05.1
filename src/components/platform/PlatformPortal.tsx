import { useEffect, useState } from 'react';
import { TwoStepSetup } from '../auth/TwoStepSetup';
import { useLive } from '../employee/live/liveApi';
import { ActivityView } from './ActivityView';
import { AnnouncementsView } from './AnnouncementsView';
import { BackupsView } from './BackupsView';
import { BillingView } from './BillingView';
import { ApprovalsView } from './ApprovalsView';
import { AuditView, SettingsView } from './AuditSettingsViews';
import { CompaniesView } from './CompaniesView';
import { DataRequestsView } from './DataRequestsView';
import { CompanyDetailView } from './CompanyDetailView';
import { OverviewView } from './OverviewView';
import { PeopleView } from './PeopleView';
import { PlansView } from './PlansView';
import { SupportView } from './SupportView';
import { UsageView } from './UsageView';
import { ProblemsView } from './ProblemsView';
import { platformCall, PlatformError, useStats, useUnread, type PlatformMe } from './platformApi';
import { card, Loading, Notice, quietButton } from './ui';

type View = 'overview' | 'activity' | 'problems' | 'announcements' | 'usage' | 'billing' | 'backups' | 'support' | 'data' | 'approvals' | 'companies' | 'people' | 'plans' | 'audit' | 'settings';

const NAV: Array<{ key: View; label: string; adminOnly?: boolean }> = [
  { key: 'overview', label: 'Overview' }, { key: 'activity', label: 'Activity' }, { key: 'problems', label: 'Problems & deliveries' }, { key: 'announcements', label: 'Announcements' }, { key: 'usage', label: 'Usage & limits' }, { key: 'billing', label: 'Billing' }, { key: 'backups', label: 'Backups' }, { key: 'support', label: 'Support requests' }, { key: 'data', label: 'Data requests' }, { key: 'approvals', label: 'Waiting for approval' }, { key: 'companies', label: 'Companies' },
  { key: 'people', label: 'People & phones' }, { key: 'plans', label: 'Plans & revenue' }, { key: 'audit', label: 'Audit trail', adminOnly: true }, { key: 'settings', label: 'Settings' },
];

/**
 * The Refay Management super admin portal: a separate place from any company's workspace. It manages every registered company, the people,
 * what each company pays and who is allowed in. Reached only by people holding a platform role who have set up two-step sign-in.
 */
export function PlatformPortal({ onLogout, onOpenCompanies }: { onLogout: () => void; onOpenCompanies: () => void }) {
  const [me, setMe] = useState<PlatformMe | null>(null);
  const [problem, setProblem] = useState<{ message: string; needsTwoStep: boolean } | null>(null);
  const [view, setView] = useState<View>('overview');
  const [companyId, setCompanyId] = useState<string | null>(null);

  const identify = () => {
    setProblem(null);
    platformCall<PlatformMe>('/me').then(setMe).catch((failure) => {
      const error = failure instanceof PlatformError ? failure : null;
      setProblem({ message: error?.message ?? 'Could not open the platform console', needsTwoStep: error?.code === 'platform_mfa_required' });
    });
  };
  useEffect(identify, []);

  if (problem?.needsTwoStep) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
        <div className={`${card} w-full max-w-lg space-y-4 p-6`}>
          <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">REFAY MANAGEMENT PLATFORM</div>
          <h1 className="text-xl font-semibold text-white">Set up two-step sign-in first</h1>
          <p className="text-sm text-[#ffb95f]">The platform console can see every company, so it only opens for accounts that use an authenticator app.</p>
          <TwoStepSetup onDone={identify} />
          <div className="flex gap-3"><button type="button" className={quietButton} onClick={onOpenCompanies}>Go to my companies instead</button><button type="button" className="text-xs text-[#86948a] underline" onClick={onLogout}>Sign out</button></div>
        </div>
      </div>
    );
  }
  if (problem) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
        <div className={`${card} w-full max-w-md space-y-4 p-6`}><Notice kind="error">{problem.message}</Notice><div className="flex gap-3"><button type="button" className={quietButton} onClick={identify}>Try again</button><button type="button" className={quietButton} onClick={onOpenCompanies}>My companies</button><button type="button" className="text-xs text-[#86948a] underline" onClick={onLogout}>Sign out</button></div></div>
      </div>
    );
  }
  if (!me) return <div className="min-h-screen bg-[#0b1326] text-white flex items-center justify-center"><Loading what="the platform console" /></div>;
  return <Console me={me} view={view} setView={setView} companyId={companyId} setCompanyId={setCompanyId} onLogout={onLogout} onOpenCompanies={onOpenCompanies} />;
}

function Console({ me, view, setView, companyId, setCompanyId, onLogout, onOpenCompanies }: {
  me: PlatformMe; view: View; setView: (v: View) => void; companyId: string | null; setCompanyId: (id: string | null) => void; onLogout: () => void; onOpenCompanies: () => void;
}) {
  const isAdmin = me.role === 'platform_admin';
  const { data: stats } = useStats();
  const waiting = stats?.companies.pending ?? 0;
  const { data: unreadData } = useUnread();
  const unread = unreadData?.unread ?? 0;
  const { data: supportCounts } = useLive(() => platformCall<{ waiting: number }>('/support/counts'), [], 30_000);
  const supportWaiting = supportCounts?.waiting ?? 0;
  const go = (next: View) => { setCompanyId(null); setView(next); };
  const openCompany = (id: string) => { setCompanyId(id); setView('companies'); };

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] md:flex">
      <aside className="border-b border-[#2d3449] bg-[#0f1729] md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:border-b-0 md:border-r md:overflow-y-auto">
        <div className="flex items-center justify-between px-4 py-3 md:block">
          <div>
            <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">REFAY MANAGEMENT</div>
            <div className="text-base font-semibold text-white">Platform console</div>
          </div>
          <div className="text-right text-xs text-[#86948a] md:mt-3 md:text-left"><div className="text-[#dae2fd]">{me.displayName}</div>{me.role === 'platform_admin' ? 'Administrator' : 'Support'}</div>
        </div>
        <nav aria-label="Platform sections" className="flex gap-1 overflow-x-auto px-2 pb-2 md:block md:space-y-1 md:px-3">
          {NAV.filter((n) => !n.adminOnly || isAdmin).map((n) => {
            const on = view === n.key;
            return (
              <button key={n.key} type="button" aria-current={on ? 'page' : undefined} onClick={() => go(n.key)}
                className={`flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm md:w-full ${on ? 'bg-[#4edea3]/15 text-[#4edea3]' : 'text-[#dae2fd] hover:bg-[#171f33]'}`}>
                <span>{n.label}</span>
                {n.key === 'activity' && unread > 0 && <span className="rounded-full bg-[#4edea3] px-1.5 text-[10px] font-semibold text-[#003824]" aria-label={`${unread} new`}>{unread}</span>}
                {n.key === 'support' && supportWaiting > 0 && <span className="rounded-full bg-[#ffb95f] px-1.5 text-[10px] font-semibold text-[#472a00]" aria-label={`${supportWaiting} waiting`}>{supportWaiting}</span>}
                {n.key === 'approvals' && waiting > 0 && <span className="rounded-full bg-[#ffb95f] px-1.5 text-[10px] font-semibold text-[#472a00]" aria-label={`${waiting} waiting`}>{waiting}</span>}
              </button>
            );
          })}
        </nav>
        <div className="hidden border-t border-[#2d3449] p-3 md:block">
          <button type="button" className={`${quietButton} mb-2 w-full`} onClick={onOpenCompanies}>My own companies</button>
          <button type="button" className="w-full text-left text-xs text-[#86948a] underline" onClick={onLogout}>Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-6xl">
          {view === 'overview' && <OverviewView onOpen={go} />}
          {view === 'activity' && <ActivityView onOpenCompany={openCompany} />}
          {view === 'problems' && <ProblemsView canRetry={isAdmin} onOpenCompany={openCompany} />}
          {view === 'announcements' && <AnnouncementsView canSend={isAdmin} />}
          {view === 'usage' && <UsageView canChange={isAdmin} onOpenCompany={openCompany} />}
          {view === 'billing' && <BillingView canEdit={isAdmin} onOpenCompany={openCompany} />}
          {view === 'backups' && <BackupsView canRun={isAdmin} />}
          {view === 'data' && <DataRequestsView canHold={isAdmin} onOpenCompany={openCompany} />}
          {view === 'support' && <SupportView onOpenCompany={openCompany} />}
          {view === 'approvals' && <ApprovalsView canDecide={isAdmin} onOpenCompany={openCompany} />}
          {view === 'companies' && (companyId
            ? <CompanyDetailView companyId={companyId} canEdit={isAdmin} onBack={() => setCompanyId(null)} />
            : <CompaniesView onOpenCompany={setCompanyId} />)}
          {view === 'people' && <PeopleView onOpenCompany={openCompany} canEdit={isAdmin} myUserId={me.userId} />}
          {view === 'plans' && <PlansView canEdit={isAdmin} />}
          {view === 'audit' && isAdmin && <AuditView />}
          {view === 'settings' && <SettingsView canEdit={isAdmin} />}
          <div className="mt-8 flex gap-3 border-t border-[#2d3449] pt-4 md:hidden">
            <button type="button" className={quietButton} onClick={onOpenCompanies}>My own companies</button>
            <button type="button" className="text-xs text-[#86948a] underline" onClick={onLogout}>Sign out</button>
          </div>
        </div>
      </main>
    </div>
  );
}
