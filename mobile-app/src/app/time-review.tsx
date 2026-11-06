import { router } from 'expo-router'
import { useState } from 'react'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Entry { id: string; userId: string; projectName?: string | null; accumulatedSeconds: number; startedAt: string; note: string | null }
interface Member { userId: string; email: string; displayName: string | null }

const hours = (s: number) => `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`

/** Time that people have sent for approval: approve it, send it back with a reason, or correct the minutes first. */
export default function TimeReviewScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [mode, setMode] = useState<{ id: string; kind: 'return' | 'correct' } | null>(null)
  const [text, setText] = useState('')
  const [minutes, setMinutes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async () => {
    if (!id) return null
    const list = await api.get<{ entries: Entry[] }>('/api/time/entries', { workspaceId: id, userId: 'all', approvalStatus: 'submitted' })
    const members = await api.get<{ members: Member[] }>(`/api/entities/${id}/members`).catch(() => ({ members: [] as Member[] }))
    return { entries: list.entries, names: Object.fromEntries(members.members.map((m) => [m.userId, m.displayName ?? m.email])) as Record<string, string> }
  }, [id], ['projects', 'time'])

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(null); setMessage(null)
    try { await work(); setMessage(done); setMode(null); setText(''); setMinutes(''); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(false) }
  }
  const review = (e: Entry, decision: 'approved' | 'rejected', note?: string) => run(() => api.post(`/api/time/entries/${e.id}/review`, { workspaceId: id, decision, ...(note ? { note } : {}) }), decision === 'approved' ? 'Time approved.' : 'Sent back to the person.')
  const correct = (e: Entry) => run(() => api.request(`/api/time/entries/${e.id}/correct`, { method: 'PATCH', body: { workspaceId: id, seconds: Math.round(Number(minutes) * 60), note: text.trim() } }), 'Time corrected. It still needs your approval.')

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Time sent to you for approval">Time to review</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !data.data ? <Loading /> : null}
      {data.data && data.data.entries.length === 0 ? <Empty>No time is waiting for approval.</Empty> : null}
      {(data.data?.entries ?? []).map((e) => (
        <Card key={e.id}>
          <Row style={{ justifyContent: 'space-between' }}><Heading>{data.data!.names[e.userId] ?? 'A team member'}</Heading><Chip tone="warn">{hours(e.accumulatedSeconds)}</Chip></Row>
          <Body muted small>{e.projectName ?? 'No project'} · {e.startedAt.slice(0, 10)}</Body>
          {e.note ? <Body small>{e.note}</Body> : null}
          {mode?.id === e.id && mode.kind === 'return' ? (
            <>
              <Field label="Why is it sent back?" value={text} onChangeText={setText} />
              <Button title="Send back" busy={busy} disabled={!text.trim()} onPress={() => void review(e, 'rejected', text.trim())} />
              <Button title="Cancel" kind="secondary" onPress={() => setMode(null)} />
            </>
          ) : mode?.id === e.id ? (
            <>
              <Field label="Correct minutes" keyboardType="number-pad" value={minutes} onChangeText={setMinutes} />
              <Field label="Reason for the correction" value={text} onChangeText={setText} />
              <Button title="Save correction" busy={busy} disabled={!/^\d{1,4}$/.test(minutes) || Number(minutes) > 1440 || !text.trim()} onPress={() => void correct(e)} />
              <Button title="Cancel" kind="secondary" onPress={() => setMode(null)} />
            </>
          ) : (
            <>
              <Button title="Approve" busy={busy} onPress={() => void review(e, 'approved')} />
              <Button title="Send back" kind="secondary" onPress={() => { setMode({ id: e.id, kind: 'return' }); setText('') }} />
              <Button title="Correct the time" kind="secondary" onPress={() => { setMode({ id: e.id, kind: 'correct' }); setText(''); setMinutes(String(Math.round(e.accumulatedSeconds / 60))) }} />
            </>
          )}
        </Card>
      ))}
    </Screen>
  )
}
