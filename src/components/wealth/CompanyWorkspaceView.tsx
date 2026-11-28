import React, { useEffect, useState } from 'react';
import { CompanyEntity, LedgerEvent } from '../../types/wealth';
import { LiveCapTable, LiveDistributions, LiveGovernance, LiveOverview, LivePipeline, LiveProfitLoss } from '../company/LiveCompanyTabs';
import { AgreementsPanel, LegalDocumentsPanel, LegalHistoryPanel } from '../company/LegalPanels';
import { CompanyDataImportPanel } from '../views/CompanyDataImportPanel';
import { PeopleManagement } from './PeopleManagement';
import { WorkspaceEmployeeDirectory } from './WorkspaceEmployeeDirectory';
import { WorkspaceHrTimeManagement } from './WorkspaceHrTimeManagement';
import { WorkspacePayrollDrafts } from './WorkspacePayrollDrafts';
import { OrganizationSettings } from './OrganizationSettings';
import { OwnerSalesHub } from '../employee/live/OwnerSalesHub';
import { OwnerProjectOps } from '../projects/OwnerProjectOps';
import { SystemHealthPanel } from './SystemHealthPanel';
import { ApprovalsPanel } from './ApprovalsPanel';
import { PartnersPanel } from './PartnersPanel';
import { CharityPanel } from './CharityPanel';
import { ExpenseClaimsPanel } from './ExpenseClaimsPanel';
import { AdvancesPanel } from './AdvancesPanel';
import { ServicesCatalogPanel } from './ServicesCatalogPanel';
import { PaymentFeedsPanel } from './PaymentFeedsPanel';
import { PayrollHistoryPanel } from './PayrollHistoryPanel';
import { OffboardingPanel } from './OffboardingPanel';
import { PeopleDevelopmentPanel } from './PeopleDevelopmentPanel';
import { LoansPanel } from './LoansPanel';
import { NotificationBell } from '../notifications/NotificationBell';
import { FinanceGovernancePanel } from './FinanceGovernancePanel';

interface CompanyWorkspaceViewProps {
  company: CompanyEntity;
  onReturnToConsolidated: () => void;
  onSelectEntity: (id: string | null) => void;
  allCompanies: CompanyEntity[];
  ledgerEvents: LedgerEvent[];
  onOpenRecordCapital: () => void;
  privacyMode: boolean;
  onTogglePrivacy?: () => void;
  onSwitchWorkspace?: (ws: 'personal-finance' | 'pre-con-estimating') => void;
  onOpenStudio?: () => void;
  onUpdateCompany?: (updated: CompanyEntity) => void;
  onLogout?: () => void;
}

type CompanyTabId =
  | 'overview'
  | 'cap-table'
  | 'p-and-l'
  | 'distributions'
  | 'governance'
  | 'projects'
  | 'documents'
  | 'ownership-legal'
  | 'sales'
  | 'project-ops'
  | 'services'
  | 'payment-feeds'
  | 'system-health'
  | 'approvals'
  | 'partners'
  | 'charity'
  | 'expenses'
  | 'loans'
  | 'finance-governance'
  | 'people'
  | 'settings-organization';

