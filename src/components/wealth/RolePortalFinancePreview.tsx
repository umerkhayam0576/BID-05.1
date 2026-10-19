import React, { useState } from 'react';
import {
  BadgeDollarSign,
  Banknote,
  BookOpenCheck,
  BriefcaseBusiness,
  Building2,
  ChartNoAxesCombined,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  CreditCard,
  FileCheck2,
  FileText,
  Landmark,
  LayoutDashboard,
  Receipt,
  Scale,
  ShieldCheck,
  Wallet,
} from 'lucide-react';

interface RolePortalFinancePreviewProps {
  permissionCodes: string[];
}

type SectionId =
  | 'overview'
  | 'ledger'
  | 'payables'
  | 'receivables'
  | 'treasury'
  | 'expenses'
  | 'budgeting'
  | 'assets'
  | 'reporting';

interface Capability {
  name: string;
  description: string;
}

const capabilities: Record<Exclude<SectionId, 'overview'>, { intro: string; items: Capability[] }> = {
  ledger: {
    intro: 'General ledger and close management. The workflows below are examples only and are not connected to a ledger.',
    items: [
      { name: 'Manual & automated journal entry posting', description: 'Prepare journal entries, review supporting detail, and represent posting and approval states.' },
      { name: 'Chart of accounts (COA) structure & maintenance', description: 'Review account codes, account types, parent-child structure, and active status.' },
      { name: 'Period-end & fiscal year closing controls', description: 'Model close checklists, period locks, reconciliations, and fiscal-year sign-off.' },
      { name: 'Trial balance generation & reconciliation', description: 'Preview debit and credit balances and identify illustrative out-of-balance checks.' },
    ],
  },
  payables: {
    intro: 'Accounts payable control. Vendor records, invoices, and approvals are fictional sample data.',
    items: [
      { name: 'Vendor invoice verification & 3-way matching', description: 'Compare vendor invoices with purchase orders and receiving records before approval.' },
      { name: 'Payment batch scheduling & approval queues', description: 'Organize due payments into reviewable, scheduled batches with approval states.' },
      { name: 'Vendor credit memo & aging review', description: 'Track credit memos and review open balances by aging bucket.' },
      { name: 'Form 1099 / tax withholding tracking', description: 'Represent vendor tax classifications, withholding status, and year-end reporting readiness.' },
    ],
  },
  receivables: {
    intro: 'Accounts receivable and collections. Customer and invoice examples are fictional.',
    items: [
      { name: 'Customer credit limit approvals', description: 'Review proposed credit limits, exposure, and approval status.' },
      { name: 'Invoice generation & recurring billing verification', description: 'Review invoice schedules, recurring billing runs, and billing exceptions.' },
      { name: 'AR aging analysis & overdue follow-ups', description: 'Group receivables by aging and model collection reminders and follow-up ownership.' },
      { name: 'Bad debt provisioning & write-off requests', description: 'Represent allowance recommendations and controlled write-off review requests.' },
    ],
  },
  treasury: {
    intro: 'Bank and treasury operations. No bank feed or financial account is connected to this simulator.',
    items: [
      { name: 'Daily bank feed reconciliation', description: 'Compare sample statement lines with illustrative ledger transactions.' },
      { name: 'Cash flow forecasting & working capital monitoring', description: 'Preview near-term cash projections and working capital indicators.' },
      { name: 'Inter-company transfers & fund allocation', description: 'Represent transfer requests, entity allocation, and approval stages.' },
      { name: 'Petty cash management & auditing', description: 'Review sample petty-cash balances, receipts, and audit checks.' },
    ],
  },
  expenses: {
    intro: 'Expense and card controls. Existing expense capabilities are separate from this static role preview.',
    items: [
      { name: 'Employee expense claim approvals', description: 'Triage submitted claims, policy exceptions, and approval decisions.' },
      { name: 'Corporate credit card reconciliation', description: 'Match sample card transactions with employee statements and accounting codes.' },
      { name: 'Policy compliance & receipt verification', description: 'Review receipt presence, spending limits, and illustrative policy flags.' },
    ],
  },
  budgeting: {
    intro: 'Budget planning and variance review. All displayed amounts are fictional.',
    items: [
      { name: 'Budget vs. actual (BvA) variance monitoring', description: 'Compare sample actuals with approved budgets and highlight variances.' },
      { name: 'Cost center & project expense tracking', description: 'Review illustrative spend allocated to cost centers and projects.' },
      { name: 'Re-forecasting & target adjustments', description: 'Represent revised assumptions, forecast versions, and review status.' },
    ],
  },
  assets: {
    intro: 'Fixed asset and inventory accounting. The sample values do not reflect company assets.',
    items: [
      { name: 'Fixed asset register & depreciation schedules', description: 'Preview asset metadata, useful life, and scheduled depreciation.' },
      { name: 'Asset disposal, impairment & capitalization', description: 'Represent asset additions, capitalization review, impairment, and disposal workflows.' },
      { name: 'Inventory valuation & COGS adjustments', description: 'Review sample valuation methods and cost-of-goods-sold adjustment scenarios.' },
    ],
  },
  reporting: {
    intro: 'Compliance and financial reporting. No statutory or tax filing is produced by this preview.',
    items: [
      { name: 'Balance sheet, P&L, and cash flow statement drafting', description: 'Preview draft financial statement workspaces and review status.' },
      { name: 'Tax returns & statutory compliance filing support', description: 'Represent a filing checklist and supporting-document readiness.' },
      { name: 'Audit trail access & external auditor data packages', description: 'Model permissioned audit review and a controlled auditor package workflow.' },
      { name: 'Regulatory & tax authority export files', description: 'Preview export preparation, validation, and approval steps.' },
    ],
  },
};

