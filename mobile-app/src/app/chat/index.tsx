import { router } from 'expo-router'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Chat { id: string; title: string; kind: string; unread: number; lastMessage?: { body: string; authorName: string } | null }

export default function ChatList() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const list = useLoad(async () => (id ? api.get<{ chats: Chat[] }>('/api/comms/chats', { workspaceId: id }) : null), [id], ['chats'])
  const chats = list.data?.chats ?? []
  return (
    <Screen onRefresh={list.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Talk with your team">Chat</Title>
      {list.loading && !list.data ? <Loading /> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {list.data && chats.length === 0 ? <Empty>No conversations yet.</Empty> : null}
      {chats.map((c) => (
        <Card key={c.id} onPress={() => router.push({ pathname: '/chat/[id]', params: { id: c.id, title: c.title } })} label={c.title}>
          <Row style={{ justifyContent: 'space-between' }}><Heading>{c.title}</Heading>{c.unread > 0 ? <Chip tone="ok">{c.unread} new</Chip> : null}</Row>
          {c.lastMessage ? <Body muted small>{c.lastMessage.authorName}: {c.lastMessage.body.slice(0, 100)}</Body> : null}
        </Card>
      ))}
    </Screen>
  )
}
