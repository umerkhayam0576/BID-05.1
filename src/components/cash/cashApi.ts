import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';
import type { CashTransaction } from '../../types';

interface ServerMovement {
  id: string; date: string; type: string; category: string | null; description: string; amount: string; currency: string;
  account: string; reference: string | null; counterparty: string | null; paymentMethod: string | null;
}
interface ServerAccount { id: string; name: string; currency: string; status: string; currentBalance: string }
interface CashData { movements: ServerMovement[]; accounts: ServerAccount[] }

export interface CashAccount { id: string; name: string; currency: string; balance: number }

export interface NewCashMovement {
  type: 'inflow' | 'outflow';
  amount: number;
  accountId: string;
  category: string;
  description?: string;
  counterparty?: string;
  paymentMethod?: string;
  reference?: string;
}

const TYPE_LABEL: Record<string, string> = { income: 'Money received', adjustment: 'Adjustment', expense: 'Expense', transfer: 'Transfer' };

export const toCashTransaction = (m: ServerMovement): CashTransaction => {
  const signed = Number(m.amount);
  return {
    id: `TXN-${m.id.slice(0, 8).toUpperCase()}`,
    date: m.date,
    description: m.description,
    category: m.category || 'Uncategorised',
    counterparty: m.counterparty || '—',
    type: signed >= 0 ? 'inflow' : 'outflow',
    amount: Math.abs(signed),
    status: 'reconciled',
    paymentMethod: m.paymentMethod || TYPE_LABEL[m.type] || m.type,
    account: m.account,
    referenceNumber: m.reference ?? undefined,
    currency: m.currency,
  };
};

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/finance${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real cash movements and accounts, in the shape the Inflow & Outflow screen already uses. Without a workspace nothing is loaded. */
export function useCashMovements(workspaceId: string | null | undefined) {
  const live = useLive<CashData | null>(async () => {
    if (!workspaceId) return null;
    const [movements, accounts] = await Promise.all([
      call<{ movements: ServerMovement[] }>(workspaceId, '/company/cash-movements'),
      call<ServerAccount[]>(workspaceId, '/company/accounts'),
    ]);
    return { movements: movements.movements, accounts };
  }, [workspaceId], 30_000);

  const transactions = useMemo(() => (live.data?.movements ?? []).map(toCashTransaction), [live.data]);
  const accounts = useMemo<CashAccount[]>(
    () => (live.data?.accounts ?? []).filter((a) => a.status === 'active').map((a) => ({ id: a.id, name: a.name, currency: a.currency, balance: Number(a.currentBalance) })),
    [live.data],
  );

  const record = useCallback(async (input: NewCashMovement) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call(workspaceId, '/company/transactions', 'POST', {
      accountId: input.accountId,
      transactionType: input.type === 'inflow' ? 'income' : 'adjustment',
      amount: input.type === 'inflow' ? input.amount : -input.amount,
      category: input.category,
      description: input.description?.trim() || (input.type === 'inflow' ? 'Money received' : 'Money paid out'),
      counterparty: input.counterparty,
      paymentMethod: input.paymentMethod,
      reference: input.reference?.trim() || undefined,
    });
    await live.reload();
  }, [workspaceId, live]);

  return { transactions, accounts, record, loading: live.loading && !live.data, error: live.error, reload: live.reload };
}
