import { router } from 'expo-router'
import { useState } from 'react'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Member { userId: string; email: string; displayName: string | null; membershipRole: string; ownershipPercent: string | null }
interface Invitation { id: string; email: string; role: string; status: string; expiresAt: string; message: string | null }
interface Data { members: Member[]; invitations: Invitation[] }

const tone = (s: string) => (s === 'accepted' ? 'ok' : s === 'declined' || s === 'revoked' || s === 'expired' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

/** Who belongs to the company and with what role, and invitations for new people. The permissions behind each role are edited on the website. */
export default function TeamScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [email, setEmail] = useState('')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => {
    if (!id) return null
    const members = await api.get<{ members: Member[] }>(`/api/entities/${id}/members`)
    const invitations = await api.get<{ invitations: Invitation[] }>(`/api/entities/${id}/invitations`).then((r) => r.invitations).catch(() => null)
    return { members: members.members, invitations: invitations ?? [] }
  }, [id], ['people'])
  const d = data.data
  const canInvite = ['owner', 'admin'].includes(ws.current?.role ?? '')

  const act = async (run: () => Promise<unknown>, done: string, after?: () => void) => {
    setError(null); setMessage(null)
    try { await run(); setMessage(done); after?.(); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const invite = () => act(async () => {
    const r = await api.post<{ emailQueued: boolean; invitation: { token?: string } }>(`/api/entities/${id}/invitations`, { email: email.trim(), role })
    if (!r.emailQueued) setMessage('Email is not set up on the server, so the invitation was saved but not emailed. Resend it later or share the link from the website.')
  }, `Invitation sent to ${email.trim()}.`, () => { setEmail(''); setOpen(false) })

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Members, roles and invitations">Team and access</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {canInvite ? (open ? (
            <Card>
              <Field label="Email to invite" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
              <Row><Button title="Member" kind={role === 'member' ? 'primary' : 'secondary'} onPress={() => setRole('member')} /><Button title="Admin" kind={role === 'admin' ? 'primary' : 'secondary'} onPress={() => setRole('admin')} /></Row>
              <Body muted small>Joining gives access to the company. Ownership is changed separately, through an approved ownership change.</Body>
              <Button title="Send invitation" disabled={!/^\S+@\S+\.\S+$/.test(email)} onPress={() => void invite()} />
              <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
            </Card>
          ) : <Button title="Invite someone" onPress={() => setOpen(true)} />) : null}
          <Heading>Members</Heading>
          {d.members.length === 0 ? <Empty>No members.</Empty> : null}
          {d.members.map((m) => (
            <Card key={m.userId}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{m.displayName ?? m.email}</Body><Chip tone="info">{m.membershipRole}</Chip></Row>
              <Body muted small>{m.email}{m.ownershipPercent ? ` · owns ${Number(m.ownershipPercent).toFixed(2)}%` : ''}</Body>
            </Card>
          ))}
          {d.invitations.length > 0 ? <Heading>Invitations</Heading> : null}
          {d.invitations.map((i) => (
            <Card key={i.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{i.email}</Body><Chip tone={tone(i.status)}>{i.status}</Chip></Row>
              <Body muted small>{i.role}{i.status === 'pending' ? ` · expires ${i.expiresAt.slice(0, 10)}` : ''}</Body>
              {i.status === 'pending' || i.status === 'expired' ? <Button title={`Resend to ${i.email}`} kind="secondary" onPress={() => void act(() => api.post(`/api/entities/${id}/invitations/${i.id}/resend`, {}), 'Invitation sent again.')} /> : null}
              {i.status === 'pending' ? <Button title={`Revoke for ${i.email}`} kind="danger" onPress={() => void act(() => api.post(`/api/entities/${id}/invitations/${i.id}/revoke`, {}), 'Invitation revoked.')} /> : null}
            </Card>
          ))}
          <Body muted small>What each role is allowed to do is set on the website.</Body>
        </>
      ) : null}
    </Screen>
  )
}
