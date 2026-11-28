import * as WebBrowser from 'expo-web-browser'
import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useGuarded } from '../components/StepUp'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Link { id: string; institutionName: string | null; status: string; lastSyncAt: string | null; lastError: string | null; lastAdded: number | null }
const RETURN_URL = 'bidexact://bank-linked'

/** Connect a company bank so its transactions arrive in the payment history on their own. The bank's sign-in page opens in the phone's secure browser. */
export default function BankLinks() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const list = useLoad(async () => (id ? api.get<{ configured: boolean; canManage: boolean; links: Link[] }>('/api/bank-links', { workspaceId: id }) : null), [id])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key); setError(null); setMessage(null)
    try { await work(); if (done) setMessage(done); await list.reload() } catch (e) { if (!(e instanceof Error && e.message === 'Cancelled')) setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }

  const connect = () => run('connect', async () => {
    const start = await guard(() => api.post<{ linkId: string; hostedLinkUrl: string }>('/api/bank-links/link-token', { workspaceId: id!, redirect: RETURN_URL }))
    await WebBrowser.openAuthSessionAsync(start.hostedLinkUrl, RETURN_URL)
    const done = await api.post<{ connected: boolean; synced: { added: number } | null }>(`/api/bank-links/${start.linkId}/complete`, { workspaceId: id! })
    setMessage(done.connected ? `Bank connected${done.synced ? `. ${done.synced.added} payment${done.synced.added === 1 ? '' : 's'} fetched.` : '.'}` : 'The bank was not connected. Try again when you are ready.')
  })

  const data = list.data
  return (
    <Screen onRefresh={list.reload}>
      {prompt}
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Payments arrive on their own">Bank connections</Title>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.loading && !data ? <Loading /> : null}
      {data ? (
        <Card>
          <Heading>Connect a bank</Heading>
          <Body muted small>You choose your bank and sign in on the bank's own page; Refay Management never sees your bank password. New transactions are fetched every few hours and appear under Money as evidence: nothing is posted to the books until finance matches it.</Body>
          {!data.configured ? <Notice kind="warn">Bank connections have not been set up on your company's server yet. Ask your administrator.</Notice> : null}
          {!data.canManage ? <Body muted small>Only people allowed to manage integrations can connect or remove a bank.</Body> : null}
          <Button title="Connect a bank" onPress={() => void connect()} busy={busy === 'connect'} disabled={!data.configured || !data.canManage} />
        </Card>
      ) : null}
      <Heading>Connected banks</Heading>
      {data && data.links.length === 0 ? <Empty>No bank connected yet.</Empty> : null}
      {(data?.links ?? []).map((l) => (
        <Card key={l.id}>
          <Row style={{ justifyContent: 'space-between' }}><Text style={{ color: colors.text, fontWeight: '700' }}>{l.institutionName ?? 'Bank'}</Text><Chip tone={l.status === 'active' ? 'ok' : 'warn'}>{l.status === 'active' ? 'connected' : 'sign in again'}</Chip></Row>
          <Body muted small>{l.lastSyncAt ? `Last fetched ${new Date(l.lastSyncAt).toLocaleString()}${l.lastAdded !== null ? ` · ${l.lastAdded} new` : ''}` : 'Not fetched yet'}</Body>
          {l.status === 'needs_reconnect' ? <Notice kind="warn">{l.lastError ?? 'This bank needs you to sign in again.'} Remove it and connect again.</Notice> : null}
          {l.status === 'active' ? <Button title="Fetch latest payments" kind="secondary" busy={busy === `s${l.id}`} onPress={() => void run(`s${l.id}`, async () => { const r = await api.post<{ added: number }>(`/api/bank-links/${l.id}/sync`, { workspaceId: id! }); setMessage(`${r.added} new payment${r.added === 1 ? '' : 's'}.`) })} /> : null}
          {data?.canManage ? <Button title="Remove this bank" kind="danger" busy={busy === `d${l.id}`} onPress={() => void run(`d${l.id}`, () => guard(() => api.post(`/api/bank-links/${l.id}/disconnect`, { workspaceId: id! })), 'Bank removed.')} /> : null}
        </Card>
      ))}
    </Screen>
  )
}
