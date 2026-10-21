import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { useGuarded } from '../../components/StepUp'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { colors, radius, space } from '../../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

type Section = 'approvals' | 'quotes' | 'rfis' | 'projects'

export default function WorkScreen() {
  const ws = useWorkspace()
  const sections: Array<{ id: Section; label: string }> = ws.isClient
    ? [{ id: 'quotes', label: 'Quotations' }, { id: 'rfis', label: 'Questions' }, { id: 'projects', label: 'Projects' }]
    : [{ id: 'approvals', label: 'Approvals' }, { id: 'rfis', label: 'RFIs' }, { id: 'projects', label: 'Projects' }]
  const [section, setSection] = useState<Section>(sections[0].id)
  const active = sections.some((s) => s.id === section) ? section : sections[0].id
  return (
    <Screen>
      <Title sub={ws.current?.name}>{ws.isClient ? 'Your projects' : 'Work'}</Title>
      <Row>
        {sections.map((s) => (
          <Pressable key={s.id} accessibilityRole="tab" accessibilityState={{ selected: active === s.id }} onPress={() => setSection(s.id)} style={{ flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, borderColor: active === s.id ? colors.accent : colors.border }}>
            <Text style={{ color: active === s.id ? colors.accent : colors.textMuted, fontWeight: '600', fontSize: 13 }}>{s.label}</Text>
          </Pressable>
        ))}
      </Row>
      {active === 'approvals' ? <Approvals /> : active === 'quotes' ? <Quotes /> : active === 'rfis' ? <Rfis /> : <Projects />}
    </Screen>
  )
}

interface Approval { id: string; title: string; requestType: string; amount: string | null; currency: string | null; justification: string | null; requesterName: string | null; deadlineAt: string | null }

function Approvals() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const list = useLoad(async () => (id ? api.get<{ requests: Approval[] }>('/api/approvals/requests', { workspaceId: id, scope: 'inbox' }) : null), [id], ['approvals'])
  const [rejecting, setRejecting] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const decide = async (a: Approval, decision: 'approve' | 'reject') => {
    setBusy(a.id); setError(null)
    try {
      await guard(() => api.post(`/api/approvals/requests/${a.id}/decide`, { workspaceId: id!, decision, comment: decision === 'reject' ? comment : '' }))
      setRejecting(null); setComment('')
      await list.reload()
    } catch (e) {
      if (!(e instanceof Error && e.message === 'Cancelled')) setError(e instanceof Error ? e.message : 'Could not record your decision')
    } finally { setBusy(null) }
  }

  const items = list.data?.requests ?? []
  return (
    <>
      {prompt}
      {error ? <Notice>{error}</Notice> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {!list.loading && items.length === 0 ? <Empty>Nothing is waiting for your approval.</Empty> : null}
      {items.map((a) => (
        <Card key={a.id}>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone="info">{a.requestType.replace(/_/g, ' ')}</Chip>{a.deadlineAt ? <Text style={{ color: colors.textDim, fontSize: 11 }}>decide by {a.deadlineAt.slice(0, 10)}</Text> : null}</Row>
          <Heading>{a.title}</Heading>
          {a.amount ? <Body>{Number(a.amount).toLocaleString()} {a.currency}</Body> : null}
          <Body muted small>From {a.requesterName ?? 'a colleague'}{a.justification ? `\n${a.justification}` : ''}</Body>
          {rejecting === a.id ? (
            <View style={{ gap: space.sm }}>
              <TextInput accessibilityLabel="Why are you rejecting it?" placeholder="Why are you rejecting it?" placeholderTextColor={colors.textDim} value={comment} onChangeText={setComment} multiline style={{ minHeight: 64, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, padding: space.md }} />
              <Button title="Reject" kind="danger" onPress={() => void decide(a, 'reject')} busy={busy === a.id} disabled={!comment.trim()} />
              <Button title="Cancel" kind="secondary" onPress={() => { setRejecting(null); setComment('') }} />
            </View>
          ) : (
            <Row>
              <View style={{ flex: 1 }}><Button title="Approve" onPress={() => void decide(a, 'approve')} busy={busy === a.id} /></View>
              <View style={{ flex: 1 }}><Button title="Reject" kind="secondary" onPress={() => setRejecting(a.id)} /></View>
            </Row>
          )}
        </Card>
      ))}
    </>
  )
}

interface Quote { id: string; quoteNumber: string; title: string; status: string; subtotal: string; currency: string; validUntil: string | null }

