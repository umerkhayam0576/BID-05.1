import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { ProjectManage, UploadVersion } from '../../components/ProjectManage'
import { useWorkspace } from '../../state/workspace'
import { colors, radius, space } from '../../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Detail {
  canManage?: boolean
  project: { id: string; name: string; status: string; dueDate: string | null; projectNumber?: string | null }
  tasks?: Array<{ id: string; title: string; status: string; dueDate: string | null; assigneeName?: string | null }>
  deliverables?: Array<{ id: string; title: string; status: string; dueDate: string | null }>
  messages?: Array<{ id: string; body: string; authorName: string | null; at: string }>
}

const tone = (status: string) => (['done', 'accepted', 'completed'].includes(status) ? 'ok' : ['submitted', 'internal_review', 'in_review', 'approved_for_submission'].includes(status) ? 'info' : ['revision_requested', 'changes_requested'].includes(status) ? 'warn' : 'muted') as 'ok' | 'info' | 'warn' | 'muted'

export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { api } = useAuth()
  const workspace = useWorkspace()
  const ws = workspace.current?.id
  const [noting, setNoting] = useState<{ id: string; action: 'return' | 'request_revision' } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const data = useLoad(async () => (ws && id ? api.get<Detail>(`/api/projects/${id}`, { workspaceId: ws }) : null), [ws, id], ['projects'])
  const d = data.data

  const act = async (deliverableId: string, action: string, withNote?: string) => {
    setBusy(`${deliverableId}${action}`); setError(null)
    try {
      await api.post(`/api/projects/deliverables/${deliverableId}/transition`, { workspaceId: ws!, action, ...(withNote ? { note: withNote } : {}) })
      setNoting(null); setNote('')
      await data.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }
  // What the signed-in person can do with a deliverable depends on where it stands. The server checks again and refuses anything not allowed.
  const buttons = (x: { id: string; status: string }) => {
    if (workspace.isClient) return x.status === 'submitted' ? [['accept', 'Accept delivery', 'primary'], ['request_revision', 'Request a revision', 'secondary']] as const : []
    if (x.status === 'internal_review') return [['approve', 'Approve', 'primary'], ['return', 'Send back', 'secondary']] as const
    if (x.status === 'approved_for_submission' && workspace.can('projects.manage')) return [['submit_client', 'Deliver to the client', 'primary']] as const
    return []
  }
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      {data.loading && !d ? <Loading /> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {d ? (
        <>
          <Title sub={`${d.project.projectNumber ?? ''}${d.project.dueDate ? ` · due ${d.project.dueDate}` : ''}`}>{d.project.name}</Title>
          <Row><Chip tone="info">{d.project.status.replace(/_/g, ' ')}</Chip></Row>
          {d.canManage && !workspace.isClient && ws ? <ProjectManage key={`${d.project.id}|${d.project.name}|${d.project.dueDate}|${d.project.status}`} workspaceId={ws} project={d.project} onChanged={data.reload} /> : null}
          <Heading>Deliverables</Heading>
          {(d.deliverables ?? []).length === 0 ? <Empty>No deliverables yet.</Empty> : (d.deliverables ?? []).map((x) => (
            <Card key={x.id}>
              <Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(x.status)}>{x.status.replace(/_/g, ' ')}</Chip>{x.dueDate ? <Body muted small>due {x.dueDate}</Body> : null}</Row>
              <Body>{x.title}</Body>
              {noting?.id === x.id ? (
                <View style={{ gap: space.sm }}>
                  <TextInput accessibilityLabel="What needs to change?" placeholder="What needs to change?" placeholderTextColor={colors.textDim} value={note} onChangeText={setNote} multiline style={{ minHeight: 64, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, padding: space.md }} />
                  <Button title="Send" onPress={() => void act(x.id, noting.action, note)} busy={busy === `${x.id}${noting.action}`} disabled={!note.trim()} />
                  <Button title="Cancel" kind="secondary" onPress={() => { setNoting(null); setNote('') }} />
                </View>
              ) : null}
              {noting?.id !== x.id && !workspace.isClient && ws && ['draft', 'revision_requested'].includes(x.status) ? <UploadVersion workspaceId={ws} deliverableId={x.id} onDone={data.reload} /> : null}
              {noting?.id === x.id ? null : buttons(x).map(([action, label, kind]) => (
                <Button key={action} title={label} kind={kind} busy={busy === `${x.id}${action}`} onPress={() => (action === 'return' || action === 'request_revision' ? setNoting({ id: x.id, action }) : void act(x.id, action))} />
              ))}
            </Card>
          ))}
          {d.tasks ? (
            <>
              <Heading>Tasks</Heading>
              {d.tasks.length === 0 ? <Empty>No tasks yet.</Empty> : d.tasks.map((t) => (
                <Card key={t.id}><Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(t.status)}>{t.status.replace(/_/g, ' ')}</Chip>{t.dueDate ? <Body muted small>due {t.dueDate}</Body> : null}</Row><Body>{t.title}</Body>{t.assigneeName ? <Body muted small>{t.assigneeName}</Body> : null}</Card>
              ))}
            </>
          ) : null}
          {(d.messages ?? []).length > 0 ? (
            <>
              <Heading>Messages</Heading>
              {(d.messages ?? []).slice(-10).map((m) => <Card key={m.id}><Body small muted>{m.authorName ?? 'Someone'} · {m.at.slice(0, 10)}</Body><Body>{m.body}</Body></Card>)}
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  )
}
