import React, { useState, useMemo, useEffect } from 'react';
import { Plus, Wallet } from 'lucide-react';
import { clearStudioData, usePersistedState } from './utils/studioStorage';
import { LiveStudio } from './components/studio/LiveStudio';
import {
} from './data/initialData';
import { RfiItem, BidItem, ClientItem, MetricSummary, RfiStatus } from './types';
import { useBidTracker, type DeltaImpact } from './components/bids/bidApi';
import { useClientAccounts, type NewClientInput } from './components/clients/clientApi';
import { useCashMovements } from './components/cash/cashApi';
import { useStaffDirectory } from './components/people/peopleApi';
import type { OverviewData } from './components/views/OperationsOverviewView';
import { useSummary } from './components/employee/live/liveApi';
import { DeltaTakeoffModal } from './components/DeltaTakeoffModal';
import { TopNav } from './components/TopNav';
import { Sidebar, NavTabId } from './components/Sidebar';
import { KpiMetricsRow } from './components/KpiMetricsRow';
import { RfiResolutionMatrix } from './components/RfiResolutionMatrix';
import { UpcomingBidsList } from './components/UpcomingBidsList';
import { EnterpriseClientsGrid } from './components/EnterpriseClientsGrid';
import { AccuracyGuaranteeStrip } from './components/AccuracyGuaranteeStrip';
import { PersonalFinanceHub } from './components/finance/PersonalFinanceHub';
import { ProjectTrackingOperations } from './components/ProjectTrackingOperations';
import type { OutsourcedProjectAssignment } from './components/OutsourcedProjectModal';
import { WorkflowAutomationHub } from './components/workflow/WorkflowAutomationHub';
import { LoginScreen } from './components/auth/LoginScreen';
import { TwoStepGate } from './components/auth/TwoStepGate';
import { PortalGate } from './components/platform/PortalGate';
import { InvitationOnboarding } from './components/auth/InvitationOnboarding';

// Dedicated Module Views
import { OperationsOverviewView } from './components/views/OperationsOverviewView';
import { CompanyFinanceGlView } from './components/views/CompanyFinanceGlView';
import { InflowOutflowView } from './components/views/InflowOutflowView';
import { EmployeeHrView } from './components/views/EmployeeHrView';
import { SalaryPayrollView } from './components/views/SalaryPayrollView';
import { CommissionSettingsView } from './components/views/CommissionSettingsView';
import { LoanManagementView } from './components/views/LoanManagementView';
import { PartnerManagementView } from './components/views/PartnerManagementView';
import { EmergencyFundView } from './components/views/EmergencyFundView';
import { PayrollView } from './components/views/PayrollView';
import { ContractorsView } from './components/views/ContractorsView';
import { TimeAttendanceView } from './components/views/TimeAttendanceView';
import { ClientsAccountsView } from './components/views/ClientsAccountsView';
import { ProposalsEstimatesView } from './components/views/ProposalsEstimatesView';
import { InvoicesArView } from './components/views/InvoicesArView';
import { MessagesChannelsView } from './components/views/MessagesChannelsView';
import { DocumentsContractsView } from './components/views/DocumentsContractsView';
import { CapTableView } from './components/views/CapTableView';
import { AuditSettingsView } from './components/views/AuditSettingsView';
import { CompanyDetailView } from './components/views/CompanyDetailView';
import { ClientPortalView } from './components/views/ClientPortalView';
import { ClientProjectsPortal } from './components/projects/ClientProjectsPortal';
import { CompanyRemindersView } from './components/views/CompanyRemindersView';
import { EmployeePortalView } from './components/views/EmployeePortalView';
import { EmployeeRolePortal, type PortalRole } from './components/views/EmployeeRolePortal';
import { ConnectedBanksView } from './components/views/ConnectedBanksView';
import { StudioView } from './components/StudioView';

// Enterprise ERP Initial System Data
import {
  INITIAL_LOANS,
  INITIAL_LOAN_PAYMENTS,
  INITIAL_PARTNERS,
  INITIAL_CONNECTED_ACCOUNTS,
  INITIAL_TRANSFER_REQUESTS,
} from './data/systemData';
import { INITIAL_COMPANY_REMINDERS } from './data/reminderData';
import {
  CashTransaction,
  EmployeeItem,
  LoanItem,
  LoanPaymentRecord,
  PartnerItem,
  CommissionSettingsState,
  CompanyReminderItem,
  ConnectedBankAccount,
  BankTransferRequest,
} from './types';
import {
  getCommissionSettings,
  saveCommissionSettings,
} from './utils/financialRulesEngine';

// Modals
import { NewRfiModal } from './components/NewRfiModal';
import { NewBidModal } from './components/NewBidModal';
import { NewClientModal } from './components/NewClientModal';
import { RfiDetailModal } from './components/RfiDetailModal';
import { BidDetailModal } from './components/BidDetailModal';
import { ClientDetailModal } from './components/ClientDetailModal';
import { ExportPdfModal } from './components/ExportPdfModal';
import { AuditLogModal } from './components/AuditLogModal';
import { CommandPaletteModal } from './components/CommandPaletteModal';

type AuthUser = { id: string; email: string; displayName: string | null };

