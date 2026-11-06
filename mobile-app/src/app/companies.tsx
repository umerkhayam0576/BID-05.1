import { router } from 'expo-router'
import { Text } from 'react-native'
import { fmtMoney } from '../core/home'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Stake { workspaceId: string; name: string; currency: string; role: string; ownershipPercent: string; equityValue: string; distributionsPaid: string; distributionsPending: string }
interface Wealth { companies: Stake[] }

/** Every company the person belongs to: switch between them, and for the ones they own part of, see their stake. */
export default function CompaniesScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const wealth = useLoad(async () => api.get<Wealth>('/api/personal-finance/wealth'), [ws.current?.id], ['finance'])
  const stakes = new Map((wealth.data?.companies ?? []).map((c) => [c.workspaceId, c]))
  return (
    <Screen onRefresh={async () => { await ws.reload(); await wealth.reload() }}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Switch between the companies you work with">Companies</Title>
      {ws.error ? <Notice>{ws.error}</Notice> : null}
      {ws.loading && ws.workspaces.length === 0 ? <Loading /> : null}
      {!ws.loading && ws.workspaces.length === 0 ? <Empty>No company yet. Create one on the website, or ask to be invited.</Empty> : null}
      {ws.workspaces.map((w) => {
        const stake = stakes.get(w.id)
        const active = ws.current?.id === w.id
        return (
          <Card key={w.id}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>{w.name}</Heading>
              {active ? <Chip tone="ok">open now</Chip> : <Chip>{w.role}</Chip>}
            </Row>
            <Body muted small>Your role: {w.role}</Body>
            {stake ? (
              <>
                <Row style={{ justifyContent: 'space-between' }}><Body muted small>Your share</Body><Text style={{ color: colors.text }}>{Number(stake.ownershipPercent).toFixed(2)}%</Text></Row>
                <Row style={{ justifyContent: 'space-between' }}><Body muted small>Value of your share</Body><Text style={{ color: colors.text }}>{fmtMoney(stake.equityValue, stake.currency)}</Text></Row>
                <Row style={{ justifyContent: 'space-between' }}><Body muted small>Paid out to you</Body><Text style={{ color: colors.accent }}>{fmtMoney(stake.distributionsPaid, stake.currency)}</Text></Row>
              </>
            ) : null}
            {active
              ? <Button title="Go to this company" kind="secondary" onPress={() => router.replace('/')} />
              : <Button title="Switch to this company" onPress={() => { ws.select(w.id); router.replace('/') }} />}
          </Card>
        )
      })}
      <Body muted small>Registering a new company is done on the website.</Body>
    </Screen>
  )
}