export const CompanyWorkspaceView: React.FC<CompanyWorkspaceViewProps> = ({
  company,
  onReturnToConsolidated,
  onSelectEntity,
  allCompanies,
  ledgerEvents,
  onOpenRecordCapital,
  privacyMode,
  onTogglePrivacy,
  onSwitchWorkspace,
  onOpenStudio,
  onUpdateCompany,
  onLogout,
}) => {
  const [activeTab, setActiveTab] = useState<CompanyTabId>('overview');
  const [isSwitchMenuOpen, setIsSwitchMenuOpen] = useState(false);
  const [isCompanyImportOpen, setIsCompanyImportOpen] = useState(false);
  const [legalSection, setLegalSection] = useState<'Ownership' | 'Agreements' | 'Legal Documents' | 'Approvals' | 'Signatures' | 'Audit History'>('Ownership');
  const [ownershipData, setOwnershipData] = useState<any>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [ownershipLoading, setOwnershipLoading] = useState(false);
  const [ownershipError, setOwnershipError] = useState<string | null>(null);
  const [membershipRole, setMembershipRole] = useState<string | null>(null);
  const [membershipLoading, setMembershipLoading] = useState(true);
  const [membershipError, setMembershipError] = useState<string | null>(null);
  const [companyTaxId, setCompanyTaxId] = useState<string | null>(null);
  const [taxIdLoading, setTaxIdLoading] = useState(false);
  const [taxIdLoadError, setTaxIdLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadMembershipContext = async () => {
      setMembershipLoading(true);
      setMembershipError(null);
      try {
        if (!company.workspaceId) throw new Error('This company is not linked to a SaaS workspace yet.');
        const response = await fetch(`/api/workspace/context/${company.workspaceId}`, { credentials: 'include' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to resolve company access');
        if (!cancelled) setMembershipRole(payload.role || null);
      } catch (error: any) {
        if (!cancelled) setMembershipError(error?.message || 'Unable to resolve company access');
      } finally {
        if (!cancelled) setMembershipLoading(false);
      }
    };
    loadMembershipContext();
    return () => { cancelled = true; };
  }, [company.workspaceId]);

  useEffect(() => {
    let cancelled = false;
    const loadTaxId = async () => {
      if (!company.workspaceId) {
        setCompanyTaxId(null);
        setTaxIdLoadError(null);
        return;
      }
      setTaxIdLoading(true);
      setTaxIdLoadError(null);
      try {
        const response = await fetch(`/api/entities/${encodeURIComponent(company.workspaceId)}`, { credentials: 'include' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to load company tax identifier');
        if (!cancelled) setCompanyTaxId(typeof payload.entity?.taxId === 'string' ? payload.entity.taxId : null);
      } catch (error) {
        if (!cancelled) {
          setCompanyTaxId(null);
          setTaxIdLoadError(error instanceof Error ? error.message : 'Unable to load company tax identifier');
        }
      } finally {
        if (!cancelled) setTaxIdLoading(false);
      }
    };
    void loadTaxId();
    return () => { cancelled = true; };
  }, [company.workspaceId]);

  useEffect(() => {
    if (activeTab !== 'ownership-legal' || legalSection !== 'Ownership') return;

    let cancelled = false;
    const loadOwnership = async () => {
      setOwnershipLoading(true);
      setOwnershipError(null);
      try {
        const tenantWorkspaceId = company.workspaceId;
        if (!tenantWorkspaceId) {
          throw new Error('This company is not linked to a SaaS workspace yet.');
        }

        if (!cancelled) setWorkspaceId(tenantWorkspaceId);

        const response = await fetch(
          `/api/ownership-legal/${tenantWorkspaceId}/ownership`,
          { credentials: 'include' }
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to load ownership data');
        if (!cancelled) setOwnershipData(payload);
      } catch (error: any) {
        if (!cancelled) setOwnershipError(error?.message || 'Unable to load ownership data');
      } finally {
        if (!cancelled) setOwnershipLoading(false);
      }
    };

    loadOwnership();
    return () => { cancelled = true; };
  }, [activeTab, legalSection, company.workspaceId]);

  if (membershipLoading) {
    return <div className="min-h-screen bg-[#060e20] text-[#dae2fd] flex items-center justify-center p-6"><div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-8 text-center"><p className="text-xs font-mono uppercase tracking-widest text-[#4edea3]">Company access</p><h2 className="mt-2 text-xl font-semibold text-white">Checking your workspace permissions…</h2><p className="mt-2 text-sm text-[#86948a]">Please wait while we resolve your company role.</p></div></div>;
  }

  if (membershipError) {
    return <div className="min-h-screen bg-[#060e20] text-[#dae2fd] flex items-center justify-center p-6"><div className="max-w-lg rounded-2xl border border-red-400/20 bg-[#0d1728] p-8 text-center"><p className="text-xs font-mono uppercase tracking-widest text-red-300">Access check failed</p><h2 className="mt-2 text-xl font-semibold text-white">Company workspace unavailable</h2><p className="mt-2 text-sm text-[#86948a]">{membershipError}</p><button type="button" onClick={onReturnToConsolidated} className="mt-6 rounded-lg border border-[#2b3851] px-4 py-2 text-xs font-semibold text-white">Return to Personal Wealth Hub</button></div></div>;
  }

  if (membershipRole === 'employee' || membershipRole === 'member' || membershipRole === 'client') {
    const isEmployee = membershipRole === 'employee' || membershipRole === 'member';
    return <div className="min-h-screen bg-[#060e20] text-[#dae2fd] flex flex-col antialiased"><header className="border-b border-[#222a3d] bg-[#060e20]/95 px-5 py-4 shadow-lg"><div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-[10px] font-mono uppercase tracking-[0.2em] text-[#4edea3]">{isEmployee ? 'Employee workspace' : 'Client workspace'}</p><h1 className="mt-1 text-xl font-semibold text-white">{company.name}</h1><p className="mt-1 text-xs text-[#86948a]">{isEmployee ? 'Only assigned work will be available here.' : 'Only your assigned projects and client information will be available here.'}</p></div><button type="button" onClick={onReturnToConsolidated} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs font-semibold text-white">Return to Personal Wealth Hub</button></div></header><main className="flex-1 p-6 lg:p-10"><div className="mx-auto max-w-4xl rounded-2xl border border-[#222a3d] bg-[#0d1728] p-8 shadow-xl"><div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#4edea3]/10 text-[#4edea3]"><span className="material-symbols-outlined">{isEmployee ? 'badge' : 'business'}</span></div><h2 className="mt-5 text-2xl font-semibold text-white">{isEmployee ? 'Employee access is active' : 'Client access is active'}</h2><p className="mt-2 max-w-2xl text-sm leading-6 text-[#9aa7ba]">Your account is connected to this company, but company administration, ownership, finance, internal people data, and unassigned projects are restricted. Project access will be granted separately by an authorized company user.</p><div className="mt-6 grid gap-3 sm:grid-cols-2"><div className="rounded-xl border border-[#222a3d] bg-[#0a1220] p-4"><p className="text-[10px] uppercase tracking-wider text-[#667085]">Role</p><p className="mt-1 text-sm font-semibold capitalize text-white">{membershipRole}</p></div><div className="rounded-xl border border-[#222a3d] bg-[#0a1220] p-4"><p className="text-[10px] uppercase tracking-wider text-[#667085]">Project access</p><p className="mt-1 text-sm font-semibold text-[#f0b44d]">Assigned separately</p></div></div></div></main></div>;
  }

  const companyTaxIdDisplay = companyTaxId
    || (taxIdLoading ? 'Loading…' : taxIdLoadError ? 'Unavailable' : membershipRole === 'owner' || membershipRole === 'admin' ? 'Not provided' : 'Restricted');

  return (
    <div className="min-h-screen bg-[#060e20] text-[#dae2fd] flex flex-col antialiased selection:bg-[#4edea3]/25 selection:text-[#4edea3]">
      {/* 1. DEDICATED CORPORATE TOP HEADER */}
      <header className="sticky top-0 z-40 bg-[#060e20]/95 backdrop-blur-md border-b border-[#222a3d] px-4 lg:px-8 py-4 shadow-lg">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          {/* Left: Breadcrumbs & Corporate Identity */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onReturnToConsolidated}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#131b2e] hover:bg-[#1a243b] text-[#4edea3] hover:text-[#5ff2b4] text-xs font-mono font-medium border border-[#4edea3]/30 transition-all cursor-pointer group"
                title="Return to Consolidated Personal Finance & Wealth Command"
              >
                <span className="material-symbols-outlined text-sm transition-transform group-hover:-translate-x-0.5">
                  arrow_back
                </span>
                <span>Return to Personal Wealth Hub</span>
              </button>
              <span className="text-[#2d3449]">/</span>
              <span className="text-[11px] font-mono text-[#bbcabf] uppercase tracking-wider font-semibold">
                Dedicated Company Workspace
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <div className="flex items-center gap-3">
                <div
                  className={`p-2.5 rounded-lg bg-[#131b2e] border border-[#222a3d] shadow-sm ${
                    company.color === 'primary'
                      ? 'text-[#4edea3]'
                      : company.color === 'secondary'
                      ? 'text-[#adc6ff]'
                      : 'text-[#ffb2b7]'
                  }`}
                >
                  <span className="material-symbols-outlined text-3xl">{company.icon}</span>
                </div>
                <div>
                  <div className="flex items-center gap-2.5">
                    <h1 className="font-['Manrope'] font-extrabold text-2xl lg:text-3xl text-[#dae2fd] tracking-tight">
                      {company.name}
                    </h1>
                    <span className="font-mono text-xs px-2.5 py-0.5 rounded-full bg-[#10b981]/15 text-[#4edea3] border border-[#10b981]/30 font-bold">
                      {company.statusBadge}
                    </span>
                  </div>
                  <p className="text-xs text-[#bbcabf] font-mono mt-0.5 flex items-center gap-2 flex-wrap">
                    <span>{company.industry}</span>
                    <span className="text-[#2d3449]">•</span>
                    <span>{company.ownershipType}</span>
                    <span className="text-[#2d3449]">•</span>
                    <span className="text-[#adc6ff]">Tax ID: {companyTaxIdDisplay}</span>
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Actions, Switcher, and Privacy Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {company.workspaceId && <NotificationBell workspaceId={company.workspaceId} onOpenInbox={onOpenStudio} />}
            {/* Company-scoped Studio */}
            {onOpenStudio && (
              <button
                type="button"
                onClick={onOpenStudio}
                className="px-3 py-2 bg-[#4edea3]/10 hover:bg-[#4edea3]/15 border border-[#4edea3]/30 text-[#4edea3] rounded text-xs font-mono font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                title={"Open Studio for " + company.name}
                aria-label={"Open Studio for " + company.name}
              >
                <span className="material-symbols-outlined text-sm">settings</span>
                <span>Studio</span>
                <span className="font-mono text-[9px] px-1.5 py-0.5 rounded bg-[#4edea3]/15 font-bold">ADMIN</span>
              </button>
            )}

            {/* Quick Switch Company Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsSwitchMenuOpen(!isSwitchMenuOpen)}
                className="px-3 py-2 bg-[#131b2e] hover:bg-[#1a243b] border border-[#222a3d] text-[#dae2fd] rounded text-xs font-mono transition-colors flex items-center gap-1.5 cursor-pointer"
                title="Switch directly to another company"
              >
                <span className="material-symbols-outlined text-sm text-[#adc6ff]">swap_horiz</span>
                <span className="font-semibold">Switch Company</span>
                <span className="material-symbols-outlined text-xs">expand_more</span>
              </button>

              {isSwitchMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-[#0b1326] border border-[#222a3d] rounded-lg shadow-2xl py-1.5 z-50">
                  <div className="px-3 py-1.5 text-[10px] font-mono uppercase tracking-wider text-[#bbcabf] border-b border-[#222a3d]">
                    Operating Corporate Entities
                  </div>
                  {allCompanies.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        onSelectEntity(c.id);
                        setIsSwitchMenuOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-left text-xs font-mono flex items-center justify-between transition-colors ${
                        c.id === company.id
                          ? 'bg-[#131b2e] text-[#4edea3] font-bold'
                          : 'text-[#dae2fd] hover:bg-[#131b2e]'
                      }`}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <span className="material-symbols-outlined text-sm text-[#4edea3]">
                          {c.icon}
                        </span>
                        <span className="truncate">{c.name}</span>
                      </div>
                      <span className="text-[10px] text-[#bbcabf]">{c.legalOwnershipPercent}%</span>
                    </button>
                  ))}
                  <div className="border-t border-[#222a3d] my-1" />
                  <button
                    type="button"
                    onClick={() => {
                      onReturnToConsolidated();
                      setIsSwitchMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-left text-xs font-mono text-[#4edea3] hover:bg-[#131b2e] flex items-center gap-2"
                  >
                    <span className="material-symbols-outlined text-sm">dashboard</span>
                    <span>Consolidated Personal Hub</span>
                  </button>
                </div>
              )}
            </div>

            {/* Privacy Mode Toggle */}
            {onTogglePrivacy && (
              <button
                type="button"
                onClick={onTogglePrivacy}
                className={`p-2 rounded border transition-colors cursor-pointer ${
                  privacyMode
                    ? 'bg-[#10b981]/20 text-[#4edea3] border-[#10b981]/40'
                    : 'bg-[#131b2e] text-[#bbcabf] hover:text-[#dae2fd] border-[#222a3d]'
                }`}
                title={privacyMode ? 'Show Financial Figures' : 'Hide Financial Figures (Privacy Mode)'}
              >
                <span className="material-symbols-outlined text-base">
                  {privacyMode ? 'visibility_off' : 'visibility'}
                </span>
              </button>
            )}

            {/* If Refay Management: Quick Launch Pre-Con Estimating Studio */}
            {company.id === 'bid-exact' && onSwitchWorkspace && (
              <button
                type="button"
                onClick={() => onSwitchWorkspace('pre-con-estimating')}
                className="px-3.5 py-2 bg-[#132247] hover:bg-[#1b2d5a] border border-[#adc6ff]/40 text-[#adc6ff] hover:text-white rounded text-xs font-mono font-semibold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
                title="Open Refay Management Pre-Con Estimating & RFI Studio"
              >
                <span className="material-symbols-outlined text-sm">engineering</span>
                <span>Estimating Studio</span>
              </button>
            )}

            {/* Record Wire / Capital Action */}
            <button
              type="button"
              onClick={() => (company.workspaceId ? setActiveTab('finance-governance') : onOpenRecordCapital())}
              className="px-3.5 py-2 bg-[#10b981] hover:bg-[#059669] text-[#003824] rounded text-xs font-mono font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-sm">payments</span>
              <span>{company.workspaceId ? 'Record a payment' : 'Record Wire / P&L'}</span>
            </button>
          </div>
        </div>

        {/* Company navigation is rendered in the persistent left rail below. */}
      </header>

      {/* 3. DEDICATED MAIN CONTENT SURFACE (ONLY THIS COMPANY) */}
      <main className="flex-1 w-full min-w-0 flex flex-col lg:flex-row">

        <aside className="lg:sticky lg:top-0 lg:self-start lg:h-[calc(100vh-180px)] lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-[#222a3d] bg-[#0b1326] p-3 lg:p-4 overflow-x-auto lg:overflow-y-auto">
          <div className="mb-3 px-2 font-mono text-[10px] font-bold text-[#bbcabf] uppercase tracking-wider">
            Company Navigation
          </div>
          <nav className="flex lg:flex-col gap-1 min-w-max lg:min-w-0">
            {[
              { id: 'overview', label: 'Company Overview', icon: 'monitoring' },
              { id: 'cap-table', label: 'Ownership & Cap Table', icon: 'pie_chart' },
              { id: 'p-and-l', label: 'Corporate P&L & Treasury', icon: 'account_balance' },
              { id: 'distributions', label: 'Distribution Ledger & Wires', icon: 'payments' },
              { id: 'governance', label: 'Governance & Resolutions', icon: 'gavel' },
              { id: 'projects', label: 'Commercial Pipeline & Contracts', icon: 'work' },
              { id: 'documents', label: 'Corporate Documents & Vault', icon: 'description' },
              { id: 'sales', label: 'Sales & Clients', icon: 'call' },
              { id: 'project-ops', label: 'Project Operations', icon: 'assignment_ind' },
              { id: 'services', label: 'Services & Templates', icon: 'category' },
              { id: 'partners', label: 'Partners & Ownership', icon: 'handshake' },
              { id: 'finance-governance', label: 'Payments, Budgets & Ledger', icon: 'balance' },
              { id: 'loans', label: 'Loans & Repayments', icon: 'request_quote' },
              { id: 'charity', label: 'Charity & Giving', icon: 'volunteer_activism' },
              { id: 'expenses', label: 'Expenses & Advances', icon: 'receipt_long' },
              { id: 'payment-feeds', label: 'Payments & Bank Feeds', icon: 'account_balance_wallet' },
              { id: 'approvals', label: 'Approvals & Audit', icon: 'fact_check' },
              { id: 'system-health', label: 'System Health', icon: 'monitor_heart' },
              { id: 'people', label: 'People & Access', icon: 'group' },
              { id: 'ownership-legal', label: 'Ownership & Legal', icon: 'gavel' },
	      { id: 'settings-organization', label: 'Settings & Organization', icon: 'settings' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as CompanyTabId)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-xs font-mono transition-all text-left cursor-pointer whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-[#4edea3]/10 text-[#4edea3] font-bold border border-[#4edea3]/40 shadow-sm'
                    : 'text-[#bbcabf] hover:bg-[#131b2e] hover:text-[#dae2fd] border border-transparent'
                }`}
              >
                <span className="material-symbols-outlined text-sm shrink-0">{tab.icon}</span>
                <span className="truncate">{tab.label}</span>
              </button>
            ))}
          </nav>
        </aside>
        <div className="flex-1 min-w-0 max-w-7xl mx-auto w-full p-4 lg:p-8 space-y-6">
        {/* TAB: SALES & CLIENTS (owner / manager view: dialer, follow-ups, clients, calls, commissions, phone setup) */}
        {activeTab === 'sales' && (company.workspaceId
          ? <OwnerSalesHub workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {/* TAB: PROJECT OPERATIONS (start rules, assignment, workload, timesheets) */}
        {activeTab === 'project-ops' && (company.workspaceId
          ? <OwnerProjectOps workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'payment-feeds' && (company.workspaceId
          ? <PaymentFeedsPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'services' && (company.workspaceId
          ? <ServicesCatalogPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'finance-governance' && (company.workspaceId
          ? <FinanceGovernancePanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'loans' && (company.workspaceId
          ? <LoansPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'charity' && (company.workspaceId
          ? <CharityPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'expenses' && (company.workspaceId
          ? <div className="space-y-8"><ExpenseClaimsPanel workspaceId={company.workspaceId} /><AdvancesPanel workspaceId={company.workspaceId} /></div>
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'partners' && (company.workspaceId
          ? <PartnersPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {activeTab === 'approvals' && (company.workspaceId
          ? <ApprovalsPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {/* TAB: SYSTEM HEALTH (scheduler, email, background jobs) */}
        {activeTab === 'system-health' && (company.workspaceId
          ? <SystemHealthPanel workspaceId={company.workspaceId} />
          : <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>)}
        {/* TAB: PEOPLE & ACCESS */}
        {activeTab === 'people' && (
          <>
            <WorkspaceEmployeeDirectory workspaceId={company.workspaceId || ''} />
            <PeopleDevelopmentPanel workspaceId={company.workspaceId || ''} />
            <WorkspaceHrTimeManagement workspaceId={company.workspaceId || ''} />
            <WorkspacePayrollDrafts workspaceId={company.workspaceId || ''} />
            <PayrollHistoryPanel workspaceId={company.workspaceId || ''} />
            <OffboardingPanel workspaceId={company.workspaceId || ''} />
            <PeopleManagement
              workspaceId={company.workspaceId || ""}
              companyName={company.name}
            />
          </>
        )}
{activeTab === 'settings-organization' && (
  <OrganizationSettings
    workspaceId={company.workspaceId || ""}
    companyName={company.name}
  />
)}
        {/* TAB: OWNERSHIP & LEGAL */}
        {activeTab === 'ownership-legal' && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2 border-b border-[#222a3d] pb-3">
              {['Ownership', 'Agreements', 'Legal Documents', 'Approvals', 'Signatures', 'Audit History'].map((section) => (
                <button
                  key={section}
                  type="button"
                  onClick={() => setLegalSection(section as typeof legalSection)}
                  className={`px-3.5 py-2 rounded-md text-xs font-mono font-bold cursor-pointer transition-colors ${legalSection === section ? 'bg-[#4edea3]/10 border border-[#4edea3] text-[#4edea3]' : 'bg-[#131b2e] border border-[#4edea3]/30 text-[#4edea3] hover:bg-[#1a243b]'}`}
                >
                  {section}
                </button>
              ))}
            </div>

            {legalSection === 'Ownership' && (() => {
              const owners = ownershipData?.owners ?? [];
              const history = ownershipData?.history ?? [];
              const changeRequests = ownershipData?.changeRequests ?? [];
              const totalOwnership = owners.reduce((sum: number, owner: any) => sum + Number(owner.ownershipPercent || 0), 0);

              return (
                <>
                  {ownershipLoading && (
                    <div className="p-4 bg-[#131b2e] border border-[#222a3d] rounded-lg text-xs font-mono text-[#bbcabf]">
                      Loading live ownership records…
                    </div>
                  )}

                  {ownershipError && (
                    <div className="p-4 bg-[#2a1720] border border-[#ffb2b7]/30 rounded-lg text-xs font-mono text-[#ffb2b7]">
                      {ownershipError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <div className="text-xs font-mono text-[#bbcabf] uppercase tracking-wider">Owners</div>
                      <div className="text-2xl font-bold text-[#dae2fd] mt-2">{owners.length}</div>
                    </div>
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <div className="text-xs font-mono text-[#bbcabf] uppercase tracking-wider">Ownership</div>
                      <div className="text-2xl font-bold text-[#4edea3] mt-2">{totalOwnership.toFixed(2)}%</div>
                      <div className="text-[10px] font-mono text-[#bbcabf] mt-1">{totalOwnership === 100 ? 'Balanced' : 'Review required'}</div>
                    </div>
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <div className="text-xs font-mono text-[#bbcabf] uppercase tracking-wider">Current Structure</div>
                      <div className="text-2xl font-bold text-[#dae2fd] mt-2">{company.ownershipType}</div>
                    </div>
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <div className="text-xs font-mono text-[#bbcabf] uppercase tracking-wider">Pending Changes</div>
                      <div className="text-2xl font-bold text-[#adc6ff] mt-2">{changeRequests.filter((request: any) => request.status === 'pending').length}</div>
                    </div>
                  </div>

                  <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
                    <div className="p-5 border-b border-[#222a3d] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div>
                        <h2 className="font-['Manrope'] font-bold text-lg text-[#dae2fd]">Live Ownership Structure</h2>
                        <p className="text-xs text-[#bbcabf] font-mono mt-1">Loaded from the secured ownership API for {company.name}</p>
                      </div>
                      <span className="text-xs font-mono px-2.5 py-1 rounded bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/30">100% target structure</span>
                    </div>
                    {owners.length === 0 ? (
                      <div className="p-6 text-sm text-[#bbcabf] font-mono">No active ownership records found.</div>
                    ) : (
                      <div className="divide-y divide-[#222a3d]">
                        {owners.map((owner: any) => (
                          <div key={owner.userId} className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-10 h-10 rounded-full bg-[#0b1326] border border-[#222a3d] flex items-center justify-center text-[#4edea3] font-mono font-bold">
                                {(owner.displayName || 'Owner').split(/\\s+/).map((part: string) => part[0]).join('').slice(0, 2).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-[#dae2fd] truncate">{owner.displayName || 'Owner'}</div>
                                <div className="text-xs text-[#bbcabf] font-mono">{owner.entityRole || 'member'} • {owner.status}</div>
                              </div>
                            </div>
                            <div className="grid grid-cols-3 gap-5 text-right font-mono text-xs">
                              <div><div className="text-[#bbcabf]">Ownership</div><div className="text-[#4edea3] font-bold mt-1">{owner.ownershipPercent}%</div></div>
                              <div><div className="text-[#bbcabf]">Profit Share</div><div className="text-[#adc6ff] font-bold mt-1">{owner.profitSharePercent}%</div></div>
                              <div><div className="text-[#bbcabf]">Status</div><div className="text-[#dae2fd] font-bold mt-1">{owner.status}</div></div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <h3 className="font-bold text-[#dae2fd] mb-2">Ownership History</h3>
                      {history.length === 0 ? (
                        <p className="text-xs text-[#bbcabf] leading-relaxed">No historical ownership snapshots have been recorded yet.</p>
                      ) : (
                        <div className="space-y-2">
                          {history.map((item: any) => (
                            <div key={item.id} className="flex items-center justify-between gap-3 p-2.5 bg-[#0b1326] rounded border border-[#222a3d] text-xs font-mono">
                              <span className="text-[#bbcabf]">{item.effectiveFrom}</span>
                              <span className="text-[#4edea3]">{item.ownershipPercent}% ownership</span>
                              <span className="text-[#dae2fd]">{item.status}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-5">
                      <h3 className="font-bold text-[#dae2fd] mb-2">Pending Ownership Changes</h3>
                      {changeRequests.length === 0 ? (
                        <p className="text-xs text-[#bbcabf] leading-relaxed">No ownership change requests are currently recorded.</p>
                      ) : (
                        <div className="space-y-2">
                          {changeRequests.map((request: any) => (
                            <div key={request.id} className="p-3 bg-[#0b1326] rounded border border-[#222a3d] text-xs font-mono">
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-[#bbcabf]">{request.effectiveDate || 'No effective date'}</span>
                                <span className="text-[#adc6ff] uppercase">{request.status}</span>
                              </div>
                              <div className="text-[#dae2fd] mt-1">{request.reason || 'Ownership structure change request'}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}

            {legalSection === 'Agreements' && company.workspaceId && <AgreementsPanel workspaceId={company.workspaceId} />}
            {legalSection === 'Legal Documents' && company.workspaceId && <LegalDocumentsPanel workspaceId={company.workspaceId} />}
            {legalSection === 'Approvals' && company.workspaceId && <AgreementsPanel workspaceId={company.workspaceId} only={['pending_approval', 'rejected']} title="Agreements waiting for approval" />}
            {legalSection === 'Signatures' && company.workspaceId && <AgreementsPanel workspaceId={company.workspaceId} only={['approved', 'awaiting_signature', 'signed']} title="Agreements to sign" />}
            {legalSection === 'Audit History' && company.workspaceId && <LegalHistoryPanel workspaceId={company.workspaceId} />}

          </div>
        )}

        {/* TABS 1-7: the company's own figures, from its real records. Nothing here is sample data. */}
        {['overview', 'cap-table', 'p-and-l', 'distributions', 'governance', 'projects', 'documents'].includes(activeTab) && !company.workspaceId && (
          <p className="text-sm text-[#bbcabf]">This company is not linked to a workspace yet.</p>
        )}
        {company.workspaceId && activeTab === 'overview' && <LiveOverview workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'cap-table' && <LiveCapTable workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'p-and-l' && <LiveProfitLoss workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'distributions' && <LiveDistributions workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'governance' && <LiveGovernance workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'projects' && <LivePipeline workspaceId={company.workspaceId} privacyMode={privacyMode} onGo={setActiveTab} />}
        {company.workspaceId && activeTab === 'documents' && <LegalDocumentsPanel workspaceId={company.workspaceId} />}
        </div>
      </main>

      {isCompanyImportOpen && <CompanyDataImportPanel onClose={() => setIsCompanyImportOpen(false)} />}
    </div>
  );
};
