import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Reminder { id: string; title: string; note: string; dueAt: string; createdByName: string; mine: boolean; done: boolean }

const soon = () => { const d = new Date(Date.now() + 3_600_000); return { date: d.toISOString().slice(0, 10), time: `${String(d.getHours()).padStart(2, '0')}:00` } }

export default function RemindersScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ reminders: Reminder[] }>('/api/comms/reminders', { workspaceId: id }) : null), [id])
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(soon().date)
  const [time, setTime] = useState(soon().time)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const dueAt = new Date(`${date}T${time}:00`)
  const dueOk = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) && !Number.isNaN(dueAt.getTime())
  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key); setError(null)
    try { await work(); await list.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }

  const open = (list.data?.reminders ?? []).filter((r) => !r.done)
  const done = (list.data?.reminders ?? []).filter((r) => r.done)
  return (
    <Screen onRefresh={list.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="You are told when each one falls due">Reminders</Title>
      {error ? <Notice>{error}</Notice> : null}
      <Card>
        <Heading>New reminder</Heading>
        <Field label="What should you be reminded of?" value={title} onChangeText={setTitle} />
        <Row>
          <Field label="Date" value={date} onChangeText={setDate} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
          <Field label="Time (24 hour)" value={time} onChangeText={setTime} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
        </Row>
        <Button title="Set reminder" busy={busy === 'new'} disabled={!title.trim() || !dueOk} onPress={() => void run('new', async () => { await api.post('/api/comms/reminders', { workspaceId: id!, title, dueAt: dueAt.toISOString(), audience: { mode: 'none' } }); setTitle('') })} />
      </Card>
      {list.loading && !list.data ? <Loading /> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.data && open.length === 0 ? <Empty>No open reminders.</Empty> : null}
      {open.map((r) => {
        const late = new Date(r.dueAt).getTime() < Date.now()
        return (
          <Card key={r.id}>
            <Row style={{ justifyContent: 'space-between' }}>{late ? <Chip tone="danger">due</Chip> : <Chip tone="info">upcoming</Chip>}<Text style={{ color: colors.textDim, fontSize: 11 }}>{new Date(r.dueAt).toLocaleString()}</Text></Row>
            <Heading>{r.title}</Heading>
            {!r.mine ? <Body muted small>From {r.createdByName}</Body> : null}
            {r.note ? <Body muted small>{r.note}</Body> : null}
            <Button title="Mark done" kind="secondary" busy={busy === r.id} onPress={() => void run(r.id, () => api.post(`/api/comms/reminders/${r.id}/done`, { workspaceId: id! }))} />
          </Card>
        )
      })}
      {done.length > 0 ? <Heading>Done</Heading> : null}
      {done.slice(0, 10).map((r) => <Card key={r.id}><Body muted>{r.title}</Body></Card>)}
    </Screen>
  )
}