function AuthenticatedApp({ onLogout }: { onLogout: () => void }) {
  // Workspace state: personal finance is the default landing workspace for authenticated users.
  const [activeWorkspace, setActiveWorkspace] = useState<'personal-finance' | 'pre-con-estimating'>(() => {
    const saved = localStorage.getItem('bid_exact_active_workspace');
    return saved === 'pre-con-estimating' ? 'pre-con-estimating' : 'personal-finance';
  });

  // The Studio of a real company (live records). Null shows the normal workspace; the demo company keeps the sample Studio.
  const [liveStudio, setLiveStudio] = useState<{ workspaceId: string; name: string; industry: string } | null>(null);

  // State
  const [activeTab, setActiveTab] = useState<NavTabId>('workflow-automation');
  // The Studio runs on sample data. What is added here is kept in this browser only (see utils/studioStorage.ts) and cleared on sign-out.

  // Complete Enterprise ERP States
  const [outsourcedAssignments, setOutsourcedAssignments] = usePersistedState<OutsourcedProjectAssignment[]>('outsourcedAssignments', []);
  const [loans, setLoans] = usePersistedState<LoanItem[]>('loans', INITIAL_LOANS);
  const [loanPayments, setLoanPayments] = usePersistedState<LoanPaymentRecord[]>('loanPayments', INITIAL_LOAN_PAYMENTS);
  const [partners, setPartners] = usePersistedState<PartnerItem[]>('partners', INITIAL_PARTNERS);

  // Connected Institutional Accounts (Wise, Payoneer, Mercury) & Approval State
  const [connectedAccounts, setConnectedAccounts] = useState<ConnectedBankAccount[]>(() => {
    const saved = localStorage.getItem('bid_exact_connected_bank_accounts');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // fallback
      }
    }
    return INITIAL_CONNECTED_ACCOUNTS;
  });

  const [transferRequests, setTransferRequests] = useState<BankTransferRequest[]>(() => {
    const saved = localStorage.getItem('bid_exact_bank_transfer_requests');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // fallback
      }
    }
    return INITIAL_TRANSFER_REQUESTS;
  });

  // Persist bank accounts
  useEffect(() => {
    localStorage.setItem('bid_exact_connected_bank_accounts', JSON.stringify(connectedAccounts));
  }, [connectedAccounts]);

  // Persist transfer requests
  useEffect(() => {
    localStorage.setItem('bid_exact_bank_transfer_requests', JSON.stringify(transferRequests));
  }, [transferRequests]);

  const handleUpdateAccountLimits = (accountId: string, newAutoLimit: number, newDualSignOffLimit: number) => {
    setConnectedAccounts((prev) =>
      prev.map((acc) =>
        acc.id === accountId
          ? {
            ...acc,
            autoApprovalLimit: newAutoLimit,
            dualSignOffThreshold: newDualSignOffLimit,
          }
          : acc
      )
    );
  };

  const handleAddAccount = (newAccount: ConnectedBankAccount) => {
    setConnectedAccounts((prev) => {
      const exists = prev.some((a) => a.id === newAccount.id || a.provider === newAccount.provider);
      if (exists) {
        return prev.map((a) =>
          a.id === newAccount.id || a.provider === newAccount.provider ? newAccount : a
        );
      }
      return [...prev, newAccount];
    });
  };

  const handleRemoveAccount = (accountId: string) => {
    setConnectedAccounts((prev) => prev.filter((acc) => acc.id !== accountId));
  };

  const handleCreateTransferRequest = (newRequest: BankTransferRequest) => {
    setTransferRequests((prev) => [newRequest, ...prev]);

    // If auto_approved, immediately deduct pending hold or update available balance
    if (newRequest.status === 'auto_approved') {
      setConnectedAccounts((prev) =>
        prev.map((acc) => {
          if (acc.id === newRequest.accountId) {
            return {
              ...acc,
              availableBalance: Math.max(0, acc.availableBalance - newRequest.amount),
              pendingHold: acc.pendingHold + newRequest.amount,
            };
          }
          return acc;
        })
      );
    }
  };

  const handlePartnerApprovalAction = (
    requestId: string,
    partnerId: string,
    partnerName: string,
    action: 'approved' | 'rejected',
    notes?: string
  ) => {
    setTransferRequests((prev) =>
      prev.map((req) => {
        if (req.id === requestId) {
          const newApprovals = [
            ...req.approvals.filter((a) => a.partnerId !== partnerId),
            {
              partnerId,
              partnerName,
              action,
              timestamp: new Date().toISOString(),
              notes,
            },
          ];

          let newStatus = req.status;
          if (action === 'rejected') {
            newStatus = 'rejected';
          } else {
            // Check if approval requirements met
            const targetAcc = connectedAccounts.find((a) => a.id === req.accountId);
            const reqApprovalsCount = targetAcc ? targetAcc.requiredPartnerApprovals : 1;
            const approvedCount = newApprovals.filter((a) => a.action === 'approved').length;

            if (approvedCount >= reqApprovalsCount) {
              newStatus = 'approved';
            }
          }

          return {
            ...req,
            status: newStatus,
            approvals: newApprovals,
          };
        }
        return req;
      })
    );
  };

  const handleExecuteApprovedTransfer = (requestId: string) => {
    const req = transferRequests.find((r) => r.id === requestId);
    if (!req) return;

    const executionTxnId = `TXN-BANK-${Date.now().toString().slice(-6)}`;

    // 1. Mark request executed
    setTransferRequests((prev) =>
      prev.map((r) =>
        r.id === requestId
          ? {
            ...r,
            status: 'executed',
            executionTxnId,
            executedAt: new Date().toISOString(),
          }
          : r
      )
    );

    // 2. Deduct ledger balance from bank account
    setConnectedAccounts((prev) =>
      prev.map((acc) => {
        if (acc.id === req.accountId) {
          const newBalance = Math.max(0, acc.balance - req.amount);
          const newAvail = Math.max(0, acc.availableBalance - req.amount);
          const newHold = Math.max(0, acc.pendingHold - req.amount);
          return {
            ...acc,
            balance: newBalance,
            availableBalance: newAvail,
            pendingHold: newHold,
            lastSyncedAt: new Date().toISOString(),
          };
        }
        return acc;
      })
    );

    // 3. The sample bank transfer no longer invents a cash movement on the company's records.
    refreshCash();
  };

  const handleRefreshBalances = () => {
    // Sample data only: no bank, Wise, Payoneer or Mercury is contacted. This changes the "last refreshed" time and nothing else, and it does NOT
    // mark any account as connected. Real payment and bank connections live in the company workspace under Payments & Bank Feeds.
    setConnectedAccounts((prev) => prev.map((acc) => ({ ...acc, lastSyncedAt: new Date().toISOString() })));
  };

  // Company Reminders & Compliance State
  const [reminders, setReminders] = usePersistedState<CompanyReminderItem[]>('reminders', INITIAL_COMPANY_REMINDERS);

  const handleUpdateReminder = (updated: CompanyReminderItem) => {
    setReminders((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const handleAddReminder = (newReminder: CompanyReminderItem) => {
    setReminders((prev) => [newReminder, ...prev]);
  };

  // Commission & Incentive Rules State (Persisted)
  const [commissionRules, setCommissionRules] = useState<CommissionSettingsState>(() => getCommissionSettings());

  const handleSaveCommissionRules = (updatedRules: CommissionSettingsState) => {
    setCommissionRules(updatedRules);
    saveCommissionSettings(updatedRules);
  };

  // Modals state
  const [isNewRfiOpen, setIsNewRfiOpen] = useState(false);
  const [isNewBidOpen, setIsNewBidOpen] = useState(false);
  const [isNewClientOpen, setIsNewClientOpen] = useState(false);
  const [isExportPdfOpen, setIsExportPdfOpen] = useState(false);
  const [isAuditLogOpen, setIsAuditLogOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  // Detail drawer states
  const [selectedRfi, setSelectedRfi] = useState<RfiItem | null>(null);
  const [selectedBid, setSelectedBid] = useState<BidItem | null>(null);
  const [selectedClient, setSelectedClient] = useState<ClientItem | null>(null);

  // Toast / notification count
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  // Resolve the employee's dedicated portal before rendering any corporate workspace UI.
  // This hook must remain alongside the other hooks so React's hook order never changes.
  const [employeePortalRole, setEmployeePortalRole] = useState<PortalRole | null | undefined>(undefined);
  const [employeeWorkspaceId, setEmployeeWorkspaceId] = useState<string | null>(null);
  const [companyWorkspaceId, setCompanyWorkspaceId] = useState<string | null>(null);
  const tracker = useBidTracker(companyWorkspaceId);
  const clientAccounts = useClientAccounts(companyWorkspaceId);
  const clients = clientAccounts.clients;
  const staff = useStaffDirectory(companyWorkspaceId);
  // The bell and the reminders badge count the company's real unread notices and open reminders.
  const summary = useSummary(companyWorkspaceId);
  const urgentReminderCount = summary.data?.openReminders ?? 0;
  // The cockpit's figures come from the same real records the other screens load.
  const overviewData: OverviewData = {
    hasWorkspace: !!companyWorkspaceId,
    companyName: summary.data?.workspace?.name ?? '',
    pipeline: tracker.summary.pipeline,
    bidsTracked: tracker.summary.bidsTracked,
    openRfis: tracker.summary.openRfis,
    overdueRfis: tracker.summary.overdueRfis,
    averageRfiTurnHours: tracker.summary.averageRfiTurnHours,
    winRatePercent: tracker.summary.winRatePercent,
    pipelineMomPercent: tracker.summary.pipelineMomPercent,
    people: staff.employees.length,
    activePeople: staff.employees.filter((e) => e.status === 'Active').length,
    clients: clients.length,
    overdueInvoices: clientAccounts.totals.overdueInvoices,
    openReminders: urgentReminderCount,
    holdPoints: [
      ...tracker.rfis.filter((r) => r.status !== 'RESOLVED' && r.priority === 'CRITICAL').map((r) => ({ id: r.id, title: `${r.id}: ${r.title}`, detail: `${r.client} · ${r.project}`, tab: 'rfis-bids' as NavTabId })),
      ...tracker.bids.filter((b) => b.rfiBlocker).map((b) => ({ id: `bid-${b.id}`, title: `${b.id}: ${b.title}`, detail: `Bid held up: ${b.rfiBlocker}`, tab: 'rfis-bids' as NavTabId })),
    ],
  };

  const employees = staff.employees;
  const cash = useCashMovements(companyWorkspaceId);
  // The cash ledger is the company's real records. Modules that still run on sample data only ask it to refresh: they no longer invent cash movements.
  const refreshCash = () => { void cash.reload(); };
  const { rfis, bids } = tracker;
  const [trackerError, setTrackerError] = useState('');
  const [isDeltaModalOpen, setIsDeltaModalOpen] = useState(false);
  const [deltaTarget, setDeltaTarget] = useState<DeltaImpact | null>(null);
  // The first RFI that is linked to a bid, carries a cost change, and has not been added to that bid yet.
  const pendingImpact = useMemo<DeltaImpact | null>(() => {
    const rfi = rfis.find((r) => r.linkedBidId && !r.deltaApplied && r.status !== 'RESOLVED' && r.deltaCost);
    const bid = rfi ? bids.find((b) => b.id === rfi.linkedBidId) : undefined;
    if (!rfi || !bid) return null;
    return { rfiId: rfi.id, bidId: bid.id, bidTitle: bid.title, bidAmount: bid.amount, currency: bid.currency ?? 'USD', deltaCost: rfi.deltaCost ?? 0, deltaTonnage: rfi.deltaTonnage ?? 0 };
  }, [rfis, bids]);
  const openDeltaModal = () => { setDeltaTarget(pendingImpact); setIsDeltaModalOpen(true); };
  const clientOptions = useMemo(() => [...new Set([...bids.map((b) => b.client), ...rfis.map((r) => r.client)].filter(Boolean))], [bids, rfis]);
  const leadOptions = useMemo(() => [...new Set([...bids.map((b) => b.estimator ?? ''), ...rfis.map((r) => (r.assignedLead.name === 'Unassigned' ? '' : r.assignedLead.name))].filter(Boolean))], [bids, rfis]);
  const metrics = useMemo<MetricSummary>(() => {
    const s = tracker.summary;
    const top = s.pipeline[0];
    return {
      pipelineTotal: top ? top.total : 0,
      pipelineMom: s.pipelineMomPercent,
      submittedEstimatesCount: s.submittedCount,
      activeClientsCount: s.activeClients,
      tier1Count: 0,
      masterContractsCount: s.masterContracts,
      retainedPercent: null,
      openRfiCount: s.openRfis,
      slaMaxHours: null,
      avgTurnHours: s.averageRfiTurnHours,
      overdueRiskCount: s.overdueRfis,
      winRatePercent: s.winRatePercent,
      winRateBenchmarkDelta: null,
      bidsTrackedCount: s.bidsTracked,
    };
  }, [tracker.summary]);
  const trackerAction = async (action: () => Promise<unknown>) => {
    setTrackerError('');
    try { await action(); } catch (error) { setTrackerError(error instanceof Error ? error.message : 'That did not work'); }
  };
  // Keep an open detail panel in step with the latest saved copy.
  useEffect(() => { setSelectedRfi((current) => (current ? rfis.find((r) => r.id === current.id) ?? null : current)); }, [rfis]);
  useEffect(() => { setSelectedBid((current) => (current ? bids.find((b) => b.id === current.id) ?? null : current)); }, [bids]);
  // A user whose only memberships are client accounts gets the client portal, never the company shell.
  const [clientWorkspaceId, setClientWorkspaceId] = useState<string | null>(null);
  const employeeOnly = employeePortalRole !== null && employeePortalRole !== undefined;

  useEffect(() => {
    let cancelled = false;
    const resolvePortalAccess = async () => {
      try {
        const response = await fetch('/api/workspace/memberships', { credentials: 'include' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to resolve portal access');
        const memberships = Array.isArray(payload.memberships) ? payload.memberships : [];
        const employeeMembership =
          memberships.find((membership: any) => membership.role === 'employee' && membership.portalRole) ||
          memberships.find((membership: any) => membership.role === 'employee');
        const companyMembership = memberships.find(
          (membership: any) =>
            membership.role !== 'employee' && membership.role !== 'client' && membership.status === 'active',
        );
        const clientMembership = memberships.find((membership: any) => membership.role === 'client' && membership.status === 'active');
        if (!companyMembership && !employeeMembership && clientMembership?.workspaceId) {
          setClientWorkspaceId(clientMembership.workspaceId);
        }
        if (companyMembership?.workspaceId) {
          setCompanyWorkspaceId(companyMembership.workspaceId);
        }
        if (employeeMembership?.workspaceId) {
          setEmployeeWorkspaceId(employeeMembership.workspaceId);
        }
        if (!cancelled) {
          const role = employeeMembership?.portalRole?.toLowerCase();
          setEmployeePortalRole(
            ['finance', 'hr', 'sales', 'services', 'manager'].includes(role)
              ? role
              : employeeMembership
                ? 'services'
                : null
          );
        }
      } catch {
        if (!cancelled) setEmployeePortalRole(null);
      }
    };
    resolvePortalAccess();
    return () => { cancelled = true; };
  }, []);

  if (employeePortalRole === undefined) {
    return (
      <div className="min-h-screen bg-[#080d18] text-[#dae2fd] flex items-center justify-center">
        <div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] px-8 py-7 text-center">
          <p className="text-[10px] font-mono uppercase tracking-widest text-[#4edea3]">Secure portal</p>
          <h1 className="mt-2 text-lg font-semibold text-white">Checking your access…</h1>
        </div>
      </div>
    );
  }

  if (clientWorkspaceId && !employeeOnly && !companyWorkspaceId) {
    return <ClientProjectsPortal workspaceId={clientWorkspaceId} onLogout={onLogout} />;
  }

  if (employeeOnly) {
    return employeePortalRole === 'services'
      ? <EmployeePortalView onLogout={onLogout} workspaceId={employeeWorkspaceId} />
      : <EmployeeRolePortal portalRole={employeePortalRole!} workspaceId={employeeWorkspaceId!} onLogout={onLogout} />;
  }

  // Handlers
  const handleApplyToBid = (rfiId: string) => void trackerAction(() => tracker.applyRfiToBid(rfiId));
  // The delta screen reports which bid it is applying; the RFI it belongs to is the one that was opened.
  const handleApplyDelta = () => { if (deltaTarget) handleApplyToBid(deltaTarget.rfiId); };
  const handleSetBidStatus = (bidId: string, status: BidItem['status']) => void trackerAction(() => tracker.setBidStatus(bidId, status));

  const handleCreateRfi = (newRfi: RfiItem) => void trackerAction(() => tracker.createRfi({
    title: newRfi.title, clientName: newRfi.client, projectName: newRfi.project, description: newRfi.fullQuery,
    priority: newRfi.priority, csiDivision: newRfi.csiDivision, assignedTo: newRfi.assignedLead.name === 'Unassigned' ? undefined : newRfi.assignedLead.name,
    deltaCost: newRfi.deltaCost || undefined, deltaTonnage: newRfi.deltaTonnage || undefined, linkedBidId: newRfi.linkedBidId,
  }));

  const handleCreateBid = (newBid: BidItem) => void trackerAction(() => tracker.createBid({
    title: newBid.title, clientName: newBid.client, amount: newBid.amount, estimator: newBid.estimator, winPercent: newBid.winProbability.percent,
    ...(/^\d{4}-\d{2}-\d{2}$/.test(newBid.dueDate) ? { dueDate: newBid.dueDate } : {}),
  }));

  const handleCreateClient = (newClient: NewClientInput) => clientAccounts.addClient(newClient);

  const handleUpdateRfiStatus = (rfiId: string, newStatus: RfiStatus, note?: string) => void trackerAction(() => tracker.updateRfiStatus(rfiId, newStatus, note));

  const handleExportCsv = () => {
    const headers = 'RFI ID,Subject,Client,Project,Priority,Status,CSI Division,Delta Cost ($)\n';
    const rows = rfis
      .map(
        (r) =>
          `"${r.id}","${r.title.replace(/"/g, '""')}","${r.client}","${r.project}","${r.priority}","${r.statusLabel}","${r.csiDivision || ''}",${r.deltaCost || 0}`
      )
      .join('\n');
    const blob = new Blob([headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `BidExact_RFI_Matrix_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Enterprise ERP Handlers
  // Used by screens that record money themselves (invoice payments already post to the company records): this only refreshes the ledger.
  const handleCreateTransaction = (_newTxn?: CashTransaction) => { refreshCash(); };

  const handleRecordLoanPayment = (
    payment: LoanPaymentRecord,
    updatedLoan: LoanItem,
    transaction: CashTransaction
  ) => {
    setLoanPayments((prev) => prev.some((item) => item.id === payment.id) ? prev : [payment, ...prev]);
    setLoans((prev) => prev.map((l) => (l.id === updatedLoan.id ? updatedLoan : l)));
    refreshCash();
  };

  const handleAddLoan = (newLoan: LoanItem) => {
    setLoans((prev) => [newLoan, ...prev]);
  };

  // Handle tab change
  const handleSelectTab = (tab: NavTabId) => {
    setSelectedClient(null);
    setActiveTab(tab);
    setIsMobileSidebarOpen(false);
  };

  if (liveStudio) {
    return <LiveStudio workspaceId={liveStudio.workspaceId} companyName={liveStudio.name} industryLabel={liveStudio.industry} onExit={() => setLiveStudio(null)} />;
  }

  if (activeWorkspace === 'personal-finance') {
    return (
      <PersonalFinanceHub
        onLogout={onLogout}
        activeWorkspace={activeWorkspace}
        onOpenLiveStudio={(company) => { setLiveStudio(company); }}
        onOpenStudio={() => {
          setActiveTab('studio');
          setActiveWorkspace('pre-con-estimating');
          localStorage.setItem('bid_exact_active_workspace', 'pre-con-estimating');
        }}
        onSwitchWorkspace={(ws) => {
          setActiveWorkspace(ws);
          localStorage.setItem('bid_exact_active_workspace', ws);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex flex-col antialiased selection:bg-[#4edea3]/25 selection:text-[#4edea3] theme-surface">
      {/* Top Application Bar */}
      <TopNav

        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}

        workspaceId={companyWorkspaceId}
        userName={summary.data?.me.name ?? ''}
        userRole={summary.data?.me.role ?? ''}
        onToggleMobileMenu={() => setIsMobileSidebarOpen((prev) => !prev)}
        onNavigateToReminders={() => handleSelectTab('company-reminders')}
        urgentReminderCount={urgentReminderCount}
      />

      {/* Main Body Layout (Sidebar + Content Workspace) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Nav Sidebar */}
        <Sidebar
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          openRfiCount={tracker.summary.openRfis}
          urgentReminderCount={urgentReminderCount}
          onSwitchWorkspace={(ws) => {
            setActiveWorkspace(ws);
            localStorage.setItem('bid_exact_active_workspace', ws);
          }}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
        />

        {/* Scrollable Main Operations Surface */}
        <main
          id="main-content-scroll"
          className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-[#0b1326] p-3 sm:p-6 space-y-4 sm:space-y-6"
        >
          <div role="note" aria-label="Sample data notice" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#f0b44d]/30 bg-[#f0b44d]/10 px-4 py-2.5 text-xs text-[#f0d79b]">
            <p><strong>Sample data preview.</strong> The Studio shows example figures. What you add here is kept only in this browser: it is not shared with your team and it is not on your company&apos;s records. For the real records, use the company workspace.</p>
            <button type="button" onClick={() => { clearStudioData(); window.location.reload(); }} className="rounded-md border border-[#f0b44d]/40 px-3 py-1 font-semibold text-[#f0d79b] hover:bg-[#f0b44d]/10">Reset sample data</button>
          </div>
          {selectedClient ? (
            /* ISOLATED COMPANY INTERFACE: When user clicks any company name, only this company's details appear */
            <CompanyDetailView
              client={selectedClient}
              rfis={rfis}
              bids={bids}
              onBack={() => setSelectedClient(null)}
              onOpenNewRfi={() => setIsNewRfiOpen(true)}
              onOpenNewBid={() => setIsNewBidOpen(true)}
              onSelectRfi={(rfi) => setSelectedRfi(rfi)}
              onSelectBid={(bid) => setSelectedBid(bid)}
            />
          ) : activeTab === 'company-reminders' ? (
            <CompanyRemindersView
              reminders={reminders}
              onUpdateReminder={handleUpdateReminder}
              onAddReminder={handleAddReminder}
              onNavigateTab={handleSelectTab}
              onRecordCashOutflow={handleCreateTransaction}
              workspaceId={companyWorkspaceId}
              myUserId={summary.data?.me.userId ?? ""}
              canBroadcast={summary.data?.canBroadcast ?? false}
              onRemindersChanged={() => void summary.reload()}
            />
          ) : activeTab === 'employee-portal' ? (
            <EmployeePortalView onLogout={onLogout} workspaceId={companyWorkspaceId} />
          ) : activeTab === 'studio' ? (
            <StudioView />
          ) : activeTab === 'workflow-automation' ? (
            <WorkflowAutomationHub workspaceId={companyWorkspaceId} />
          ) : activeTab === 'client-portal' ? (
            <ClientPortalView
              rfis={rfis}
              bids={bids}
              clients={clients}
              onUpdateRfiStatus={handleUpdateRfiStatus}
              onCreateRfi={handleCreateRfi}
              onExitPortal={() => handleSelectTab('overview')}
            />
          ) : activeTab === 'overview' ? (
            <OperationsOverviewView
              onNavigateTab={handleSelectTab}
              onOpenNewRfi={() => setIsNewRfiOpen(true)}
              onOpenNewBid={() => setIsNewBidOpen(true)}
              onOpenNewClient={() => setIsNewClientOpen(true)}
              data={overviewData}
            />
          ) : activeTab === 'inflow-outflow' ? (
            <InflowOutflowView
              transactions={cash.transactions}
              accounts={cash.accounts}
              hasWorkspace={!!companyWorkspaceId}
              loading={cash.loading}
              error={cash.error}
              onRecordMovement={cash.record}
              onNavigateTab={handleSelectTab}
            />
          ) : activeTab === 'projects' ? (
            <ProjectTrackingOperations
              workspaceId={companyWorkspaceId}
              onOpenNewTakeoff={() => setIsNewBidOpen(true)}
              onNavigateTab={handleSelectTab}
              onOutsourcedAssignment={(assignment) => setOutsourcedAssignments((current) => current.some((item) => item.id === assignment.id) ? current : [assignment, ...current])}
            />
          ) : activeTab === 'finance' ? (
            <CompanyFinanceGlView
              workspaceId={companyWorkspaceId}
              movements={cash.transactions}
              onNavigateTab={handleSelectTab}
              onSwitchToPersonalFinance={() => {
                setActiveWorkspace('personal-finance');
                localStorage.setItem('bid_exact_active_workspace', 'personal-finance');
              }}
            />
          ) : activeTab === 'connected-banks' ? (
            <ConnectedBanksView
              workspaceId={companyWorkspaceId}
              accounts={connectedAccounts}
              transferRequests={transferRequests}
              partners={partners}
              currentUserId="PARTNER-01"
              onUpdateAccountLimits={handleUpdateAccountLimits}
              onUpdateAccount={(updatedAcc) => {
                setConnectedAccounts((prev) =>
                  prev.map((acc) => (acc.id === updatedAcc.id ? updatedAcc : acc))
                );
              }}
              onAddAccount={handleAddAccount}
              onRemoveAccount={handleRemoveAccount}
              onCreateTransferRequest={handleCreateTransferRequest}
              onPartnerApprovalAction={handlePartnerApprovalAction}
              onExecuteApprovedTransfer={handleExecuteApprovedTransfer}
              onRefreshBalances={handleRefreshBalances}
            />
          ) : activeTab === 'hr-directory' ? (
            <EmployeeHrView
              employees={employees}
              departments={staff.departments}
              canManage={staff.canManage}
              canManagePay={staff.canManageCompensation}
              canViewPay={staff.canViewCompensation}
              hasWorkspace={!!companyWorkspaceId}
              loading={staff.loading}
              error={staff.error}
              onAddEmployee={staff.addPerson}
              onNavigateToPayroll={() => handleSelectTab('payroll')}
            />
          ) : activeTab === 'payroll' ? (
            <SalaryPayrollView
              employees={employees}
              workspaceId={companyWorkspaceId}
              onNavigateToHr={() => handleSelectTab('hr-directory')}
              onNavigateToCommissionSettings={() => handleSelectTab('commission-settings')}
            />
          ) : activeTab === 'commission-settings' ? (
            <CommissionSettingsView
              rules={commissionRules}
              onSaveRules={handleSaveCommissionRules}
              employees={employees}
              workspaceId={companyWorkspaceId}
              onNavigateTab={handleSelectTab}
            />
          ) : (activeTab === 'loans' || activeTab === 'company-loans') ? (
            <LoanManagementView
              workspaceId={companyWorkspaceId}
              loans={loans}
              payments={loanPayments}
              employees={employees}
              onRecordPayment={handleRecordLoanPayment}
              onAddLoan={handleAddLoan}
              onUpdateLoan={(updatedLoan) => {
                setLoans((prev) => prev.map((l) => (l.id === updatedLoan.id ? updatedLoan : l)));
              }}
            />
          ) : activeTab === 'partners' ? (
            <PartnerManagementView workspaceId={companyWorkspaceId} onNavigateTab={handleSelectTab} />
          ) : activeTab === 'emergency-fund' ? (
            <EmergencyFundView workspaceId={companyWorkspaceId} />
          ) : activeTab === 'contractors' ? (
            <ContractorsView workspaceId={companyWorkspaceId} />
          ) : activeTab === 'time' ? (
            <TimeAttendanceView workspaceId={companyWorkspaceId} myUserId={summary.data?.me.userId ?? ""} canReview={summary.data?.canManageProjects ?? false} />
          ) : activeTab === 'clients' ? (
            <ClientsAccountsView
              clients={clients}
              hasWorkspace={!!companyWorkspaceId}
              canManage={clientAccounts.canManage}
              loading={clientAccounts.loading}
              error={clientAccounts.error}
              overdueInvoices={clientAccounts.totals.overdueInvoices}
              winRatePercent={tracker.summary.winRatePercent}
              onSelectClient={(client) => setSelectedClient(client)}
              onOpenNewClient={() => setIsNewClientOpen(true)}
            />
          ) : activeTab === 'proposals' ? (
            <ProposalsEstimatesView
              bids={bids}
              onSelectBid={(bid) => setSelectedBid(bid)}
              onOpenNewBid={() => setIsNewBidOpen(true)}
            />
          ) : activeTab === 'invoices' ? (
            <InvoicesArView
              workspaceId={companyWorkspaceId}
              onRecordPaymentInflow={handleCreateTransaction}
            />
          ) : activeTab === 'messages' ? (
            <MessagesChannelsView workspaceId={companyWorkspaceId} myUserId={summary.data?.me.userId ?? ""} />
          ) : activeTab === 'documents' ? (
            <DocumentsContractsView workspaceId={companyWorkspaceId} />
          ) : activeTab === 'cap-table' ? (
            <CapTableView workspaceId={companyWorkspaceId} />
          ) : activeTab === 'audit' ? (
            <AuditSettingsView workspaceId={companyWorkspaceId} />
          ) : (
            <>
              {/* Breadcrumb & Screen Header */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  {/* Breadcrumb Tag */}
                  <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
                    <span>OPERATIONS CORE</span>
                    <span>/</span>
                    <span>REFAY MANAGEMENT LLC ENTERPRISE</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
                  </div>

                  {/* Title & Subtitle */}
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                    Clients, Bids & RFI Tracking Center
                  </h1>
                  <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
                    Active General Contractor Accounts, Pre-Construction RFIs, and Proposal Estimates
                  </p>
                </div>

                {/* Top Right Actions Row */}
                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    id="btn-switch-to-finance"
                    onClick={() => {
                      setActiveWorkspace('personal-finance');
                      localStorage.setItem('bid_exact_active_workspace', 'personal-finance');
                    }}
                    className="h-9 px-3.5 bg-[#131b2e] hover:bg-[#171f33] border border-[#4edea3]/40 text-[#4edea3] rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                  >
                    <Wallet className="w-3.5 h-3.5" />
                    <span>Personal Finance Hub</span>
                  </button>

                  <button
                    id="btn-action-new-rfi"
                    onClick={() => setIsNewRfiOpen(true)}
                    className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#ff7886]" />
                    <span>New RFI</span>
                  </button>

                  <button
                    id="btn-action-add-client"
                    onClick={() => setIsNewClientOpen(true)}
                    className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#adc6ff]" />
                    <span>Add Client Account</span>
                  </button>

                  <button
                    id="btn-action-new-bid"
                    onClick={() => setIsNewBidOpen(true)}
                    className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                    <span>New Proposal / Bid</span>
                  </button>
                </div>
              </div>

              {trackerError && (
                <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{trackerError}</div>
              )}
              {tracker.error && !tracker.loading && (
                <div role="alert" className="rounded-lg border border-[#e0b44a]/30 bg-[#e0b44a]/10 px-4 py-2 text-xs text-[#e0b44a]">{tracker.error}</div>
              )}
              {/* Top KPI Metrics Row (4 Cards) */}
              <KpiMetricsRow
                metrics={metrics}
                onFilterRfiOpen={() => setIsCommandPaletteOpen(true)}
                onViewPipeline={() => setIsNewBidOpen(true)}
              />

              {/* Mid Section: Two Column Split */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                {/* Left (8 Cols): Pre-Con RFI Resolution Matrix & CAD Delta Card */}
                <div className="xl:col-span-8 space-y-5">
                  <RfiResolutionMatrix
                    rfis={rfis}
                    onSelectRfi={(rfi) => setSelectedRfi(rfi)}
                    onOpenDeltaModal={openDeltaModal}
                    impact={pendingImpact}
                    onExportPdf={() => setIsExportPdfOpen(true)}
                    onExportCsv={handleExportCsv}
                    onUpdateStatus={handleUpdateRfiStatus}
                    onOpenNewRfi={() => setIsNewRfiOpen(true)}
                  />
                </div>

                {/* Right (4 Cols): Upcoming Bids & Estimates */}
                <div className="xl:col-span-4 space-y-5">
                  <UpcomingBidsList
                    bids={bids}
                    onSelectBid={(bid) => setSelectedBid(bid)}
                    onOpenSubmissionDeck={() => setIsCommandPaletteOpen(true)}
                  />
                </div>
              </div>

              {/* Lower Section: Enterprise Client Portfolio (4 Cards) */}
              <EnterpriseClientsGrid
                clients={clients}
                onSelectClient={(client) => setSelectedClient(client)}
              />

              {/* Bottom Accuracy Guarantee Strip */}
              <AccuracyGuaranteeStrip
                onOpenAuditLog={() => setIsAuditLogOpen(true)}
                onRefresh={() => tracker.reload()}
              />
            </>
          )}
        </main>
      </div>

      {/* MODALS & DRAWERS */}
      {/* 1. CAD Rebar Delta Takeoff Inspector Modal */}
      <DeltaTakeoffModal
        isOpen={isDeltaModalOpen}
        onClose={() => setIsDeltaModalOpen(false)}
        onApplyDelta={handleApplyDelta}
        isApplied={!!deltaTarget && !!rfis.find((r) => r.id === deltaTarget.rfiId)?.deltaApplied}
        impact={deltaTarget}
      />

      {/* 2. New Architectural RFI Modal */}
      <NewRfiModal
        isOpen={isNewRfiOpen}
        onClose={() => setIsNewRfiOpen(false)}
        onSubmit={handleCreateRfi}
        bids={bids}
        clientOptions={clientOptions}
        leadOptions={leadOptions}
      />

      {/* 3. New Proposal / Bid Modal */}
      <NewBidModal
        isOpen={isNewBidOpen}
        onClose={() => setIsNewBidOpen(false)}
        onSubmit={handleCreateBid}
        clientOptions={clientOptions}
        estimatorOptions={leadOptions}
      />

      {/* 4. New Client Account Modal */}
      <NewClientModal
        isOpen={isNewClientOpen}
        onClose={() => setIsNewClientOpen(false)}
        onSubmit={handleCreateClient}
      />

      {/* 5. RFI Detail Drawer */}
      <RfiDetailModal
        rfi={selectedRfi}
        onClose={() => setSelectedRfi(null)}
        onUpdateStatus={handleUpdateRfiStatus}
        onOpenDeltaModal={openDeltaModal}
        onApplyToBid={tracker.canManage ? handleApplyToBid : undefined}
      />

      {/* 6. Bid Detail Drawer */}
      <BidDetailModal
        bid={selectedBid}
        onClose={() => setSelectedBid(null)}
        onOpenDeltaModal={openDeltaModal}
        onSetStatus={tracker.canManage ? handleSetBidStatus : undefined}
      />

      {/* 7. Client Detail Interface - Handled in main canvas via CompanyDetailView */}

      {/* 8. Export PDF Transmittal Log */}
      <ExportPdfModal
        isOpen={isExportPdfOpen}
        onClose={() => setIsExportPdfOpen(false)}
        rfis={rfis}
      />

      {/* 9. Accuracy Engine Audit Log */}
      <AuditLogModal
        isOpen={isAuditLogOpen}
        onClose={() => setIsAuditLogOpen(false)}
        workspaceId={companyWorkspaceId}
      />

      {/* 10. Command Palette (Cmd+K) */}
      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        rfis={rfis}
        bids={bids}
        clients={clients}
        onSelectRfi={(rfi) => setSelectedRfi(rfi)}
        onSelectBid={(bid) => setSelectedBid(bid)}
        onSelectClient={(client) => setSelectedClient(client)}
        onOpenNewRfi={() => setIsNewRfiOpen(true)}
        onOpenNewBid={() => setIsNewBidOpen(true)}
        onOpenDeltaModal={openDeltaModal}
        impactRfiId={pendingImpact?.rfiId}
      />
    </div>
  );
}

export default function App() {
  const inviteToken = new URLSearchParams(window.location.search).get('invite');
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      clearStudioData();
      setAuthUser(null);
    }
  };

  if (!authUser) {
    if (inviteToken) {
      return <InvitationOnboarding token={inviteToken} onAuthenticated={setAuthUser} />;
    }
    return <LoginScreen onAuthenticated={setAuthUser} />;
  }

  return <PortalGate onLogout={handleLogout}><TwoStepGate onLogout={handleLogout}><AuthenticatedApp onLogout={handleLogout} /></TwoStepGate></PortalGate>;
}
