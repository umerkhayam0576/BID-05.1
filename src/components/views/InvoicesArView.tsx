import React, { useEffect, useMemo, useState } from 'react';
import { InvoicePaymentLinks } from './InvoicePaymentLinks';
import {
  Receipt,
  DollarSign,
  Calendar,
  CheckCircle2,
  Clock,
  Search,
  Download,
  Plus,
  ArrowUpRight,
  CreditCard,
  Building2,
  Sparkles,
  Percent,
  X,
  FileText,
  Printer,
  ShieldCheck,
  AlertCircle
} from 'lucide-react';
import { CashTransaction } from '../../types';
import {
  calculateStripeFees,
  FINANCIAL_CONSTANTS,
} from '../../utils/financialRulesEngine';
import { FinancialRulesAuditorModal } from '../rules/FinancialRulesAuditorModal';
import { SecretKeysIntegrationsPanel } from '../integrations/SecretKeysIntegrationsPanel';
import { KeyRound } from 'lucide-react';
import { MonthPrecisionFilter } from '../common/MonthPrecisionFilter';

export interface InvoiceRecord {
  id: string;
  client: string;
  project: string;
  currency?: string;
  issueDate: string;
  dueDate: string;
  amount: number;
  /** What has been paid so far (a deposit or an instalment). The invoice is still open until this reaches the amount. */
  paid?: number;
  terms: string;
  status: 'Paid' | 'Pending' | 'Overdue';
  paymentMethod?: 'credit_card' | 'ach_debit' | 'wire_transfer';
  stripeFee?: number;
  netSettlement?: number;
  paidDate?: string;
  glJournalRef?: string;
}

interface PersistedInvoice {
  id: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string | null;
  subtotal: string | number;
  totalAmount: string | number;
  paidAmount: string | number;
  currency: string;
  status: string;
  notes?: string | null;
}

interface PersistedPayment {
  id: string;
  invoiceId: string | null;
  amount: string | number;
  paymentDate: string;
  paymentMethod: string | null;
  notes?: string | null;
}

interface InvoiceableDeliverable {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  clientId: string;
  currency: string;
}

function isInvoiceableDeliverable(value: unknown): value is InvoiceableDeliverable {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string'
    && typeof row.title === 'string'
    && typeof row.projectId === 'string'
    && typeof row.projectName === 'string'
    && typeof row.clientId === 'string'
    && typeof row.currency === 'string';
}

