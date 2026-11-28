import React, { useState, useEffect } from 'react';
import {
  CompanyEntity,
  KeyWealthMetrics,
  LedgerEvent,
  GovernanceChangeRequest,
  WealthNavTabId,
} from '../../types/wealth';
// Layout and Views
import { WealthSidebar } from '../wealth/WealthSidebar';
import { WealthTopHeader } from '../wealth/WealthTopHeader';
import { WealthCommandDashboard } from '../wealth/WealthCommandDashboard';
import { CompanyWorkspaceView } from '../wealth/CompanyWorkspaceView';
import { MultiCompanyPortfolioView } from '../wealth/MultiCompanyPortfolioView';
import { GroupCommandCenter } from '../wealth/GroupCommandCenter';
import { CapTableView } from '../wealth/CapTableView';
import { WealthSecondaryViews } from '../wealth/WealthSecondaryViews';

// Modals
import { AddCompanyModal } from '../wealth/AddCompanyModal';
import { RecordCapitalModal } from '../wealth/RecordCapitalModal';
import { ReviewGovernanceModal } from '../wealth/ReviewGovernanceModal';
import { WealthExportPdfModal } from '../wealth/WealthExportPdfModal';
import { WealthAuditLogModal } from '../wealth/WealthAuditLogModal';
import { GlobalSearchModal } from '../wealth/GlobalSearchModal';
import { FinanceWorkflowView } from './FinanceWorkflowView';
import { PersonalAccountsView } from './PersonalAccountsView';
import { PersonalTransactionsView } from './PersonalTransactionsView';
import { PersonalAssetsView } from './PersonalAssetsView';
import { PersonalStatementsPanel } from './PersonalStatementsPanel';
import { PersonalLiabilitiesView } from './PersonalLiabilitiesView';
import { PersonalPropertiesView } from './PersonalPropertiesView';

interface PersonalFinanceHubProps {
  onSwitchWorkspace: (ws: 'personal-finance' | 'pre-con-estimating') => void;
  onOpenStudio: () => void;
  /** Opens the Studio on a real company's own records. */
  onOpenLiveStudio?: (company: { workspaceId: string; name: string; industry: string }) => void;
  activeWorkspace: 'personal-finance' | 'pre-con-estimating';
  onLogout: () => void;
}

const EMPTY_WORKSPACE_PRESENTATION: Omit<CompanyEntity, 'id' | 'name'> = {
  industry: 'Services',
  role: 'Member',
  roleType: 'passive',
  roleBadge: 'MEMBER',
  statusBadge: 'ACTIVE',
  legalOwnershipPercent: 0,
  ownershipType: 'Other',
  profitSharePercent: 0,
  profitTierDescription: 'Workspace profit share',
  companyNetProfit: 0,
  attributedProfit: 0,
  distributionsReceived: 0,
  distributionsPending: 0,
  contributedCapital: 0,
  enterpriseValuation: 0,
  equityPositionValue: 0,
  icon: 'building',
  color: 'primary',
  capTable: [],
};

const EMPTY_METRICS: KeyWealthMetrics = {
  currency: 'USD',
  personalCash: 0, chaseChecking: 0, hysa: 0, companyInterests: 0, capitalInvested: 0, profitAttributed: 0,
  distributionsReceived: 0, unpaidDeclaredDistributions: 0, personalNetWorth: 0, investmentPortfolios: 0,
  realEstateProperty: 0, personalLiabilities: 0, personalOperatingInflow: 0, monthlySalary: 0, monthlyAdvisory: 0,
};

interface LiveWealthPayload {
  currency: string;
  counts: { accountCount: number; assetCount: number; liabilityCount: number };
  totals: Record<string, string>;
  accounts: Array<{ id: string; name: string; accountType: string; currency: string; balance: string }>;
  inflowByCategory: Array<{ category: string; amount: string }>;
  ledger: Array<{ id: string; classification: LedgerEvent['classification']; entityName: string; entityId: string; referenceId: string; scopeDetails: string; accountingDate: string; cashEffect: number; currency: string; isAccruedNonCash?: boolean }>;
  governance: Array<{ id: string; workspaceId: string; entityName: string; status: string; title: string; proposedChange: string; effectiveDate: string; summary: string; priorOwnership: GovernanceChangeRequest['priorOwnership']; proposedOwnership: GovernanceChangeRequest['proposedOwnership']; votingStatus: GovernanceChangeRequest['votingStatus'] }>;
}

