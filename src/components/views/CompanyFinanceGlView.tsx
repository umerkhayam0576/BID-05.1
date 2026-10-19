import React, { useState, useMemo, useEffect, useRef } from 'react';
import { CompanyDataImportPanel } from './CompanyDataImportPanel';
import { AddCompanyExpenseModal, type CompanyExpense } from './AddCompanyExpenseModal';
import { MonthPrecisionFilter, formatMonthKeyToLabel } from '../common/MonthPrecisionFilter';
import type { PayrollRunItem, ConnectedBankAccount } from '../../types';
import type { OutsourcedProjectAssignment } from '../OutsourcedProjectModal';
import { SecretKeysIntegrationsPanel } from '../integrations/SecretKeysIntegrationsPanel';
import {
  Landmark,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  DollarSign,
  Receipt,
  Clock,
  Download,
  Plus,
  Search,
  Filter,
  Wallet,
  FileSpreadsheet,
  KeyRound,
  ExternalLink,
  Calendar,
} from 'lucide-react';

interface CompanyFinanceGlViewProps {
  onSwitchToPersonalFinance: () => void;
  payrollRuns: PayrollRunItem[];
  outsourcedAssignments: OutsourcedProjectAssignment[];
  workspaceId: string | null;
  connectedAccounts?: ConnectedBankAccount[];
  onNavigateTab?: (tab: any) => void;
}

interface PersistedCompanyExpense {
  id: string;
  category: string;
  description: string;
  amount: string | number;
  currency: string;
  expenseDate: string;
  status: string;
  notes?: string | null;
}

type CompanyExpenseMetadata = Pick<
  CompanyExpense,
  'vendor' | 'department' | 'project' | 'account' | 'taxTreatment' | 'approval' | 'paymentStatus' | 'receiptName'
>;

function readCompanyExpenseMetadata(notes: string | null | undefined): Partial<CompanyExpenseMetadata> {
  if (!notes) return {};

  try {
    const parsed: unknown = JSON.parse(notes);
    if (!parsed || typeof parsed !== 'object' || !('companyExpense' in parsed)) return {};

    const metadata = parsed.companyExpense;
    if (!metadata || typeof metadata !== 'object') return {};

    const values = metadata as Record<string, unknown>;
    const result: Partial<CompanyExpenseMetadata> = {};
    const stringFields: (keyof CompanyExpenseMetadata)[] = [
      'vendor',
      'department',
      'project',
      'account',
      'taxTreatment',
      'approval',
      'paymentStatus',
      'receiptName',
    ];

    for (const field of stringFields) {
      const value = values[field];
      if (typeof value === 'string') result[field] = value;
    }

    return result;
  } catch {
    return {};
  }
}

function toCompanyExpense(row: PersistedCompanyExpense): CompanyExpense {
  const metadata = readCompanyExpenseMetadata(row.notes);
  return {
    id: row.id,
    date: row.expenseDate,
    vendor: metadata.vendor || 'Company expense',
    description: row.description,
    category: row.category,
    department: metadata.department || '',
    project: metadata.project || '',
    amount: Number(row.amount),
    currency: row.currency,
    account: metadata.account || '',
    taxTreatment: metadata.taxTreatment || '',
    approval: metadata.approval || (row.status === 'approved' ? 'Approved' : 'Pending Approval'),
    paymentStatus: metadata.paymentStatus || (row.status === 'paid' ? 'Paid' : 'Unpaid'),
    receiptName: metadata.receiptName,
  };
}

interface GlTransaction {
  id: string;
  date: string;
  description: string;
  category: string;
  account: string;
  type: 'credit' | 'debit';
  amount: number;
  currency: string;
  status: 'Reconciled' | 'Pending';
}

