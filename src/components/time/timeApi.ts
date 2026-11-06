import { useCallback, useMemo } from 'react';
import { useLive } from '../employee/live/liveApi';

interface ServerEntry {
  id: string; userId: string; projectId: string; projectName: string | null; status: string; startedAt: string;
  accumulatedSeconds: number; elapsedSeconds: number; approvalStatus: 'open' | 'submitted' | 'approved' | 'rejected'; billable: boolean; note: string | null;
}
interface Member { userId: string; email: string; displayName: string | null }

/** One person's time on one project in one week, split by billable or not: a row of the weekly timesheet. */
export interface Timesheet {
  key: string;
  userId: string;
  person: string;
  project: string;
  weekStart: string;
  /** Hours Monday to Friday (index 0 = Monday). Weekend time counts in the total only. */
  days: number[];
  total: number;
  billable: boolean;
  status: 'Open' | 'Submitted' | 'Approved' | 'Returned';
  entryIds: string[];
  submittedIds: string[];
}

const weekStartOf = (iso: string) => {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
};
const round = (n: number) => Math.round(n * 100) / 100;

async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

/** The company's real tracked time grouped into weekly timesheets. A manager sees everyone; anyone else sees their own. Without a workspace nothing is loaded. */
export function useTimesheets(workspaceId: string | null | undefined, myUserId: string) {
  const live = useLive<{ entries: ServerEntry[]; names: Record<string, string>; everyone: boolean } | null>(async () => {
    if (!workspaceId) return null;
    const id = encodeURIComponent(workspaceId);
    let everyone = true;
    const list = await call<{ entries: ServerEntry[] }>(`/api/time/entries?workspaceId=${id}&userId=all`).catch(() => { everyone = false; return call<{ entries: ServerEntry[] }>(`/api/time/entries?workspaceId=${id}`); });
    const members = await call<{ members: Member[] }>(`/api/entities/${id}/members`).catch(() => ({ members: [] as Member[] }));
    return { entries: list.entries, names: Object.fromEntries(members.members.map((m) => [m.userId, m.displayName ?? m.email])), everyone };
  }, [workspaceId], 30_000);

  const sheets = useMemo<Timesheet[]>(() => {
    const groups = new Map<string, Timesheet>();
    for (const e of (live.data?.entries ?? []).filter((x) => x.status === 'stopped')) {
      const weekStart = weekStartOf(e.startedAt);
      const key = `${e.userId}|${e.projectId}|${weekStart}|${e.billable}`;
      const hours = e.accumulatedSeconds / 3600;
      const day = (new Date(e.startedAt).getUTCDay() + 6) % 7;
      let g = groups.get(key);
      if (!g) {
        g = { key, userId: e.userId, person: e.userId === myUserId ? 'You' : (live.data?.names[e.userId] ?? 'A team member'), project: e.projectName ?? 'No project', weekStart, days: [0, 0, 0, 0, 0], total: 0, billable: e.billable, status: 'Open', entryIds: [], submittedIds: [] };
        groups.set(key, g);
      }
      if (day < 5) g.days[day] = round(g.days[day] + hours);
      g.total = round(g.total + hours);
      g.entryIds.push(e.id);
      if (e.approvalStatus === 'submitted') g.submittedIds.push(e.id);
    }
    for (const g of groups.values()) {
      const states = (live.data?.entries ?? []).filter((x) => g.entryIds.includes(x.id)).map((x) => x.approvalStatus);
      g.status = states.includes('rejected') ? 'Returned' : states.includes('submitted') ? 'Submitted' : states.every((s) => s === 'approved') ? 'Approved' : 'Open';
    }
    return [...groups.values()].sort((a, b) => b.weekStart.localeCompare(a.weekStart) || a.person.localeCompare(b.person));
  }, [live.data, myUserId]);

  const review = useCallback(async (entryId: string, decision: 'approved' | 'rejected', note?: string) => {
    if (!workspaceId) throw new Error('Open a company workspace first');
    await call(`/api/time/entries/${entryId}/review`, 'POST', { workspaceId, decision, ...(note ? { note } : {}) });
  }, [workspaceId]);

  return { sheets, everyone: live.data?.everyone ?? false, loading: live.loading && !live.data, error: live.error, reload: live.reload, review };
}
