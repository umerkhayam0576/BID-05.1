import { router } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Req { id: string; subject: string; category: string; status: 'open' | 'answered' | 'closed'; by: string; mine: boolean; lastMessageAt: string; newReply: boolean }
interface Detail { id: string; subject: string; status: Req['status']; by: string; messages: Array<{ id: string; fromPlatform: boolean; author: string; body: string; createdAt: string }> }

const STATUS: Record<Req['status'], string> = { open: 'Waiting for support', answered: 'Support replied', closed: 'Closed' }
const KINDS: Array<[string, string]> = [['question', 'A question'], ['problem', 'Not working'], ['billing', 'Billing'], ['other', 'Other']]
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Ask Refay Management for help and read the replies. Employees see their own requests; owners and admins see the whole company's. */
export default function SupportRequestsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ requests: Req[]; seesAll: boolean }>('/api/support-requests', { workspaceId: id }) : null), [id])
  const [openId, setOpenId] = useState<string | null>(null)
  const thread = useLoad(async () => (id && openId ? api.get<Detail>(`/api/support-requests/${openId}`, { workspaceId: id }) : null), [id, openId])
  const [writing, setWriting] = useState(false)
  const [form, setForm] = useState({ subject: '', category: 'question', body: '' })
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work(); await Promise.all([list.reload(), thread.reload()]) } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong') } finally { setBusy(false) }
  }
  const d = thread.data

  return (
    <Screen onRefresh={async () => { await Promise.all([list.reload(), thread.reload()]) }}>
      <Button title="‹ Back" kind="secondary" onPress={() => (openId || writing ? (setOpenId(null), setWriting(false)) : router.back())} />
      <Title sub="Ask Refay Management for help">Support requests</Title>
      {error ? <Notice>{error}</Notice> : null}

      {writing ? (
        <Card>
          <Heading>New request</Heading>
          <Field label="Subject" value={form.subject} onChangeText={(v) => setForm({ ...form, subject: v })} maxLength={150} />
          <Row style={{ flexWrap: 'wrap' }}>{KINDS.map(([key, label]) => <Button key={key} title={label} kind={form.category === key ? 'primary' : 'secondary'} onPress={() => setForm({ ...form, category: key })} />)}</Row>
          <Field label="Tell us more" value={form.body} onChangeText={(v) => setForm({ ...form, body: v })} multiline maxLength={2000} />
          <Button title="Send request" busy={busy} disabled={form.subject.trim().length < 3 || !form.body.trim()} onPress={() => void act(async () => { if (!id) return; const r = await api.post<{ id: string }>('/api/support-requests', { workspaceId: id, ...form }); setForm({ subject: '', category: 'question', body: '' }); setWriting(false); setOpenId(r.id) })} />
          <Button title="Cancel" kind="secondary" onPress={() => setWriting(false)} />
        </Card>
      ) : openId ? (
        d ? (
          <>
            <Card>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{d.subject}</Heading><Chip tone={d.status === 'answered' ? 'ok' : d.status === 'closed' ? 'muted' : 'warn'}>{STATUS[d.status]}</Chip></Row>
              <Body muted small>Asked by {d.by}</Body>
            </Card>
            {d.messages.map((m) => (
              <Card key={m.id}>
                <Body muted small>{m.author} · {when(m.createdAt)}</Body>
                <Body>{m.body}</Body>
              </Card>
            ))}
            <Card>
              <Field label={d.status === 'closed' ? 'Reply (this reopens the request)' : 'Your reply'} value={reply} onChangeText={setReply} multiline maxLength={2000} />
              <Button title="Send reply" busy={busy} disabled={!reply.trim()} onPress={() => void act(async () => { if (!id) return; await api.post(`/api/support-requests/${d.id}/reply`, { workspaceId: id, body: reply }); setReply('') })} />
              <Button title={d.status === 'closed' ? 'Reopen request' : 'Close request'} kind="secondary" busy={busy} onPress={() => void act(async () => { if (!id) return; await api.post(`/api/support-requests/${d.id}/${d.status === 'closed' ? 'reopen' : 'close'}`, { workspaceId: id }) })} />
            </Card>
          </>
        ) : <Loading />
      ) : (
        <>
          <Button title="New request" onPress={() => setWriting(true)} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && list.data.requests.length === 0 ? <Empty>No requests yet.</Empty> : null}
          {(list.data?.requests ?? []).map((r) => (
            <Card key={r.id} onPress={() => setOpenId(r.id)} label={r.subject}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{r.subject}</Heading>{r.newReply ? <Chip tone="ok">New reply</Chip> : null}</Row>
              <View><Body muted small>{STATUS[r.status]}{list.data?.seesAll && !r.mine ? ` · ${r.by}` : ''} · {when(r.lastMessageAt)}</Body></View>
            </Card>
          ))}
        </>
      )}
    </Screen>
  )
}
