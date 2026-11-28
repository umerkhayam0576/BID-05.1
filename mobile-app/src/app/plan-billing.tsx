import { router } from 'expo-router'
import { Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Billing {
  plan: { name: string; status: string; price: string; currency: string; interval: 'month' | 'year'; trialEndsOn: string | null; renewsOn: string | null } | null
  usage: { seats: { used: number; waiting: number; limit: number | null }; storage: { usedBytes: number; limitBytes: number } } | null
  invoices: Array<{ id: string; number: string; periodStart: string; periodEnd: string; amount: string; currency: string; status: 'open' | 'paid'; dueOn: string; paidOn: string | null; overdue: boolean }>
  owed: Array<{ currency: string; amount: string }>
  overdueCount: number
  howToPay: string
}

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

/** The company's plan with Refay Management, what it uses, and its invoices. For owners and admins. (PDF copies of invoices are on the website.) */
export default function PlanBillingScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const live = useLoad(async () => (id ? api.get<Billing>('/api/billing', { workspaceId: id }) : null), [id])
  const data = live.data

  return (
    <Screen onRefresh={live.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Your plan with Refay Management, and your invoices">Plan and billing</Title>
      {live.loading && !data ? <Loading /> : null}
      {live.error ? <Notice>{live.error}</Notice> : null}
      {data && data.overdueCount > 0 ? <Notice>{data.overdueCount} invoice{data.overdueCount === 1 ? ' is' : 's are'} overdue. Please pay as shown below.</Notice> : null}
      {data ? (
        <>
          {data.plan ? (
            <Card>
              <Heading>{data.plan.name}</Heading>
              <Body>{data.plan.price} {data.plan.currency} per {data.plan.interval}</Body>
              <Body muted small>{data.plan.status === 'trialing' ? `Free trial${data.plan.trialEndsOn ? ` until ${data.plan.trialEndsOn}` : ''}` : data.plan.status === 'past_due' ? 'Payment is overdue' : data.plan.status === 'cancelled' ? 'Ended' : 'Active'}{data.plan.renewsOn ? ` · next period starts ${data.plan.renewsOn}` : ''}</Body>
              {data.usage ? (
                <View style={{ gap: 2, marginTop: 6 }}>
                  <Row style={{ justifyContent: 'space-between' }}><Body muted small>Employees</Body><Text style={{ color: colors.text }}>{data.usage.seats.used}{data.usage.seats.limit ? ` of ${data.usage.seats.limit}` : ''}{data.usage.seats.waiting ? ` (+${data.usage.seats.waiting} invited)` : ''}</Text></Row>
                  <Row style={{ justifyContent: 'space-between' }}><Body muted small>Stored files</Body><Text style={{ color: colors.text }}>{size(data.usage.storage.usedBytes)} of {size(data.usage.storage.limitBytes)}</Text></Row>
                </View>
              ) : null}
            </Card>
          ) : <Empty>Your company is not on a plan yet. Refay Management will set one up and invoices will appear here.</Empty>}

          <Heading>Invoices{data.owed.length ? `  ·  owed now: ${data.owed.map((o) => `${o.amount} ${o.currency}`).join(', ')}` : ''}</Heading>
          {data.invoices.length === 0 ? <Empty>No invoices yet.</Empty> : null}
          {data.invoices.map((i) => (
            <Card key={i.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{i.number}</Heading><Chip tone={i.status === 'paid' ? 'ok' : i.overdue ? 'danger' : 'warn'}>{i.status === 'paid' ? 'Paid' : i.overdue ? 'Overdue' : 'Open'}</Chip></Row>
              <Body>{i.amount} {i.currency}</Body>
              <Body muted small>{i.periodStart} to {i.periodEnd} · {i.status === 'paid' ? `paid ${i.paidOn}` : `due ${i.dueOn}`}</Body>
            </Card>
          ))}

          {data.howToPay ? <Card><Heading>How to pay</Heading><Body>{data.howToPay}</Body><Body muted small>Use the invoice number as your payment reference.</Body></Card> : null}
        </>
      ) : null}
    </Screen>
  )
}
