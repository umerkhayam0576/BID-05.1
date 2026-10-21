import { router, useLocalSearchParams } from 'expo-router'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Detail {
  project: { id: string; name: string; status: string; dueDate: string | null; projectNumber?: string | null }
  tasks?: Array<{ id: string; title: string; status: string; dueDate: string | null; assigneeName?: string | null }>
  deliverables?: Array<{ id: string; title: string; status: string; dueDate: string | null }>
  messages?: Array<{ id: string; body: string; authorName: string | null; at: string }>
}

const tone = (status: string) => (['done', 'accepted', 'completed'].includes(status) ? 'ok' : ['submitted', 'internal_review', 'in_review', 'approved_for_submission'].includes(status) ? 'info' : ['revision_requested', 'changes_requested'].includes(status) ? 'warn' : 'muted') as 'ok' | 'info' | 'warn' | 'muted'

export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { api } = useAuth()
  const ws = useWorkspace().current?.id
  const data = useLoad(async () => (ws && id ? api.get<Detail>(`/api/projects/${id}`, { workspaceId: ws }) : null), [ws, id])
  const d = data.data
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      {data.loading && !d ? <Loading /> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {d ? (
        <>
          <Title sub={`${d.project.projectNumber ?? ''}${d.project.dueDate ? ` · due ${d.project.dueDate}` : ''}`}>{d.project.name}</Title>
          <Row><Chip tone="info">{d.project.status.replace(/_/g, ' ')}</Chip></Row>
          <Heading>Deliverables</Heading>
          {(d.deliverables ?? []).length === 0 ? <Empty>No deliverables yet.</Empty> : (d.deliverables ?? []).map((x) => (
            <Card key={x.id}><Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(x.status)}>{x.status.replace(/_/g, ' ')}</Chip>{x.dueDate ? <Body muted small>due {x.dueDate}</Body> : null}</Row><Body>{x.title}</Body></Card>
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