function formatLocalDate(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatCurrency(amount: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function summarizeCurrencyTotals(amounts: Array<{ amount: number; currency?: string }>): string {
  const totals = new Map<string, number>();
  for (const item of amounts) {
    const currency = item.currency || 'USD';
    totals.set(currency, (totals.get(currency) || 0) + item.amount);
  }
  return totals.size
    ? Array.from(totals, ([currency, amount]) => formatCurrency(amount, currency)).join(' · ')
    : formatCurrency(0);
}

function isPersistedInvoice(value: unknown): value is PersistedInvoice {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string'
    && typeof row.invoiceNumber === 'string'
    && typeof row.issueDate === 'string'
    && (typeof row.dueDate === 'string' || row.dueDate === null)
    && (typeof row.subtotal === 'string' || typeof row.subtotal === 'number')
    && (typeof row.totalAmount === 'string' || typeof row.totalAmount === 'number')
    && (typeof row.paidAmount === 'string' || typeof row.paidAmount === 'number')
    && typeof row.currency === 'string'
    && typeof row.status === 'string'
    && (typeof row.notes === 'string' || row.notes === null || row.notes === undefined);
}

function isPersistedPayment(value: unknown): value is PersistedPayment {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string'
    && (typeof row.invoiceId === 'string' || row.invoiceId === null)
    && (typeof row.amount === 'string' || typeof row.amount === 'number')
    && typeof row.paymentDate === 'string'
    && (typeof row.paymentMethod === 'string' || row.paymentMethod === null)
    && (typeof row.notes === 'string' || row.notes === null || row.notes === undefined);
}

function readInvoiceNotes(notes: string | null | undefined): { client?: string; project?: string; terms?: string } {
  if (!notes) return {};
  try {
    const parsed: unknown = JSON.parse(notes);
    if (!parsed || typeof parsed !== 'object') return {};
    const fields = parsed as Record<string, unknown>;
    return {
      client: typeof fields.client === 'string' ? fields.client : undefined,
      project: typeof fields.project === 'string' ? fields.project : undefined,
      terms: typeof fields.terms === 'string' ? fields.terms : undefined,
    };
  } catch {
    return {};
  }
}

function readPaymentNotes(notes: string | null | undefined): { stripeFee?: number; netSettlement?: number } {
  if (!notes) return {};
  try {
    const parsed: unknown = JSON.parse(notes);
    if (!parsed || typeof parsed !== 'object') return {};
    const fields = parsed as Record<string, unknown>;
    return {
      stripeFee: typeof fields.stripeFee === 'number' ? fields.stripeFee : undefined,
      netSettlement: typeof fields.netSettlement === 'number' ? fields.netSettlement : undefined,
    };
  } catch {
    return {};
  }
}

function mapPersistedInvoice(row: PersistedInvoice, payment?: PersistedPayment): InvoiceRecord {
  const notes = readInvoiceNotes(row.notes);
  const paymentNotes = readPaymentNotes(payment?.notes);
  const totalAmount = Number(row.totalAmount);
  const isPaid = row.status.toLowerCase() === 'paid'
    || (totalAmount > 0 && Number(row.paidAmount) >= totalAmount);
  const isOverdue = !isPaid && Boolean(row.dueDate && row.dueDate < new Date().toISOString().slice(0, 10));
  return {
    id: row.invoiceNumber,
    client: notes.client || 'Client not specified',
    project: notes.project || '',
    currency: row.currency,
    issueDate: row.issueDate,
    dueDate: row.dueDate || row.issueDate,
    amount: Number(row.totalAmount || row.subtotal),
    paid: isPaid ? undefined : Number(row.paidAmount) || undefined,
    terms: notes.terms || 'Net 30',
    status: isPaid ? 'Paid' : isOverdue ? 'Overdue' : 'Pending',
    paymentMethod: payment?.paymentMethod === 'credit_card' || payment?.paymentMethod === 'ach_debit' || payment?.paymentMethod === 'wire_transfer'
      ? payment.paymentMethod
      : undefined,
    paidDate: payment?.paymentDate,
    stripeFee: paymentNotes.stripeFee,
    netSettlement: paymentNotes.netSettlement,
    glJournalRef: payment?.id ? `PAY-${payment.id.slice(0, 8).toUpperCase()}` : undefined,
  };
}

const INITIAL_INVOICES: InvoiceRecord[] = [
  {
    id: 'INV-2024-104',
    client: 'Turner Construction Company',
    project: 'Metro Heights Tower (Phase 2 QTO)',
    issueDate: '2024-08-01',
    dueDate: '2024-08-31',
    amount: 142000,
    terms: 'Net 30',
    status: 'Paid',
    paymentMethod: 'ach_debit',
    stripeFee: 5.00,
    netSettlement: 141995.00,
    paidDate: '2024-08-28',
    glJournalRef: 'GL-2024-8821',
  },
  {
    id: 'INV-2024-105',
    client: 'Clark Construction Group',
    project: 'St. Jude Expansion BIM Modeling',
    issueDate: '2024-08-05',
    dueDate: '2024-09-04',
    amount: 88500,
    terms: 'Net 30',
    status: 'Pending',
  },
  {
    id: 'INV-2024-106',
    client: 'Skanska USA Building Inc.',
    project: 'Biotech Innovation Lab Peer Audit',
    issueDate: '2024-08-10',
    dueDate: '2024-09-09',
    amount: 62000,
    terms: 'Net 30',
    status: 'Pending',
  },
  {
    id: 'INV-2024-107',
    client: 'Balfour Beatty Construction',
    project: 'Harbor Logistics Warehouse Pre-Con',
    issueDate: '2024-07-20',
    dueDate: '2024-08-19',
    amount: 94000,
    terms: 'Net 30',
    status: 'Paid',
    paymentMethod: 'wire_transfer',
    stripeFee: 0.00,
    netSettlement: 94000.00,
    paidDate: '2024-08-17',
    glJournalRef: 'GL-2024-8714',
  },
  {
    id: 'INV-2024-108',
    client: 'Webcor Builders',
    project: 'Mission Bay Life Science Park',
    issueDate: '2024-08-15',
    dueDate: '2024-09-14',
    amount: 55000,
    terms: 'Net 30',
    status: 'Pending',
  },
];

interface InvoicesArViewProps {
  workspaceId: string | null;
  onRecordPaymentInflow?: (txn: CashTransaction) => void;
}

export const InvoicesArView: React.FC<InvoicesArViewProps> = ({
  workspaceId,
  onRecordPaymentInflow,
}) => {
  const [invoices, setInvoices] = useState<InvoiceRecord[]>(INITIAL_INVOICES);
  const [isLoadingInvoices, setIsLoadingInvoices] = useState(false);
  const [isSavingInvoice, setIsSavingInvoice] = useState(false);
  const [isSavingDeliverableInvoice, setIsSavingDeliverableInvoice] = useState(false);
  const [invoiceableDeliverables, setInvoiceableDeliverables] = useState<InvoiceableDeliverable[]>([]);
  const [isSavingPayment, setIsSavingPayment] = useState(false);
  const [ledgerAccounts, setLedgerAccounts] = useState<Array<{ id: string; name: string; currency: string }>>([]);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [invoiceError, setInvoiceError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMonth, setSelectedMonth] = useState('all');
  const [isRulesModalOpen, setIsRulesModalOpen] = useState(false);
  const [isKeysPanelOpen, setIsKeysPanelOpen] = useState(false);

  // Payment Recording Modal State
  const [collectingInvoice, setCollectingInvoice] = useState<InvoiceRecord | null>(null);
  const [linkingInvoice, setLinkingInvoice] = useState<string | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<'credit_card' | 'ach_debit' | 'wire_transfer'>('ach_debit');

  // Receipt / Audit Detail Modal State
  const [viewingReceiptInvoice, setViewingReceiptInvoice] = useState<InvoiceRecord | null>(null);

  // New Invoice Modal
  const [isNewInvoiceModalOpen, setIsNewInvoiceModalOpen] = useState(false);
  const [newClient, setNewClient] = useState('Turner Construction Company');
  const [newProject, setNewProject] = useState('');
  const [newAmount, setNewAmount] = useState<number>(45000);
  const [isDeliverableInvoiceModalOpen, setIsDeliverableInvoiceModalOpen] = useState(false);
  const [selectedDeliverableId, setSelectedDeliverableId] = useState('');
  const [deliverableInvoiceAmount, setDeliverableInvoiceAmount] = useState('');
  const [deliverableInvoiceNumber, setDeliverableInvoiceNumber] = useState('');
  const [deliverableIssueDate, setDeliverableIssueDate] = useState(() => formatLocalDate(new Date()));
  const [deliverableDueDate, setDeliverableDueDate] = useState(() => {
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 30);
    return formatLocalDate(dueDate);
  });
  const selectedDeliverable = invoiceableDeliverables.find((item) => item.id === selectedDeliverableId);

  useEffect(() => {
    let cancelled = false;

    const loadInvoices = async () => {
      if (!workspaceId) return;
      setInvoices([]);
      setIsLoadingInvoices(true);
      setInvoiceError('');
      try {
        const query = `?workspaceId=${encodeURIComponent(workspaceId)}`;
        const [invoiceResponse, paymentResponse, deliverableResponse] = await Promise.all([
          fetch(`/api/finance/company/invoices${query}`, {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }),
          fetch(`/api/finance/company/payments${query}`, {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }),
          fetch(`/api/finance/company/invoiceable-deliverables${query}`, {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }),
        ]);
        const [invoicePayload, paymentPayload, deliverablePayload]: [unknown, unknown, unknown] = await Promise.all([
          invoiceResponse.json(),
          paymentResponse.json(),
          deliverableResponse.json(),
        ]);
        if (!invoiceResponse.ok) {
          const message = invoicePayload && typeof invoicePayload === 'object' && 'error' in invoicePayload
            ? String(invoicePayload.error)
            : `Invoice request failed (${invoiceResponse.status}).`;
          throw new Error(message);
        }
        if (!paymentResponse.ok) {
          const message = paymentPayload && typeof paymentPayload === 'object' && 'error' in paymentPayload
            ? String(paymentPayload.error)
            : `Payment request failed (${paymentResponse.status}).`;
          throw new Error(message);
        }
        if (!deliverableResponse.ok) {
          const message = deliverablePayload && typeof deliverablePayload === 'object' && 'error' in deliverablePayload
            ? String(deliverablePayload.error)
            : `Accepted deliverables request failed (${deliverableResponse.status}).`;
          throw new Error(message);
        }
        const deliverableRows = deliverablePayload && typeof deliverablePayload === 'object'
          && 'deliverables' in deliverablePayload && Array.isArray(deliverablePayload.deliverables)
          ? deliverablePayload.deliverables
          : null;
        if (!deliverableRows || !deliverableRows.every(isInvoiceableDeliverable)) {
          throw new Error('The accepted deliverables response was not in the expected format.');
        }
        if (!Array.isArray(invoicePayload) || !invoicePayload.every(isPersistedInvoice)) {
          throw new Error('The invoices response was not in the expected format.');
        }
        if (!Array.isArray(paymentPayload) || !paymentPayload.every(isPersistedPayment)) {
          throw new Error('The payments response was not in the expected format.');
        }
        const latestPaymentByInvoice = new Map<string, PersistedPayment>();
        for (const payment of paymentPayload) {
          if (payment.invoiceId && !latestPaymentByInvoice.has(payment.invoiceId)) {
            latestPaymentByInvoice.set(payment.invoiceId, payment);
          }
        }
        if (!cancelled) {
          setInvoiceableDeliverables(deliverableRows);
          setInvoices(invoicePayload.map((invoice) =>
            mapPersistedInvoice(invoice, latestPaymentByInvoice.get(invoice.id)),
          ));
        }
      } catch (error) {
        if (!cancelled) {
          setInvoiceError(error instanceof Error ? error.message : 'Unable to load saved invoices.');
        }
      } finally {
        if (!cancelled) setIsLoadingInvoices(false);
      }
    };

    const loadAccounts = async () => {
      if (!workspaceId) { setLedgerAccounts([]); return; }
      try {
        const response = await fetch(`/api/finance/company/accounts?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } });
        const payload: unknown = await response.json();
        const rows = Array.isArray(payload) ? payload : (payload && typeof payload === 'object' && 'accounts' in payload && Array.isArray(payload.accounts) ? payload.accounts : []);
        if (!cancelled) {
          setLedgerAccounts(rows
            .filter((row): row is { id: string; name: string; currency: string } => !!row && typeof row === 'object' && typeof row.id === 'string' && typeof row.name === 'string')
            .map((row) => ({ id: row.id, name: row.name, currency: typeof row.currency === 'string' ? row.currency : 'USD' })));
        }
      } catch {
        if (!cancelled) setLedgerAccounts([]);
      }
    };

    if (!workspaceId) setInvoiceableDeliverables([]);
    void loadInvoices();
    void loadAccounts();
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const availableMonths = useMemo(
    () => Array.from(new Set(invoices.map((invoice) => invoice.issueDate.slice(0, 7))))
      .filter((monthKey) => /^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey))
      .sort()
      .reverse(),
    [invoices],
  );
  const monthInvoices = selectedMonth === 'all'
    ? invoices
    : invoices.filter((invoice) => invoice.issueDate.startsWith(selectedMonth));

  const outstandingAmounts = monthInvoices
    .filter((inv) => inv.status !== 'Paid')
    .map((inv) => ({ amount: inv.amount, currency: inv.currency }));

  const paidInvoices = monthInvoices.filter((inv) => inv.status === 'Paid');
  const paidGrossAmounts = paidInvoices.map((inv) => ({ amount: inv.amount, currency: inv.currency }));
  const stripeFeeAmounts = paidInvoices.map((inv) => ({ amount: inv.stripeFee || 0, currency: inv.currency }));
  const netSettlementAmounts = paidInvoices.map((inv) => ({ amount: inv.netSettlement || inv.amount, currency: inv.currency }));

  const filtered = monthInvoices.filter(
    (inv) =>
      inv.client.toLowerCase().includes(searchTerm.toLowerCase()) ||
      inv.project.toLowerCase().includes(searchTerm.toLowerCase()) ||
      inv.id.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Live fee calculation for modal
  const modalFeeResult = collectingInvoice
    ? calculateStripeFees({
        invoiceAmount: collectingInvoice.amount - (collectingInvoice.paid ?? 0),
        paymentMethod: selectedMethod,
      })
    : null;

  const handleConfirmPayment = async () => {
    if (!collectingInvoice || !modalFeeResult) return;

    const today = new Date();
    const todayStr = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');

    let updatedInvoice: InvoiceRecord = {
      ...collectingInvoice,
      status: 'Paid',
      paymentMethod: selectedMethod,
      stripeFee: modalFeeResult.stripeFeeDeduction,
      netSettlement: modalFeeResult.netCashDeposited,
      paidDate: todayStr,
      glJournalRef: `GL-${todayStr.replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`,
    };

    if (workspaceId) {
      setInvoiceError('');
      setIsSavingPayment(true);
      try {
        const response = await fetch(
          `/api/finance/company/invoices/${encodeURIComponent(collectingInvoice.id)}/payments`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              workspaceId,
              amount: (collectingInvoice.amount - (collectingInvoice.paid ?? 0)).toFixed(2),
              ...(collectingInvoice.paid ? { partial: true } : {}),
              paymentDate: todayStr,
              paymentMethod: selectedMethod,
              ...(selectedAccountId ? { accountId: selectedAccountId } : {}),
            }),
          },
        );
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message = payload && typeof payload === 'object' && 'error' in payload
            ? String(payload.error)
            : `Payment save failed (${response.status}).`;
          throw new Error(message);
        }
        if (
          !payload
          || typeof payload !== 'object'
          || !('invoice' in payload)
          || !('payment' in payload)
          || !isPersistedInvoice(payload.invoice)
          || !isPersistedPayment(payload.payment)
        ) {
          throw new Error('The saved payment response was not in the expected format.');
        }
        updatedInvoice = mapPersistedInvoice(payload.invoice, payload.payment);
      } catch (error) {
        setInvoiceError(error instanceof Error ? error.message : 'Unable to record the invoice payment.');
        return;
      } finally {
        setIsSavingPayment(false);
      }
    }

    setInvoices((current) => current.map((invoice) =>
      invoice.id === updatedInvoice.id ? updatedInvoice : invoice,
    ));

    // Preserve the in-memory demo flow without claiming a saved workspace payment is reconciled.
    if (onRecordPaymentInflow && !workspaceId) {
      const inflowTxn: CashTransaction = {
        id: `TXN-IN-${Math.floor(3000 + Math.random() * 7000)}`,
        date: todayStr,
        description: `Invoice Settlement: ${collectingInvoice.id} (${collectingInvoice.client}) via ${
          selectedMethod === 'credit_card' ? 'Stripe Credit Card' : selectedMethod === 'ach_debit' ? 'Stripe ACH' : 'Fedwire Wire'
        } (Net of $${modalFeeResult.stripeFeeDeduction.toFixed(2)} fee)`,
        category: 'Client Retainers & Progress Fees',
        counterparty: collectingInvoice.client,
        type: 'inflow',
        amount: modalFeeResult.netCashDeposited,
        status: 'reconciled',
        paymentMethod: selectedMethod === 'wire_transfer' ? 'Fedwire Transfer' : 'Stripe Payments',
        account: 'Operating Checking ••8921',
        referenceNumber: collectingInvoice.id,
      };
      onRecordPaymentInflow(inflowTxn);
    }

    setCollectingInvoice(null);
  };

  const handleCreateNewInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProject.trim() || newAmount <= 0) return;

    if (!workspaceId) {
      setInvoiceError('Company workspace is not available. The invoice was not saved.');
      return;
    }

    const issueDate = new Date();
    const dueDate = new Date(issueDate.getFullYear(), issueDate.getMonth(), issueDate.getDate() + 30);
    const asDateString = (date: Date) => [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-');
    const invoiceNumber = `INV-${asDateString(issueDate).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    setInvoiceError('');
    setIsSavingInvoice(true);
    try {
      const response = await fetch('/api/finance/company/invoices', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          workspaceId,
          invoiceNumber,
          client: newClient,
          project: newProject.trim(),
          issueDate: asDateString(issueDate),
          dueDate: asDateString(dueDate),
          amount: newAmount,
          currency: 'USD',
          terms: 'Net 30',
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          ? String(payload.error)
          : `Invoice save failed (${response.status}).`;
        throw new Error(message);
      }
      if (!isPersistedInvoice(payload)) {
        throw new Error('The saved invoice response was not in the expected format.');
      }

      const savedInvoice = mapPersistedInvoice(payload);
      setInvoices((current) => [savedInvoice, ...current.filter((invoice) => invoice.id !== savedInvoice.id)]);
      setIsNewInvoiceModalOpen(false);
      setNewProject('');
      setNewAmount(45000);
    } catch (error) {
      setInvoiceError(error instanceof Error ? error.message : 'Unable to save the invoice.');
    } finally {
      setIsSavingInvoice(false);
    }
  };

  const handleCreateDeliverableInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const deliverable = invoiceableDeliverables.find((item) => item.id === selectedDeliverableId);
    if (!workspaceId || !deliverable) {
      setInvoiceError('Select an accepted deliverable before creating the invoice.');
      return;
    }
    if (!deliverableInvoiceNumber.trim() || !deliverableInvoiceAmount || Number(deliverableInvoiceAmount) <= 0) {
      setInvoiceError('Enter an invoice number and a positive invoice amount.');
      return;
    }

    setInvoiceError('');
    setIsSavingDeliverableInvoice(true);
    try {
      const response = await fetch('/api/finance/company/invoices/from-deliverable', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          workspaceId,
          deliverableId: deliverable.id,
          invoiceNumber: deliverableInvoiceNumber.trim(),
          issueDate: deliverableIssueDate,
          dueDate: deliverableDueDate,
          amount: deliverableInvoiceAmount,
          currency: deliverable.currency,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          ? String(payload.error)
          : `Invoice save failed (${response.status}).`;
        throw new Error(message);
      }
      if (!isPersistedInvoice(payload)) {
        throw new Error('The saved invoice response was not in the expected format.');
      }
      const savedInvoice = mapPersistedInvoice(payload);
      setInvoices((current) => [savedInvoice, ...current.filter((invoice) => invoice.id !== savedInvoice.id)]);
      setInvoiceableDeliverables((current) => current.filter((item) => item.id !== deliverable.id));
      setIsDeliverableInvoiceModalOpen(false);
      setSelectedDeliverableId('');
      setDeliverableInvoiceAmount('');
      setDeliverableInvoiceNumber('');
    } catch (error) {
      setInvoiceError(error instanceof Error ? error.message : 'Unable to invoice the accepted deliverable.');
    } finally {
      setIsSavingDeliverableInvoice(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>BILLING & RECEIVABLES</span>
            <span>/</span>
            <span>ACCOUNTS RECEIVABLE (AR)</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Invoices & Accounts Receivable
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Progress billings, Stripe fee deduction logic, automated GL reconciliation, and net settlement tracking
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <MonthPrecisionFilter
            selectedMonth={selectedMonth}
            onSelectMonth={setSelectedMonth}
            availableMonths={availableMonths}
            labelPrefix="Issue month"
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
            onClick={() => setIsRulesModalOpen(true)}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#4edea3] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Rules & Fee Engine</span>
          </button>
          <button
            onClick={() => {
              const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(monthInvoices, null, 2));
              const downloadAnchor = document.createElement('a');
              downloadAnchor.setAttribute("href", dataStr);
              downloadAnchor.setAttribute("download", "bid_exact_invoices_ar.json");
              document.body.appendChild(downloadAnchor);
              downloadAnchor.click();
              downloadAnchor.remove();
            }}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#86948a]" />
            <span>Export AR Matrix</span>
          </button>
          <button
            onClick={() => {
              setInvoiceError('');
              setSelectedDeliverableId(invoiceableDeliverables[0]?.id || '');
              setIsDeliverableInvoiceModalOpen(true);
            }}
            disabled={!workspaceId || invoiceableDeliverables.length === 0}
            title={invoiceableDeliverables.length === 0
              ? 'No accepted, unbilled deliverables are available.'
              : undefined}
            className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#4edea3]/40 rounded-md text-xs font-mono text-[#4edea3] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Invoice Accepted Deliverable</span>
          </button>
          <button
            onClick={() => setIsNewInvoiceModalOpen(true)}
            disabled={!workspaceId}
            title={!workspaceId ? 'A company workspace is required to save invoices.' : undefined}
            className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>+ Issue New Progress Invoice</span>
          </button>
        </div>
      </div>

      {invoiceError && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-[#ffb4ab]/30 bg-[#ffb4ab]/10 px-3 py-2 text-xs text-[#ffb4ab]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{invoiceError}</span>
        </div>
      )}
      {!workspaceId && (
        <div role="status" className="rounded-md border border-[#adc6ff]/25 bg-[#adc6ff]/10 px-3 py-2 text-xs text-[#adc6ff]">
          No company workspace is connected. The displayed invoices are sample data; loading and saving company invoices requires an active workspace.
        </div>
      )}

      {/* Secret Keys Direct Portal Panel */}
      {isKeysPanelOpen && (
        <div className="mb-4">
          <SecretKeysIntegrationsPanel />
        </div>
      )}

      {/* 4 Certified AR KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Total Outstanding (AR)
          </div>
          <div className="text-2xl font-bold font-mono text-[#adc6ff]">
            {summarizeCurrencyTotals(outstandingAmounts)}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            Pending general contractor collection
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Gross Billed (Collected)
          </div>
          <div className="text-2xl font-bold font-mono text-white">
            {summarizeCurrencyTotals(paidGrossAmounts)}
          </div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            100% on-time settlement rate
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Stripe & Merchant Fees
          </div>
          <div className="text-2xl font-bold font-mono text-[#ffb4ab]">
            {summarizeCurrencyTotals(stripeFeeAmounts)}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            Deducted prior to bank settlement
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Net Cash Deposited
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">
            {summarizeCurrencyTotals(netSettlementAmounts)}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2">
            Reconciled in Operating Checking ••8921
          </div>
        </div>
      </div>

      {/* Invoices Table Container */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search invoice #, client, or project..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>
          <div className="text-xs font-mono text-[#86948a]">
            {isLoadingInvoices ? 'Loading saved invoices…' : `Showing ${filtered.length} of ${monthInvoices.length} Invoices`}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Invoice #</th>
                <th className="p-3">Client / General Contractor</th>
                <th className="p-3">Project Description</th>
                <th className="p-3">Issue Date</th>
                <th className="p-3">Due Date</th>
                <th className="p-3 text-right">Gross Amount</th>
                <th className="p-3 text-right">Stripe Fee</th>
                <th className="p-3 text-right">Net Settlement</th>
                <th className="p-3 text-center">Status</th>
                <th className="p-3 text-center">Payment Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {filtered.map((inv) => (
                <tr key={inv.id} className="hover:bg-[#171f33]/70 transition-colors">
                  <td className="p-3 font-semibold text-[#4edea3]">{inv.id}</td>
                  <td className="p-3 font-sans font-medium text-white">{inv.client}</td>
                  <td className="p-3 font-sans text-xs text-[#bbcabf]">{inv.project}</td>
                  <td className="p-3 text-[#86948a]">{inv.issueDate}</td>
                  <td className="p-3 text-white">{inv.dueDate}</td>
                  <td className="p-3 text-right font-bold text-white">
                    {formatCurrency(inv.amount, inv.currency)}
                  </td>
                  <td className="p-3 text-right font-mono">
                    {inv.status === 'Paid' ? (
                      <span className="text-[#ffb4ab]">-{formatCurrency(inv.stripeFee || 0, inv.currency)}</span>
                    ) : (
                      <span className="text-[#86948a]">—</span>
                    )}
                  </td>
                  <td className="p-3 text-right font-mono font-bold">
                    {inv.status === 'Paid' ? (
                      <span className="text-[#4edea3]">
                        {formatCurrency(inv.netSettlement || inv.amount, inv.currency)}
                      </span>
                    ) : (
                      <span className="text-[#86948a]">—</span>
                    )}
                  </td>
                  <td className="p-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] ${
                        inv.status === 'Paid'
                          ? 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20'
                          : 'bg-[#3b82f6]/10 text-[#adc6ff] border border-[#3b82f6]/20'
                      }`}
                    >
                      {inv.status}
                    </span>
                  </td>
                  <td className="p-3 text-center">
                    {inv.status !== 'Paid' ? (
                      <div className="flex flex-col items-center gap-1">
                      {inv.paid ? <span className="text-[10px] text-[#86948a]">{formatCurrency(inv.paid, inv.currency)} paid · {formatCurrency(inv.amount - inv.paid, inv.currency)} left</span> : null}
                      {workspaceId && (
                        <button
                          onClick={() => setLinkingInvoice(inv.id)}
                          className="px-2.5 py-1 border border-[#2b3851] hover:bg-[#222a3d] text-[#adc6ff] rounded font-semibold text-[11px] transition-colors cursor-pointer flex items-center gap-1 mx-auto"
                        >
                          <span>Payment link</span>
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setCollectingInvoice(inv);
                          setSelectedMethod('ach_debit');
                        }}
                        className="px-2.5 py-1 bg-[#4edea3]/10 hover:bg-[#4edea3]/20 border border-[#4edea3]/30 text-[#4edea3] rounded font-semibold text-[11px] transition-colors cursor-pointer flex items-center gap-1 mx-auto"
                      >
                        <CreditCard className="w-3 h-3" />
                        <span>Record Payment</span>
                      </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setViewingReceiptInvoice(inv)}
                        className="px-2 py-1 text-[#86948a] hover:text-white rounded hover:bg-[#222a3d] text-[11px] font-mono transition-colors cursor-pointer flex items-center gap-1 mx-auto"
                      >
                        <FileText className="w-3 h-3" />
                        <span>Payment Receipt</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={10} className="p-8 text-center text-xs text-[#86948a]">
                    {isLoadingInvoices ? 'Loading saved invoices…' : 'No invoices match this issue month and search.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Payment (Stripe / ACH / Wire) Modal */}
      {linkingInvoice && workspaceId && <InvoicePaymentLinks workspaceId={workspaceId} invoiceNumber={linkingInvoice} onClose={() => setLinkingInvoice(null)} />}
      {collectingInvoice && modalFeeResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between bg-[#0b1326]">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded bg-[#4edea3]/10 text-[#4edea3]">
                  <CreditCard className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Record Invoice Payment</h3>
                  <p className="text-[11px] text-[#86948a]">
                    {collectingInvoice.id} • {collectingInvoice.client}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setCollectingInvoice(null)}
                className="p-1 rounded hover:bg-[#222a3d] text-[#86948a] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {/* Payment Rail Selector */}
              <div>
                <label className="text-[11px] text-[#86948a] block mb-1.5 font-mono uppercase">
                  Select Settlement Rail
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedMethod('ach_debit')}
                    className={`p-2.5 rounded border text-left transition-all cursor-pointer ${
                      selectedMethod === 'ach_debit'
                        ? 'bg-[#4edea3]/10 border-[#4edea3] text-white'
                        : 'bg-[#0b1326] border-[#222a3d] text-[#86948a] hover:border-[#4edea3]/40'
                    }`}
                  >
                    <div className="font-bold text-[11px] text-white">Stripe ACH</div>
                    <div className="text-[10px] text-[#4edea3] mt-0.5">0.8% (Capped $5)</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedMethod('credit_card')}
                    className={`p-2.5 rounded border text-left transition-all cursor-pointer ${
                      selectedMethod === 'credit_card'
                        ? 'bg-[#4edea3]/10 border-[#4edea3] text-white'
                        : 'bg-[#0b1326] border-[#222a3d] text-[#86948a] hover:border-[#4edea3]/40'
                    }`}
                  >
                    <div className="font-bold text-[11px] text-white">Stripe CC / Debit</div>
                    <div className="text-[10px] text-[#ffb4ab] mt-0.5">2.9% + $0.30</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedMethod('wire_transfer')}
                    className={`p-2.5 rounded border text-left transition-all cursor-pointer ${
                      selectedMethod === 'wire_transfer'
                        ? 'bg-[#4edea3]/10 border-[#4edea3] text-white'
                        : 'bg-[#0b1326] border-[#222a3d] text-[#86948a] hover:border-[#4edea3]/40'
                    }`}
                  >
                    <div className="font-bold text-[11px] text-white">Direct Wire</div>
                    <div className="text-[10px] text-[#4edea3] mt-0.5">$0.00 Fee</div>
                  </button>
                </div>
              </div>

              {workspaceId && ledgerAccounts.length > 1 && (
                <label className="block text-[10px] uppercase tracking-wider text-[#86948a]">
                  Deposit into account
                  <select
                    value={selectedAccountId}
                    onChange={(event) => setSelectedAccountId(event.target.value)}
                    className="mt-1 w-full rounded border border-[#222a3d] bg-[#0b1326] px-2 py-2 text-xs text-white"
                  >
                    <option value="">Do not post to the ledger</option>
                    {ledgerAccounts.map((account) => (
                      <option key={account.id} value={account.id}>{account.name} ({account.currency})</option>
                    ))}
                  </select>
                </label>
              )}
              {workspaceId && ledgerAccounts.length === 1 && (
                <p className="text-[10px] text-[#86948a]">This payment will be posted to {ledgerAccounts[0].name}.</p>
              )}

              {/* Fee Breakdown Card */}
              <div className="p-3.5 bg-[#0b1326] border border-[#222a3d] rounded space-y-2 font-mono">
                <div className="flex justify-between font-sans">
                  <span className="text-[#86948a]">Invoice Gross:</span>
                  <span className="text-white font-bold">{formatCurrency(collectingInvoice.amount - (collectingInvoice.paid ?? 0), collectingInvoice.currency)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#86948a]">Stripe Processing Fee:</span>
                  <span className="text-[#ffb4ab] font-bold">-{formatCurrency(modalFeeResult.stripeFeeDeduction, collectingInvoice.currency)}</span>
                </div>
                <div className="flex justify-between border-t border-[#222a3d] pt-1.5 font-sans">
                  <span className="text-[#4edea3] font-bold">Net Deposit Settlement:</span>
                  <span className="text-[#4edea3] font-bold font-mono text-sm">
                    {formatCurrency(modalFeeResult.netCashDeposited, collectingInvoice.currency)}
                  </span>
                </div>
              </div>

              {/* GAAP Double-Entry Preview */}
              <div className="p-3 bg-[#171f33] border border-[#2d3449] rounded font-mono text-[11px] space-y-1">
                <div className="text-[#86948a] font-sans font-bold text-[10px] uppercase">
                  Automated GAAP Double-Entry Journal Entry
                </div>
                <div className="flex justify-between text-[#dae2fd]">
                  <span>DR: 1010 Operating Cash (Net)</span>
                  <span>+{formatCurrency(modalFeeResult.netCashDeposited, collectingInvoice.currency)}</span>
                </div>
                {modalFeeResult.stripeFeeDeduction > 0 && (
                  <div className="flex justify-between text-[#ffb4ab]">
                    <span>DR: 5040 Merchant Processing Expense</span>
                    <span>+{formatCurrency(modalFeeResult.stripeFeeDeduction, collectingInvoice.currency)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[#86948a] border-t border-[#222a3d] pt-1">
                  <span>CR: 1100 Accounts Receivable</span>
                  <span>-{formatCurrency(collectingInvoice.amount - (collectingInvoice.paid ?? 0), collectingInvoice.currency)}</span>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSavingPayment}
                  onClick={() => setCollectingInvoice(null)}
                  className="px-3 py-1.5 rounded text-[#86948a] hover:text-white disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSavingPayment}
                  onClick={handleConfirmPayment}
                  className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold cursor-pointer shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingPayment ? 'Recording…' : 'Record Payment'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Official Payment Receipt Modal */}
      {viewingReceiptInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between bg-[#0b1326]">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded bg-[#4edea3]/10 text-[#4edea3]">
                  <Receipt className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Accounts Receivable Payment Receipt</h3>
                  <p className="text-[11px] text-[#86948a]">Audit Reference: {viewingReceiptInvoice.glJournalRef || 'GL-2024-8821'}</p>
                </div>
              </div>
              <button
                onClick={() => setViewingReceiptInvoice(null)}
                className="p-1 rounded hover:bg-[#222a3d] text-[#86948a] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4 p-3 bg-[#0b1326] border border-[#222a3d] rounded">
                <div>
                  <div className="text-[10px] text-[#86948a] uppercase font-mono">Invoice Number</div>
                  <div className="font-bold text-white">{viewingReceiptInvoice.id}</div>
                  <div className="text-[11px] text-[#86948a] mt-1">Client: {viewingReceiptInvoice.client}</div>
                </div>
                <div>
                  <div className="text-[10px] text-[#86948a] uppercase font-mono">Payment Rail</div>
                  <div className="font-mono text-[#4edea3]">
                    {viewingReceiptInvoice.paymentMethod === 'credit_card'
                      ? 'Stripe Credit Card'
                      : viewingReceiptInvoice.paymentMethod === 'ach_debit'
                      ? 'Stripe ACH Transfer'
                      : 'Fedwire Bank Wire'}
                  </div>
                  <div className="text-[11px] text-[#86948a] mt-1">Settled on {viewingReceiptInvoice.paidDate || viewingReceiptInvoice.dueDate}</div>
                </div>
              </div>

              <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded space-y-2 font-mono">
                <div className="flex justify-between">
                  <span className="text-[#86948a]">Gross Invoice Total:</span>
                  <span className="text-white font-bold">{formatCurrency(viewingReceiptInvoice.amount, viewingReceiptInvoice.currency)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#86948a]">Processing Fee Deducted:</span>
                  <span className="text-[#ffb4ab]">-{formatCurrency(viewingReceiptInvoice.stripeFee || 0, viewingReceiptInvoice.currency)}</span>
                </div>
                <div className="flex justify-between border-t border-[#222a3d] pt-1.5 font-sans">
                  <span className="text-[#4edea3] font-bold">Net Deposited into Treasury:</span>
                  <span className="text-[#4edea3] font-bold font-mono text-sm">
                    {formatCurrency(viewingReceiptInvoice.netSettlement || viewingReceiptInvoice.amount, viewingReceiptInvoice.currency)}
                  </span>
                </div>
              </div>

              <div className="p-3 bg-[#4edea3]/5 border border-[#4edea3]/20 rounded text-[11px] text-[#dae2fd]">
                This records the invoice payment and estimated processing fee in the workspace. Bank settlement and reconciliation must be verified separately.
              </div>

              <div className="pt-2 flex items-center justify-between border-t border-[#222a3d]">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3.5 py-1.5 bg-[#171f33] hover:bg-[#222a3d] text-white rounded font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewingReceiptInvoice(null)}
                  className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Invoice Modal */}
      {isNewInvoiceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between bg-[#0b1326]">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded bg-[#4edea3]/10 text-[#4edea3]">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Issue New Progress Invoice</h3>
                  <p className="text-[11px] text-[#86948a]">Create AIA G702 progress billing</p>
                </div>
              </div>
              <button
                onClick={() => setIsNewInvoiceModalOpen(false)}
                className="p-1 rounded hover:bg-[#222a3d] text-[#86948a] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateNewInvoice} className="p-5 space-y-4 text-xs">
              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">General Contractor / Client</label>
                <select
                  value={newClient}
                  onChange={(e) => setNewClient(e.target.value)}
                  className="w-full px-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-white"
                >
                  <option value="Turner Construction Company">Turner Construction Company</option>
                  <option value="Clark Construction Group">Clark Construction Group</option>
                  <option value="Skanska USA Building Inc.">Skanska USA Building Inc.</option>
                  <option value="Balfour Beatty Construction">Balfour Beatty Construction</option>
                  <option value="Webcor Builders">Webcor Builders</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">Project Milestone Description</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Phase 3 Structural Steel Takeoff Deliverable"
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                  className="w-full px-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-white"
                />
              </div>

              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">Invoice Amount ($)</label>
                <input
                  type="number"
                  min="1000"
                  step="500"
                  required
                  value={newAmount}
                  onChange={(e) => setNewAmount(Number(e.target.value))}
                  className="w-full px-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded font-mono text-white"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSavingInvoice}
                  onClick={() => setIsNewInvoiceModalOpen(false)}
                  className="px-3 py-1.5 rounded text-[#86948a] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingInvoice || !workspaceId}
                  className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingInvoice ? 'Saving…' : 'Save Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isDeliverableInvoiceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#222a3d] flex items-center justify-between bg-[#0b1326]">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded bg-[#4edea3]/10 text-[#4edea3]">
                  <FileText className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Invoice Accepted Deliverable</h3>
                  <p className="text-[11px] text-[#86948a]">Enter the amount to bill for this deliverable</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsDeliverableInvoiceModalOpen(false)}
                className="p-1 rounded hover:bg-[#222a3d] text-[#86948a] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateDeliverableInvoice} className="p-5 space-y-4 text-xs">
              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">Accepted Deliverable</label>
                <select
                  required
                  value={selectedDeliverableId}
                  onChange={(event) => setSelectedDeliverableId(event.target.value)}
                  className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white"
                >
                  {invoiceableDeliverables.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.projectName} — {item.title}
                    </option>
                  ))}
                </select>
                {selectedDeliverable && (
                  <p className="mt-1 text-[11px] text-[#86948a]">
                    Invoice currency: {selectedDeliverable.currency}
                  </p>
                )}
              </div>
              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">Invoice Number</label>
                <input
                  required
                  value={deliverableInvoiceNumber}
                  onChange={(event) => setDeliverableInvoiceNumber(event.target.value)}
                  maxLength={80}
                  className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded font-mono text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] text-[#86948a] block mb-1">Issue Date</label>
                  <input
                    required
                    type="date"
                    value={deliverableIssueDate}
                    onChange={(event) => setDeliverableIssueDate(event.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#86948a] block mb-1">Due Date</label>
                  <input
                    required
                    type="date"
                    value={deliverableDueDate}
                    onChange={(event) => setDeliverableDueDate(event.target.value)}
                    className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded text-white"
                  />
                </div>
              </div>
              <div>
                <label className="text-[11px] text-[#86948a] block mb-1">
                  Amount ({selectedDeliverable?.currency || '—'})
                </label>
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={deliverableInvoiceAmount}
                  onChange={(event) => setDeliverableInvoiceAmount(event.target.value)}
                  className="w-full px-3 py-2 bg-[#0b1326] border border-[#222a3d] rounded font-mono text-white"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSavingDeliverableInvoice}
                  onClick={() => setIsDeliverableInvoiceModalOpen(false)}
                  className="px-3 py-1.5 rounded text-[#86948a] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingDeliverableInvoice || !selectedDeliverableId}
                  className="px-4 py-1.5 bg-[#4edea3] hover:bg-[#40cf95] text-[#003824] rounded font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingDeliverableInvoice ? 'Saving…' : 'Create Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Rules & Fee Engine Modal */}
      <FinancialRulesAuditorModal
        isOpen={isRulesModalOpen}
        onClose={() => setIsRulesModalOpen(false)}
      />
    </div>
  );
};
