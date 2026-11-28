import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useGuarded } from '../components/StepUp'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { pinningStatus } from '../platform/pinning'
import { useLock } from '../state/lock'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface DeviceRow { id: string; name: string; platform: string; osVersion: string | null; appVersion: string | null; lastSeenAt: string | null; revoked: boolean; hasPush: boolean; thisDevice: boolean }

export default function SecurityScreen() {
  const { api, policy } = useAuth()
  const lock = useLock()
  const { guard, prompt } = useGuarded()
  const devices = useLoad(() => api.get<{ devices: DeviceRow[] }>('/api/mobile/devices'), [])
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key); setError(null); setMessage(null)
    try { await guard(work); setMessage(done); await devices.reload() } catch (e) { if (!(e instanceof Error && e.message === 'Cancelled')) setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }

  const list = (devices.data?.devices ?? []).filter((d) => !d.revoked)
  return (
    <Screen onRefresh={devices.reload}>
      {prompt}
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Who can open your account, and how this phone protects it">Security</Title>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      <Card>
        <Heading>App lock</Heading>
        <Body muted small>Refay Management locks itself after {Math.round(policy.idleLockSeconds / 60 * 10) / 10} minute{policy.idleLockSeconds === 60 ? '' : 's'} out of sight and asks for your fingerprint, face or phone passcode. The screen is hidden in the app switcher, and screenshots and screen recordings are blocked.</Body>
        <Row><Chip tone={lock.deviceCanLock ? 'ok' : 'warn'}>{lock.deviceCanLock ? 'Phone lock is on' : 'No phone lock set'}</Chip></Row>
        <Button title="Lock now" kind="secondary" onPress={lock.lockNow} />
      </Card>
      <Card>
        <Heading>Secure connection</Heading>
        <Body muted small>{pinningStatus() === 'enabled' ? 'This app only talks to your own company server, and refuses any other certificate, even a convincing fake.' : pinningStatus() === 'not_configured' ? 'The connection is encrypted (https). Extra protection against fake certificates (pinning) has not been set up for this build.' : pinningStatus() === 'unavailable' ? 'Extra protection against fake certificates is not available in this test version of the app.' : 'Extra protection against fake certificates could not start. Update the app.'}</Body>
        <Row><Chip tone={pinningStatus() === 'enabled' ? 'ok' : 'warn'}>{pinningStatus() === 'enabled' ? 'pinned' : 'encrypted'}</Chip></Row>
      </Card>
      <Heading>Phones signed in to your account</Heading>
      {devices.error ? <Notice>{devices.error}</Notice> : null}
      {devices.loading && !devices.data ? <Loading /> : null}
      {list.map((d) => (
        <Card key={d.id}>
          <Row style={{ justifyContent: 'space-between' }}><Text style={{ color: colors.text, fontWeight: '700' }}>{d.name}</Text>{d.thisDevice ? <Chip tone="ok">this phone</Chip> : null}</Row>
          <Body muted small>{d.platform === 'ios' ? 'iPhone / iPad' : 'Android'}{d.osVersion ? ` ${d.osVersion}` : ''}{d.appVersion ? ` · app ${d.appVersion}` : ''}{d.lastSeenAt ? ` · last used ${d.lastSeenAt.slice(0, 10)}` : ''}{d.hasPush ? ' · notifications on' : ''}</Body>
          {!d.thisDevice ? <Button title="Remove this phone" kind="danger" busy={busy === d.id} onPress={() => void run(d.id, () => api.post(`/api/mobile/devices/${d.id}/revoke`), 'That phone can no longer open your account.')} /> : null}
        </Card>
      ))}
      {list.length > 1 ? <Button title="Sign out of all other phones" kind="danger" busy={busy === 'others'} onPress={() => void run('others', () => api.post('/api/mobile/devices/revoke-others'), 'Every other phone was signed out.')} /> : null}
      <Body muted small>Removing a phone ends its sign-in at once. You will be asked for your password first.</Body>
    </Screen>
  )
}
