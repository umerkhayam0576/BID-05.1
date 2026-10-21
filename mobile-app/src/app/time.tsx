import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Entry { id: string; projectId: string; projectName?: string | null; status: string; approvalStatus: string; elapsedSeconds: number; startedAt: string; note: string | null }
interface Hr { employee: { name: string }; attendance: Array<{ id: string; attendanceDate: string; clockIn: string | null; clockOut: string | null }>; canClock: boolean }

const clock = (seconds: number) => `${Math.floor(seconds / 3600)}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—')
const tone = (s: string) => (s === 'approved' ? 'ok' : s === 'submitted' ? 'info' : s === 'rejected' ? 'danger' : 'muted') as 'ok' | 'info' | 'danger' | 'muted'

/** Clock in and out for the day, and track time on a project with a timer. Everything is the same record the website shows. */
export default function TimeScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const month = new Date().toISOString().slice(0, 7)
  const hr = useLoad(async () => (id ? api.get<Hr>('/api/workspace/hr/me', { workspaceId: id, month }).catch(() => null) : null), [id])
  const active = useLoad(async () => (id ? api.get<{ entry: Entry | null }>('/api/time/active', { workspaceId: id }) : null), [id])
  const entries = useLoad(async () => (id ? api.get<{ entries: Entry[] }>('/api/time/entries', { workspaceId: id }) : null), [id])
  const projects = useLoad(async () => (id ? api.get<{ projects: Array<{ id: string; name: string; status: string }> }>('/api/projects', { workspaceId: id }) : null), [id])
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)

  // The running timer is counted on the phone between refreshes, from the time the server last reported.
  const [base, setBase] = useState<{ at: number; seconds: number } | null>(null)
  useEffect(() => { const e = active.data?.entry; setBase(e ? { at: Date.now(), seconds: e.elapsedSeconds } : null) }, [active.data])
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 1000); return () => clearInterval(t) }, [])

  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key); setError(null); setMessage(null)
    try { await work(); if (done) setMessage(done); await Promise.all([hr.reload(), active.reload(), entries.reload()]) } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }

  const today = new Date().toISOString().slice(0, 10)
  const todayRow = hr.data?.attendance.find((a) => a.attendanceDate === today)
  const entry = active.data?.entry ?? null
  const shown = entry ? (entry.status === 'running' && base ? base.seconds + Math.floor((Date.now() - base.at) / 1000) : entry.elapsedSeconds) : 0
  void tick
  const finished = (entries.data?.entries ?? []).filter((e) => e.status === 'stopped')
  const submittable = finished.filter((e) => e.approvalStatus === 'open' || e.approvalStatus === 'rejected')
  const activeProjects = (projects.data?.projects ?? []).filter((p) => p.status === 'active')

  return (
    <Screen onRefresh={async () => { await Promise.all([hr.reload(), active.reload(), entries.reload()]) }}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Your day and your project time">Time</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}

      {hr.data?.canClock ? (
        <Card>
          <Heading>Today at work</Heading>
          <Body muted small>In {hhmm(todayRow?.clockIn ?? null)} · Out {hhmm(todayRow?.clockOut ?? null)}</Body>
          {!todayRow?.clockIn ? <Button title="Clock in" busy={busy === 'in'} onPress={() => void run('in', () => api.post('/api/workspace/hr/me/clock', { workspaceId: id!, action: 'in' }), 'Clocked in.')} />
            : !todayRow.clockOut ? <Button title="Clock out" kind="secondary" busy={busy === 'out'} onPress={() => void run('out', () => api.post('/api/workspace/hr/me/clock', { workspaceId: id!, action: 'out' }), 'Clocked out.')} />
              : <Chip tone="ok">day complete</Chip>}
        </Card>
      ) : null}

      <Card>
        <Heading>Project timer</Heading>
        {active.loading && !active.data ? <Loading /> : null}
        {entry ? (
          <>
            <Text style={{ color: colors.text, fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{clock(shown)}</Text>
            <Body muted small>{entry.projectName ?? activeProjects.find((p) => p.id === entry.projectId)?.name ?? 'Project'} · {entry.status}</Body>
            <Row>
              <View style={{ flex: 1 }}>{entry.status === 'running'
                ? <Button title="Pause" kind="secondary" busy={busy === 'pause'} onPress={() => void run('pause', () => api.post('/api/time/pause', { workspaceId: id! }))} />
                : <Button title="Resume" busy={busy === 'resume'} onPress={() => void run('resume', () => api.post('/api/time/resume', { workspaceId: id! }))} />}</View>
              <View style={{ flex: 1 }}><Button title="Stop" kind="danger" busy={busy === 'stop'} onPress={() => void run('stop', () => api.post('/api/time/stop', { workspaceId: id!, entryId: entry.id }), 'Timer stopped.')} /></View>
            </Row>
          </>
        ) : choosing ? (
          <View style={{ gap: space.sm }}>
            <Body small muted>Which project?</Body>
            {activeProjects.length === 0 ? <Empty>No active projects you can track time on.</Empty> : activeProjects.map((p) => (
              <Button key={p.id} title={p.name} kind="secondary" busy={busy === p.id} onPress={() => void run(p.id, async () => { await api.post('/api/time/start', { workspaceId: id!, projectId: p.id }); setChoosing(false) })} />
            ))}
            <Button title="Cancel" kind="secondary" onPress={() => setChoosing(false)} />
          </View>
        ) : <Button title="Start a timer" onPress={() => setChoosing(true)} />}
      </Card>

      <Row style={{ justifyContent: 'space-between' }}>
        <Heading>Recent time</Heading>
        {submittable.length > 0 ? <Button title={`Submit ${submittable.length} for approval`} kind="secondary" busy={busy === 'submit'} onPress={() => void run('submit', () => api.post('/api/time/entries/submit', { workspaceId: id!, entryIds: submittable.map((e) => e.id) }), 'Sent to your manager.')} /> : null}
      </Row>
      {entries.loading && !entries.data ? <Loading /> : null}
      {finished.length === 0 && !entries.loading ? <Empty>No finished time yet.</Empty> : null}
      {finished.slice(0, 20).map((e) => (
        <Pressable key={e.id} accessibilityRole="text"><Card>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(e.approvalStatus)}>{e.approvalStatus}</Chip><Text style={{ color: colors.textDim, fontSize: 11 }}>{e.startedAt.slice(0, 10)}</Text></Row>
          <Body>{clock(e.elapsedSeconds)} · {e.projectName ?? 'Project'}</Body>
          {e.note ? <Body muted small>{e.note}</Body> : null}
        </Card></Pressable>
      ))}
    </Screen>
  )
}
