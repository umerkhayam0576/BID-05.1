import { useState } from 'react'
import type { ReactNode } from 'react'
import { useLive } from '../employee/live/liveApi'
import { projectsApi } from '../projects/projectsApi'
import { RfisPanel, rfiApi } from '../projects/RfisPanel'
import { ContractsPanel, contractApi } from '../projects/ContractsPanel'
import type { ContractList } from '../projects/ContractsPanel'
import type { RfiList } from '../projects/RfisPanel'
import { OwnerProjectOps } from '../projects/OwnerProjectOps'
import { OwnerSalesHub } from '../employee/live/OwnerSalesHub'
import { ExpenseClaimsPanel } from '../wealth/ExpenseClaimsPanel'
import { AdvancesPanel } from '../wealth/AdvancesPanel'
import { LoansPanel } from '../wealth/LoansPanel'
import { PaymentFeedsPanel } from '../wealth/PaymentFeedsPanel'
import { FinanceGovernancePanel } from '../wealth/FinanceGovernancePanel'
import { PartnersPanel } from '../wealth/PartnersPanel'
import { ApprovalsPanel } from '../wealth/ApprovalsPanel'
import { ServicesCatalogPanel } from '../wealth/ServicesCatalogPanel'
import { WorkspaceEmployeeDirectory } from '../wealth/WorkspaceEmployeeDirectory'
import { WorkspaceHrTimeManagement } from '../wealth/WorkspaceHrTimeManagement'
import { WorkspacePayrollDrafts } from '../wealth/WorkspacePayrollDrafts'

interface ProjectRow {
  id: string; name: string; projectNumber: string | null; status: string; dueDate: string | null; progressPercent: number
  tasks: { total: number; open: number; done: number }; deliverables: { total: number; accepted: number; open: number }
}
interface Deadline { projectId: string; state: string; text?: string }

type StudioTab = 'overview' | 'projects' | 'rfis' | 'contracts' | 'sales' | 'expenses' | 'loans' | 'money' | 'ledger' | 'people' | 'payroll' | 'partners' | 'approvals' | 'services'
const MENU: Array<{ id: StudioTab; label: string; group: string }> = [
  { id: 'overview', label: 'Needs attention', group: 'Today' },
  { id: 'projects', label: 'Projects & deliverables', group: 'Delivery' },
  { id: 'rfis', label: 'RFIs & client questions', group: 'Delivery' },
  { id: 'services', label: 'Services & templates', group: 'Delivery' },
  { id: 'sales', label: 'Clients & sales', group: 'Sales' },
  { id: 'contracts', label: 'Contracts', group: 'Sales' },
  { id: 'expenses', label: 'Expenses & advances', group: 'Money' },
  { id: 'loans', label: 'Loans & repayments', group: 'Money' },
  { id: 'money', label: 'Payments & bank feeds', group: 'Money' },
  { id: 'ledger', label: 'Budgets & ledger', group: 'Money' },
  { id: 'partners', label: 'Partners', group: 'Money' },
  { id: 'people', label: 'People & time', group: 'Team' },
  { id: 'payroll', label: 'Payroll', group: 'Team' },
  { id: 'approvals', label: 'Approvals & audit', group: 'Control' },
]

const card = 'rounded-lg border border-[#2b3851] bg-[#131b2e] p-4'

