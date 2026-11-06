import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useGuarded } from '../components/StepUp'
import { fmtMoney } from '../core/home'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Loan { id: string; currency: string; loanNumber: string; borrowerName: string; principalAmount: string; currentBalance: string; status: string; nextPaymentDue: string | null }
interface Installment { id: string; sequence: number; dueDate: string; totalDue: string; status: string; overdue: boolean; outstanding: string }
interface Application { id: string; currency: string; applicantName: string; requestedAmount: string; requestedTermMonths: number | null; status: string; metadata: { approvalRequestId?: string; disbursementAccountId?: string } | null }
interface Account { id: string; name: string; currency: string; status?: string }
interface Advance { id: string; employeeName: string; amount: string; currency: string; installments: number; installmentAmount: string; reason: string; status: string; outstanding: string }
interface Lending { loans: Loan[]; canFinance: boolean; applications: Application[]; accounts: Account[]; advances: Advance[]; canDisburse: boolean; allAdvances: boolean }

const tone = (s: string) => (s === 'active' || s === 'repaid' || s === 'paid' ? 'ok' : s === 'defaulted' || s === 'rejected' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

/** Money lent by the company: loans with their repayment schedules, loan applications waiting for a payout account, and staff salary advances. */
export default function LendingScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const [pick, setPick] = useState<Record<string, string>>({})
  const [schedule, setSchedule] = useState<{ loan: Loan; installments: Installment[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Lending | null> => {
    if (!id) return null
    const q = { workspaceId: id }
    // Finance people see every loan and application; everyone else sees only the loans they hold.
    const finance = await Promise.all([
      api.get<Loan[]>('/api/finance/company/loans', q),
      api.get<Application[]>('/api/finance/company/loan-applications', q),
      api.get<Account[]>('/api/finance/company/accounts', q),
    ]).catch(() => null)
    const mine = finance ? null : await api.get<{ loans: Array<{ loan: Loan }> }>('/api/loans/mine', q).catch(() => ({ loans: [] }))
    const meta = await api.get<{ canSeeAll: boolean; canDisburse: boolean; accounts: Account[] }>('/api/workspace/hr/advances/meta', q).catch(() => null)
    const adv = await api.get<{ advances: Advance[] }>('/api/workspace/hr/advances', meta?.canSeeAll ? { ...q, scope: 'all' } : q).catch(() => ({ advances: [] }))
    return {
      loans: finance ? finance[0] : (mine?.loans ?? []).map((m) => m.loan), canFinance: !!finance,
      applications: (finance?.[1] ?? []).filter((a) => a.status === 'pending' && a.metadata?.approvalRequestId),
      accounts: (meta?.accounts?.length ? meta.accounts : (finance?.[2] ?? [])).filter((a) => a.status === undefined || a.status === 'active'),
      advances: adv.advances, canDisburse: !!meta?.canDisburse, allAdvances: !!meta?.canSeeAll,
    }
  }, [id], ['finance', 'approvals', 'people'])
  const d = data.data

  const act = async (run: () => Promise<unknown>, done: string) => {
    setError(null); setMessage(null)
    try { await guard(run); setMessage(done); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const openSchedule = async (loan: Loan) => {
    setError(null)
    try { const s = await api.get<{ installments: Installment[] }>(`/api/loans/${loan.id}/schedule`, { workspaceId: id! }); setSchedule({ loan, installments: s.installments }) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the schedule') }
  }
  const accountsFor = (currency: string) => (d?.accounts ?? []).filter((a) => a.currency === currency)
  const chooser = (key: string, currency: string) => (
    <Row style={{ flexWrap: 'wrap' }}>{accountsFor(currency).map((a) => <Button key={a.id} title={a.name} kind={pick[key] === a.id ? 'primary' : 'secondary'} onPress={() => setPick({ ...pick, [key]: a.id })} />)}</Row>
  )

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Company loans and salary advances">Loans and advances</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {d.applications.length > 0 ? <Heading>Approved, waiting for payout</Heading> : null}
          {d.applications.map((a) => (
            <Card key={a.id}>
              <Body>{a.applicantName}: {fmtMoney(a.requestedAmount, a.currency)}{a.requestedTermMonths ? ` over ${a.requestedTermMonths} months` : ''}</Body>
              {a.metadata?.disbursementAccountId ? <Body muted small>Account chosen. It is paid out once the approval is complete and the account has enough money.</Body> : (
                <>
                  <Body muted small>Pay out from</Body>
                  {chooser(a.id, a.currency)}
                  <Button title="Set account" disabled={!pick[a.id]} onPress={() => void act(() => api.request(`/api/loans/applications/${a.id}/account`, { method: 'PUT', body: { workspaceId: id, accountId: pick[a.id] } }), 'Account saved.')} />
                </>
              )}
            </Card>
          ))}
          <Heading>{d.canFinance ? 'All company loans' : 'My loans'}</Heading>
          {d.loans.length === 0 ? <Empty>No loans.</Empty> : null}
          {d.loans.map((l) => (
            <Card key={l.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{l.loanNumber}{d.canFinance ? ` · ${l.borrowerName}` : ''}</Body><Chip tone={tone(l.status)}>{l.status}</Chip></Row>
              <Text style={{ color: colors.text, fontSize: 20, fontWeight: '800' }}>{fmtMoney(l.currentBalance, l.currency)}</Text>
              <Body muted small>of {fmtMoney(l.principalAmount, l.currency)}{l.nextPaymentDue ? ` · next payment ${l.nextPaymentDue}` : ''}</Body>
              <Button title="Repayment schedule" kind="secondary" onPress={() => void openSchedule(l)} />
              {schedule?.loan.id === l.id ? (
                <>
                  {schedule.installments.length === 0 ? <Body muted small>No schedule yet.</Body> : null}
                  {schedule.installments.map((i) => <Row key={i.id} style={{ justifyContent: 'space-between' }}><Body muted small>{i.sequence}. {i.dueDate}</Body><Text style={{ color: i.overdue ? colors.danger : colors.text }}>{fmtMoney(i.totalDue, l.currency)} · {i.overdue ? 'overdue' : i.status}</Text></Row>)}
                  <Button title="Close schedule" kind="secondary" onPress={() => setSchedule(null)} />
                </>
              ) : null}
            </Card>
          ))}
          <Heading>{d.allAdvances ? 'Salary advances' : 'My salary advances'}</Heading>
          {d.advances.length === 0 ? <Empty>No advances.</Empty> : null}
          {d.advances.map((a) => (
            <Card key={a.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{d.allAdvances ? `${a.employeeName}: ` : ''}{fmtMoney(a.amount, a.currency)}</Body><Chip tone={tone(a.status)}>{a.status.replace(/_/g, ' ')}</Chip></Row>
              <Body muted small>{a.installments} × {fmtMoney(a.installmentAmount, a.currency)} · {a.reason}</Body>
              {a.status === 'disbursed' ? <Body muted small>Still owed: {fmtMoney(a.outstanding, a.currency)}</Body> : null}
              {a.status === 'approved' && d.canDisburse ? (
                accountsFor(a.currency).length === 0 ? <Body muted small>You need an active {a.currency} company account to pay this out.</Body> : (
                  <>
                    <Body muted small>Pay out from</Body>
                    {chooser(a.id, a.currency)}
                    <Button title="Record payout" disabled={!pick[a.id]} onPress={() => void act(() => api.post(`/api/workspace/hr/advances/${a.id}/disburse`, { workspaceId: id, accountId: pick[a.id] }), 'Payout recorded.')} />
                  </>
                )
              ) : null}
            </Card>
          ))}
        </>
      ) : null}
      {prompt}
    </Screen>
  )
}