interface PersonalWealthSummary {
  accountCount: number;
  cashBalance: number;
  assetTotal: number;
  assetCount: number;
  liabilityTotal: number;
  liabilityCount: number;
  income: number;
  expenses: number;
}

export const PersonalFinanceHub: React.FC<PersonalFinanceHubProps> = ({
  onSwitchWorkspace,
  onOpenStudio,
  onOpenLiveStudio,
  activeWorkspace,
  onLogout,
}) => {
  const [companies, setCompanies] = useState<CompanyEntity[]>([]);
  const [metrics, setMetrics] = useState<KeyWealthMetrics>(EMPTY_METRICS);
  const [ledgerEvents, setLedgerEvents] = useState<LedgerEvent[]>([]);
  const [governanceRequests, setGovernanceRequests] = useState<GovernanceChangeRequest[]>([]);
  const [wealthLoading, setWealthLoading] = useState(true);
  const [wealthError, setWealthError] = useState('');
  const [companyError, setCompanyError] = useState('');
  const [personalAccounts, setPersonalAccounts] = useState<LiveWealthPayload['accounts']>([]);
  const [personalSummary, setPersonalSummary] = useState<PersonalWealthSummary | null>(null);
  const [wealthRevision, setWealthRevision] = useState(0);
  const [companyRevision, setCompanyRevision] = useState(0);
  const [companiesLoaded, setCompaniesLoaded] = useState(false);

  const [activeEntityId, setActiveEntityId] = useState<string | null>(() => {
    const saved = localStorage.getItem('bid_exact_wealth_active_entity');
    return saved ? JSON.parse(saved) : null;
  });

  const [activeTab, setActiveTab] = useState<WealthNavTabId>('personal-financial-overview');
  const [selectedPeriod, setSelectedPeriod] = useState<string>('Q3 2026 (Active Closed Period)');
  const [privacyMode, setPrivacyMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('bid_exact_wealth_privacy');
    return saved ? JSON.parse(saved) : false;
  });

  const [isAddCompanyOpen, setIsAddCompanyOpen] = useState(false);
  // The company just registered. It opens when the registration dialog closes, so the setup and invite steps are not cut short.
  const [pendingEntityId, setPendingEntityId] = useState<string | null>(null);
  const [isRecordCapitalOpen, setIsRecordCapitalOpen] = useState(false);
  const [isReviewGovOpen, setIsReviewGovOpen] = useState(false);
  const [selectedGovRequest, setSelectedGovRequest] = useState<GovernanceChangeRequest | null>(null);
  const [isExportPdfOpen, setIsExportPdfOpen] = useState(false);
  const [isAuditLogOpen, setIsAuditLogOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Tenant source of truth: company workspaces come from the SaaS API.
  // Keep existing local company data only as presentation/finance metadata; never use
  // the legacy UI id as the tenant identity for secured backend requests.
  useEffect(() => {
    let cancelled = false;

    const loadWorkspaceCompanies = async () => {
      setCompaniesLoaded(false);
      setCompanyError('');
      try {
        const response = await fetch('/api/entities?scope=owned', { credentials: 'include' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(payload.entities)) {
          throw new Error(payload.error || 'Unable to load company workspaces');
        }

        const serverEntities = payload.entities as Array<{
          id: string;
          name: string;
          legalStructure?: string;
          currency?: string;
          industryType?: string;
          industryLabel?: string | null;
          ownershipPercent?: string | number;
          profitSharePercent?: string | number;
          membershipRole?: string;
        }>;

        if (cancelled) return;
        setCompanyError('');
        setCompanies((currentCompanies) =>
          serverEntities.map((entity, index) => {
            const existing = currentCompanies.find(
              (company) =>
                company.workspaceId === entity.id
            );

            const ownershipPercent = Number(entity.ownershipPercent ?? existing?.legalOwnershipPercent ?? 0);
            const profitSharePercent = Number(entity.profitSharePercent ?? existing?.profitSharePercent ?? 0);
            // Valuation, profit, payouts and the owners' table come from the company's own records (loaded just below), never from a saved copy.
            const valuation = 0;
            const netProfit = 0;

            return {
              ...(existing || {
                ...EMPTY_WORKSPACE_PRESENTATION,
                id: 'workspace-' + entity.id,
                name: entity.name,
              }),
              id: existing?.id || 'workspace-' + entity.id,
              workspaceId: entity.id,
              currency: entity.currency,
              name: entity.name,
              industry: entity.industryLabel?.trim() || {
                services: 'Services',
                construction_management: 'Construction Management',
                agriculture: 'Agriculture',
                logistics: 'Logistics',
                manufacturing: 'Manufacturing',
                other: 'Other',
              }[entity.industryType || ''] || existing?.industry || 'Services',
              role: entity.membershipRole || existing?.role || 'Member',
              legalOwnershipPercent: ownershipPercent,
              profitSharePercent,
              enterpriseValuation: valuation,
              companyNetProfit: netProfit,
              equityPositionValue: (valuation * ownershipPercent) / 100,
              attributedProfit: (netProfit * profitSharePercent) / 100,
              statusBadge: existing?.statusBadge || 'ACTIVE',
              roleBadge: existing?.roleBadge || (entity.membershipRole || 'MEMBER').toUpperCase(),
              ownershipType: {
                llc: 'Limited Liability Company (LLC)',
                corporation: 'Corporation',
                partnership: 'Partnership',
                sole_proprietorship: 'Sole Proprietorship',
                other: 'Other',
              }[entity.legalStructure || ''] || existing?.ownershipType || 'Other',
              profitTierDescription: existing?.profitTierDescription || 'Workspace profit share',
              distributionsReceived: 0,
              distributionsPending: 0,
              contributedCapital: 0,
              icon: existing?.icon || 'building',
              color: existing?.color || (index % 2 === 0 ? 'primary' : 'secondary'),
              capTable: [],
            } as CompanyEntity;
          })
        );

        // Fill in each company's figures from its dashboard: what it is worth, its profit, what has been paid out and who owns it.
        const dashboards = await Promise.all(serverEntities.map(async (entity) => {
          const r = await fetch(`/api/entities/${encodeURIComponent(entity.id)}/dashboard`, { credentials: 'include' });
          const data = await r.json().catch(() => null);
          if (!r.ok) throw new Error(data?.error || `Unable to load ${entity.name}'s company records (${r.status})`);
          return { id: entity.id, data };
        }));
        if (cancelled) return;
        setCompaniesLoaded(true);
        setCompanies((current) => current.map((company) => {
          const hit = dashboards.find((d) => d && d.id === company.workspaceId);
          if (!hit) return company;
          const d = hit.data as {
            company: { currency: string };
            valuation: { amount: string; yourEquityValue: string } | null;
            profitAndLoss?: Array<{ currency: string; netIncome: string }>;
            yourProfit?: Array<{ currency: string; attributed: string }>;
            distributions: { yours: Array<{ currency: string; paid: string; pending: string }> };
            owners: { rows: Array<{ name: string | null; email: string | null; role: string; ownershipPercent: string }> } | null;
          };
          const cur = d.company.currency;
          const mine = d.distributions.yours.find((x) => x.currency === cur);
          return {
            ...company,
            enterpriseValuation: d.valuation ? Number(d.valuation.amount) : 0,
            equityPositionValue: d.valuation ? Number(d.valuation.yourEquityValue) : 0,
            companyNetProfit: Number(d.profitAndLoss?.find((x) => x.currency === cur)?.netIncome ?? 0),
            attributedProfit: Number(d.yourProfit?.find((x) => x.currency === cur)?.attributed ?? 0),
            distributionsReceived: Number(mine?.paid ?? 0),
            distributionsPending: Number(mine?.pending ?? 0),
            capTable: (d.owners?.rows ?? []).map((o) => ({ name: o.name || o.email || 'Owner', role: o.role, percentage: Number(o.ownershipPercent), initialInvestment: 0, votingRights: true })),
          } as CompanyEntity;
        }));
      } catch (error) {
        if (cancelled) return;
        setCompanies([]);
        setCompaniesLoaded(true);
        setCompanyError(error instanceof Error ? error.message : 'Unable to load your registered companies.')
        console.error('Unable to load SaaS company workspaces', error);
      }
    };

    loadWorkspaceCompanies();
    return () => {
      cancelled = true;
    };
  }, [companyRevision]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setWealthLoading(true);
      setWealthError('');
      try {
        const response = await fetch('/api/personal-finance/wealth', { credentials: 'include', headers: { Accept: 'application/json' } });
        const payload = await response.json().catch(() => null) as LiveWealthPayload | { error?: string } | null;
        if (!response.ok || !payload || !('totals' in payload)) throw new Error(payload && 'error' in payload && payload.error ? payload.error : `Unable to load personal wealth (${response.status})`);
        if (cancelled) return;
        setPersonalAccounts(payload.accounts);
        const total = (key: string) => Number(payload.totals[key] ?? 0);
        setPersonalSummary({
          accountCount: payload.counts.accountCount,
          cashBalance: total('cash'),
          assetTotal: total('investments') + total('otherAssets') + total('propertyValue'),
          assetCount: payload.counts.assetCount,
          liabilityTotal: total('liabilities'),
          liabilityCount: payload.counts.liabilityCount,
          income: total('inflow30Days'),
          expenses: total('outflow30Days'),
        });
        const salary = payload.inflowByCategory?.filter((x) => /salary/i.test(x.category)).reduce((sum, x) => sum + Number(x.amount), 0) ?? 0;
        const advisory = payload.inflowByCategory?.filter((x) => /advisory/i.test(x.category)).reduce((sum, x) => sum + Number(x.amount), 0) ?? 0;
        setMetrics({
          currency: payload.currency || 'USD',
          personalCash: total('cash'),
          chaseChecking: payload.accounts.filter((a) => a.accountType === 'checking' && a.currency === payload.currency).reduce((sum, a) => sum + Number(a.balance), 0),
          hysa: payload.accounts.filter((a) => a.accountType === 'savings' && a.currency === payload.currency).reduce((sum, a) => sum + Number(a.balance), 0),
          companyInterests: total('companyInterests'),
          capitalInvested: total('capitalInvested'),
          profitAttributed: total('profitAttributed'),
          distributionsReceived: total('distributionsReceived'),
          unpaidDeclaredDistributions: total('unpaidDeclaredDistributions'),
          personalNetWorth: total('personalNetWorth'),
          investmentPortfolios: total('investments'),
          realEstateProperty: total('propertyValue'),
          personalLiabilities: total('liabilities'),
          personalOperatingInflow: total('inflow30Days'),
          monthlySalary: salary,
          monthlyAdvisory: advisory,
        });
        setLedgerEvents(payload.ledger.map((event) => ({ ...event })));
        setGovernanceRequests(payload.governance.map((request) => ({
          id: request.id, entityId: request.workspaceId, entityName: request.entityName, title: request.title,
          proposedChange: request.proposedChange, effectiveDate: request.effectiveDate, status: request.status, summary: request.summary,
          priorOwnership: request.priorOwnership, proposedOwnership: request.proposedOwnership, votingStatus: request.votingStatus,
        })));
      } catch (error) {
        if (cancelled) return;
        setMetrics(EMPTY_METRICS);
        setLedgerEvents([]);
        setGovernanceRequests([]);
        setPersonalAccounts([]);
        setPersonalSummary(null);
        setWealthError(error instanceof Error ? error.message : 'Unable to load personal wealth figures.');
      } finally {
        if (!cancelled) setWealthLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [wealthRevision]);

  useEffect(() => {
    if (!companiesLoaded) return;
    if (activeEntityId && !companies.some((company) => company.id === activeEntityId)) setActiveEntityId(null);
  }, [activeEntityId, companies, companiesLoaded]);

  useEffect(() => {
    localStorage.setItem('bid_exact_wealth_active_entity', JSON.stringify(activeEntityId));
  }, [activeEntityId]);

  useEffect(() => {
    localStorage.setItem('bid_exact_wealth_privacy', JSON.stringify(privacyMode));
  }, [privacyMode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSelectEntity = (id: string | null) => {
    setActiveEntityId(id);
    if (id) {
      setActiveTab('personal-financial-overview');
    }
  };

  const handleAddCompany = (
    newCompanyData: Omit<CompanyEntity, 'id' | 'equityPositionValue' | 'attributedProfit'>
  ) => {
    const workspaceId = newCompanyData.workspaceId;
    if (!workspaceId) {
      setCompanyError('The company was created without a workspace id and cannot be opened.');
      return;
    }
    setPendingEntityId(`workspace-${workspaceId}`);
    setCompaniesLoaded(false);
    setCompanyRevision((revision) => revision + 1);
  };

  const handleRecordCapital = async (event: { classification: 'Capital Contribution' | 'Loan Repayment'; workspaceId: string; amount: string; eventDate: string; accountId: string; notes: string }) => {
    const response = await fetch('/api/personal-finance/wealth/events', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        kind: event.classification === 'Capital Contribution' ? 'capital_contribution' : 'loan_repayment',
        workspaceId: event.workspaceId, amount: event.amount, eventDate: event.eventDate, accountId: event.accountId, notes: event.notes,
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || `Could not record this transaction (${response.status})`);
    setWealthRevision((revision) => revision + 1);
    setCompanyRevision((revision) => revision + 1);
  };

  const openGovernanceWorkspace = (request: GovernanceChangeRequest) => {
    const company = companies.find((item) => item.workspaceId === request.entityId);
    if (!company?.workspaceId || !onOpenLiveStudio) {
      setCompanyError('Open the company workspace to review this ownership change.');
      return;
    }
    onOpenLiveStudio({ workspaceId: company.workspaceId, name: company.name, industry: company.industry });
  };

  const currentCompany = companies.find((c) => c.id === activeEntityId) || null;
  // The Studio opens the original (sample-data) Studio for every company. The live-records Studio is still available through
  // onOpenLiveStudio (used by governance links); set localStorage 'bid_exact_use_live_studio' to 'true' to send real companies there again.
  const USE_LIVE_STUDIO = (() => { try { return localStorage.getItem('bid_exact_use_live_studio') === 'true' } catch { return false } })();
  const openStudio = () => {
    const real = (c: typeof companies[number] | null | undefined) => (c && c.id !== 'bid-exact' && c.workspaceId ? c : null);
    const target = USE_LIVE_STUDIO ? (real(currentCompany) ?? companies.map(real).find(Boolean)) : null;
    if (target?.workspaceId && onOpenLiveStudio) onOpenLiveStudio({ workspaceId: target.workspaceId, name: target.name, industry: target.industry });
    else onOpenStudio();
  };

  if (currentCompany) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex flex-col antialiased selection:bg-[#4edea3]/25 selection:text-[#4edea3] theme-surface">
        <CompanyWorkspaceView
          company={currentCompany}
          onReturnToConsolidated={() => setActiveEntityId(null)}
          onSelectEntity={handleSelectEntity}
          allCompanies={companies}
          ledgerEvents={ledgerEvents}
          onOpenRecordCapital={() => setIsRecordCapitalOpen(true)}
          privacyMode={privacyMode}
          onTogglePrivacy={() => setPrivacyMode(!privacyMode)}
          onSwitchWorkspace={onSwitchWorkspace}
          onLogout={onLogout}
          onOpenStudio={openStudio}
          onUpdateCompany={(updated) => {
            setCompanies((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
          }}
        />

        <RecordCapitalModal
          isOpen={isRecordCapitalOpen}
          onClose={() => setIsRecordCapitalOpen(false)}
          companies={companies}
          accounts={personalAccounts}
          activeEntityId={currentCompany.id}
          onRecordEvent={handleRecordCapital}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex flex-col antialiased selection:bg-[#4edea3]/25 selection:text-[#4edea3] theme-surface">
      <WealthTopHeader
        onLogout={onLogout}
        activeWorkspace={activeWorkspace}
        onSwitchWorkspace={onSwitchWorkspace}
        selectedPeriod={selectedPeriod}
        onSelectPeriod={setSelectedPeriod}
        onOpenAddCompany={() => setIsAddCompanyOpen(true)}
        onOpenRecordCapital={() => setIsRecordCapitalOpen(true)}
        privacyMode={privacyMode}
        onTogglePrivacy={() => setPrivacyMode(!privacyMode)}
        onOpenSearch={() => setIsSearchOpen(true)}
        onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden pt-14 lg:pl-72">
        <WealthSidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          activeEntityId={activeEntityId}
          onSelectEntity={handleSelectEntity}
          companies={companies}
          onOpenAddCompany={() => setIsAddCompanyOpen(true)}
          onOpenStudio={openStudio}
          isMobileOpen={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
        />

        <main id="wealth-main-scroll" className="flex-1 overflow-y-auto bg-[#0b1326] relative">
          {(wealthError || companyError) && <div role="alert" className="mx-4 mt-4 rounded-lg border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
            {wealthError && <p>Personal wealth figures are unavailable: {wealthError}</p>}
            {companyError && <p>Registered company data is unavailable: {companyError}</p>}
          </div>}
          {wealthLoading && <p role="status" className="mx-4 mt-4 text-xs text-[#86948a]">Loading live personal wealth records…</p>}
          {activeTab === 'personal-financial-overview' ? (
            <WealthCommandDashboard
              companies={companies}
              metrics={metrics}
              personalSummary={personalSummary}
              ledgerEvents={ledgerEvents}
              governanceRequests={governanceRequests.filter(
                (r) => ['pending', 'draft', 'needs_revision'].includes(r.status.toLowerCase())
              )}
              onSelectEntity={handleSelectEntity}
              onOpenAddCompany={() => setIsAddCompanyOpen(true)}
              onOpenRecordCapital={() => setIsRecordCapitalOpen(true)}
              onOpenReviewGovernance={(req) => {
                setSelectedGovRequest(req);
                setIsReviewGovOpen(true);
              }}
              onOpenExportPdf={() => setIsExportPdfOpen(true)}
              onOpenAuditLog={() => setIsAuditLogOpen(true)}
              onOpenCapTable={() => setActiveTab('ownership-and-cap-tables')}
              privacyMode={privacyMode}
            />
          ) : activeTab === 'multi-company-portfolio' ? (
            <MultiCompanyPortfolioView
              companies={companies}
              onSelectEntity={handleSelectEntity}
              onOpenAddCompany={() => setIsAddCompanyOpen(true)}
              privacyMode={privacyMode}
            />
          ) : activeTab === 'group-command-center' ? (
            <GroupCommandCenter companies={companies} privacyMode={privacyMode} />
          ) : activeTab === 'ownership-and-cap-tables' ? (
            <CapTableView
              companies={companies}
              onSelectEntity={(id) => {
                setActiveEntityId(id);
              }}
              privacyMode={privacyMode}
            />
          ) : activeTab === 'bank-and-liquid-cash' ? (
            <PersonalAccountsView />
          ) : activeTab === 'real-estate-and-property' ? (
            <PersonalPropertiesView />
          ) : activeTab === 'personal-assets' ? (
            <PersonalAssetsView />
          ) : activeTab === 'personal-liabilities-and-debt' ? (
            <PersonalLiabilitiesView />
          ) : activeTab === 'personal-cash-flow' ? (
            <>
              <PersonalTransactionsView />
              <PersonalStatementsPanel />
            </>
          ) : (
            <WealthSecondaryViews
              activeTab={activeTab}
              companies={companies}
              metrics={metrics}
              ledgerEvents={ledgerEvents}
              onOpenRecordCapital={() => setIsRecordCapitalOpen(true)}
              privacyMode={privacyMode}
            />
          )}
        </main>
      </div>

      <AddCompanyModal
        isOpen={isAddCompanyOpen}
        onClose={() => {
          setIsAddCompanyOpen(false);
          if (pendingEntityId) {
            setActiveEntityId(pendingEntityId);
            setPendingEntityId(null);
          }
        }}
        onAddCompany={handleAddCompany}
      />

      <RecordCapitalModal
        isOpen={isRecordCapitalOpen}
        onClose={() => setIsRecordCapitalOpen(false)}
        companies={companies}
        accounts={personalAccounts}
        activeEntityId={activeEntityId}
        onRecordEvent={handleRecordCapital}
      />

      <ReviewGovernanceModal
        isOpen={isReviewGovOpen}
        onClose={() => {
          setIsReviewGovOpen(false);
          setSelectedGovRequest(null);
        }}
        request={selectedGovRequest}
        onOpenWorkspace={openGovernanceWorkspace}
      />

      <WealthExportPdfModal
        isOpen={isExportPdfOpen}
        onClose={() => setIsExportPdfOpen(false)}
        companies={companies}
        metrics={metrics}
        selectedPeriod={selectedPeriod}
      />

      <WealthAuditLogModal
        isOpen={isAuditLogOpen}
        onClose={() => setIsAuditLogOpen(false)}
      />

      <GlobalSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        companies={companies}
        ledgerEvents={ledgerEvents}
        onSelectEntity={handleSelectEntity}
      />
    </div>
  );
};