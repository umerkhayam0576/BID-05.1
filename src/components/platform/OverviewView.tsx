import { card, Empty, Heading, Loading, Notice, Stat, td, th, TableWrap } from './ui';
import { FeedRow } from './ActivityView';
import { money, useFeed, useStats, type PlatformStats } from './platformApi';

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

export function OverviewView({ onOpen }: { onOpen: (view: 'activity' | 'approvals' | 'companies' | 'people' | 'plans') => void }) {
  const { data: stats, error, loading } = useStats();
  const { data: feed } = useFeed();
  if (loading && !stats) return <Loading what="the platform numbers" />;
  if (!stats) return <Notice kind="error">{error || 'Could not load the platform numbers'}</Notice>;
  const { companies, users, usage, subscriptions } = stats;
  // What needs a decision or a look, in one place. Only things that actually need it are listed.
  const attention: Array<{ text: string; go: 'approvals' | 'plans' | 'companies' | 'activity' }> = [];
  if (companies.pending > 0) attention.push({ text: `${companies.pending} ${companies.pending === 1 ? 'company is' : 'companies are'} waiting for your approval`, go: 'approvals' });
  if (subscriptions.counts.past_due > 0) attention.push({ text: `${subscriptions.counts.past_due} subscription${subscriptions.counts.past_due === 1 ? ' is' : 's are'} overdue`, go: 'plans' });
  if (companies.quiet > 0) attention.push({ text: `${companies.quiet} live ${companies.quiet === 1 ? 'company has' : 'companies have'} gone quiet (nothing done for ${companies.quietDays} days)`, go: 'companies' });
  if (subscriptions.companiesWithoutPlan > 0) attention.push({ text: `${subscriptions.companiesWithoutPlan} ${subscriptions.companiesWithoutPlan === 1 ? 'company is' : 'companies are'} not on any plan`, go: 'companies' });
  if ((feed?.unread ?? 0) > 0) attention.push({ text: `${feed!.unread} new in the activity feed`, go: 'activity' });

  return (
    <div>
      <Heading title="Platform overview" note="Everything across all registered companies. These are counts and totals only; nothing from inside a company is shown here." actions={<button type="button" className="rounded-md border border-[#2d3449] px-3 py-2 text-sm text-[#dae2fd] hover:bg-[#171f33]" onClick={() => onOpen('people')}>Open the phone directory</button>} />
      {error && <div className="mb-4"><Notice kind="error">{error} (showing the last numbers that loaded)</Notice></div>}

      <section className="mb-4 rounded-xl border border-[#2d3449] bg-[#131b2e] p-4" aria-label="Needs your attention">
        <h2 className="mb-2 text-sm font-semibold text-white">Needs your attention</h2>
        {attention.length === 0 ? <p className="text-sm text-[#4edea3]">All clear. Nothing needs you right now.</p> : (
          <ul className="space-y-1.5">{attention.map((a) => (
            <li key={a.text}><button type="button" onClick={() => onOpen(a.go)} className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm text-[#ffb95f] hover:bg-[#171f33]"><span>{a.text}</span><span aria-hidden className="text-xs">Open →</span></button></li>
          ))}</ul>
        )}
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Registered companies" value={companies.total} sub={`${companies.active} live · ${companies.pending} waiting · ${companies.suspended + companies.rejected} suspended or rejected`} />
        <Stat label="New in 30 days" value={companies.registeredLast30Days} sub={`${companies.registeredLast7Days} in the last 7 days`} />
        <Stat label="People with an account" value={users.total} sub={`${users.registeredLast30Days} new in 30 days · ${users.twoStepOn} use two-step sign-in`} />
        <Stat label="Platform staff" value={users.platformStaff} sub="Hold a platform role" />
        <Stat label="Clients" value={usage.clientLogins} sub={`with a portal login · ${usage.clientRecords} client records held by companies`} />
        <Revenue stats={stats} />
        <Stat label="Paying companies" value={subscriptions.payingCompanies} tone="good" sub={`of ${companies.total} registered · ${subscriptions.counts.trialing} on trial · ${subscriptions.counts.past_due} overdue · ${subscriptions.counts.cancelled} cancelled`} />
        <Stat label="Gone quiet" value={companies.quiet} tone={companies.quiet > 0 ? 'warn' : undefined} sub={`Live companies with nothing done for ${companies.quietDays} days`} />
        <Stat label="Without a plan" value={subscriptions.companiesWithoutPlan} tone={subscriptions.companiesWithoutPlan > 0 ? 'warn' : undefined} sub="Companies not on any plan" />
        <Stat label="Usage across companies" value={usage.projects} sub={`projects · ${usage.staffSeats} staff seats · ${usage.clientLogins} client logins · ${usage.clientRecords} client records`} />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Weekly title="Companies registered" rows={stats.signups.companies} />
        <Weekly title="People signed up" rows={stats.signups.users} />
      </div>


      <h2 className="mb-2 mt-6 text-sm font-semibold text-white">Companies by plan</h2>
      {subscriptions.byPlan.length === 0 ? <Empty>No plans yet. Create one under Plans &amp; revenue.</Empty> : (
        <TableWrap>
          <thead><tr><th className={th}>Plan</th><th className={th}>Price</th><th className={th}>Paying</th><th className={th}>On trial</th><th className={th}>Overdue</th><th className={th}>Cancelled</th><th className={th}>Per month</th></tr></thead>
          <tbody>{subscriptions.byPlan.map((p) => (
            <tr key={p.planId} className="border-t border-[#2d3449]">
              <td className={td}>{p.name}{p.planStatus === 'retired' && <span className="ml-2 text-xs text-[#86948a]">retired</span>}</td>
              <td className={td}>{money(p.price, p.currency)}<span className="text-xs text-[#86948a]"> / {p.interval}</span></td>
              <td className={td}>{p.active}</td><td className={td}>{p.trialing}</td><td className={td}>{p.pastDue}</td><td className={td}>{p.cancelled}</td>
              <td className={td}>{p.monthly.length === 0 ? <span className="text-[#86948a]">—</span> : p.monthly.map((m) => <div key={m.currency}>{money(m.amount, m.currency)}</div>)}</td>
            </tr>))}
          </tbody>
        </TableWrap>
      )}

      <div className="mb-2 mt-6 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white">Latest activity</h2>
        <button type="button" className="text-xs text-[#4edea3] underline-offset-2 hover:underline" onClick={() => onOpen('activity')}>See all{feed && feed.unread > 0 ? ` (${feed.unread} new)` : ''} →</button>
      </div>
      {!feed || feed.events.length === 0 ? <Empty>Nothing yet. New companies and people appear here as they happen.</Empty> : (
        <ul className={`${card} divide-y divide-[#2d3449] overflow-hidden`}>{feed.events.slice(0, 5).map((e) => <FeedRow key={e.id} event={e} />)}</ul>
      )}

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