const INITIAL_TRANSACTIONS: GlTransaction[] = [
  {
    id: 'GL-9842',
    date: '2024-08-18',
    description: 'Turner Construction - Metro Heights Progress Billing #3',
    category: 'Revenue - Estimating Takeoff',
    account: 'Operating Checking ••8491',
    type: 'credit',
    amount: 142000,
    currency: 'USD',
    status: 'Reconciled',
  },
  {
    id: 'GL-9841',
    date: '2024-08-16',
    description: 'Clark Construction - St. Jude Expansion Initial Deposit',
    category: 'Revenue - 3D BIM Services',
    account: 'Operating Checking ••8491',
    type: 'credit',
    amount: 88500,
    currency: 'USD',
    status: 'Reconciled',
  },
  {
    id: 'GL-9840',
    date: '2024-08-15',
    description: 'Payroll Run #16 - Bi-weekly Direct Deposits',
    category: 'Operating Expense - Payroll W-2',
    account: 'Payroll Reserve ••2041',
    type: 'debit',
    amount: 64250,
    currency: 'USD',
    status: 'Reconciled',
  },
  {
    id: 'GL-9839',
    date: '2024-08-12',
    description: 'Autodesk Enterprise Flex Tokens - Revit & Navisworks',
    category: 'Software & Technology',
    account: 'Corporate Amex ••4102',
    type: 'debit',
    amount: 14500,
    currency: 'USD',
    status: 'Reconciled',
  },
  {
    id: 'GL-9838',
    date: '2024-08-10',
    description: 'Skanska USA - Biotech Lab Milestone Sign-off',
    category: 'Revenue - Peer Review Audit',
    account: 'Operating Checking ••8491',
    type: 'credit',
    amount: 62000,
    currency: 'USD',
    status: 'Reconciled',
  },
  {
    id: 'GL-9837',
    date: '2024-08-08',
    description: 'Independent Structural Consultant - David Chen P.E.',
    category: 'Contractor 1099 Expense',
    account: 'Operating Checking ••8491',
    type: 'debit',
    amount: 11200,
    currency: 'USD',
    status: 'Pending',
  },
];

