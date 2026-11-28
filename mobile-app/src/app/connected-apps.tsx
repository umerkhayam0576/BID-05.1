import * as WebBrowser from 'expo-web-browser'
import { router } from 'expo-router'
import { useState } from 'react'
import { Linking, Pressable, Text, View } from 'react-native'
import { CONNECT_REDIRECT } from '../config'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Account { id: string; provider: 'google' | 'microsoft'; accountEmail: string; features: string[]; status: string; lastError: string | null }
interface Provider { id: 'google' | 'microsoft'; label: string; configured: boolean }

const NAMES = { google: 'Google', microsoft: 'Microsoft' } as const

export default function ConnectedApps() {
  const { api, user } = useAuth()
  const workspace = useWorkspace()
  const ws = workspace.current?.id
  // A client contact connects only an email account, to send files on to their own people. Saving company reports is for staff.
  const isClient = workspace.isClient
  const providers = useLoad(() => api.get<{ providers: Provider[] }>('/api/connected-apps/providers'), [])
  const accounts = useLoad(async () => (ws ? api.get<{ accounts: Account[] }>('/api/connected-apps', { workspaceId: ws }) : null), [ws])
  const reports = useLoad(async () => (ws && !isClient ? api.get<{ reports: Array<{ id: string; label: string }> }>('/api/reports', { workspaceId: ws }).catch(() => ({ reports: [] })) : null), [ws])
  const [features, setFeatures] = useState<{ email: boolean; files: boolean }>({ email: true, files: true })
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [picking, setPicking] = useState<string | null>(null)

  const connect = async (provider: 'google' | 'microsoft') => {
    const chosen = isClient ? (['email'] as const) : (['email', 'files'] as const).filter((f) => features[f])
    if (!chosen.length) { setError('Choose email, files, or both.'); return }
    setBusy(provider); setError(null); setMessage(null)
    try {
      const { authorizeUrl } = await api.post<{ authorizeUrl: string }>('/api/connected-apps/connect', { workspaceId: ws!, provider, features: chosen, appRedirect: CONNECT_REDIRECT })
      // The sign-in happens in the phone's own secure browser window, never inside this app, so the app never sees the password.
      const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, CONNECT_REDIRECT)
      if (result.type === 'success') {
        const status = new URL(result.url.replace(`${CONNECT_REDIRECT}?`, 'https://x.invalid/?')).searchParams.get('status')
        setMessage(status === 'connected' ? `${NAMES[provider]} account connected.` : 'Nothing was connected.')
      }
      await accounts.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not connect') } finally { setBusy(null) }
  }

  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key); setError(null); setMessage(null)
    try { await work(); setMessage(done); await accounts.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }

  const list = accounts.data?.accounts ?? []
  return (
    <Screen onRefresh={async () => { await accounts.reload() }}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub={isClient ? 'Your own Gmail or Outlook, to send files from' : 'Your own Google and Microsoft accounts'}>{isClient ? 'Connected email' : 'Connected accounts'}</Title>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      <Card>
        <Heading>What Refay Management may do</Heading>
        <Body muted small>Email: send messages as you. It cannot read your mailbox.{'\n'}Files: save reports to a Google Sheet or to OneDrive. It can only see files it created, never the rest of your storage.</Body>
        {isClient ? <Body muted small>When you send a delivered file on to someone, it goes from your own mailbox, so they see it came from you. Refay Management can send as you but cannot read your mail.</Body> : null}
        {isClient ? null : <Row>
          {(['email', 'files'] as const).map((f) => (
            <Pressable key={f} accessibilityRole="switch" accessibilityState={{ checked: features[f] }} onPress={() => setFeatures({ ...features, [f]: !features[f] })} style={{ borderWidth: 1, borderColor: features[f] ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }}>
              <Text style={{ color: features[f] ? colors.accent : colors.textMuted, fontWeight: '600' }}>{features[f] ? '✓ ' : ''}{f === 'email' ? 'Send email' : 'Save files'}</Text>
            </Pressable>
          ))}
        </Row>}
        {providers.loading && !providers.data ? <Loading /> : null}
        {(providers.data?.providers ?? []).map((p) => (
          <View key={p.id} style={{ gap: 4 }}>
            <Button title={`Connect ${p.id === 'google' ? 'Google (Gmail, Drive, Sheets)' : 'Microsoft (Outlook, OneDrive)'}`} onPress={() => void connect(p.id)} busy={busy === p.id} disabled={!p.configured} />
            {!p.configured ? <Body muted small>{NAMES[p.id]} sign-in has not been set up on your company's server yet. Ask your administrator.</Body> : null}
          </View>
        ))}
      </Card>

      <Heading>Your connections</Heading>
      {accounts.loading && !accounts.data ? <Loading /> : null}
      {accounts.error ? <Notice>{accounts.error}</Notice> : null}
      {!accounts.loading && list.length === 0 ? <Empty>Nothing connected yet.</Empty> : null}
      {list.map((a) => (
        <Card key={a.id}>
          <Row style={{ justifyContent: 'space-between' }}><Text style={{ color: colors.text, fontWeight: '700' }}>{NAMES[a.provider]}</Text><Chip tone={a.status === 'active' ? 'ok' : 'warn'}>{a.status === 'active' ? 'connected' : 'reconnect needed'}</Chip></Row>
          <Body muted small>{a.accountEmail} · {a.features.map((f) => (f === 'email' ? 'send email' : 'save files')).join(', ')}</Body>
          {a.status !== 'active' ? <Notice kind="warn">{a.lastError ?? 'This connection stopped working.'} Tap connect above to sign in again.</Notice> : null}
          {a.status === 'active' && a.features.includes('email') ? (
            <Button title="Send myself a test email" kind="secondary" busy={busy === `t${a.id}`} onPress={() => void act(`t${a.id}`, () => api.post(`/api/connected-apps/${a.id}/send-email`, { workspaceId: ws!, to: [a.accountEmail], subject: 'Refay Management test', text: `This is a test message sent from the Refay Management app${user?.displayName ? ` by ${user.displayName}` : ''}.` }), 'Test email sent. Check your inbox.')} />
          ) : null}
          {a.status === 'active' && a.features.includes('files') && (reports.data?.reports.length ?? 0) > 0 ? (
            picking === a.id ? (
              <View style={{ gap: space.sm }}>
                <Body small muted>Which report should be saved?</Body>
                {reports.data!.reports.map((r) => <Button key={r.id} title={r.label} kind="secondary" busy={busy === `${a.id}${r.id}`} onPress={() => void act(`${a.id}${r.id}`, async () => {
                  const saved = await api.post<{ url: string; name: string }>(`/api/connected-apps/${a.id}/export-report`, { workspaceId: ws!, report: r.id })
                  setPicking(null)
                  if (saved.url) void Linking.openURL(saved.url).catch(() => undefined)
                }, 'Saved. It opens in your browser.')} />)}
                <Button title="Cancel" kind="secondary" onPress={() => setPicking(null)} />
              </View>
            ) : <Button title="Save a report to this account" kind="secondary" onPress={() => setPicking(a.id)} />
          ) : null}
          <Button title="Disconnect" kind="danger" busy={busy === `d${a.id}`} onPress={() => void act(`d${a.id}`, () => api.post(`/api/connected-apps/${a.id}/disconnect`, { workspaceId: ws! }), 'Disconnected.')} />
        </Card>
      ))}
    </Screen>
  )
}
