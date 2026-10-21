import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { Switch, Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Loading, Notice, Screen, Title } from '../ui'

type Way = 'inApp' | 'push' | 'email'
interface Pref { id: string; label: string; description: string; locked: boolean; inApp: boolean; push: boolean; email: boolean }

const WAYS: Array<{ key: Way; label: string }> = [
  { key: 'inApp', label: 'In the app' },
  { key: 'push', label: 'On this phone' },
  { key: 'email', label: 'By email' },
]

/** Which kinds of notice reach the person, separately for the app, the phone and email. Each switch is saved the moment it is flicked. */
export default function NotificationSettingsScreen() {
  const { api } = useAuth()
  const { current } = useWorkspace()
  const id = current?.id
  const prefs = useLoad(async () => (id ? api.get<{ categories: Pref[] }>('/api/comms/notification-preferences', { workspaceId: id }) : null), [id])
  const [rows, setRows] = useState<Pref[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (prefs.data) setRows(prefs.data.categories) }, [prefs.data])

  const toggle = async (row: Pref, way: Way, value: boolean) => {
    if (!id) return
    const change = { [way]: value, ...(way === 'inApp' && !value ? { push: false } : {}) }
    const before = rows
    // Show the change at once and put it back if the server refuses.
    setRows(rows.map((r) => (r.id === row.id ? { ...r, ...change } : r)))
    setError(null); setSaved(false)
    try {
      const result = await api.put<{ categories: Pref[] }>('/api/comms/notification-preferences', { workspaceId: id, categories: { [row.id]: change } })
      setRows(result.categories); setSaved(true)
    } catch (e) { setRows(before); setError(e instanceof Error ? e.message : 'Could not save that') }
  }

  return (
    <Screen onRefresh={prefs.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub={current?.name}>Notification settings</Title>
      <Body muted small>Choose what you hear about and how. Changes are saved as you make them and apply to this company only.</Body>
      {prefs.error ? <Notice>{prefs.error}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {saved ? <Notice kind="ok">Saved.</Notice> : null}
      {prefs.loading && !prefs.data ? <Loading /> : null}
      {rows.map((r) => (
        <Card key={r.id}>
          <Text style={{ color: colors.text, fontWeight: '700', fontSize: 15 }}>{r.label}</Text>
          <Body muted small>{r.description}</Body>
          {WAYS.map((w) => {
            const forced = r.locked && w.key === 'inApp'
            const off = w.key === 'push' && !r.inApp
            return (
              <View key={w.key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.xs }}>
                <Text style={{ color: colors.text, fontSize: 14 }}>{w.label}{forced ? ' (always on)' : ''}</Text>
                <Switch accessibilityLabel={`${r.label}: ${w.label}`} value={r[w.key]} disabled={forced || off} onValueChange={(v) => void toggle(r, w.key, v)}
                  trackColor={{ true: colors.accent, false: colors.border }} />
              </View>
            )
          })}
        </Card>
      ))}
    </Screen>
  )
}