export const CompanyFinanceGlView: React.FC<CompanyFinanceGlViewProps> = ({
  onSwitchToPersonalFinance,
  payrollRuns,
  outsourcedAssignments,
  workspaceId,
  connectedAccounts = [],
  onNavigateTab,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<'all' | 'credit' | 'debit'>('all');
  const [selectedMonth, setSelectedMonth] = useState('all');
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isExpenseOpen, setIsExpenseOpen] = useState(false);
  const [isKeysPanelOpen, setIsKeysPanelOpen] = useState(false);
  const [expenses, setExpenses] = useState<CompanyExpense[]>([]);
  const [isLoadingExpenses, setIsLoadingExpenses] = useState(false);
  const [expenseLoadError, setExpenseLoadError] = useState('');
  const expenseLoadVersion = useRef(0);

  useEffect(() => {
    let cancelled = false;

    const loadExpenses = async () => {
      if (!workspaceId) {
        setExpenses([]);
        setExpenseLoadError('Company workspace is not available. Saved expenses cannot be loaded.');
        setIsLoadingExpenses(false);
        return;
      }

      setIsLoadingExpenses(true);
      setExpenseLoadError('');
      const loadVersion = ++expenseLoadVersion.current;

      try {
        const response = await fetch(
          `/api/finance/company/expenses?workspaceId=${encodeURIComponent(workspaceId)}`,
          {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          },
        );
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message = payload && typeof payload === 'object' && 'error' in payload
            ? String(payload.error)
            : `Expense request failed (${response.status}).`;
          throw new Error(message);
        }
        if (!Array.isArray(payload)) {
          throw new Error('The expenses response was not in the expected format.');
        }

        const loadedExpenses = payload.map((row) => toCompanyExpense(row as PersistedCompanyExpense));
        if (!cancelled && loadVersion === expenseLoadVersion.current) setExpenses(loadedExpenses);
      } catch (error) {
        if (!cancelled && loadVersion === expenseLoadVersion.current) {
          setExpenseLoadError(error instanceof Error ? error.message : 'Unable to load saved expenses.');
        }
      } finally {
        if (!cancelled && loadVersion === expenseLoadVersion.current) setIsLoadingExpenses(false);
      }
    };

    void loadExpenses();
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const handleAddExpense = async (expense: Omit<CompanyExpense, 'id'>) => {
    if (!workspaceId) {
      throw new Error('Company workspace is not available. The expense was not saved.');
    }

    const response = await fetch('/api/finance/company/expenses', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        workspaceId,
        category: expense.category,
        description: expense.description,
        amount: expense.amount,
        currency: expense.currency,
        expenseDate: expense.date,
        notes: JSON.stringify({
          companyExpense: {
            vendor: expense.vendor,
            department: expense.department,
            project: expense.project,
            account: expense.account,
            taxTreatment: expense.taxTreatment,
            approval: expense.approval,
            paymentStatus: expense.paymentStatus,
            receiptName: expense.receiptName,
          },
        }),
      }),
    });

    const payload: unknown = await response.json();
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        ? String(payload.error)
        : `Expense save failed (${response.status}).`;
      throw new Error(message);
    }
    if (!payload || typeof payload !== 'object' || !('id' in payload)) {
      throw new Error('The saved expense response was not in the expected format.');
    }

    const savedExpense = toCompanyExpense(payload as PersistedCompanyExpense);
    expenseLoadVersion.current += 1;
    setExpenses((current) => [savedExpense, ...current.filter((item) => item.id !== savedExpense.id)]);
    setExpenseLoadError('');
  };

  const payrollExpenses = payrollRuns.map((run): GlTransaction => ({
    id: `PAYROLL-EXP-${run.id}`,
    date: run.payDate,
    description: `Payroll batch ${run.period} (${run.employeeCount} employees)`,
    category: 'Payroll Expense',
    account: 'Payroll Reserve ••2041',
    type: 'debit',
    amount: run.totalGross + run.totalTaxesWithheld,
    currency: 'USD',
    status: run.status === 'Paid' ? 'Reconciled' : 'Pending',
  }));

  const outsourcedExpenses = outsourcedAssignments.map((assignment): GlTransaction => ({
    id: `OUTSOURCE-EXP-${assignment.id}`,
    date: assignment.startDate,
    description: `${assignment.provider} - ${assignment.project}`,
    category: 'Outsourced Project Services',
    account: 'Operating Checking ••8491',
    type: 'debit',
    amount: assignment.budget,
    currency: assignment.currency || 'USD',
    status: assignment.status === 'Approved' ? 'Pending' : 'Pending',
  }));

  const ledgerTransactions = useMemo(() => [
    ...payrollExpenses,
    ...outsourcedExpenses,
    ...expenses.map((expense): GlTransaction => ({
      id: expense.id,
      date: expense.date,
      description: `${expense.vendor} - ${expense.description}`,
      category: expense.category,
      account: expense.account,
      type: 'debit',
      amount: expense.amount,
      currency: expense.currency || 'PKR',
      status: expense.paymentStatus === 'Paid' ? 'Reconciled' : 'Pending',
    })),
    ...INITIAL_TRANSACTIONS,
  ], [payrollExpenses, outsourcedExpenses, expenses]);

  // Extract all distinct YYYY-MM from transactions
  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    ledgerTransactions.forEach((t) => {
      if (t.date && t.date.length >= 7) {
        set.add(t.date.slice(0, 7));
      }
    });
    return Array.from(set).sort().reverse();
  }, [ledgerTransactions]);

  // Filter transactions strictly by chosen month
  const monthFilteredTransactions = useMemo(() => {
    return ledgerTransactions.filter((t) => {
      if (selectedMonth !== 'all' && !t.date.startsWith(selectedMonth)) {
        return false;
      }
      return true;
    });
  }, [ledgerTransactions, selectedMonth]);

  const filteredTransactions = useMemo(() => {
    return monthFilteredTransactions.filter((t) => {
      const matchesSearch =
        t.description.toLowerCase().includes(searchTerm.toLowerCase()) ||
        t.id.toLowerCase().includes(searchTerm.toLowerCase()) ||
        t.category.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesType =
        selectedFilter === 'all' ? true : t.type === selectedFilter;
      return matchesSearch && matchesType;
    });
  }, [monthFilteredTransactions, searchTerm, selectedFilter]);

  // Month-wise financial precision calculations
  const monthlyMetrics = useMemo(() => {
    const currencyTotals: Record<string, { inflow: number; outflow: number }> = {};
    const categoryTotals: Record<string, Record<string, number>> = {};

    monthFilteredTransactions.forEach((t) => {
      const currencyTotalsForCode = currencyTotals[t.currency] ??= { inflow: 0, outflow: 0 };
      if (t.type === 'credit') {
        currencyTotalsForCode.inflow += t.amount;
      } else {
        currencyTotalsForCode.outflow += t.amount;
        const category = t.category || 'Other Operating Expense';
        const categoriesForCurrency = categoryTotals[t.currency] ??= {};
        categoriesForCurrency[category] = (categoriesForCurrency[category] || 0) + t.amount;
      }
    });

    const totals = Object.entries(currencyTotals).map(([currency, amounts]) => ({
      currency,
      ...amounts,
      netCash: amounts.inflow - amounts.outflow,
    }));
    const categories = Object.entries(categoryTotals).flatMap(([currency, categoriesForCurrency]) =>
      Object.entries(categoriesForCurrency).map(([category, amount]) => ({ category, currency, amount })),
    );
    return { currencyTotals: totals, categoryTotals: categories };
  }, [monthFilteredTransactions]);

  return (
    <>
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>FINANCE & TREASURY</span>
            <span>/</span>
            <span>GENERAL LEDGER</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Company Financial Ledger & Treasury
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Double-entry book balance, accounts receivable aging, and pre-con cash flow reconciliation
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <MonthPrecisionFilter
            selectedMonth={selectedMonth}
            onSelectMonth={setSelectedMonth}
            availableMonths={availableMonths}
            labelPrefix="Month"
          />
          <button
            onClick={() => setIsKeysPanelOpen((prev) => !prev)}
            className={`h-9 px-3.5 border rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm ${
              isKeysPanelOpen
                ? 'bg-[#4edea3] text-[#003824] border-[#4edea3]'
                : 'bg-[#131b2e] hover:bg-[#171f33] border-[#4edea3]/40 text-[#4edea3]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{isKeysPanelOpen ? 'Hide API Keys' : 'Payment API Keys'}</span>
          </button>
          <button
            onClick={() => setIsImportOpen(true)}
            className="h-9 px-3.5 bg-[#4edea3] hover:bg-[#63edb5] text-[#06251a] rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Import Company Data</span>
          </button>
          <button
            onClick={() => setIsExpenseOpen(true)}
            className="h-9 px-3.5 bg-[#ffb4ab] hover:bg-[#ffc8c0] text-[#321313] rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
          >
            <Receipt className="w-3.5 h-3.5" />
            <span>Add Expense</span>
          </button>
          <button
            onClick={onSwitchToPersonalFinance}
            className="h-9 px-3.5 bg-[#131b2e] hover:bg-[#171f33] border border-[#4edea3]/40 text-[#4edea3] rounded-md text-xs font-mono font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>Open Consolidated Wealth Hub</span>
          </button>
          <button
            onClick={() => {
              const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(INITIAL_TRANSACTIONS, null, 2));
              const downloadAnchor = document.createElement('a');
              downloadAnchor.setAttribute("href", dataStr);
              downloadAnchor.setAttribute("download", "bid_exact_general_ledger.json");
              document.body.appendChild(downloadAnchor);
              downloadAnchor.click();
              downloadAnchor.remove();
            }}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#86948a]" />
            <span>Export GL (CSV/JSON)</span>
          </button>
        </div>
      </div>

      {/* Secret Keys Direct Portal Panel */}
      {isKeysPanelOpen && (
        <div className="mb-4">
          <SecretKeysIntegrationsPanel />
        </div>
      )}

      {/* Connected Fintech Accounts (Wise, Payoneer, Mercury) Live Balances Bar */}
      {connectedAccounts.length > 0 && (
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-3.5 mb-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <Landmark className="w-4 h-4 text-[#4edea3]" />
              <span className="text-xs font-bold text-white uppercase tracking-wider font-mono">
                Institutional Bank Feeds (Wise, Payoneer &amp; Mercury)
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.2 bg-[#4edea3]/15 text-[#4edea3] rounded font-bold">
                LIVE
              </span>
            </div>
            {onNavigateTab && (
              <button
                onClick={() => onNavigateTab('connected-banks')}
                className="text-xs font-mono text-[#4edea3] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Partner Approvals &amp; Transfer Limits</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {connectedAccounts.map((acc) => (
              <div
                key={acc.id}
                className="bg-[#0b1326] border border-[#222a3d] rounded p-2.5 flex items-center justify-between"
              >
                <div>
                  <div className="text-[10px] font-mono text-[#86948a] uppercase">{acc.provider} Account</div>
                  <div className="text-xs font-semibold text-white truncate max-w-[170px]">{acc.accountName}</div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold font-mono text-[#4edea3]">
                    ${acc.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                  <div className="text-[10px] font-mono text-[#86948a]">
                    Limit: ≤ ${acc.autoApprovalLimit.toLocaleString()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4 Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Operating Treasury Balance
          </div>
          <div className="text-2xl font-bold font-mono text-white">$1,842,500</div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px] text-[#4edea3]">
            <ArrowUpRight className="w-3.5 h-3.5" />
            <span>+$124.8K this month</span>
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Accounts Receivable (AR)
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">$412,000</div>
          <div className="text-[11px] text-[#86948a] mt-2">
            100% current &lt;30 days (0 overdue)
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Q3 Net Operating Income
          </div>
          <div className="text-2xl font-bold font-mono text-white">$486,200</div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            EBITDA Margin: 44.8%
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Next Payroll Liability
          </div>
          <div className="text-2xl font-bold font-mono text-[#ffb4ab]">$64,250</div>
          <div className="text-[11px] text-[#86948a] mt-2">
            Funded in reserve • Due Aug 31
          </div>
        </div>
      </div>

      {/* Month-Wise Precision Financial Breakdown Banner */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#222a3d] pb-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#4edea3]" />
            <span className="font-mono text-xs font-bold text-white uppercase tracking-wider">
              {formatMonthKeyToLabel(selectedMonth)} — Precision Financial Summary
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#4edea3]/15 text-[#4edea3] font-bold">
              {monthFilteredTransactions.length} Transactions
            </span>
          </div>
          {selectedMonth !== 'all' && (
            <button
              onClick={() => setSelectedMonth('all')}
              className="text-[11px] font-mono text-[#86948a] hover:text-[#4edea3] underline self-start sm:self-auto cursor-pointer"
            >
              Reset to All-Time View
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-[#0b1326] border border-[#222a3d] rounded-md p-3">
            <div className="text-[10px] font-mono text-[#86948a] uppercase">Monthly Revenue / Inflows</div>
            <div className="mt-1 space-y-1">
              {monthlyMetrics.currencyTotals.length === 0 ? <span className="text-sm text-[#86948a]">No transactions</span> : monthlyMetrics.currencyTotals.map(({ currency, inflow }) => (
                <div key={currency} className="flex items-center justify-between gap-2 font-mono text-sm font-bold text-[#4edea3]">
                  <span>{currency}</span>
                  <span>{new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(inflow)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-[#0b1326] border border-[#222a3d] rounded-md p-3">
            <div className="text-[10px] font-mono text-[#86948a] uppercase">Monthly Operating Expenses</div>
            <div className="mt-1 space-y-1">
              {monthlyMetrics.currencyTotals.length === 0 ? <span className="text-sm text-[#86948a]">No transactions</span> : monthlyMetrics.currencyTotals.map(({ currency, outflow }) => (
                <div key={currency} className="flex items-center justify-between gap-2 font-mono text-sm font-bold text-[#ffb4ab]">
                  <span>{currency}</span>
                  <span>{new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(outflow)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-[#0b1326] border border-[#222a3d] rounded-md p-3">
            <div className="text-[10px] font-mono text-[#86948a] uppercase">Net Monthly Cash Flow</div>
            <div className="mt-1 space-y-1">
              {monthlyMetrics.currencyTotals.length === 0 ? <span className="text-sm text-[#86948a]">No transactions</span> : monthlyMetrics.currencyTotals.map(({ currency, netCash }) => (
                <div key={currency} className={`flex items-center justify-between gap-2 font-mono text-sm font-bold ${netCash >= 0 ? 'text-[#4edea3]' : 'text-[#ffb4ab]'}`}>
                  <span>{currency}</span>
                  <span>{new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(netCash)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Monthly Expense Categories Breakdown */}
        {monthlyMetrics.categoryTotals.length > 0 && (
          <div className="pt-2">
            <div className="text-[10px] font-mono text-[#86948a] uppercase mb-1.5 font-bold">
              Expenses by Category ({formatMonthKeyToLabel(selectedMonth)}):
            </div>
            <div className="flex flex-wrap gap-2">
              {monthlyMetrics.categoryTotals.map(({ category, currency, amount }) => (
                <div key={`${category}-${currency}`} className="flex items-center gap-1.5 bg-[#0b1326] border border-[#222a3d] px-2.5 py-1 rounded text-xs font-mono">
                  <span className="text-[#bbcabf] truncate max-w-[200px]">{category} ({currency}):</span>
                  <span className="text-[#ffb4ab] font-bold">{new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(amount)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* General Ledger Table Container */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        {/* Filter Controls */}
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search by ID, client, or category..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>

          <div className="flex items-center gap-1.5 self-start sm:self-auto font-mono text-xs">
            <button
              onClick={() => setSelectedFilter('all')}
              className={`px-3 py-1 rounded transition-colors ${
                selectedFilter === 'all'
                  ? 'bg-[#4edea3]/20 text-[#4edea3] font-bold border border-[#4edea3]/40'
                  : 'text-[#86948a] hover:text-white'
              }`}
            >
              All Entries ({filteredTransactions.length})
            </button>
            <button
              onClick={() => setSelectedFilter('credit')}
              className={`px-3 py-1 rounded transition-colors ${
                selectedFilter === 'credit'
                  ? 'bg-[#4edea3]/20 text-[#4edea3] font-bold border border-[#4edea3]/40'
                  : 'text-[#86948a] hover:text-white'
              }`}
            >
              Inflows / Revenue
            </button>
            <button
              onClick={() => setSelectedFilter('debit')}
              className={`px-3 py-1 rounded transition-colors ${
                selectedFilter === 'debit'
                  ? 'bg-[#ff7886]/20 text-[#ffb4ab] font-bold border border-[#ff7886]/40'
                  : 'text-[#86948a] hover:text-white'
              }`}
            >
              Outflows / Expenses
            </button>
          </div>
        </div>

        {/* Ledger Table */}
        {expenseLoadError && (
          <p role="alert" className="mb-3 text-xs text-[#ffb4ab]">
            Saved expenses could not be loaded: {expenseLoadError}
          </p>
        )}
        {isLoadingExpenses && (
          <p role="status" className="mb-3 text-xs text-[#86948a]">
            Loading saved expenses…
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Ref ID</th>
                <th className="p-3">Date</th>
                <th className="p-3">Description</th>
                <th className="p-3">Category</th>
                <th className="p-3">Account</th>
                <th className="p-3 text-right">Amount / Currency</th>
                <th className="p-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {filteredTransactions.map((tx) => (
                <tr key={tx.id} className="hover:bg-[#171f33]/70 transition-colors">
                  <td className="p-3 font-semibold text-[#4edea3]">{tx.id}</td>
                  <td className="p-3 text-[#86948a]">{tx.date}</td>
                  <td className="p-3 font-sans font-medium text-white max-w-xs truncate">
                    {tx.description}
                  </td>
                  <td className="p-3 text-[#bbcabf]">{tx.category}</td>
                  <td className="p-3 text-[#86948a]">{tx.account}</td>
                  <td
                    className={`p-3 text-right font-bold ${
                      tx.type === 'credit' ? 'text-[#4edea3]' : 'text-[#ffb4ab]'
                    }`}
                  >
                    {tx.type === 'credit' ? '+' : '-'}{new Intl.NumberFormat(undefined, { style: 'currency', currency: tx.currency }).format(tx.amount)}
                  </td>
                  <td className="p-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] ${
                        tx.status === 'Reconciled'
                          ? 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20'
                          : 'bg-[#e0b44a]/10 text-[#e0b44a] border border-[#e0b44a]/20'
                      }`}
                    >
                      {tx.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
    <AddCompanyExpenseModal isOpen={isExpenseOpen} onClose={() => setIsExpenseOpen(false)} onAdd={handleAddExpense} />
    {isImportOpen && <CompanyDataImportPanel onClose={() => setIsImportOpen(false)} />}
    </>
  );
};
