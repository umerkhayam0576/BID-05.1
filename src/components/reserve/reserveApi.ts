import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';

export type ReserveBand = 'healthy' | 'low' | 'critical' | 'unknown';

export interface ReserveAccount { id: string; name: string; currency: string; currentBalance: string }
interface ServerMovement { id: string; date: string; description: string; amount: string; category: string | null; type: string }
export interface ReserveDrawdown { id: string; status: string; amount: string; currency: string; reason: string; createdAt: string; toAccountId: string }

interface ServerReserve {
  configured: boolean;
  canManage: boolean;
  accounts: ReserveAccount[];
  band?: ReserveBand;
  account?: { id: string; name: string; currency: string; balance: string } | null;
  targetMonths?: string;
  minimumMonths?: string;
  monthlyCostOverride?: string | null;
  monthlyCost?: string;
  costSource?: string;
  computedMonthlyCost?: string;
  targetAmount?: string;
  minimumAmount?: string;
  shortfall?: string;
  coverageMonths?: number | null;
  drawdowns?: ReserveDrawdown[];
  movements?: ServerMovement[];
}

/** One recorded movement of the reserve account, with the balance it left behind. */
export interface ReserveMovement { id: string; date: string; kind: 'Deposit' | 'Drawdown' | 'Income' | 'Expense'; description: string; amount: number; balanceAfter: number }

export interface ReserveSetup { accountId: string; targetMonths: number; minimumMonths: number; monthlyCostOverride: number | null }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/reserve${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real emergency fund: its account, health, running cost, movements and drawdown requests. Without a workspace nothing is loaded. */
export function useReserve(workspaceId: string | null | undefined) {
  const live = useLive<ServerReserve | null>(() => (workspaceId ? call<ServerReserve>(workspaceId, '') : Promise.resolve(null)), [workspaceId], 30_000);
  const d = live.data;

  // Balance after each movement, worked backwards from today's balance (newest first).
  const movements = useMemo<ReserveMovement[]>(() => {
    if (!d?.account) return [];
    let running = Number(d.account.balance);
    return (d.movements ?? []).map((m) => {
      const amount = Number(m.amount);
      const row: ReserveMovement = {
        id: m.id, date: m.date, description: m.description, amount,
        kind: m.category === 'reserve_fund' ? (amount >= 0 ? 'Deposit' : 'Drawdown') : amount >= 0 ? 'Income' : 'Expense',
        balanceAfter: running,
      };
      running -= amount;
      return row;
    });
  }, [d]);

  const run = useCallback(async (fn: (id: string) => Promise<unknown>) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await fn(workspaceId);
    await live.reload();
  }, [workspaceId, live]);

  return {
    data: d,
    movements,
    loading: live.loading && !d,
    error: live.error,
    reload: live.reload,
    configure: (setup: ReserveSetup) => run((id) => call(id, '', 'PUT', setup)),
    deposit: (input: { fromAccountId: string; amount: number; memo?: string }) => run((id) => call(id, '/deposit', 'POST', input)),
    requestDrawdown: (input: { toAccountId: string; amount: number; reason: string }) => run((id) => call(id, '/drawdowns', 'POST', input)),
  };
}
