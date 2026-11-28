import { router } from 'expo-router'
import { useState } from 'react'
import { Switch, Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Delivery { status: 'queued' | 'sent' | 'failed' }
interface Statement { id: string; period: string; label: string; hash: string; deliveries: Record<string, Delivery>; totals: Array<{ currency: string; revenue: string; expenses: string; netResult: string }> }
interface Payload { canManage: boolean; emailConfigured: boolean; settings: { enabled: boolean; sendDay: number; extraRecipients: string[]; passwordSet: boolean; passwordAvailable: boolean }; recipients: string[]; statements: Statement[] }

const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7) }

function deliveryText(s: Statement) {
  const all = Object.values(s.deliveries ?? {})
  if (!all.length) return 'Not sent yet'
  const sent = all.filter((d) => d.status === 'sent').length
  const failed = all.filter((d) => d.status === 'failed').length
  return [sent ? `Sent to ${sent}` : '', all.length - sent - failed ? `${all.length - sent - failed} waiting` : '', failed ? `${failed} failed` : ''].filter(Boolean).join(', ')
}

/** The monthly statements the company emails to its owners: read each month's totals, send one again, and change who gets them. */
export default function StatementsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const live = useLoad(async () => (id ? api.get<Payload>('/api/statements', { workspaceId: id }) : null), [id])
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [extra, setExtra] = useState<string | null>(null)
  const data = live.data

  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(''); setNote('')
    try { setNote(await work()); await live.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong') } finally { setBusy(false) }
  }
  const sendMonth = (period: string) => act(async () => {
    const r = await api.post<{ queued: number; madeNow: boolean }>('/api/statements/send', { workspaceId: id, period })
    return r.queued ? `${r.madeNow ? 'Statement made and ' : 'Statement '}queued for ${r.queued} address${r.queued === 1 ? '' : 'es'}.` : 'Nobody to send to: add an owner or extra address.'
  })
  const save = (body: Record<string, unknown>) => act(async () => { await api.put('/api/statements/settings', { workspaceId: id, ...body }); return 'Saved.' })

  return (
    <Screen onRefresh={live.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="A saved copy of every month, emailed to the owners">Monthly statements</Title>
      {live.loading && !data ? <Loading /> : null}
      {live.error ? <Notice>{live.error}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {note ? <Notice kind="ok">{note}</Notice> : null}
      {data && !data.emailConfigured ? <Notice kind="warn">Email is not set up on the server yet, so statements are made but wait to be sent.</Notice> : null}
      {data ? (
        <>
          <Card>
            <Heading>Goes to</Heading>
            <Body muted small>{data.recipients.length ? data.recipients.join(', ') : 'Nobody yet'}</Body>
            {data.canManage ? <Button title="Send last month's statement now" busy={busy} onPress={() => void sendMonth(lastMonth())} /> : null}
          </Card>
          {data.statements.length === 0 ? <Empty>No statements yet. The first one is made at the start of next month.</Empty> : null}
          {data.statements.map((s) => (
            <Card key={s.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{s.label}</Heading><Chip tone={Object.values(s.deliveries ?? {}).some((d) => d.status === 'failed') ? 'danger' : 'ok'}>{deliveryText(s)}</Chip></Row>
              {s.totals.length === 0 ? <Body muted small>No money activity.</Body> : s.totals.map((t) => (
                <View key={t.currency} style={{ gap: 2 }}>
                  <Row style={{ justifyContent: 'space-between' }}><Body muted small>Revenue</Body><Text style={{ color: colors.text }}>{t.revenue} {t.currency}</Text></Row>
                  <Row style={{ justifyContent: 'space-between' }}><Body muted small>Expenses</Body><Text style={{ color: colors.text }}>{t.expenses} {t.currency}</Text></Row>
                  <Row style={{ justifyContent: 'space-between' }}><Body muted small>Net</Body><Text style={{ color: colors.text, fontWeight: '700' }}>{t.netResult} {t.currency}</Text></Row>
                </View>
              ))}
              <Body muted small>Fingerprint {s.hash.slice(0, 12)}…</Body>
              {data.canManage ? <Button title="Send again" kind="secondary" busy={busy} onPress={() => void sendMonth(s.period)} /> : null}
            </Card>
          ))}
          {data.canManage ? (
            <Card>
              <Heading>Settings</Heading>
              <Row style={{ justifyContent: 'space-between' }}>
                <Body>Send a statement every month</Body>
                <Switch accessibilityLabel="Send a statement every month" value={data.settings.enabled} disabled={busy} onValueChange={(v) => void save({ enabled: v })} trackColor={{ true: colors.accent }} />
              </Row>
              <Body muted small>Sent on day {data.settings.sendDay} of the month. The PDF {data.settings.passwordSet ? 'is password protected' : 'has no password'}. Change the day and the password on the website.</Body>
              <Field label="Extra addresses (commas)" value={extra ?? data.settings.extraRecipients.join(', ')} onChangeText={setExtra} autoCapitalize="none" keyboardType="email-address" />
              <Button title="Save addresses" busy={busy} onPress={() => void save({ extraRecipients: (extra ?? data.settings.extraRecipients.join(',')).split(/[,\s;]+/).filter(Boolean) }).then(() => setExtra(null))} />
            </Card>
          ) : null}
        </>
      ) : null}
    </Screen>
  )
}
