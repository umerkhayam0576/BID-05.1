import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { FlatList, KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLoad } from '../../hooks/useLoad'
import { useAuth } from '../../state/auth'
import { useWorkspace } from '../../state/workspace'
import { colors, radius, space } from '../../theme'
import { Button, Notice } from '../../ui'

interface Message { id: string; authorName: string; body: string; createdAt: string; mine: boolean }

export default function ChatRoom() {
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>()
  const { api } = useAuth()
  const ws = useWorkspace().current?.id
  const list = useLoad(async () => (ws && id ? api.get<{ messages: Message[] }>(`/api/comms/chats/${id}/messages`, { workspaceId: ws, limit: 60 }) : null), [ws, id], ['chats'])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<FlatList<Message>>(null)

  // New messages arrive by looking again every few seconds while the screen is open; the push notice covers the rest of the time.
  useEffect(() => { const t = setInterval(() => void list.reload(), 8000); return () => clearInterval(t) }, [list])
  useEffect(() => { if (ws && id) void api.post(`/api/comms/chats/${id}/read`, { workspaceId: ws }).catch(() => undefined) }, [api, ws, id, list.data?.messages.length])

  const send = async () => {
    const body = text.trim()
    if (!body || !ws) return
    setBusy(true); setError(null)
    try {
      await api.post(`/api/comms/chats/${id}/messages`, { workspaceId: ws, body })
      setText('')
      await list.reload()
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send') } finally { setBusy(false) }
  }

  const messages = list.data?.messages ?? []
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top', 'left', 'right', 'bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ padding: space.lg, gap: space.sm }}>
          <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
          <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 20, fontWeight: '700' }}>{title ?? 'Chat'}</Text>
          {error ? <Notice>{error}</Notice> : null}
          {list.error ? <Notice>{list.error}</Notice> : null}
        </View>
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: space.lg, gap: space.sm }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
          renderItem={({ item }) => (
            <View style={{ alignSelf: item.mine ? 'flex-end' : 'flex-start', maxWidth: '85%', backgroundColor: item.mine ? colors.accent : colors.surface, borderRadius: radius.md, padding: space.md }}>
              {!item.mine ? <Text style={{ color: colors.textMuted, fontSize: 11, marginBottom: 2 }}>{item.authorName}</Text> : null}
              <Text style={{ color: item.mine ? colors.accentText : colors.text, fontSize: 15 }}>{item.body}</Text>
              <Text style={{ color: item.mine ? '#0b132688' : colors.textDim, fontSize: 10, marginTop: 4 }}>{new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
            </View>
          )}
          ListEmptyComponent={<Text style={{ color: colors.textMuted, textAlign: 'center', marginTop: space.xl }}>{list.loading ? 'Loading…' : 'No messages yet. Say hello.'}</Text>}
        />
        <View style={{ flexDirection: 'row', gap: space.sm, padding: space.md, borderTopWidth: 1, borderTopColor: colors.border }}>
          <TextInput accessibilityLabel="Message" placeholder="Message" placeholderTextColor={colors.textDim} value={text} onChangeText={setText} multiline maxLength={4000} style={{ flex: 1, minHeight: 44, maxHeight: 120, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, paddingHorizontal: space.md, paddingVertical: 10, backgroundColor: colors.surfaceAlt }} />
          <View style={{ justifyContent: 'flex-end' }}><Button title="Send" onPress={send} busy={busy} disabled={!text.trim()} /></View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
