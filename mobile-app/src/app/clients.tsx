import { router } from 'expo-router'
import { useState } from 'react'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Client { id: string; name: string; company: string | null; email: string | null; phone: string | null; status: string }
interface Data { clients: Client[]; portal: Record<string, { status: string; contacts: number; active: number }> }

const portalText: Record<string, string> = { active: 'has portal access', invited: 'invited', expired: 'invite expired', revoked: 'access removed', not_invited: 'not invited' }
const portalTone = (s: string) => (s === 'active' ? 'ok' : s === 'not_invited' ? 'info' : 'warn') as 'ok' | 'warn' | 'info'

function AddClient({ onDone }: { onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [company, setCompany] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!name.trim() && (!email || /^\S+@\S+\.\S+$/.test(email))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/projects/clients', { workspaceId, name: name.trim(), ...(company ? { company: company.trim() } : {}), ...(email ? { email: email.trim() } : {}), ...(phone ? { phone: phone.trim() } : {}) })
      setName(''); setCompany(''); setEmail(''); setPhone(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the client') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add a client" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Client name" value={name} onChangeText={setName} />
      <Field label="Company (optional)" value={company} onChangeText={setCompany} />
      <Field label="Email (optional)" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Field label="Phone (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <Button title="Save client" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** The company's clients, who has been given access to the client portal, and a way to invite someone to it. */
export default function ClientsScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [inviting, setInviting] = useState<string | null>(null)
  const [inviteEmail, setInviteEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => {
    if (!id) return null
    const list = await api.get<{ clients: Client[] }>('/api/projects/clients', { workspaceId: id })
    const portal = await api.get<{ statuses: Data['portal'] }>('/api/clients/portal-status', { workspaceId: id }).then((r) => r.statuses).catch(() => ({}))
    return { clients: list.clients, portal }
  }, [id], ['projects', 'sales'])
  const d = data.data

  const invite = async (c: Client) => {
    setError(null); setMessage(null)
    try {
      const r = await api.post<{ emailQueued: boolean; inviteUrl: string | null; note: string }>(`/api/clients/${c.id}/invite`, { workspaceId: id, email: inviteEmail.trim(), name: c.name })
      setMessage(r.emailQueued ? `Invitation emailed to ${inviteEmail.trim()}.` : `Email is not set up, so share this link yourself: ${r.inviteUrl}`)
      setInviting(null); setInviteEmail(''); await data.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the invitation') }
  }

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Who you work for, and their portal access">Clients</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {ws.can('clients.manage') ? <AddClient onDone={data.reload} /> : null}
          {d.clients.length === 0 ? <Empty>No clients yet.</Empty> : null}
          {d.clients.map((c) => {
            const p = d.portal[c.id]?.status ?? 'not_invited'
            return (
              <Card key={c.id}>
                <Row style={{ justifyContent: 'space-between' }}><Heading>{c.name}</Heading>{c.status !== 'active' ? <Chip tone="warn">{c.status}</Chip> : <Chip tone={portalTone(p)}>{portalText[p] ?? p}</Chip>}</Row>
                <Body muted small>{[c.company, c.email, c.phone].filter(Boolean).join(' · ') || 'No contact details'}</Body>
                {ws.can('clients.manage') && c.status === 'active' ? (
                  inviting === c.id ? (
                    <>
                      <Field label="Email to invite" value={inviteEmail} onChangeText={setInviteEmail} autoCapitalize="none" keyboardType="email-address" />
                      <Button title="Send invitation" disabled={!/^\S+@\S+\.\S+$/.test(inviteEmail)} onPress={() => void invite(c)} />
                      <Button title="Cancel" kind="secondary" onPress={() => setInviting(null)} />
                    </>
                  ) : <Button title="Invite to the portal" kind="secondary" onPress={() => { setInviting(c.id); setInviteEmail(c.email ?? '') }} />
                ) : null}
              </Card>
            )
          })}
        </>
      ) : null}
    </Screen>
  )
}
