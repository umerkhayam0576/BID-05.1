import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { todayLabel, todayStatus, type Leave, type Today } from '../core/people'
import { usePeople } from '../hooks/usePeople'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

const tone = (t: Today) => (t === 'absent' ? 'danger' : t === 'on_leave' || t === 'late' || t === 'not_in_yet' ? 'warn' : 'ok') as 'ok' | 'warn' | 'danger'

/** The whole company's people: who is in, away or absent today, the staff list, and leave waiting for a decision. */
export default function PeopleScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const day = new Date().toISOString().slice(0, 10)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = usePeople()
  const d = data.data
  const rows = d ? todayStatus(d.people, d.attendance, d.leave, day) : []
  const away = rows.filter((r) => r.today === 'absent' || r.today === 'on_leave')
  const waiting = (d?.leave ?? []).filter((l) => l.status === 'pending')

  const decide = async (l: Leave, status: 'approved' | 'declined') => {
    setError(null); setMessage(null)
    try {
      await api.request(`/api/workspace/hr/leave-requests/${l.id}`, { method: 'PATCH', body: { workspaceId: id, status } })
      setMessage(`Leave ${status} for ${l.employeeName}.`); await data.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the decision') }
  }

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Everyone in the company, today">People</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          <Card>
            <Heading>Today</Heading>
            {d.canViewAttendance
              ? <Body>{rows.filter((r) => ['working', 'late', 'remote', 'half_day'].includes(r.today)).length} in · {away.length} away or absent · {rows.filter((r) => r.today === 'not_in_yet').length} not in yet</Body>
              : <Body muted small>Attendance is not part of your access.</Body>}
            {away.map((r) => <Row key={r.id} style={{ justifyContent: 'space-between' }}><Body>{r.name}</Body><Chip tone={tone(r.today)}>{todayLabel[r.today]}</Chip></Row>)}
          </Card>
          {waiting.length > 0 ? <Heading>Leave waiting for you</Heading> : null}
          {waiting.map((l) => (
            <Card key={l.id}>
              <Body>{l.employeeName}</Body>
              <Body muted small>{l.leaveType}, {l.startDate} to {l.endDate}{l.reason ? ` · ${l.reason}` : ''}</Body>
              {d.canManageLeave ? <Row><Button title="Approve" onPress={() => void decide(l, 'approved')} /><Button title="Decline" kind="secondary" onPress={() => void decide(l, 'declined')} /></Row> : null}
            </Card>
          ))}
          <Heading>Staff</Heading>
          {rows.length === 0 ? <Empty>No staff yet.</Empty> : null}
          {rows.map((r) => (
            <Card key={r.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Body>{r.name}</Body>
                {d.canViewAttendance ? <Chip tone={tone(r.today)}>{todayLabel[r.today]}</Chip> : null}
              </Row>
              <Text style={{ color: colors.textMuted }}>{[r.title, r.department].filter(Boolean).join(' · ') || 'No title set'}</Text>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  )
}
