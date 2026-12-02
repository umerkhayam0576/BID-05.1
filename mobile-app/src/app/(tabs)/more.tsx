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
    { title: 'Companies', text: 'Switch between your companies and see your share of each.', path: '/companies', show: !ws.isClient || ws.workspaces.length > 1 },
    { title: 'Personal finance', text: 'Your own accounts, net worth, spending and your share of the companies you own.', path: '/personal-finance', show: true },
    { title: 'People', text: 'Who is in, on leave or absent today, the staff list, and leave waiting for your decision.', path: '/people', show: staff && ws.can('hr.employees.view', 'hr.leave.view', 'hr.attendance.view') },
    { title: 'Sales', text: 'Leads by stage, follow-ups due, and quotations to approve or send.', path: '/sales', show: staff && ws.can('sales.view', 'sales.manage') },
    { title: 'Invoices', text: 'Every invoice you have raised: open, overdue and paid, and a way to raise a new one.', path: '/invoices', show: staff && ws.can('finance.view', 'finance.manage') },
    { title: 'Books and cash movement', text: 'The ledger by currency, whether it agrees with your accounts, payments received and money spent.', path: '/ledger', show: staff && ws.can('finance.view', 'finance.manage') },
    { title: 'Payroll', text: 'Create, approve and pay the month\'s salaries.', path: '/payroll', show: staff && ws.can('hr.payroll.view', 'hr.payroll.manage') },
    { title: 'Loans and advances', text: 'Company loans and repayments, loans waiting for payout, and salary advances.', path: '/lending', show: staff },
    { title: 'Company, owners and distributions', text: 'Who owns what, the year\'s profit, and payouts to partners.', path: '/company', show: staff },
    { title: 'Legal', text: 'Agreements to approve and sign, and legal documents with their expiry dates.', path: '/legal', show: staff && ['owner', 'admin'].includes(ws.current?.role ?? '') },
    { title: 'HR records', text: 'Hiring, onboarding, probation, reviews, training, certificates, equipment and cases.', path: '/hr-records', show: staff && ws.can('hr.employees.view', 'hr.employees.manage') },
    { title: 'Offboarding', text: 'People who are leaving: what still blocks the exit, advance settlement, and completing it.', path: '/offboarding', show: staff && ws.can('hr.employees.view', 'hr.employees.manage') },
    { title: 'Contractors', text: 'Outside specialists, their tax forms, and the invoices they send: approve and mark paid.', path: '/contractors', show: staff && ws.can('hr.employees.view', 'hr.employees.manage') },
    { title: 'Bids and RFIs', text: 'Proposals you are estimating, win rate, and the RFIs raised on them.', path: '/bids', show: staff && ws.can('sales.view', 'sales.manage') },
    { title: 'Admin', text: 'Services you sell, system health and email, and the audit log.', path: '/admin', show: staff && ['owner', 'admin'].includes(ws.current?.role ?? '') },
    { title: 'Clients', text: 'Your clients, their contact details, and who has client-portal access.', path: '/clients', show: staff && ws.can('clients.view', 'clients.manage') },
    { title: 'Team and access', text: 'Who belongs to the company, their roles, and invitations for new people.', path: '/team', show: staff },
    { title: 'Time to review', text: 'Time your people sent for approval: approve it, send it back, or correct it.', path: '/time-review', show: staff && ws.can('projects.manage') },
    { title: 'Time', text: 'Clock in and out, project timers, send time for approval.', path: '/time', show: false },
    { title: 'Leave', text: 'Ask for time off and see your requests.', path: '/leave', show: false },
    { title: 'Expenses', text: 'Claim money you spent, with a photo of the receipt.', path: '/expenses', show: false },
    { title: 'Reminders', text: 'Set reminders and mark them done.', path: '/reminders', show: true },
    { title: 'Chat', text: 'Message your team.', path: '/chat', show: staff },
    { title: 'Reports', text: 'Cash, receivables, projects, RFIs and contracts.', path: '/reports', show: staff && ws.can('reports.view', 'finance.view', 'finance.manage', 'projects.manage') },
    { title: 'Support requests', text: 'Ask Refay Management for help and read the replies.', path: '/support-requests', show: staff },
    { title: 'Your data', text: 'Take a copy of the data your company keeps, or have the company deleted. Owners only.', path: '/your-data', show: staff && ws.current?.role === 'owner' },
    { title: 'Plan and billing', text: 'Your plan with Refay Management, what you use, and your invoices.', path: '/plan-billing', show: staff && ['owner', 'admin'].includes(ws.current?.role ?? '') },
    { title: 'Monthly statements', text: 'A saved copy of each month, emailed to the owners.', path: '/statements', show: staff && ws.can('finance.view', 'finance.manage') },
    { title: 'Bank connections', text: 'Connect a bank so its transactions arrive as payment history.', path: '/bank-links', show: staff && ws.can('finance.manage') },
    { title: 'Connected accounts', text: 'Gmail, Outlook, Google Drive and OneDrive, to send email and save reports from your own accounts.', path: '/connected-apps', show: staff },
    { title: 'Connected email', text: 'Connect your Gmail or Outlook so files you send on come from you.', path: '/connected-apps', show: ws.isClient },
    { title: 'Notification settings', text: 'Choose which notices you get in the app, on this phone and by email.', path: '/notification-settings', show: true },
    { title: 'Security and devices', text: 'App lock, the phones signed in to your account, and signing out everywhere.', path: '/security', show: true },
  ]
  return (
    <Screen>
      <Title sub={user?.email || undefined}>{user?.displayName || 'Account'}</Title>
      {ws.permissionsFailed ? <Card onPress={() => void ws.reload()} label="Try again"><Heading>Could not load what you may open</Heading><Body muted small>Some sections are hidden until this loads. Tap to try again.</Body></Card> : null}
      {lock.deviceCanLock === false ? <Notice kind="warn">This phone has no screen lock. Set a passcode, fingerprint or face unlock in the phone's settings so Refay Management can protect your data.</Notice> : null}
      {items.filter((i) => i.show).map((i) => (
        <Card key={i.path} onPress={() => router.push(i.path as never)} label={i.title}><Heading>{i.title}</Heading><Body muted small>{i.text}</Body></Card>
      ))}
      <Button title="Lock the app now" kind="secondary" onPress={lock.lockNow} />
      <Button title="Sign out" kind="danger" onPress={() => void signOut()} />
    </Screen>
  )
}
