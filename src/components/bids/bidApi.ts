import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';
import type { BidItem, RfiItem, RfiPriority, RfiStatus } from '../../types';

interface ServerBid {
  number: number; title: string; divisionScope: string | null; clientName: string; amount: string; currency: string; dueDate: string | null;
  status: BidItem['status']; winPercent: number; takeoffProgress: number; rfiBlocker: string | null; specValidated: boolean; estimator: string | null;
}

interface ServerRfi {
  number: number; year: number; title: string; description: string; clientName: string; projectName: string; assignedTo: string | null;
  priority: 'critical' | 'high' | 'medium' | 'low'; status: 'awaiting_response' | 'draft_ready' | 'under_review' | 'resolved'; csiDivision: string | null;
  deltaCost: string; deltaTonnage: string; dueDate: string | null; linkedBidNumber: number | null; resolvedNote: string | null; deltaApplied: boolean; createdAt: string;
}

/** A cost change on an RFI that is waiting to be added to the bid it is linked to. */
export interface DeltaImpact {
  rfiId: string;
  bidId: string;
  bidTitle: string;
  bidAmount: number;
  currency: string;
  deltaCost: number;
  deltaTonnage: number;
}

export interface BidSummary {
  pipeline: { currency: string; total: number }[];
  submittedCount: number;
  bidsTracked: number;
  openRfis: number;
  overdueRfis: number;
  averageRfiTurnHours: number | null;
  winRatePercent: number | null;
  pipelineMomPercent: number | null;
  activeClients: number;
  masterContracts: number;
}

interface TrackerData { canManage: boolean; bids: ServerBid[]; rfis: ServerRfi[]; summary: BidSummary }

export interface NewBidInput { title: string; clientName: string; amount: number; currency?: string; dueDate?: string; estimator?: string; winPercent?: number; divisionScope?: string }
export interface NewRfiInput { title: string; clientName: string; projectName: string; description?: string; priority?: RfiPriority; csiDivision?: string; assignedTo?: string; deltaCost?: number; deltaTonnage?: number; linkedBidId?: string; dueDate?: string }

const SUMMARY_EMPTY: BidSummary = { pipeline: [], submittedCount: 0, bidsTracked: 0, openRfis: 0, overdueRfis: 0, averageRfiTurnHours: null, winRatePercent: null, pipelineMomPercent: null, activeClients: 0, masterContracts: 0 };

const bidId = (n: number) => `BID-${String(n).padStart(4, '0')}`;
const rfiId = (year: number, n: number) => `RFI-${year}-${String(n).padStart(3, '0')}`;
/** "BID-0007" or "7" back to the company's bid number, or null. */
const bidNumberOf = (id: string | undefined) => { const m = id ? /(\d+)$/.exec(id) : null; return m ? Number(m[1]) : null; };

const RFI_STATUS: Record<ServerRfi['status'], RfiStatus> = { awaiting_response: 'AWAITING_RESPONSE', draft_ready: 'DRAFT_READY', under_review: 'UNDER_REVIEW', resolved: 'RESOLVED' };
const RFI_STATUS_SERVER: Record<RfiStatus, ServerRfi['status']> = { AWAITING_RESPONSE: 'awaiting_response', DRAFT_READY: 'draft_ready', UNDER_REVIEW: 'under_review', RESOLVED: 'resolved' };
const RFI_LABEL: Record<RfiStatus, string> = { AWAITING_RESPONSE: 'AWAITING RESPONSE', DRAFT_READY: 'DRAFT RESPONSE READY', UNDER_REVIEW: 'UNDER REVIEW', RESOLVED: 'RESOLVED IN BID' };

