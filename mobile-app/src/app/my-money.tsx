import { router } from 'expo-router'
import { Linking, Text } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Summary { currency: string; invoiced: string; paid: string; outstanding: string; overdue: string }
interface Invoice { id: string; number: string; issueDate: string; dueDate: string | null; projectName: string | null; currency: string; total: string; paid: string; balance: string; status: string; overdue: boolean; payLinks?: Array<{ id: string; label: string | null; url: string; amount: string | null }> }
interface Payment { id: string; invoiceNumber: string | null; amount: string; currency: string; date: string; method: string | null; reference: string | null }
interface Finance { summary: Summary[]; invoices: Invoice[]; payments: Payment[] }

export const amountText = (value: string, currency: string) => {
  const n = Number(value)
  return Number.isFinite(n) ? `${currency} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `${currency} ${value}`
}

/** The client's own money with this company: what they were invoiced, what they paid, what is still owed and what is late. */
export default function MyMoneyScreen() {
  const { api } = useAuth()
  const ws = useWorkspace().current?.id
  const data = useLoad(async () => (ws ? api.get<Finance>('/api/client-portal/finance', { workspaceId: ws }) : null), [ws], ['finance', 'projects', 'notifications'])
  const d = data.data
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="What you owe and what you have paid">Invoices and payments</Title>
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d && d.invoices.length === 0 ? <Empty>No invoices yet. When the company sends you an invoice it appears here.</Empty> : null}
      {d?.summary.map((s) => (
        <Card key={s.currency}>
          <Heading>{s.currency} summary</Heading>
          <Row style={{ justifyContent: 'space-between' }}><Body muted small>Invoiced</Body><Text style={{ color: colors.text }}>{amountText(s.invoiced, s.currency)}</Text></Row>
          <Row style={{ justifyContent: 'space-between' }}><Body muted small>Paid</Body><Text style={{ color: colors.text }}>{amountText(s.paid, s.currency)}</Text></Row>
          <Row style={{ justifyContent: 'space-between' }}><Body muted small>Still to pay</Body><Text style={{ color: colors.accent, fontWeight: '700' }}>{amountText(s.outstanding, s.currency)}</Text></Row>
          {Number(s.overdue) > 0 ? <Notice kind="warn">{amountText(s.overdue, s.currency)} of this is past its due date.</Notice> : null}
        </Card>
      ))}
      {d && d.invoices.length > 0 ? <Heading>Invoices</Heading> : null}
      {d?.invoices.map((i) => (
        <Card key={i.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Chip tone={i.status === 'paid' ? 'ok' : i.overdue ? 'danger' : 'info'}>{i.status === 'paid' ? 'paid' : i.overdue ? 'overdue' : i.status.replace(/_/g, ' ')}</Chip>
            <Text style={{ color: colors.text, fontWeight: '700' }}>{amountText(i.total, i.currency)}</Text>
          </Row>
          <Body>{i.number}{i.projectName ? ` · ${i.projectName}` : ''}</Body>
          <Body muted small>Issued {i.issueDate}{i.dueDate ? ` · due ${i.dueDate}` : ''}{Number(i.balance) > 0 ? ` · ${amountText(i.balance, i.currency)} left to pay` : ''}</Body>
          {(i.payLinks ?? []).map((l) => <Button key={l.id} title={`${l.label || 'Pay now'}${l.amount ? ` · ${amountText(l.amount, i.currency)}` : ''}`} onPress={() => { void Linking.openURL(l.url).catch(() => undefined) }} />)}
        </Card>
      ))}
      {d && d.payments.length > 0 ? <Heading>Payments received</Heading> : null}
      {d?.payments.map((p) => (
        <Card key={p.id}>
          <Row style={{ justifyContent: 'space-between' }}><Body>{p.invoiceNumber ?? 'Payment'}</Body><Text style={{ color: colors.accent, fontWeight: '700' }}>{amountText(p.amount, p.currency)}</Text></Row>
          <Body muted small>{p.date}{p.method ? ` · ${p.method.replace(/_/g, ' ')}` : ''}{p.reference ? ` · ${p.reference}` : ''}</Body>
        </Card>
      ))}
      <Body muted small>Pay now opens a secure payment page. Once the payment is confirmed it appears here.</Body>
    </Screen>
  )
}
