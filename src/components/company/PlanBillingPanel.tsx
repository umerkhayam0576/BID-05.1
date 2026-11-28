import { useLive } from '../employee/live/liveApi';

type State = 'none' | 'ok' | 'near' | 'full' | 'over';
interface Billing {
  plan: { name: string; status: string; price: string; currency: string; interval: 'month' | 'year'; startedOn: string; trialEndsOn: string | null; renewsOn: string | null } | null;
  usage: { seats: { used: number; waiting: number; limit: number | null; state: State }; storage: { usedBytes: number; fileCount: number; limitBytes: number; fromPlan: boolean; state: State }; limitsEnforced: boolean } | null;
  invoices: Array<{ id: string; number: string; plan: string; periodStart: string; periodEnd: string; amount: string; currency: string; status: 'open' | 'paid'; issuedOn: string; dueOn: string; paidOn: string | null; overdue: boolean }>;
  owed: Array<{ currency: string; amount: string }>;
  overdueCount: number;
  howToPay: string;
}

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const TONE: Record<State, string> = { none: 'bg-[#2d3449]', ok: 'bg-[#4edea3]', near: 'bg-[#ffb95f]', full: 'bg-[#ffb95f]', over: 'bg-[#ffb4ab]' };
const card = 'rounded-xl border border-[#222a3d] bg-[#0f172a]';

async function fetchBilling(workspaceId: string): Promise<Billing> {
  const response = await fetch(`/api/billing?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error((payload && payload.error) || `Request failed (${response.status})`);
  return payload as Billing;
}

function Bar({ used, limit, state }: { used: number; limit: number | null; state: State }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-[#2d3449]" role="img" aria-label={`${pct}% used`}><div className={`h-full ${TONE[state]}`} style={{ width: `${pct}%` }} /></div>;
}

/** The company's plan with Refay Management, how much of it is used, and the invoices it has been sent. For owners and admins only. */
export function PlanBillingPanel({ workspaceId }: { workspaceId: string }) {
  const { data, error, loading } = useLive(() => fetchBilling(workspaceId), [workspaceId], 120_000);
  if (loading && !data) return <p className="text-sm text-[#86948a]">Loading your plan…</p>;
  if (!data) return <p role="alert" className="text-sm text-[#ffb4ab]">{error || 'Could not load your plan.'}</p>;
  const { plan, usage } = data;
  return (
    <section className="space-y-5 rounded-xl border border-[#222a3d] bg-[#0f172a] p-5" aria-label="Plan and billing">
      <div>
        <h2 className="text-lg font-bold text-[#dae2fd]">Plan &amp; billing</h2>
        <p className="mt-1 text-sm text-[#86948a]">Your plan with Refay Management, how much of it you use, and your invoices.</p>
      </div>

      {data.overdueCount > 0 && <p role="alert" className="rounded-md border border-[#93000a] bg-[#93000a]/20 px-3 py-2 text-sm text-[#ffb4ab]">{data.overdueCount} invoice{data.overdueCount === 1 ? ' is' : 's are'} overdue. Please pay as shown below.</p>}

      {!plan ? <p className="rounded-lg border border-dashed border-[#334155] p-4 text-sm text-[#86948a]">Your company is not on a plan yet. Refay Management will set one up and invoices will appear here.</p> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className={`${card} p-4`}>
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Your plan</div>
            <div className="mt-1 text-xl font-semibold text-white">{plan.name}</div>
            <div className="text-sm text-[#dae2fd]">{plan.price} {plan.currency} per {plan.interval}</div>
            <div className="mt-2 text-xs text-[#86948a]">
              {plan.status === 'trialing' ? `Free trial${plan.trialEndsOn ? ` until ${plan.trialEndsOn}` : ''}` : plan.status === 'past_due' ? 'Payment is overdue' : plan.status === 'cancelled' ? 'Ended' : 'Active'}
              {plan.renewsOn ? ` · next period starts ${plan.renewsOn}` : ''}
            </div>
          </div>
          {usage && (
            <div className={`${card} space-y-3 p-4`}>
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">What you use</div>
              <div>
                <div className="text-sm text-[#dae2fd]">Employees: {usage.seats.used}{usage.seats.limit ? ` of ${usage.seats.limit}` : ''}{usage.seats.waiting ? <span className="text-xs text-[#86948a]"> (+{usage.seats.waiting} invited)</span> : null}</div>
                {usage.seats.limit ? <Bar used={usage.seats.used} limit={usage.seats.limit} state={usage.seats.state} /> : <div className="text-xs text-[#86948a]">No limit on your plan</div>}
                {usage.limitsEnforced && usage.seats.limit && usage.seats.used + usage.seats.waiting >= usage.seats.limit && <div className="mt-1 text-xs text-[#ffb95f]">All seats are used: you cannot invite more employees until you move to a larger plan.</div>}
              </div>
              <div>
                <div className="text-sm text-[#dae2fd]">Stored files: {size(usage.storage.usedBytes)} of {size(usage.storage.limitBytes)}</div>
                <Bar used={usage.storage.usedBytes} limit={usage.storage.limitBytes} state={usage.storage.state} />
              </div>
            </div>
          )}
        </div>
      )}

      <div>
        <h3 className="mb-2 text-sm font-semibold text-white">Invoices{data.owed.length > 0 && <span className="ml-2 font-normal text-[#ffb95f]">Owed now: {data.owed.map((o) => `${o.amount} ${o.currency}`).join(' · ')}</span>}</h3>
        {data.invoices.length === 0 ? <p className="rounded-lg border border-dashed border-[#334155] p-4 text-sm text-[#86948a]">No invoices yet.</p> : (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]"><tr><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Period</th><th className="px-3 py-2">Amount</th><th className="px-3 py-2">Due</th><th className="px-3 py-2">State</th><th className="px-3 py-2" /></tr></thead>
              <tbody className="divide-y divide-[#222a3d]">
                {data.invoices.map((i) => (
                  <tr key={i.id}>
                    <td className="px-3 py-2 font-mono text-xs text-white">{i.number}</td>
                    <td className="px-3 py-2 text-xs text-[#86948a]">{i.periodStart} to {i.periodEnd}</td>
                    <td className="px-3 py-2 text-[#dae2fd]">{i.amount} {i.currency}</td>
                    <td className="px-3 py-2 text-xs text-[#dae2fd]">{i.dueOn}</td>
                    <td className="px-3 py-2 text-xs">{i.status === 'paid' ? <span className="text-[#4edea3]">Paid {i.paidOn}</span> : i.overdue ? <span className="text-[#ffb4ab]">Overdue</span> : <span className="text-[#ffb95f]">Open</span>}</td>
                    <td className="px-3 py-2 text-right"><a className="text-xs text-[#4edea3] underline-offset-2 hover:underline" href={`/api/billing/invoices/${i.id}/pdf?workspaceId=${encodeURIComponent(workspaceId)}`} download>PDF</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data.howToPay && (
        <div className={`${card} p-4`}>
          <h3 className="text-sm font-semibold text-white">How to pay</h3>
          <p className="mt-1 whitespace-pre-line text-sm text-[#dae2fd]">{data.howToPay}</p>
          <p className="mt-2 text-xs text-[#86948a]">Use the invoice number as your payment reference. Refay Management marks the invoice paid once it has been received.</p>
        </div>
      )}
    </section>
  );
}
