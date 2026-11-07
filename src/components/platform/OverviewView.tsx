import { card, Empty, Heading, Loading, Notice, Stat, td, th, TableWrap } from './ui';
import { money, useStats, type PlatformStats } from './platformApi';

/** Weekly sign-ups as plain bars with the number on each, so nothing depends on colour or hover. */
function Weekly({ title, rows }: { title: string; rows: Array<{ week: string; count: number }> }) {
  const peak = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className={`${card} p-4`}>
      <div className="mb-3 text-sm font-semibold text-white">{title}</div>
      <div className="flex h-28 items-end gap-2" role="img" aria-label={`${title}: ${rows.map((r) => `${r.week} ${r.count}`).join(', ')}`}>
        {rows.map((r) => (
          <div key={r.week} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <span className="text-[10px] font-mono text-[#dae2fd]">{r.count}</span>
            <div className="w-full rounded-t bg-[#4edea3]" style={{ height: `${Math.max(r.count ? 6 : 2, (r.count / peak) * 80)}%`, opacity: r.count ? 1 : 0.25 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-2">{rows.map((r) => <span key={r.week} className="flex-1 text-center text-[9px] font-mono text-[#86948a]">{r.week.slice(5)}</span>)}</div>
      <div className="mt-2 text-[11px] text-[#86948a]">Week starting (month-day). The last 8 weeks.</div>
    </div>
  );
}

function Revenue({ stats }: { stats: PlatformStats }) {
  const rows = stats.subscriptions.revenue;
  if (rows.length === 0) return <Stat label="Monthly subscription revenue" value="—" sub="No company is on a paid plan yet. Set one up under Plans." />;
  return <>{rows.map((r) => (
    <Stat key={r.currency} label={`Monthly revenue (${r.currency})`} value={money(r.monthlyRecurring, r.currency)} tone="good"
      sub={<>About {money(r.yearlyRecurring, r.currency)} a year{Number(r.pastDueMonthly) > 0 ? <> · <span className="text-[#ffb95f]">{money(r.pastDueMonthly, r.currency)} a month is overdue</span></> : null}</>} />
  ))}</>;
}

export function OverviewView({ onOpen }: { onOpen: (view: 'approvals' | 'companies' | 'people' | 'plans') => void }) {
  const { data: stats, error, loading } = useStats();
  if (loading && !stats) return <Loading what="the platform numbers" />;
  if (!stats) return <Notice kind="error">{error || 'Could not load the platform numbers'}</Notice>;
  const { companies, users, usage, subscriptions } = stats;

  return (
    <div>
      <Heading title="Platform overview" note="Everything across all registered companies. These are counts and totals only; nothing from inside a company is shown here." />
      {error && <div className="mb-4"><Notice kind="error">{error} (showing the last numbers that loaded)</Notice></div>}

      {companies.pending > 0 && (
        <button type="button" onClick={() => onOpen('approvals')} className="mb-4 flex w-full items-center justify-between rounded-xl border border-[#ffb95f]/50 bg-[#ffb95f]/10 px-4 py-3 text-left text-sm text-[#ffb95f] hover:bg-[#ffb95f]/15">
          <span><strong>{companies.pending}</strong> {companies.pending === 1 ? 'company is' : 'companies are'} waiting for your approval</span>
          <span aria-hidden>Review →</span>
        </button>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Registered companies" value={companies.total} sub={`${companies.active} live · ${companies.pending} waiting · ${companies.suspended + companies.rejected} suspended or rejected`} />
        <Stat label="New in 30 days" value={companies.registeredLast30Days} sub={`${companies.registeredLast7Days} in the last 7 days`} />
        <Stat label="People with an account" value={users.total} sub={`${users.registeredLast30Days} new in 30 days · ${users.twoStepOn} use two-step sign-in`} />
        <Stat label="Platform staff" value={users.platformStaff} sub="Hold a platform role" />
        <Revenue stats={stats} />
        <Stat label="Subscriptions" value={subscriptions.counts.active} sub={`${subscriptions.counts.trialing} on trial · ${subscriptions.counts.past_due} overdue · ${subscriptions.counts.cancelled} cancelled`} />
        <Stat label="Without a plan" value={subscriptions.companiesWithoutPlan} tone={subscriptions.companiesWithoutPlan > 0 ? 'warn' : undefined} sub="Companies not on any plan" />
        <Stat label="Usage across companies" value={usage.projects} sub={`projects · ${usage.staffSeats} staff seats · ${usage.clientLogins} client logins · ${usage.clientRecords} client records`} />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Weekly title="Companies registered" rows={stats.signups.companies} />
        <Weekly title="People signed up" rows={stats.signups.users} />
      </div>

      <h2 className="mb-2 mt-6 text-sm font-semibold text-white">What companies invoiced and collected from their own clients</h2>
      {stats.companyMoney.length === 0 ? <Empty>No company has issued an invoice yet.</Empty> : (
        <TableWrap>
          <thead><tr><th className={th}>Currency</th><th className={th}>Invoiced</th><th className={th}>Collected</th><th className={th}>Still owed</th></tr></thead>
          <tbody>{stats.companyMoney.map((m) => (
            <tr key={m.currency} className="border-t border-[#2d3449]">
              <td className={td}>{m.currency}</td><td className={td}>{money(m.invoiced, m.currency)}</td><td className={td}>{money(m.collected, m.currency)}</td><td className={td}>{money(m.outstanding, m.currency)}</td>
            </tr>))}
          </tbody>
        </TableWrap>
      )}
      <p className="mt-2 text-xs text-[#86948a]">Each currency is shown on its own and never added to another. Drafts and cancelled invoices are left out.</p>
    </div>
  );
}
