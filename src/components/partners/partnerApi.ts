import { useCallback } from 'react';
import { useLive } from '../employee/live/liveApi';
import { companyCall, type Dashboard } from '../company/companyApi';

export interface DistributionLine { id: string; partnerUserId: string; partnerName: string | null; amount: string; profitSharePercent: string; status: string }
export interface DistributionRecord { id: string; currency: string; totalAmount: string; reason: string; status: string; createdAt: string; paidAt: string | null; lines: DistributionLine[] }

interface PartnersData { dashboard: Dashboard; distributions: DistributionRecord[] }

export interface Owner { userId: string; name: string; email: string | null; role: string; ownershipPercent: number; profitSharePercent: number }

const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0][0]}${words[words.length - 1][0]}` : name.trim().slice(0, 2)).toUpperCase() || '—';
};
export { initialsOf };

/** The company's real owners with their shares, the distributions paid to them, and a way to propose a new one (it goes to approval before any money moves). Without a workspace nothing is loaded. */
export function usePartners(workspaceId: string | null | undefined) {
  const live = useLive<PartnersData | null>(async () => {
    if (!workspaceId) return null;
    const id = encodeURIComponent(workspaceId);
    const dashboard = await companyCall<Dashboard>(`/api/entities/${id}/dashboard`);
    const distributions = await companyCall<{ distributions: DistributionRecord[] }>(`/api/distributions?workspaceId=${id}`).then((r) => r.distributions).catch(() => [] as DistributionRecord[]);
    return { dashboard, distributions };
  }, [workspaceId], 30_000);

  const d = live.data;
  const owners: Owner[] = (d?.dashboard.owners?.rows ?? []).map((o) => ({
    userId: o.userId, name: o.name ?? o.email ?? 'Owner', email: o.email, role: o.role,
    ownershipPercent: Number(o.ownershipPercent), profitSharePercent: Number(o.profitSharePercent),
  }));

  const propose = useCallback(async (input: { amount: number; currency: string; reason: string }) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await companyCall('/api/distributions', { method: 'POST', body: { workspaceId, ...input } });
    await live.reload();
  }, [workspaceId, live]);

  return {
    dashboard: d?.dashboard ?? null,
    distributions: d?.distributions ?? [],
    owners,
    seesOwners: !!d?.dashboard.owners,
    unallocatedPercent: Number(d?.dashboard.owners?.unallocatedPercent ?? 0),
    loading: live.loading && !d,
    error: live.error,
    reload: live.reload,
    propose,
  };
}