function Quotes() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ quotes: Quote[] }>('/api/sales/client/quotes', { workspaceId: id }) : null), [id], ['sales', 'projects'])
  const [declining, setDeclining] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const decide = async (q: Quote, decision: 'accepted' | 'declined') => {
    setBusy(q.id); setError(null)
    try {
      await api.post(`/api/sales/client/quotes/${q.id}/decision`, { workspaceId: id!, decision, ...(decision === 'declined' ? { note } : {}) })
      setDeclining(null); setNote('')
      await list.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record your decision') } finally { setBusy(null) }
  }
  const items = list.data?.quotes ?? []
  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {!list.loading && items.length === 0 ? <Empty>No quotations have been sent to you.</Empty> : null}
      {items.map((q) => (
        <Card key={q.id}>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone={q.status === 'sent' ? 'warn' : q.status === 'accepted' || q.status === 'converted' ? 'ok' : 'muted'}>{q.status}</Chip><Text style={{ color: colors.textDim, fontSize: 11 }}>{q.quoteNumber}</Text></Row>
          <Heading>{q.title}</Heading>
          <Body>{Number(q.subtotal).toLocaleString()} {q.currency}</Body>
          {q.validUntil ? <Body muted small>Valid until {q.validUntil}</Body> : null}
          {q.status === 'sent' ? (declining === q.id ? (
            <View style={{ gap: space.sm }}>
              <TextInput accessibilityLabel="Why are you declining?" placeholder="Why are you declining?" placeholderTextColor={colors.textDim} value={note} onChangeText={setNote} multiline style={{ minHeight: 64, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, padding: space.md }} />
              <Button title="Decline quotation" kind="danger" onPress={() => void decide(q, 'declined')} busy={busy === q.id} disabled={!note.trim()} />
              <Button title="Cancel" kind="secondary" onPress={() => { setDeclining(null); setNote('') }} />
            </View>
          ) : (
            <Row>
              <View style={{ flex: 1 }}><Button title="Accept quotation" onPress={() => void decide(q, 'accepted')} busy={busy === q.id} /></View>
              <View style={{ flex: 1 }}><Button title="Decline" kind="secondary" onPress={() => setDeclining(q.id)} /></View>
            </Row>
          )) : null}
        </Card>
      ))}
    </>
  )
}

interface Rfi { id: string; number: number; projectName: string; subject: string; question: string; status: string; dueDate: string | null; overdue: boolean; needsMyResponse: boolean; response: string | null }

function Rfis() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ rfis: Rfi[] }>('/api/rfis', { workspaceId: id }) : null), [id], ['projects'])
  const [answering, setAnswering] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const send = async (r: Rfi) => {
    setBusy(true); setError(null)
    try {
      await api.post(`/api/rfis/${r.id}/respond`, { workspaceId: id!, response: text })
      setAnswering(null); setText('')
      await list.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send your response') } finally { setBusy(false) }
  }
  const items = [...(list.data?.rfis ?? [])].sort((a, b) => Number(b.needsMyResponse) - Number(a.needsMyResponse))
  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {!list.loading && items.length === 0 ? <Empty>No RFIs yet.</Empty> : null}
      {items.map((r) => (
        <Card key={r.id}>
          <Row style={{ flexWrap: 'wrap' }}>
            {r.needsMyResponse ? <Chip tone="info">waiting on you</Chip> : null}
            {r.overdue ? <Chip tone="danger">overdue</Chip> : null}
            <Chip tone={r.status === 'open' ? 'warn' : 'ok'}>{r.status}</Chip>
          </Row>
          <Heading>RFI {r.number}: {r.subject}</Heading>
          <Body muted small>{r.projectName}{r.dueDate && r.status === 'open' ? ` · respond by ${r.dueDate}` : ''}</Body>
          <Body>{r.question}</Body>
          {r.response ? <Body muted small>Response: {r.response}</Body> : null}
          {r.needsMyResponse ? (answering === r.id ? (
            <View style={{ gap: space.sm }}>
              <TextInput accessibilityLabel="Your response" placeholder="Your response" placeholderTextColor={colors.textDim} value={text} onChangeText={setText} multiline style={{ minHeight: 80, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, padding: space.md }} />
              <Button title="Send response" onPress={() => void send(r)} busy={busy} disabled={!text.trim()} />
              <Button title="Cancel" kind="secondary" onPress={() => { setAnswering(null); setText('') }} />
            </View>
          ) : <Button title="Respond" onPress={() => { setAnswering(r.id); setText('') }} />) : null}
        </Card>
      ))}
    </>
  )
}

interface Project { id: string; name: string; projectNumber: string | null; status: string; dueDate: string | null; progressPercent?: number; deliverables?: { open?: number; awaitingYou?: number } }

function Projects() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ projects: Project[] }>('/api/projects', { workspaceId: id }) : null), [id], ['projects'])
  const items = list.data?.projects ?? []
  const ws = useWorkspace()
  return (
    <>
      {ws.can('projects.manage') && !ws.isClient ? <Button title="New project" onPress={() => router.push('/project-new' as never)} /> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {!list.loading && items.length === 0 ? <Empty>No projects yet.</Empty> : null}
      {items.map((p) => (
        <Card key={p.id} onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.id } })} label={p.name}>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone={p.status === 'active' ? 'ok' : 'muted'}>{p.status.replace(/_/g, ' ')}</Chip>{p.progressPercent !== undefined ? <Text style={{ color: colors.accent, fontWeight: '700' }}>{p.progressPercent}%</Text> : null}</Row>
          <Heading>{p.name}</Heading>
          <Body muted small>{p.projectNumber ?? ''}{p.dueDate ? ` · due ${p.dueDate}` : ''}{p.deliverables?.open !== undefined ? ` · ${p.deliverables.open} deliverable${p.deliverables.open === 1 ? '' : 's'} to do` : ''}{p.deliverables?.awaitingYou ? ` · ${p.deliverables.awaitingYou} waiting for you` : ''}</Body>
        </Card>
      ))}
    </>
  )
}
