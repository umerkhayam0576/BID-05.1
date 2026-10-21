import { Text, View } from 'react-native'
import { MoneySection } from '../../components/HomeSections'
import { InvoiceAcceptedWork, InvoicesToCollect, RecordIncome } from '../../components/MoneyActions'
import type { HomeData } from '../../core/home'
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
  const home = useLoad(async () => (id ? api.get<HomeData>('/api/home', { workspaceId: id }) : null), [id], ['finance'])
  const movements = useLoad(async () => (id ? api.get<{ movements: Movement[] }>('/api/payment-feeds/movements', { workspaceId: id, limit: 30 }).catch(() => ({ movements: [] })) : null), [id], ['finance'])
  const reloadAll = async () => { await overview.reload(); await movements.reload(); await home.reload() }

  return (
    <Screen onRefresh={reloadAll}>
      <Title sub={ws.current?.name}>Money</Title>
      {overview.error ? <Notice>{overview.error}</Notice> : null}
      {overview.loading && !overview.data ? <Loading /> : null}
      {overview.data?.reserve ? (
        <Card>
          <Row style={{ justifyContent: 'space-between' }}><Heading>Emergency fund</Heading><Chip tone={bandTone[overview.data.reserve.band as keyof typeof bandTone] ?? 'muted'}>{bandText[overview.data.reserve.band] ?? ''}</Chip></Row>
          <Body>{fmt(overview.data.reserve.balance, overview.data.reserve.currency)}{overview.data.reserve.coverageMonths !== null ? ` · about ${overview.data.reserve.coverageMonths} months of running cost` : ''}</Body>
        </Card>
      ) : null}
      {home.data?.finance ? <MoneySection finance={home.data.finance} showOpen={false} /> : null}
      {home.loading && !home.data ? <Loading /> : null}
      {home.error ? <Notice>{home.error}</Notice> : null}
      {id && ws.can('finance.manage') && home.data?.finance ? (
        <>
          <RecordIncome workspaceId={id} accounts={home.data.finance.accounts} onDone={reloadAll} />
          <InvoiceAcceptedWork workspaceId={id} onDone={reloadAll} />
          <InvoicesToCollect workspaceId={id} accounts={home.data.finance.accounts} onDone={reloadAll} />
        </>
      ) : null}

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
