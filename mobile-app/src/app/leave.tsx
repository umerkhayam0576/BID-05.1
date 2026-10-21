import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Hr { leaveRequests: Array<{ id: string; leaveType: string; startDate: string; endDate: string; reason: string | null; status: string }>; canRequestLeave: boolean }
const TYPES = [['annual', 'Annual'], ['sick', 'Sick'], ['unpaid', 'Unpaid'], ['other', 'Other']] as const
const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d
const tone = (s: string) => (s === 'approved' ? 'ok' : s === 'rejected' ? 'danger' : 'warn') as 'ok' | 'danger' | 'warn'

export default function LeaveScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const today = new Date().toISOString().slice(0, 10)
  const hr = useLoad(async () => (id ? api.get<Hr>('/api/workspace/hr/me', { workspaceId: id, month: today.slice(0, 7) }) : null), [id], ['people', 'approvals'])
  const [type, setType] = useState<string>('annual')
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const problem = !valid(start) || !valid(end) ? 'Dates must look like 2026-12-31.' : end < start ? 'The last day cannot be before the first day.' : null
  const send = async () => {
    setBusy(true); setError(null); setMessage(null)
    try {
      await api.post('/api/workspace/hr/me/leave-requests', { workspaceId: id!, leaveType: type, startDate: start, endDate: end, reason })
      setMessage('Request sent to your manager.'); setReason('')
      await hr.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the request') } finally { setBusy(false) }
  }

  return (
    <Screen onRefresh={hr.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Ask for time off and see how your requests are going">Leave</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {hr.error ? <Notice>{hr.error}</Notice> : null}
      {hr.loading && !hr.data ? <Loading /> : null}
      {hr.data?.canRequestLeave ? (
        <Card>
          <Heading>New request</Heading>
          <Row style={{ flexWrap: 'wrap' }}>
            {TYPES.map(([key, label]) => (
              <Pressable key={key} accessibilityRole="radio" accessibilityState={{ selected: type === key }} onPress={() => setType(key)} style={{ borderWidth: 1, borderColor: type === key ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }}>
                <Text style={{ color: type === key ? colors.accent : colors.textMuted, fontWeight: '600' }}>{label}</Text>
              </Pressable>
            ))}
          </Row>
          <Field label="First day (YYYY-MM-DD)" value={start} onChangeText={setStart} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
          <Field label="Last day (YYYY-MM-DD)" value={end} onChangeText={setEnd} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
          <Field label="Reason (optional)" value={reason} onChangeText={setReason} multiline />
          {problem ? <Body small muted>{problem}</Body> : null}
          <Button title="Send request" onPress={send} busy={busy} disabled={!!problem} />
        </Card>
      ) : hr.data ? <Notice kind="warn">Your role cannot request leave here. Ask your manager.</Notice> : null}
      <Heading>This month</Heading>
      {hr.data && hr.data.leaveRequests.length === 0 ? <Empty>No leave requests this month.</Empty> : null}
      {(hr.data?.leaveRequests ?? []).map((l) => (
        <Card key={l.id}><Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(l.status)}>{l.status}</Chip><Text style={{ color: colors.textDim, fontSize: 11 }}>{l.leaveType}</Text></Row><Body>{l.startDate} to {l.endDate}</Body>{l.reason ? <Body muted small>{l.reason}</Body> : null}</Card>
      ))}
    </Screen>
  )
}
