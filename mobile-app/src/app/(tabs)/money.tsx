import { Text, View } from 'react-native'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { colors, space } from '../../theme'
import { Body, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Currency { currency: string; cash: string; clientsOwe: string; clientsOweOverdue: string; agreedToPay: string; loansOutstanding: string; runwayMonths: number | null }
interface Overview { currencies: Currency[]; reserve: { band: string; balance: string; currency: string; coverageMonths: number | null } | null }
interface Movement { id: string; provider: string; connectionLabel: string; direction: 'in' | 'out'; amount: string; currency: string; status: string; counterpartyName: string | null; description: string | null; occurredAt: string; matchState: string; approval: string | null; method: string | null }

const fmt = (v: string | number, c: string) => `${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c}`
const bandTone = { healthy: 'ok', low: 'warn', critical: 'danger', unknown: 'muted' } as const
const bandText: Record<string, string> = { healthy: 'On target', low: 'Below target', critical: 'Below the minimum', unknown: 'Not measured yet' }
const approvalText: Record<string, string> = { approved_request: 'approved payment', pending_review: 'waiting for review', none_on_record: 'no approval on record', ignored: 'ignored' }

/** Where the money stands and what has moved, from the company's real accounts and payment feeds (Stripe, banks and others). Read-only. */
export default function MoneyScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const overview = useLoad(async () => (id ? api.get<Overview>('/api/finance-overview', { workspaceId: id }) : null), [id], ['finance'])
  const movements = useLoad(async () => (id ? api.get<{ movements: Movement[] }>('/api/payment-feeds/movements', { workspaceId: id, limit: 30 }).catch(() => ({ movements: [] })) : null), [id], ['finance'])

  return (
    <Screen onRefresh={async () => { await overview.reload(); await movements.reload() }}>
      <Title sub={ws.current?.name}>Money</Title>
      {overview.error ? <Notice>{overview.error}</Notice> : null}
      {overview.loading && !overview.data ? <Loading /> : null}
      {overview.data?.reserve ? (
        <Card>
          <Row style={{ justifyContent: 'space-between' }}><Heading>Emergency fund</Heading><Chip tone={bandTone[overview.data.reserve.band as keyof typeof bandTone] ?? 'muted'}>{bandText[overview.data.reserve.band] ?? ''}</Chip></Row>
          <Body>{fmt(overview.data.reserve.balance, overview.data.reserve.currency)}{overview.data.reserve.coverageMonths !== null ? ` · about ${overview.data.reserve.coverageMonths} months of running cost` : ''}</Body>
        </Card>
      ) : null}
      {(overview.data?.currencies ?? []).map((c) => (
        <Card key={c.currency}>
          <Heading>{c.currency}</Heading>
          <Text style={{ color: colors.text, fontSize: 26, fontWeight: '800' }}>{fmt(c.cash, c.currency)}</Text>
          <Body muted small>{c.runwayMonths === null ? 'No spending recorded in the last three months.' : `Cash lasts about ${c.runwayMonths} months at the recent rate.`}</Body>
          <View style={{ gap: space.xs }}>
            <Body small>Clients owe you: {fmt(c.clientsOwe, c.currency)}{Number(c.clientsOweOverdue) > 0 ? ` (${fmt(c.clientsOweOverdue, c.currency)} overdue)` : ''}</Body>
            <Body small>Agreed to pay out: {fmt(c.agreedToPay, c.currency)}</Body>
            <Body small>Loans outstanding: {fmt(c.loansOutstanding, c.currency)}</Body>
          </View>
        </Card>
      ))}
      {overview.data && overview.data.currencies.length === 0 ? <Empty>No company accounts yet.</Empty> : null}

      <Heading>Recent payments</Heading>
      {movements.loading && !movements.data ? <Loading /> : null}
      {movements.data && movements.data.movements.length === 0 ? <Empty>No payments recorded yet.</Empty> : null}
      {(movements.data?.movements ?? []).map((m) => (
        <Card key={m.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Chip tone={m.direction === 'in' ? 'ok' : 'warn'}>{m.direction === 'in' ? 'money in' : 'money out'}</Chip>
            <Text style={{ color: colors.textDim, fontSize: 11 }}>{m.occurredAt.slice(0, 10)}</Text>
          </Row>
          <Text style={{ color: m.direction === 'in' ? colors.accent : colors.text, fontSize: 18, fontWeight: '700' }}>{m.direction === 'in' ? '+' : '−'}{fmt(m.amount, m.currency)}</Text>
          <Body small>{m.counterpartyName ?? m.description ?? 'Payment'}</Body>
          <Body muted small>{m.connectionLabel}{m.method ? ` · ${m.method.replace(/_/g, ' ')}` : ''} · {m.status}{m.approval ? ` · ${approvalText[m.approval] ?? m.approval}` : ''}</Body>
        </Card>
      ))}
    </Screen>
  )
}