function dueText(date: string | null): string {
  if (!date) return 'No due date';
  const days = Math.round((new Date(`${date}T00:00:00Z`).getTime() - new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime()) / 86_400_000);
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? '' : 's'} (${date})`;
  if (days === 0) return 'Due today';
  if (days <= 2) return `Due in ${days * 24}h (${date})`;
  return `Due in ${days} days (${date})`;
}

function agoText(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'Submitted just now';
  if (minutes < 60) return `Submitted ${minutes}m ago`;
  if (minutes < 1440) return `Submitted ${Math.round(minutes / 60)}h ago`;
  return `Submitted ${Math.round(minutes / 1440)}d ago`;
}

export const toBid = (b: ServerBid): BidItem => {
  const level: BidItem['winProbability']['level'] = b.winPercent >= 60 ? 'Strong' : b.winPercent >= 45 ? 'High' : b.winPercent >= 25 ? 'Moderate' : 'Low';
  return {
    id: bidId(b.number), title: b.title, divisionScope: b.divisionScope ?? undefined, client: b.clientName, amount: Number(b.amount), dueDate: dueText(b.dueDate),
    winProbability: { percent: b.winPercent, label: `${b.winPercent}% ${level}`, level }, takeoffProgress: b.takeoffProgress,
    rfiBlocker: b.rfiBlocker ?? undefined, specValidated: b.specValidated, estimator: b.estimator ?? undefined, currency: b.currency, status: b.status,
  };
};

export const toRfi = (r: ServerRfi): RfiItem => {
  const status = RFI_STATUS[r.status];
  const name = r.assignedTo ?? 'Unassigned';
  return {
    id: rfiId(r.year, r.number), submittedTime: agoText(r.createdAt), title: r.title, description: r.description || 'No description given.', fullQuery: r.description,
    client: r.clientName, project: r.projectName,
    assignedLead: { name, initials: r.assignedTo ? name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase() : '—', role: 'Estimating Lead', avatarColor: '#172554' },
    status, statusLabel: RFI_LABEL[status], priority: r.priority.toUpperCase() as RfiPriority, csiDivision: r.csiDivision ?? undefined,
    deltaCost: Number(r.deltaCost), deltaTonnage: Number(r.deltaTonnage), resolvedNote: r.resolvedNote ?? undefined,
    linkedBidId: r.linkedBidNumber ? bidId(r.linkedBidNumber) : undefined, deltaApplied: r.deltaApplied,
  };
};

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const response = await fetch(`/api/bid-tracker${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real bids and bid RFIs, in the shapes the tracker screens already use. Without a workspace nothing is loaded. */
export function useBidTracker(workspaceId: string | null | undefined) {
  const live = useLive<TrackerData | null>(() => (workspaceId ? call<TrackerData>(workspaceId, '') : Promise.resolve(null)), [workspaceId], 30_000);
  const data = live.data;
  const bids = useMemo(() => (data?.bids ?? []).map(toBid), [data]);
  const rfis = useMemo(() => (data?.rfis ?? []).map(toRfi), [data]);

  const run = useCallback(async (fn: (id: string) => Promise<unknown>) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await fn(workspaceId);
    await live.reload();
  }, [workspaceId, live]);

  return {
    bids,
    rfis,
    summary: data?.summary ?? SUMMARY_EMPTY,
    canManage: data?.canManage ?? false,
    loading: live.loading && !data,
    error: live.error,
    reload: live.reload,
    createBid: (input: NewBidInput) => run((id) => call(id, '/bids', 'POST', input)),
    createRfi: (input: NewRfiInput) => run((id) => call(id, '/rfis', 'POST', { ...input, priority: input.priority?.toLowerCase(), linkedBidNumber: bidNumberOf(input.linkedBidId) ?? undefined, linkedBidId: undefined })),
    updateRfiStatus: (rfiDisplayId: string, status: RfiStatus, note?: string) => {
      const n = bidNumberOf(rfiDisplayId);
      return run((id) => call(id, `/rfis/${n}`, 'PATCH', { status: RFI_STATUS_SERVER[status], ...(note ? { resolvedNote: note } : {}) }));
    },
    setBidStatus: (bidDisplayId: string, status: BidItem['status']) => run((id) => call(id, `/bids/${bidNumberOf(bidDisplayId)}`, 'PATCH', { status })),
    applyRfiToBid: (rfiDisplayId: string) => run((id) => call(id, `/rfis/${bidNumberOf(rfiDisplayId)}/apply-to-bid`, 'POST', {})),
  };
}
