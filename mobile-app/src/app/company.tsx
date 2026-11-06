import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useGuarded } from '../components/StepUp'
import { fmtMoney } from '../core/home'
import { isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Dashboard {
  year: number
  company: { name: string; legalStructure: string; country: string | null; currency: string }
  you: { ownershipPercent: string; profitSharePercent: string }
  can: { seeMoney: boolean; seeOwners: boolean; govern: boolean }
  valuation: { amount: string; currency: string; asOf: string; yourEquityValue: string } | null
  owners: { rows: Array<{ userId: string; name: string | null; ownershipPercent: string; profitSharePercent: string; role: string }>; unallocatedPercent: string } | null
  profitAndLoss?: Array<{ currency: string; income: string; expenses: string; netIncome: string }>
  yourProfit?: Array<{ currency: string; attributed: string }>
  governance?: { approvalsWaiting: number; ownershipChangesOpen: number; documents: { expiringSoon: number; expired: number } }
}
interface Line { partnerUserId: string; partnerName: string | null; amount: string; status: string }
interface Distribution { id: string; currency: string; totalAmount: string; reason: string; status: string; accountId: string | null; lines: Line[] }
interface Account { id: string; name: string; currency: string; status: string }
interface Data { dash: Dashboard; distributions: Distribution[]; accounts: Account[] }

const tone = (s: string) => (s === 'paid' ? 'ok' : s === 'rejected' || s === 'cancelled' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

function Propose({ onDone, currency }: { onDone: () => Promise<void>; currency: string }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [cur, setCur] = useState(currency)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = isMoney(amount) && Number(amount) > 0 && /^[A-Za-z]{3}$/.test(cur) && !!reason.trim()
  const save = async () => {
    setBusy(true); setError(null)
    try { await guard(() => api.post('/api/distributions', { workspaceId, amount: Number(amount), currency: cur.toUpperCase(), reason: reason.trim() })); setAmount(''); setReason(''); setOpen(false); await onDone() } catch (e) { setError(e instanceof Error ? e.message : 'Could not submit it') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Propose a distribution" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Body muted small>Split between partners by their profit share. It goes to Approvals before any money moves.</Body>
      <Field label="Amount" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <Field label="Currency (3 letters)" value={cur} onChangeText={setCur} autoCapitalize="characters" maxLength={3} />
      <Field label="What is it for?" value={reason} onChangeText={setReason} />
      <Button title="Submit for approval" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
      {prompt}
    </Card>
  )
}

/** The company as its owners see it: details, who owns what, the year's profit, and the distributions paid out to partners. */
export default function CompanyScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const { guard, prompt } = useGuarded()
  const [pick, setPick] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => {
    if (!id) return null
    const dash = await api.get<Dashboard>(`/api/entities/${id}/dashboard`)
    const distributions = await api.get<{ distributions: Distribution[] }>('/api/distributions', { workspaceId: id }).then((r) => r.distributions).catch(() => [])
    const accounts = dash.can.seeMoney ? await api.get<Account[]>('/api/finance/company/accounts', { workspaceId: id }).catch(() => []) : []
    return { dash, distributions, accounts: Array.isArray(accounts) ? accounts.filter((a) => a.status === 'active') : [] }
  }, [id], ['finance', 'approvals'])
  const d = data.data
  const dash = d?.dash

  const act = async (run: () => Promise<unknown>, done: string) => {
    setError(null); setMessage(null)
    try { await guard(run); setMessage(done); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const canPropose = ws.can('finance.manage', 'governance.manage')

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub={dash ? [dash.company.legalStructure, dash.company.country].filter(Boolean).join(' · ') : undefined}>{dash?.company.name ?? 'Company'}</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d && dash ? (
        <>
          <Card>
            <Heading>Your share</Heading>
            <Text style={{ color: colors.accent, fontSize: 28, fontWeight: '800' }}>{Number(dash.you.ownershipPercent).toFixed(2)}%</Text>
            <Body muted small>Profit share {Number(dash.you.profitSharePercent).toFixed(2)}%{dash.valuation ? ` · worth ${fmtMoney(dash.valuation.yourEquityValue, dash.valuation.currency)}` : ''}</Body>
            {dash.valuation ? <Body muted small>Company valued at {fmtMoney(dash.valuation.amount, dash.valuation.currency)} on {dash.valuation.asOf}</Body> : <Body muted small>No valuation recorded yet.</Body>}
          </Card>
          {dash.governance && (dash.governance.approvalsWaiting > 0 || dash.governance.ownershipChangesOpen > 0 || dash.governance.documents.expiringSoon > 0 || dash.governance.documents.expired > 0) ? (
            <Notice kind="warn">{[
              dash.governance.approvalsWaiting ? `${dash.governance.approvalsWaiting} approval${dash.governance.approvalsWaiting === 1 ? '' : 's'} waiting` : '',
              dash.governance.ownershipChangesOpen ? `${dash.governance.ownershipChangesOpen} ownership change${dash.governance.ownershipChangesOpen === 1 ? '' : 's'} open` : '',
              dash.governance.documents.expired ? `${dash.governance.documents.expired} legal document${dash.governance.documents.expired === 1 ? '' : 's'} expired` : '',
              dash.governance.documents.expiringSoon ? `${dash.governance.documents.expiringSoon} expiring within 60 days` : '',
            ].filter(Boolean).join(' · ')}</Notice>
          ) : null}
          {dash.owners ? (
            <>
              <Heading>Owners</Heading>
              {dash.owners.rows.map((o) => <Card key={o.userId}><Row style={{ justifyContent: 'space-between' }}><Body>{o.name ?? 'Unnamed'}</Body><Chip tone="info">{Number(o.ownershipPercent).toFixed(2)}%</Chip></Row><Body muted small>{o.role} · profit share {Number(o.profitSharePercent).toFixed(2)}%</Body></Card>)}
              {Number(dash.owners.unallocatedPercent) > 0 ? <Body muted small>{Number(dash.owners.unallocatedPercent).toFixed(2)}% is not yet allocated to anyone.</Body> : null}
            </>
          ) : null}
          {dash.profitAndLoss?.map((p) => (
            <Card key={p.currency}>
              <Heading>{dash.year} profit · {p.currency}</Heading>
              <Text style={{ color: Number(p.netIncome) < 0 ? colors.danger : colors.accent, fontSize: 24, fontWeight: '800' }}>{fmtMoney(p.netIncome, p.currency)}</Text>
              <Body muted small>Income {fmtMoney(p.income, p.currency)} · Spent {fmtMoney(p.expenses, p.currency)}</Body>
              {dash.yourProfit?.find((y) => y.currency === p.currency) ? <Body muted small>Your part: {fmtMoney(dash.yourProfit.find((y) => y.currency === p.currency)!.attributed, p.currency)}</Body> : null}
            </Card>
          ))}
          <Heading>Distributions to partners</Heading>
          {canPropose ? <Propose onDone={data.reload} currency={dash.company.currency} /> : null}
          {d.distributions.length === 0 ? <Empty>No distributions yet.</Empty> : null}
          {d.distributions.map((x) => {
            const accounts = d.accounts.filter((a) => a.currency === x.currency)
            const needsAccount = ['pending', 'approved'].includes(x.status) && !x.accountId && ws.can('finance.manage')
            return (
              <Card key={x.id}>
                <Row style={{ justifyContent: 'space-between' }}><Body>{x.reason}</Body><Chip tone={tone(x.status)}>{x.status.replace(/_/g, ' ')}</Chip></Row>
                <Text style={{ color: colors.text, fontWeight: '700' }}>{fmtMoney(x.totalAmount, x.currency)}</Text>
                {x.lines.map((l) => <Row key={l.partnerUserId} style={{ justifyContent: 'space-between' }}><Body muted small>{l.partnerName ?? 'Partner'}</Body><Text style={{ color: colors.text }}>{fmtMoney(l.amount, x.currency)}</Text></Row>)}
                {needsAccount ? (
                  accounts.length === 0 ? <Body muted small>You need an active {x.currency} company account to pay this out.</Body> : (
                    <>
                      <Body muted small>Pay out from</Body>
                      <Row style={{ flexWrap: 'wrap' }}>{accounts.map((a) => <Button key={a.id} title={a.name} kind={pick[x.id] === a.id ? 'primary' : 'secondary'} onPress={() => setPick({ ...pick, [x.id]: a.id })} />)}</Row>
                      <Button title="Set payout account" disabled={!pick[x.id]} onPress={() => void act(() => api.request(`/api/distributions/${x.id}/account`, { method: 'PUT', body: { workspaceId: id, accountId: pick[x.id] } }), 'Payout account saved.')} />
                    </>
                  )
                ) : null}
                {x.status === 'pending' ? <Button title="Cancel this request" kind="secondary" onPress={() => void act(() => api.post(`/api/distributions/${x.id}/cancel`, { workspaceId: id }), 'Distribution cancelled.')} /> : null}
              </Card>
            )
          })}
        </>
      ) : null}
      {prompt}
    </Screen>
  )
}
