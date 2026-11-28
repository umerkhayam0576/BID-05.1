import { router } from 'expo-router'
import { Pressable, Text, View } from 'react-native'
import { DeliveriesSection, MoneySection, PeopleTodaySection, ProjectsSection, RemindersSection } from '../../components/HomeSections'
import type { HomeData } from '../../core/home'
import { todayStatus } from '../../core/people'
import { useLoad } from '../../hooks/useLoad'
import { usePeople } from '../../hooks/usePeople'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { colors, radius, space } from '../../theme'
import { Body, Card, Chip, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Today { unread: number; reminders: number; approvals: number | null; rfisWaiting: number | null; rfisOverdue: number; projects: number | null; quotes: number | null; files: number | null; unpaid: number | null }

export default function TodayScreen() {
  const { api, user } = useAuth()
  const ws = useWorkspace()
  // A suspended company refuses everything, so nothing is loaded for it (it would only show errors); the notice below says why.
  const companyStatus = ws.current?.status ?? 'active'
  const id = companyStatus === 'suspended' ? undefined : ws.current?.id
  const data = useLoad<Today | null>(async () => {
    if (!id) return null
    const safe = <T,>(p: Promise<T>) => p.catch(() => null)
    const [summary, approvals, rfis, projects, quotes, files, money] = await Promise.all([
      safe(api.get<{ unreadNotifications: number; openReminders: number }>('/api/comms/summary', { workspaceId: id })),
      ws.isClient ? Promise.resolve(null) : safe(api.get<{ requests: unknown[] }>('/api/approvals/requests', { workspaceId: id, scope: 'inbox' })),
      safe(api.get<{ summary: { needsMyResponse: number; overdue: number } }>('/api/rfis', { workspaceId: id })),
      safe(api.get<{ projects: Array<{ status: string }> }>('/api/projects', { workspaceId: id })),
      ws.isClient ? safe(api.get<{ quotes: Array<{ status: string }> }>('/api/sales/client/quotes', { workspaceId: id })) : Promise.resolve(null),
      ws.isClient ? safe(api.get<{ files: Array<{ status: string }> }>('/api/client-portal/files', { workspaceId: id })) : Promise.resolve(null),
      ws.isClient ? safe(api.get<{ invoices: Array<{ balance: string }> }>('/api/client-portal/finance', { workspaceId: id })) : Promise.resolve(null),
    ])
    return {
      unread: summary?.unreadNotifications ?? 0, reminders: summary?.openReminders ?? 0,
      approvals: approvals ? approvals.requests.length : null, rfisWaiting: rfis?.summary.needsMyResponse ?? null, rfisOverdue: rfis?.summary.overdue ?? 0,
      projects: projects ? projects.projects.filter((p) => !['completed', 'cancelled', 'archived'].includes(p.status)).length : null,
      quotes: quotes ? quotes.quotes.filter((q) => q.status === 'sent').length : null,
      files: files ? files.files.filter((f) => f.status === 'submitted').length : null,
      unpaid: money ? money.invoices.filter((i) => Number(i.balance) > 0).length : null,
    }
  }, [id, ws.isClient])

  // The company's own people also see the day's deliveries and reminders, the projects, and the whole money picture.
  const home = useLoad(async () => (id && !ws.isClient ? api.get<HomeData>('/api/home', { workspaceId: id }) : null), [id, ws.isClient], ['projects', 'finance', 'approvals', 'notifications'])
  const h = home.data
  const people = usePeople(!ws.isClient && ws.can('hr.employees.view', 'hr.attendance.view'))
  const peopleRows = people.data ? todayStatus(people.data.people, people.data.attendance, people.data.leave, new Date().toISOString().slice(0, 10)) : []
  const finishReminder = async (reminderId: string) => { await api.post(`/api/comms/reminders/${reminderId}/done`, { workspaceId: id! }); await home.reload() }

  const tile = (label: string, value: number | null, onPress: () => void, warn = false) => value === null ? null : (
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} onPress={onPress} style={{ width: '48%', backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg }}>
      <Text style={{ color: warn && value > 0 ? colors.danger : colors.text, fontSize: 28, fontWeight: '800' }}>{value}</Text>
      <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>{label}</Text>
    </Pressable>
  )

  const d = data.data
  return (
    <Screen onRefresh={async () => { await ws.reload(); await data.reload(); await home.reload(); await people.reload() }}>
      <Title sub={ws.current?.name}>Hello{user?.displayName ? `, ${user.displayName.split(' ')[0]}` : ''}</Title>
      {ws.workspaces.length > 1 ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {ws.workspaces.map((w) => (
            <Pressable key={w.id} accessibilityRole="button" accessibilityState={{ selected: w.id === id }} onPress={() => ws.select(w.id)} style={{ borderWidth: 1, borderColor: w.id === id ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
              <Text style={{ color: w.id === id ? colors.accent : colors.textMuted, fontSize: 12 }}>{w.name}</Text>
            </Pressable>
          ))}
        </Row>
      ) : null}
      {ws.error ? <Notice>{ws.error}</Notice> : null}
      {companyStatus === 'pending' ? <Notice kind="warn">{ws.current?.name} is waiting for Refay Management to approve it. You can set it up now; inviting clients, sending email and connecting a bank start once it is approved.</Notice> : null}
      {companyStatus === 'rejected' ? <Notice kind="warn">{ws.current?.name} was not approved{ws.current?.statusReason ? `: ${ws.current.statusReason}` : '.'} Inviting clients, sending email and connecting a bank stay switched off.</Notice> : null}
      {companyStatus === 'suspended' ? <Notice kind="warn">{ws.current?.name} is suspended{ws.current?.statusReason ? `: ${ws.current.statusReason}` : '.'} Nothing in it can be opened until Refay Management reactivates it.</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {(ws.loading || data.loading) && !d ? <Loading /> : null}
      {d ? (
        <>
          <Row style={{ flexWrap: 'wrap', gap: space.sm, justifyContent: 'space-between' }}>
            {tile('Approvals waiting on you', d.approvals, () => router.push('/work'), true)}
            {tile('RFIs waiting on you', d.rfisWaiting, () => router.push('/work'), true)}
            {tile('Quotations to decide', d.quotes, () => router.push('/work'), true)}
            {tile('Deliveries to review', d.files, () => router.push('/files' as never), true)}
            {tile('Unpaid invoices', d.unpaid, () => router.push('/my-money' as never))}
            {tile('Active projects', d.projects, () => router.push('/work'))}
            {tile('Unread notifications', d.unread, () => router.push('/inbox'))}
            {tile('Open reminders', d.reminders, () => router.push('/inbox'))}
          </Row>
          {d.rfisOverdue > 0 ? <Notice kind="warn">{d.rfisOverdue} RFI{d.rfisOverdue === 1 ? ' is' : 's are'} past the date to respond.</Notice> : null}
          {d.approvals === 0 && d.rfisWaiting === 0 && d.unread === 0 ? <Card><Heading>You are all caught up</Heading><Body muted>Nothing is waiting on you.</Body></Card> : null}
        </>
      ) : null}
      {home.error && !ws.isClient ? <Notice>{home.error}</Notice> : null}
      {h ? (
        <>
          {people.data ? <PeopleTodaySection rows={peopleRows} canViewAttendance={people.data.canViewAttendance} onOpen={() => router.push('/people' as never)} /> : null}
          <RemindersSection items={h.reminders} onDone={finishReminder} />
          <DeliveriesSection data={h.deliveries} />
          <ProjectsSection data={h.projects} />
          {h.finance ? <MoneySection finance={h.finance} /> : null}
        </>
      ) : null}
      {!ws.loading && ws.workspaces.length === 0 && !ws.error ? <Card><Heading>No company yet</Heading><Body muted>Ask your administrator to invite you, then pull down to refresh.</Body><Chip tone="warn">no access</Chip></Card> : null}
      <View style={{ height: space.md }} />
    </Screen>
  )
}
