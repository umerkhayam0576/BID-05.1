import { router } from 'expo-router'
import { useAuth } from '../../state/auth'
import { useLock } from '../../state/lock'
import { useWorkspace } from '../../state/workspace'
import { Body, Button, Card, Heading, Notice, Screen, Title } from '../../ui'

export default function MoreScreen() {
  const { user, signOut } = useAuth()
  const lock = useLock()
  const ws = useWorkspace()
  return (
    <Screen>
      <Title sub={user?.email || undefined}>{user?.displayName || 'Account'}</Title>
      {lock.deviceCanLock === false ? <Notice kind="warn">This phone has no screen lock. Set a passcode, fingerprint or face unlock in the phone's settings so BidExact can protect your data.</Notice> : null}
      <Card onPress={() => router.push('/security')} label="Security and devices"><Heading>Security and devices</Heading><Body muted small>App lock, the phones signed in to your account, and signing out everywhere.</Body></Card>
      {!ws.isClient ? <Card onPress={() => router.push('/connected-apps')} label="Connected accounts"><Heading>Connected accounts</Heading><Body muted small>Connect Gmail, Outlook, Google Drive or OneDrive to send email and save reports from your own accounts.</Body></Card> : null}
      <Button title="Lock the app now" kind="secondary" onPress={lock.lockNow} />
      <Button title="Sign out" kind="danger" onPress={() => void signOut()} />
    </Screen>
  )
}