function Overview({ workspaceId, go }: { workspaceId: string; go: (tab: StudioTab) => void }) {
  const projects = useLive(() => projectsApi<{ projects: ProjectRow[] }>(workspaceId, ''), [workspaceId], 30_000)
  const deadlines = useLive(() => projectsApi<{ deadlines: Deadline[] }>(workspaceId, '/deadlines'), [workspaceId], 60_000)
  const rfis = useLive(() => rfiApi<RfiList>(workspaceId, ''), [workspaceId], 30_000)
  const approvals = useLive(async () => {
    const r = await fetch(`/api/approvals/requests?workspaceId=${encodeURIComponent(workspaceId)}&scope=inbox`, { credentials: 'include' })
    return r.ok ? ((await r.json()) as { requests: unknown[] }).requests.length : 0
  }, [workspaceId], 60_000)

  const contracts = useLive(() => contractApi<ContractList>(workspaceId, '').catch(() => ({ contracts: [], next: {} } as ContractList)), [workspaceId], 120_000)
  const state = new Map((deadlines.data?.deadlines ?? []).map((d) => [d.projectId, d]))
  const list = projects.data?.projects ?? []
  const active = list.filter((p) => !['completed', 'cancelled', 'archived'].includes(p.status))
  const late = active.filter((p) => /overdue|late/i.test(state.get(p.id)?.state ?? ''))
  const openDeliverables = active.reduce((sum, p) => sum + (p.deliverables?.open ?? 0), 0)
  const openTasks = active.reduce((sum, p) => sum + (p.tasks?.open ?? 0), 0)
  const attentionContracts = (contracts.data?.contracts ?? []).filter((c) => c.pastEnd || c.endingSoon)
  const needing = (rfis.data?.rfis ?? []).filter((r) => r.needsMyResponse)

  const tile = (label: string, value: number, tab: StudioTab, warn = false) => (
    <button type="button" onClick={() => go(tab)} className={`${card} text-left hover:border-[#4edea3]/60`}>
      <div className={`text-2xl font-bold ${warn && value > 0 ? 'text-[#ffb4ab]' : 'text-white'}`}>{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-[#9aa7c0]">{label}</div>
    </button>
  )

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {tile('Active projects', active.length, 'projects')}
        {tile('Late projects', late.length, 'projects', true)}
        {tile('Deliverables to do', openDeliverables, 'projects')}
        {tile('RFIs waiting on you', needing.length, 'rfis', true)}
        {tile('Approvals waiting on you', approvals.data ?? 0, 'approvals', true)}
        {tile('Contracts ending or past end', attentionContracts.length, 'contracts', true)}
      </div>
      <p className="text-[11px] text-[#9aa7c0]">{openTasks} open task{openTasks === 1 ? '' : 's'} across active projects. This page reads the company&apos;s real records and refreshes by itself.</p>

      <section className={card} aria-label="RFIs that need a response">
        <h3 className="mb-2 text-sm font-semibold text-white">RFIs that need a response</h3>
        {needing.length === 0 ? <p className="text-xs text-[#9aa7c0]">Nothing is waiting on you.</p> : (
          <ul className="space-y-2">
            {needing.slice(0, 8).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#dae2fd]"><strong>{r.projectName}</strong> · RFI {r.number}: {r.subject}</span>
                <span className={r.overdue ? 'text-[#ffb4ab]' : 'text-[#9aa7c0]'}>{r.dueDate ? `respond by ${r.dueDate}${r.overdue ? ' (overdue)' : ''}` : 'no date set'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={card} aria-label="Projects in delivery">
        <h3 className="mb-2 text-sm font-semibold text-white">Projects in delivery</h3>
        {projects.loading && !projects.data ? <p className="text-xs text-[#9aa7c0]">Loading…</p> : active.length === 0 ? (
          <p className="text-xs text-[#9aa7c0]">No active projects yet. Create one under Projects &amp; deliverables and the work your team does shows up here by itself.</p>
        ) : (
          <ul className="divide-y divide-[#2b3851]">
            {active.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-xs">
                <div className="min-w-0"><div className="font-semibold text-white">{p.name}</div><div className="text-[#9aa7c0]">{state.get(p.id)?.text ?? (p.dueDate ? `due ${p.dueDate}` : 'no due date')}</div></div>
                <div className="flex items-center gap-4 text-[#bbcabf]">
                  <span>{p.deliverables?.open ?? 0} deliverable{(p.deliverables?.open ?? 0) === 1 ? '' : 's'} to do</span>
                  <span>{p.tasks?.open ?? 0} open task{(p.tasks?.open ?? 0) === 1 ? '' : 's'}</span>
                  <span className="font-mono text-[#4edea3]">{p.progressPercent}%</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/**
 * The Studio for a real company: one place with every working area, all reading and writing the company's real, shared, permissioned records.
 * Nothing here is sample data. (The demo company keeps the separate sample Studio.)
 */
export function LiveStudio({ workspaceId, companyName, industryLabel, onExit }: { workspaceId: string; companyName: string; industryLabel?: string | null; onExit: () => void }) {
  const [tab, setTab] = useState<StudioTab>('overview')
  const body: Record<StudioTab, ReactNode> = {
    overview: <Overview workspaceId={workspaceId} go={setTab} />,
    projects: <OwnerProjectOps workspaceId={workspaceId} />,
    rfis: <RfisPanel workspaceId={workspaceId} />,
    services: <ServicesCatalogPanel workspaceId={workspaceId} />,
    sales: <OwnerSalesHub workspaceId={workspaceId} />,
    contracts: <ContractsPanel workspaceId={workspaceId} />,
    expenses: <div className="space-y-8"><ExpenseClaimsPanel workspaceId={workspaceId} /><AdvancesPanel workspaceId={workspaceId} /></div>,
    loans: <LoansPanel workspaceId={workspaceId} />,
    money: <PaymentFeedsPanel workspaceId={workspaceId} />,
    ledger: <FinanceGovernancePanel workspaceId={workspaceId} />,
    partners: <PartnersPanel workspaceId={workspaceId} />,
    people: <div className="space-y-8"><WorkspaceEmployeeDirectory workspaceId={workspaceId} /><WorkspaceHrTimeManagement workspaceId={workspaceId} /></div>,
    payroll: <WorkspacePayrollDrafts workspaceId={workspaceId} />,
    approvals: <ApprovalsPanel workspaceId={workspaceId} />,
  }
  const groups = Array.from(new Set(MENU.map((m) => m.group)))
  return (
    <div className="flex min-h-screen flex-col bg-[#0b1326] text-[#dae2fd]" data-testid="live-studio">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2b3851] px-4 py-3 sm:px-6">
        <div>
          <div className="text-sm font-bold text-white">{companyName} · Studio</div>
          <div className="text-[11px] text-[#9aa7c0]">{industryLabel ? `${industryLabel} · ` : ''}<span className="font-semibold text-[#4edea3]">Live company records</span></div>
        </div>
        <button type="button" onClick={onExit} className="rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-[#dae2fd] hover:border-[#4edea3]/60">Back to the company</button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav aria-label="Studio menu" className="shrink-0 space-y-4 border-b border-[#2b3851] p-3 md:w-60 md:border-b-0 md:border-r">
          {groups.map((group) => (
            <div key={group}>
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#667085]">{group}</div>
              {MENU.filter((m) => m.group === group).map((m) => (
                <button key={m.id} type="button" onClick={() => setTab(m.id)} aria-current={tab === m.id ? 'page' : undefined}
                  className={`block w-full rounded-md px-2 py-1.5 text-left text-xs ${tab === m.id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3]' : 'text-[#bbcabf] hover:bg-[#131b2e]'}`}>{m.label}</button>
              ))}
            </div>
          ))}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">{body[tab]}</main>
      </div>
    </div>
  )
}
