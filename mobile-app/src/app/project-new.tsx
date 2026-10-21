import { router } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { projectProblem } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, radius, space } from '../theme'
import { Body, Button, Card, Field, Heading, Notice, Row, Screen, Title } from '../ui'

interface Client { id: string; name: string; company: string | null }

/** Start a new project: a name, optionally the client, the dates and the budget. The server sets the project number and makes you its manager. */
export default function NewProjectScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const clients = useLoad(async () => (id && ws.can('clients.view', 'clients.manage') ? api.get<{ clients: Client[] }>('/api/projects/clients', { workspaceId: id }).catch(() => ({ clients: [] as Client[] })) : { clients: [] as Client[] }), [id])
  const [name, setName] = useState('')
  const [clientId, setClientId] = useState<string | null>(null)
  const [startDate, setStartDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [budget, setBudget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = projectProblem({ name, startDate, dueDate, budget })

  const create = async () => {
    setBusy(true); setError(null)
    try {
      const made = await api.post<{ id: string }>('/api/projects', { workspaceId: id!, name: name.trim(), ...(clientId ? { clientId } : {}), ...(startDate ? { startDate } : {}), ...(dueDate ? { dueDate } : {}), ...(budget ? { budget } : {}) })
      router.replace({ pathname: '/project/[id]', params: { id: made.id } })
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the project') } finally { setBusy(false) }
  }

  if (!ws.can('projects.manage')) return <Screen><Button title="‹ Back" kind="secondary" onPress={() => router.back()} /><Notice kind="warn">You do not have permission to create projects.</Notice></Screen>
  return (
    <Screen>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub={ws.current?.name}>New project</Title>
      {error ? <Notice>{error}</Notice> : null}
      <Card>
        <Field label="Project name" value={name} onChangeText={setName} />
        <Field label="Start date (optional)" placeholder="2026-12-01" value={startDate} onChangeText={setStartDate} autoCapitalize="none" />
        <Field label="Due date (optional)" placeholder="2027-02-15" value={dueDate} onChangeText={setDueDate} autoCapitalize="none" />
        <Field label="Budget (optional)" placeholder="5000" keyboardType="decimal-pad" value={budget} onChangeText={setBudget} />
        {(clients.data?.clients ?? []).length > 0 ? (
          <View style={{ gap: space.sm }}>
            <Heading>Client (optional)</Heading>
            <Row style={{ flexWrap: 'wrap' }}>
              {(clients.data?.clients ?? []).map((c) => (
                <Text key={c.id} accessibilityRole="button" accessibilityLabel={`Client ${c.name}`} accessibilityState={{ selected: clientId === c.id }} onPress={() => setClientId(clientId === c.id ? null : c.id)}
                  style={{ color: clientId === c.id ? colors.accentText : colors.text, backgroundColor: clientId === c.id ? colors.accent : 'transparent', borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, overflow: 'hidden' }}>{c.name}</Text>
              ))}
            </Row>
          </View>
        ) : null}
        {name && problem ? <Body muted small>{problem}</Body> : null}
        <Button title="Create project" busy={busy} disabled={!!problem} onPress={() => void create()} />
      </Card>
    </Screen>
  )
}
