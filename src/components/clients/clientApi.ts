import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';
import type { ClientItem } from '../../types';

interface ServerClientAccount {
  id: string; name: string; company: string | null; email: string | null; phone: string | null; status: string;
  agreementTier: string | null; division: string | null; contactTitle: string | null;
  activeProjects: number; activeProjectNames: string[];
  money: { currency: string; invoiced: number; paid: number; overdueInvoices: number }[];
}

interface ClientData { canManage: boolean; accounts: ServerClientAccount[] }

export interface NewClientInput { company: string; contactName?: string; email?: string; phone?: string; agreementTier?: string; division?: string; contactTitle?: string }

const initialsOf = (value: string) => {
  const words = value.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0][0]}${words[1][0]}` : value.trim().slice(0, 2)).toUpperCase() || '—';
};

/** One server account in the shape the client screens already use. Money is the currency this client was invoiced most in. */
export const toClient = (a: ServerClientAccount): ClientItem => {
  const main = [...a.money].sort((x, y) => y.invoiced - x.invoiced)[0];
  const invoiced = main?.invoiced ?? 0;
  const paid = main?.paid ?? 0;
  const orgName = a.company || a.name;
  const contactName = a.company ? a.name : '—';
  return {
    id: a.id,
    initials: initialsOf(orgName),
    name: orgName,
    agreementTier: a.agreementTier ?? (a.status === 'active' ? 'ACTIVE' : a.status.toUpperCase()),
    division: a.division ?? '—',
    lifetimeValue: invoiced,
    activeProjectsCount: a.activeProjects,
    activeProjectsLabel: a.activeProjects === 0 ? 'None' : a.activeProjects === 1 ? '1 Active Package' : `${a.activeProjects} Active Packages`,
    invoicedAmount: invoiced,
    paidAmount: paid,
    paidPercent: invoiced > 0 ? Math.round((paid / invoiced) * 100) : 0,
    overdueInvoices: a.money.reduce((sum, m) => sum + m.overdueInvoices, 0),
    contact: { initials: initialsOf(contactName === '—' ? orgName : contactName), name: contactName, title: a.contactTitle ?? '—', phone: a.phone ?? undefined, email: a.email ?? undefined },
  };
};

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/projects/clients${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real client accounts, in the shape the Clients screens already use. Without a workspace nothing is loaded. */
export function useClientAccounts(workspaceId: string | null | undefined) {
  const live = useLive<ClientData | null>(() => (workspaceId ? call<ClientData>(workspaceId, '/accounts') : Promise.resolve(null)), [workspaceId], 30_000);
  const clients = useMemo(() => (live.data?.accounts ?? []).map(toClient), [live.data]);
  const addClient = useCallback(async (input: NewClientInput) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call(workspaceId, '', 'POST', {
      name: input.contactName?.trim() || input.company, company: input.company, email: input.email, phone: input.phone,
      agreementTier: input.agreementTier, division: input.division, contactTitle: input.contactTitle,
    });
    await live.reload();
  }, [workspaceId, live]);
  return {
    clients,
    totals: useMemo(() => {
      const accounts = live.data?.accounts ?? [];
      const overdue = accounts.reduce((sum, a) => sum + a.money.reduce((s, m) => s + m.overdueInvoices, 0), 0);
      return { overdueInvoices: overdue };
    }, [live.data]),
    canManage: live.data?.canManage ?? false,
    loading: live.loading && !live.data,
    error: live.error,
    reload: live.reload,
    addClient,
  };
}
