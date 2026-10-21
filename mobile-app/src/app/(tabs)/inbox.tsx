import { useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { colors, space } from '../../theme'
import { Body, Button, Card, Chip, Empty, Loading, Notice, Row, Screen, Title } from '../../ui'

interface Notice_ { id: string; type: string; title: string; body: string; readAt: string | null; createdAt: string }

// The same groupings as the web inbox, so the two read alike.
const CATEGORIES: Array<{ id: string; label: string; types: string[] }> = [
  { id: 'approvals', label: 'Approvals', types: ['approval'] },
  { id: 'work', label: 'Work', types: ['job', 'deadline', 'delivery', 'time'] },
  { id: 'messages', label: 'Messages', types: ['message'] },
  { id: 'sales', label: 'Sales', types: ['sales', 'follow_up'] },
  { id: 'money', label: 'Money', types: ['expense', 'advance', 'loan', 'payment', 'ledger', 'distribution', 'charity'] },
  { id: 'reminders', label: 'Reminders', types: ['reminder'] },
  { id: 'security', label: 'Security', types: ['security', 'invitation'] },
]
const categoryOf = (type: string) => CATEGORIES.find((c) => c.types.includes(type))?.id ?? 'other'

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 1440) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / 1440)} d`
}

export default function InboxScreen() {
  const { api } = useAuth()
  const { current } = useWorkspace()
  const id = current?.id
  const [category, setCategory] = useState('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useLoad(async () => (id ? api.get<{ notifications: Notice_[]; unreadCount: number }>('/api/comms/notifications', { workspaceId: id, limit: 100 }) : null), [id], ['notifications'])

  const all = list.data?.notifications ?? []
  const present = useMemo(() => CATEGORIES.filter((c) => all.some((n) => categoryOf(n.type) === c.id)), [all])
  const shown = all.filter((n) => (category === 'all' || categoryOf(n.type) === category) && (!unreadOnly || !n.readAt))
  const unread = (cat: string) => all.filter((n) => !n.readAt && (cat === 'all' || categoryOf(n.type) === cat)).length

  const read = async (n: Notice_) => {
    if (n.readAt || !id) return
    try { await api.post(`/api/comms/notifications/${n.id}/read`, { workspaceId: id }); await list.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Could not update') }
  }
  const readAll = async () => {
    if (!id) return
    try {
      const types = category === 'all' ? undefined : CATEGORIES.find((c) => c.id === category)?.types
      await api.post('/api/comms/notifications/read-all', { workspaceId: id, ...(types ? { types } : {}) })
      await list.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update') }
  }

  return (
    <Screen onRefresh={list.reload}>
      <Title sub={current?.name}>Inbox</Title>
      {error ? <Notice>{error}</Notice> : null}
      {list.error ? <Notice>{list.error}</Notice> : null}
      {present.length > 1 ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {[{ id: 'all', label: 'All' }, ...present].map((c) => (
            <Pressable key={c.id} accessibilityRole="tab" accessibilityState={{ selected: category === c.id }} onPress={() => setCategory(c.id)} style={{ borderWidth: 1, borderColor: category === c.id ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
              <Text style={{ color: category === c.id ? colors.accent : colors.textMuted, fontSize: 12 }}>{c.label}{unread(c.id) ? ` · ${unread(c.id)}` : ''}</Text>
            </Pressable>
          ))}
        </Row>
      ) : null}
      <Row style={{ justifyContent: 'space-between' }}>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: unreadOnly }} onPress={() => setUnreadOnly((v) => !v)}><Text style={{ color: colors.textMuted, fontSize: 12 }}>{unreadOnly ? '☑' : '☐'} Unread only</Text></Pressable>
        {unread(category) > 0 ? <Button title={category === 'all' ? 'Mark all read' : 'Mark these read'} kind="secondary" onPress={readAll} /> : null}
      </Row>
      {list.loading && !list.data ? <Loading /> : null}
      {!list.loading && shown.length === 0 ? <Empty>{all.length === 0 ? 'No notifications yet.' : unreadOnly ? 'Nothing unread here.' : 'Nothing under this heading.'}</Empty> : null}
      {shown.map((n) => (
        <Card key={n.id} onPress={() => void read(n)} label={n.title} style={n.readAt ? undefined : { borderColor: colors.accent }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Chip tone={n.readAt ? 'muted' : 'ok'}>{CATEGORIES.find((c) => c.id === categoryOf(n.type))?.label ?? 'Other'}</Chip>
            <Text style={{ color: colors.textDim, fontSize: 11 }}>{ago(n.createdAt)}</Text>
          </Row>
          <Text style={{ color: n.readAt ? colors.textMuted : colors.text, fontWeight: n.readAt ? '400' : '700', fontSize: 14 }}>{n.title}</Text>
          {n.body ? <Body muted small>{n.body}</Body> : null}
        </Card>
      ))}
      <View style={{ height: space.md }} />
    </Screen>
  )
}