const sectionLabels: Record<SectionId, string> = {
  overview: 'Overview',
  ledger: 'General ledger',
  payables: 'Accounts payable',
  receivables: 'Accounts receivable',
  treasury: 'Bank & treasury',
  expenses: 'Expenses & cards',
  budgeting: 'Budgeting & variance',
  assets: 'Assets & inventory',
  reporting: 'Compliance & reporting',
};

const sampleRows: Record<Exclude<SectionId, 'overview'>, string[][]> = {
  ledger: [
    ['JE-2026-1042', 'Accrued services', 'Oct 16, 2026', 'Balanced · Draft'],
    ['JE-2026-1038', 'Monthly depreciation', 'Oct 15, 2026', 'Balanced · Review'],
    ['JE-2026-1029', 'Deferred revenue', 'Oct 14, 2026', 'Posted · Sample'],
  ],
  payables: [
    ['Northwind Materials', 'INV-48210', '$12,480.00', '3-way match · Review'],
    ['Cedar Office Supply', 'INV-11804', '$860.50', 'Due Oct 21 · Scheduled'],
    ['Sample Vendor Co.', 'CM-0094', '−$240.00', 'Credit memo · Open'],
  ],
  receivables: [
    ['Sample Customer A', 'INV-2026-084', '$18,200.00', '31–60 days · Follow-up'],
    ['Sample Customer B', 'INV-2026-091', '$7,450.00', 'Current · Recurring'],
    ['Sample Customer C', 'INV-2026-066', '$1,180.00', 'Write-off request · Draft'],
  ],
  treasury: [
    ['Operating account ·••4218', 'Oct 16, 2026', '$24,850.00', '2 items to match'],
    ['Reserve account ·••9081', 'Oct 16, 2026', '$68,400.00', 'Reconciled · Sample'],
    ['Petty cash · Office', 'Oct 15, 2026', '$420.00', 'Receipt review'],
  ],
  expenses: [
    ['Sample Employee A', 'Travel', '$428.60', 'Receipt verified · Pending'],
    ['Sample Employee B', 'Materials', '$186.25', 'Policy check · Review'],
    ['Corporate card ·••1337', 'Software', '$89.00', 'Matched · Sample'],
  ],
  budgeting: [
    ['Operations · Q4', '$125,000', '$118,400', '−5.3% favorable'],
    ['Estimating · Q4', '$82,000', '$87,250', '+6.4% review'],
    ['Project BC-08-26', '$44,000', '$39,820', 'Forecast update'],
  ],
  assets: [
    ['FA-1024 · Equipment', '$18,500', '5 years · Straight-line', 'In service'],
    ['FA-1056 · Vehicle', '$32,000', '5 years · Straight-line', 'Review disposal'],
    ['Sample inventory', '$41,250', 'FIFO · Illustrative', 'COGS adjustment'],
  ],
  reporting: [
    ['Balance sheet', 'Oct 2026', 'Draft', 'Review required'],
    ['Profit & loss', 'Oct 2026', 'Draft', 'Sample data'],
    ['Tax export package', 'FY 2026', 'Not filed', 'Preparation preview'],
  ],
};

