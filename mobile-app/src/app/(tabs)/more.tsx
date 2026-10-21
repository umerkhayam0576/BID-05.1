import { router } from 'expo-router'
import { useAuth } from '../../state/auth'
import { useLock } from '../../state/lock'
import { useWorkspace } from '../../state/workspace'
import { Body, Button, Card, Heading, Notice, Screen, Title } from '../../ui'

interface Item { title: string; text: string; path: string; show: boolean }

export default function MoreScreen() {
  const { user, signOut } = useAuth()
  const lock = useLock()
  const ws = useWorkspace()
  const staff = !ws.isClient
  const items: Item[] = [
    { title: 'Files', text: 'Everything delivered to you. Download it, or send it on to your own people by email.', path: '/files', show: ws.isClient },
    { title: 'Invoices and payments', text: 'What you were invoiced, what you paid and what is still owed.', path: '/my-money', show: ws.isClient },
    { title: 'Time', text: 'Clock in and out, project timers, send time for approval.', path: '/time', show: staff },
    { title: 'Leave', text: 'Ask for time off and see your requests.', path: '/leave', show: staff },
    { title: 'Expenses', text: 'Claim money you spent, with a photo of the receipt.', path: '/expenses', show: staff },
    { title: 'Reminders', text: 'Set reminders and mark them done.', path: '/reminders', show: true },
    { title: 'Chat', text: 'Message your team.', path: '/chat', show: staff },
    { title: 'Reports', text: 'Cash, receivables, projects, RFIs and contracts.', path: '/reports', show: staff && ws.can('reports.view', 'finance.view', 'finance.manage', 'projects.manage') },
    { title: 'Bank connections', text: 'Connect a bank so its transactions arrive as payment history.', path: '/bank-links', show: staff && ws.can('finance.manage') },
    { title: 'Connected accounts', text: 'Gmail, Outlook, Google Drive and OneDrive, to send email and save reports from your own accounts.', path: '/connected-apps', show: staff },
    { title: 'Connected email', text: 'Connect your Gmail or Outlook so files you send on come from you.', path: '/connected-apps', show: ws.isClient },
    { title: 'Notification settings', text: 'Choose which notices you get in the app, on this phone and by email.', path: '/notification-settings', show: true },
    { title: 'Security and devices', text: 'App lock, the phones signed in to your account, and signing out everywhere.', path: '/security', show: true },
  ]
  return (
    <Screen>
      <Title sub={user?.email || undefined}>{user?.displayName || 'Account'}</Title>
      {lock.deviceCanLock === false ? <Notice kind="warn">This phone has no screen lock. Set a passcode, fingerprint or face unlock in the phone's settings so BidExact can protect your data.</Notice> : null}
      {items.filter((i) => i.show).map((i) => (
        <Card key={i.path} onPress={() => router.push(i.path as never)} label={i.title}><Heading>{i.title}</Heading><Body muted small>{i.text}</Body></Card>
      ))}
      <Button title="Lock the app now" kind="secondary" onPress={lock.lockNow} />
      <Button title="Sign out" kind="danger" onPress={() => void signOut()} />
    </Screen>
  )
}
