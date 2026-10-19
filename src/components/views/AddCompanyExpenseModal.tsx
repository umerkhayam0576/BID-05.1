'use client';

import { useState } from 'react';
import { X, Upload, ReceiptText, CheckCircle2 } from 'lucide-react';

type CompanyExpense = {
  id: string;
  date: string;
  vendor: string;
  description: string;
  category: string;
  department: string;
  project: string;
  amount: number;
  currency: string;
  account: string;
  taxTreatment: string;
  approval: string;
  paymentStatus: string;
  receiptName?: string;
};

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onAdd: (expense: Omit<CompanyExpense, 'id'>) => Promise<void>;
};

const createInitialForm = () => {
  const today = new Date();
  const localDate = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0'),
  ].join('-');

  return {
    date: localDate,
    vendor: '',
    description: '',
    category: 'Software & Technology',
    department: 'Services',
    project: '',
    amount: '',
    currency: 'PKR',
    account: 'Operating Checking ••8491',
    taxTreatment: 'Business expense - deductible',
    approval: 'Pending Approval',
    paymentStatus: 'Unpaid',
  };
};

export function AddCompanyExpenseModal({ isOpen, onClose, onAdd }: Props) {
  const [form, setForm] = useState(createInitialForm);
  const [receiptName, setReceiptName] = useState('');
  const [validationError, setValidationError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const update = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setValidationError('');
  };

  const resetAndClose = () => {
    setForm(createInitialForm());
    setReceiptName('');
    setValidationError('');
    onClose();
  };

  const close = () => {
    if (!isSubmitting) resetAndClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Number(form.amount);

    if (!form.vendor.trim() || !form.description.trim() || !Number.isFinite(amount) || amount <= 0) {
      setValidationError('Enter a vendor, description, and an amount greater than zero.');
      return;
    }

    setIsSubmitting(true);
    try {
      await onAdd({
        ...form,
        vendor: form.vendor.trim(),
        description: form.description.trim(),
        project: form.project.trim(),
        amount,
        receiptName,
      });
      resetAndClose();
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : 'Unable to save the expense.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const field = (label: string, key: keyof typeof form, options?: string[]) => (
    <label key={key} className="space-y-1">
      <span className="text-[10px] uppercase tracking-wider text-[#86948a]">{label}</span>
      {options ? (
        <select
          value={form[key]}
          onChange={(event) => update(key, event.target.value)}
          className="w-full rounded border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-xs text-white"
        >
          {options.map((option) => <option key={option}>{option}</option>)}
        </select>
      ) : (
        <input
          required={key === 'date' || key === 'vendor' || key === 'description' || key === 'amount'}
          min={key === 'amount' ? '0.01' : undefined}
          step={key === 'amount' ? 'any' : undefined}
          type={key === 'amount' ? 'number' : key === 'date' ? 'date' : 'text'}
          value={form[key]}
          onChange={(event) => update(key, event.target.value)}
          className="w-full rounded border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-xs text-white placeholder-[#667085]"
        />
      )}
    </label>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-company-expense-title"
    >
      <form
        onSubmit={submit}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#2d3449] bg-[#131b2e] p-6 shadow-2xl"
      >
        <div className="mb-5 flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 text-[#4edea3]">
              <ReceiptText className="h-4 w-4" />
              <span className="font-mono text-[10px] uppercase tracking-widest">Accounts Payable</span>
            </div>
            <h2 id="add-company-expense-title" className="mt-1 text-xl font-bold text-white">
              Add Company Expense
            </h2>
            <p className="mt-1 text-xs text-[#86948a]">
              Record the expense details and route it for approval.
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={isSubmitting}
            aria-label="Close expense form"
            className="text-[#86948a] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('Expense date', 'date')}
          {field('Vendor / payee', 'vendor')}
          {field('Description', 'description')}
          {field('Amount', 'amount')}
          {field('Currency', 'currency', ['PKR', 'USD', 'CAD', 'EUR', 'GBP', 'AED', 'SAR'])}
          {field('Category', 'category', ['Payroll', 'Contractor 1099 Expense', 'Materials', 'Software & Technology', 'Rent & Facilities', 'Insurance', 'Travel', 'Professional Services', 'Taxes', 'Equipment'])}
          {field('Department', 'department', ['Sales', 'Services', 'Finance & Legal', 'Executive Leadership'])}
          {field('Project / cost code', 'project')}
          {field('Payment account', 'account', ['Operating Checking ••8491', 'Corporate Amex ••4102', 'Payroll Reserve ••2041'])}
          {field('Tax treatment', 'taxTreatment', ['Business expense - deductible', 'Non-deductible', 'Sales tax recoverable', 'Needs accountant review'])}
          <div className="space-y-1">
            <span className="text-[10px] uppercase tracking-wider text-[#86948a]">Approval status</span>
            <p className="rounded border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-xs text-white">
              Pending Approval
            </p>
          </div>
          <div className="space-y-1">
            <span className="text-[10px] uppercase tracking-wider text-[#86948a]">Payment status</span>
            <p className="rounded border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-xs text-white">
              Unpaid
            </p>
          </div>
        </div>
        {validationError && (
          <p role="alert" className="mt-4 text-xs text-[#ffb4ab]">
            {validationError}
          </p>
        )}
        <label className="mt-4 flex cursor-pointer items-center gap-3 rounded border border-dashed border-[#2d3449] bg-[#0b1326] p-3">
          <Upload className="h-4 w-4 text-[#4edea3]" />
          <span className="flex-1 text-xs text-[#bbcabf]">
            {receiptName || 'Choose receipt or invoice (optional)'}
          </span>
          <input
            type="file"
            accept="image/*,.pdf,.csv,.xlsx"
            className="sr-only"
            onChange={(event) => setReceiptName(event.target.files?.[0]?.name ?? '')}
          />
        </label>
        <p className="mt-1 text-[10px] text-[#86948a]">
          The selected file name is recorded; the file itself is not uploaded.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            disabled={isSubmitting}
            className="rounded border border-[#2d3449] px-4 py-2 text-xs text-[#bbcabf]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="flex items-center gap-2 rounded bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#06251a]"
          >
            <CheckCircle2 className="h-4 w-4" />
            {isSubmitting ? 'Saving…' : 'Save Expense'}
          </button>
        </div>
      </form>
    </div>
  );
}

export type { CompanyExpense };