export function RolePortalFinancePreview({ permissionCodes }: RolePortalFinancePreviewProps) {
  const permissions = new Set(permissionCodes);
  const canViewFinance = permissions.has('finance.view') || permissions.has('finance.manage');
  const canManageFinance = permissions.has('finance.manage');
  const canViewExpenses = permissions.has('expenses.view') || permissions.has('expenses.manage');
  const canManageExpenses = permissions.has('expenses.manage');
  const canViewPayouts = permissions.has('payouts.view') || permissions.has('payouts.manage');
  const canManagePayouts = permissions.has('payouts.manage');
  const canViewPayroll = permissions.has('payroll.view') || permissions.has('payroll.manage');
  const canManagePayroll = permissions.has('payroll.manage');
  const canViewReports = permissions.has('reports.view');
  const hasFinanceAccess = canViewFinance || canViewExpenses || canViewPayouts || canViewPayroll || canViewReports;

  const sectionAvailability: Record<Exclude<SectionId, 'overview'>, boolean> = {
    ledger: canViewFinance,
    payables: canViewFinance || canViewPayouts,
    receivables: canViewFinance,
    treasury: canViewFinance,
    expenses: canViewExpenses,
    budgeting: canViewFinance || canViewReports,
    assets: canViewFinance,
    reporting: canViewFinance || canViewReports,
  };
  const sections: { id: SectionId; label: string; icon: typeof LayoutDashboard; available: boolean; count?: string }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, available: hasFinanceAccess },
    { id: 'ledger', label: sectionLabels.ledger, icon: BookOpenCheck, available: sectionAvailability.ledger },
    { id: 'payables', label: sectionLabels.payables, icon: ClipboardCheck, available: sectionAvailability.payables, count: canViewPayouts ? '3' : undefined },
    { id: 'receivables', label: sectionLabels.receivables, icon: Receipt, available: sectionAvailability.receivables },
    { id: 'treasury', label: sectionLabels.treasury, icon: Landmark, available: sectionAvailability.treasury },
    { id: 'expenses', label: sectionLabels.expenses, icon: CreditCard, available: sectionAvailability.expenses, count: canViewExpenses ? '2' : undefined },
    { id: 'budgeting', label: sectionLabels.budgeting, icon: ChartNoAxesCombined, available: sectionAvailability.budgeting },
    { id: 'assets', label: sectionLabels.assets, icon: Building2, available: sectionAvailability.assets },
    { id: 'reporting', label: sectionLabels.reporting, icon: FileCheck2, available: sectionAvailability.reporting },
  ];
  const availableSections = sections.filter((section) => section.available);
  const navigationGroups = [
    { label: 'Finance operations', ids: ['overview', 'ledger', 'payables', 'receivables', 'treasury'] as SectionId[] },
    { label: 'Controls & planning', ids: ['expenses', 'budgeting', 'assets'] as SectionId[] },
    { label: 'Reporting', ids: ['reporting'] as SectionId[] },
  ].map((group) => ({
    label: group.label,
    sections: group.ids
      .map((id) => availableSections.find((section) => section.id === id))
      .filter((section): section is (typeof sections)[number] => section !== undefined),
  })).filter((group) => group.sections.length > 0);
  const [activeSection, setActiveSection] = useState<SectionId>('overview');
  const activeItem = availableSections.find((section) => section.id === activeSection) ?? availableSections[0];
  const displaySection = activeItem?.id ?? 'overview';

  function renderTable(sectionId: Exclude<SectionId, 'overview'>) {
    const headersBySection: Record<Exclude<SectionId, 'overview'>, string[]> = {
      ledger: ['Reference', 'Description', 'Date', 'Status'],
      payables: ['Vendor', 'Reference', 'Amount', 'Workflow'],
      receivables: ['Customer', 'Invoice', 'Balance', 'Aging / status'],
      treasury: ['Account', 'Statement date', 'Balance', 'Reconciliation'],
      expenses: ['Employee / card', 'Category', 'Amount', 'Review status'],
      budgeting: ['Cost center / project', 'Budget', 'Actual', 'Variance / status'],
      assets: ['Asset', 'Book value', 'Method / valuation', 'Status'],
      reporting: ['Report / export', 'Period', 'Status', 'Next step'],
    };

    return (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-[#101a2b] text-[10px] uppercase tracking-wider text-[#86948a]">
            <tr>{headersBySection[sectionId].map((header) => <th key={header} className="px-4 py-3 font-medium">{header}</th>)}</tr>
          </thead>
          <tbody>
            {sampleRows[sectionId].map((row) => (
              <tr key={row[0]} className="border-t border-[#222a3d] text-[#cbd5e1]">
                {row.map((cell) => <td key={cell} className="px-4 py-3">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  function renderSection(sectionId: Exclude<SectionId, 'overview'>) {
    const section = capabilities[sectionId];
    const managed = sectionId === 'expenses'
      ? canManageExpenses
      : sectionId === 'payables'
        ? canManagePayouts || canManageFinance
        : canManageFinance;

    return (
      <div className="space-y-5">
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-200">
          {section.intro}
        </div>
        <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-4">
            <div>
              <h3 className="font-semibold text-white">{sectionLabels[sectionId]} queue</h3>
              <p className="mt-1 text-xs text-[#86948a]">Illustrative sample entries · no live financial records</p>
            </div>
            <button type="button" disabled className="rounded-lg border border-[#334155] px-3 py-2 text-xs text-[#cbd5e1] opacity-60">
              {managed ? 'Create / approve (disabled)' : 'View only'}
            </button>
          </div>
          {renderTable(sectionId)}
        </section>
        <section className="grid gap-3 md:grid-cols-2">
          {section.items.map((item) => (
            <article key={item.name} className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-semibold text-white">{item.name}</h3>
                <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-[9px] font-mono uppercase text-amber-200">Workflow preview</span>
              </div>
              <p className="mt-2 text-xs leading-5 text-[#aeb8c8]">{item.description}</p>
              <button type="button" disabled className="mt-4 rounded-lg border border-[#334155] px-3 py-2 text-[10px] font-semibold text-[#86948a] opacity-60">Not connected</button>
            </article>
          ))}
        </section>
      </div>
    );
  }

  function renderOverview() {
    const metrics = [
      canViewFinance ? ['$24,850', 'Cash position', 'Fictional sample'] : null,
      canViewFinance ? ['$8,400', 'Open receivables', 'Fictional sample'] : null,
      canViewExpenses ? ['2', 'Expense claims', canManageExpenses ? 'Awaiting review · sample' : 'Sample items'] : null,
      canViewPayouts ? ['3', 'Payables queue', canManagePayouts ? 'Approvals · sample' : 'Sample items'] : null,
      canViewPayroll ? ['24', 'Payroll roster', canManagePayroll ? 'Payroll access' : 'View access'] : null,
    ].filter((metric): metric is string[] => metric !== null);

    return (
      <div className="space-y-5">
        {metrics.length > 0 && (
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map(([value, label, note]) => (
              <article key={label} className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
                <p className="text-2xl font-semibold text-white">{value}</p>
                <p className="mt-1 text-xs font-medium text-[#bbcabf]">{label}</p>
                <p className="mt-2 text-[10px] font-mono text-[#4edea3]">{note}</p>
              </article>
            ))}
          </section>
        )}
        <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
          <div className="border-b border-[#222a3d] p-4">
            <h3 className="font-semibold text-white">Finance manager workspace</h3>
            <p className="mt-1 text-xs text-[#86948a]">Accounting, controls, planning, and reporting areas available to this role.</p>
          </div>
          {availableSections.filter((section) => section.id !== 'overview').length ? (
            <div className="divide-y divide-[#222a3d]">
              {availableSections.filter((section) => section.id !== 'overview').map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" onClick={() => setActiveSection(id)} className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-[#111c2f]">
                  <span className="flex items-center gap-3"><Icon className="h-4 w-4 text-[#4edea3]" /><span><span className="block text-sm font-medium text-white">{label}</span><span className="mt-1 block text-xs text-[#86948a]">{capabilities[id as Exclude<SectionId, 'overview'>].items.length} workflow scenarios in preview</span></span></span>
                  <ChevronRight size={14} className="shrink-0 text-[#86948a]" />
                </button>
              ))}
            </div>
          ) : <p className="p-4 text-sm text-[#86948a]">No finance sections are enabled for this role.</p>}
        </section>
        {(canViewFinance || canViewReports) && (
          <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
            <div className="flex items-start gap-3"><Scale className="mt-0.5 text-[#4edea3]" size={18} /><div><h3 className="text-sm font-semibold text-white">Controls & close readiness</h3><p className="mt-1 text-xs text-[#86948a]">This concept dashboard is a static preview; it does not calculate balances, reconcile accounts, or validate financial controls.</p></div></div>
          </section>
        )}
      </div>
    );
  }

  if (!hasFinanceAccess) {
    return (
      <section className="rounded-2xl border border-dashed border-[#334155] bg-[#0d1728] p-6 text-sm text-[#86948a]">
        This role has no supported finance portal permissions. Assign finance, expense, payout, payroll, or reporting access to preview finance sections.
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl border border-[#222a3d] bg-[#080d18] text-[#dae2fd]">
      <div className="flex min-h-[680px]">
        <aside className="hidden w-64 shrink-0 border-r border-[#222a3d] bg-[#0b1326] lg:flex lg:flex-col">
          <div className="border-b border-[#222a3d] p-5">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#4edea3]/10 text-[#4edea3]"><BadgeDollarSign className="h-5 w-5" /></div>
              <div><p className="text-sm font-bold text-white">Finance workspace</p><p className="text-[10px] uppercase tracking-widest text-[#4edea3]">Accounting & controls</p></div>
            </div>
          </div>
          <div className="border-b border-[#222a3d] p-4"><p className="text-[10px] uppercase tracking-widest text-[#86948a]">Previewing role</p><p className="mt-1 text-sm font-semibold text-white">Finance manager / accountant</p><p className="text-[11px] text-[#86948a]">Permission-scoped preview</p></div>
          <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Finance portal preview navigation">
            {navigationGroups.map((group) => (
              <div key={group.label} className="mb-3">
                <p className="px-3 pb-2 pt-2 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">{group.label}</p>
                {group.sections.map(({ id, label, icon: Icon, count }) => (
                  <button key={id} type="button" onClick={() => setActiveSection(id)} aria-current={displaySection === id ? 'page' : undefined} className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs transition ${displaySection === id ? 'bg-[#4edea3]/10 text-white ring-1 ring-[#4edea3]/20' : 'text-[#aeb8c8] hover:bg-[#131b2e] hover:text-white'}`}>
                    <span className="flex items-center gap-3"><Icon className={`h-4 w-4 ${displaySection === id ? 'text-[#4edea3]' : 'text-[#718096]'}`} />{label}</span>
                    {count && <span className="rounded bg-[#202b42] px-1.5 py-0.5 font-mono text-[9px] text-[#bbcabf]">{count}</span>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="m-3 rounded-xl border border-[#222a3d] bg-[#0d1728] p-3"><p className="text-[10px] text-[#86948a]">Portal mode</p><p className="mt-1 text-xs font-semibold text-[#4edea3]">Read-only · sample data</p></div>
        </aside>
        <main className="min-w-0 flex-1 p-4 md:p-7">
          <div className="mx-auto max-w-[1400px] space-y-6">
            <header className="flex flex-col gap-4 border-b border-[#222a3d] pb-5 lg:flex-row lg:items-end lg:justify-between">
              <div><p className="text-[10px] font-mono uppercase tracking-[0.24em] text-[#4edea3]">Finance operations / role preview</p><h2 className="mt-2 text-2xl font-semibold tracking-tight text-white">{sectionLabels[displaySection]}</h2><p className="mt-1 text-sm text-[#86948a]">Accounting operations, financial controls, and management reporting.</p></div>
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"><span className="h-2 w-2 rounded-full bg-amber-300" />Sample data · Actions disabled</div>
            </header>
            <div className="flex gap-2 overflow-x-auto pb-1 lg:hidden" aria-label="Finance portal preview navigation">
              {availableSections.map(({ id, label }) => <button key={id} type="button" onClick={() => setActiveSection(id)} aria-current={displaySection === id ? 'page' : undefined} className={`whitespace-nowrap rounded-lg px-3 py-2 text-[10px] ${displaySection === id ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}
            </div>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200">
              Simulator only: all figures, vendors, customers, accounts, and workflow statuses are fictional. This role preview makes no finance API calls and does not post entries, approve payments, reconcile accounts, or produce filings.
            </div>
            {displaySection === 'overview' ? renderOverview() : renderSection(displaySection)}
            <footer className="border-t border-[#222a3d] pt-4 text-[10px] text-[#718096]">
              {availableSections.length} portal sections enabled by existing broad permissions · Workflow mockups do not imply connected or implemented functionality.
            </footer>
          </div>
        </main>
      </div>
    </section>
  );
}
