import { router } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { saveAndShare } from '../platform/files'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface FileRow { deliverableId: string; title: string; status: string; version: number; deliveredAt: string | null; projectName: string; projectNumber: string | null; fileName: string; sizeBytes: number | null; mediaType: string; downloadPath: string; canEmail: boolean }
interface Account { id: string; provider: 'google' | 'microsoft'; accountEmail: string; features: string[]; status: string }

const sizeText = (bytes: number | null) => (bytes === null ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`)
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/

/** Splits what was typed into addresses (commas, semicolons or spaces) and says which are not addresses. */
export function parseRecipients(text: string): { good: string[]; bad: string[] } {
  const parts = text.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean)
  return { good: [...new Set(parts.filter((p) => EMAIL.test(p)))], bad: parts.filter((p) => !EMAIL.test(p)) }
}

/** Every file delivered to the client, in one place: open or save it, or send it on to their own people from their own mailbox. */
export default function FilesScreen() {
  const { api } = useAuth()
  const ws = useWorkspace().current?.id
  const files = useLoad(async () => (ws ? api.get<{ files: FileRow[]; companyMail: boolean }>('/api/client-portal/files', { workspaceId: ws }) : null), [ws], ['projects', 'notifications'])
  const accounts = useLoad(async () => (ws ? api.get<{ accounts: Account[] }>('/api/connected-apps', { workspaceId: ws }).catch(() => ({ accounts: [] as Account[] })) : null), [ws])
  const history = useLoad(async () => (ws ? api.get<{ sent: Array<{ id: string; sentAt: string; fileName: string; to: string[] }> }>('/api/client-portal/files/sent', { workspaceId: ws }).catch(() => ({ sent: [] })) : null), [ws])
  const [sending, setSending] = useState<string | null>(null)
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const [via, setVia] = useState<string>('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const usable = (accounts.data?.accounts ?? []).filter((a) => a.status === 'active' && a.features.includes('email'))
  const chosenVia = via || usable[0]?.id || 'company'
  const recipients = parseRecipients(to)

  const open = async (f: FileRow) => {
    setBusy(`o${f.deliverableId}`); setError(null); setMessage(null)
    try {
      const bytes = await api.download(f.downloadPath, { workspaceId: ws! })
      await saveAndShare(f.fileName, bytes, f.mediaType)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open the file') } finally { setBusy(null) }
  }
  const send = async (f: FileRow) => {
    setBusy(`s${f.deliverableId}`); setError(null); setMessage(null)
    try {
      const sent = await api.post<{ from: string; to: string[] }>('/api/client-portal/files/share', { workspaceId: ws!, deliverableId: f.deliverableId, to: recipients.good, message: text, ...(chosenVia !== 'company' ? { accountId: chosenVia } : {}) })
      setMessage(`Sent to ${sent.to.join(', ')} from ${sent.from}.`)
      setSending(null); setTo(''); setText('')
      await history.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the file') } finally { setBusy(null) }
  }

  const list = files.data?.files ?? []
  return (
    <Screen onRefresh={async () => { await files.reload(); await accounts.reload() }}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Everything delivered to you">Files</Title>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {files.error ? <Notice>{files.error}</Notice> : null}
      {files.loading && !files.data ? <Loading /> : null}
      {!files.loading && list.length === 0 ? <Empty>Nothing has been delivered to you yet. New deliveries appear here and arrive in your email.</Empty> : null}
      {list.map((f) => (
        <Card key={f.deliverableId}>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone={f.status === 'accepted' ? 'ok' : f.status === 'revision_requested' ? 'warn' : 'info'}>{f.status.replace(/_/g, ' ')}</Chip><Body muted small>{f.deliveredAt ? f.deliveredAt.slice(0, 10) : ''}</Body></Row>
          <Heading>{f.title}</Heading>
          <Body muted small>{f.projectName}{f.projectNumber ? ` (${f.projectNumber})` : ''} · version {f.version}</Body>
          <Text style={{ color: colors.text, fontSize: 13 }}>{f.fileName}{f.sizeBytes !== null ? ` · ${sizeText(f.sizeBytes)}` : ''}</Text>
          <Button title="Open or save" kind="secondary" busy={busy === `o${f.deliverableId}`} onPress={() => void open(f)} />
          {sending === f.deliverableId ? (
            <View style={{ gap: space.sm }}>
              <Field label="Send to (email addresses)" placeholder="name@company.com, other@company.com" autoCapitalize="none" keyboardType="email-address" value={to} onChangeText={setTo} />
              <Field label="Message (optional)" multiline value={text} onChangeText={setText} />
              {usable.length > 0 ? (
                <View style={{ gap: 4 }}>
                  <Body small muted>Send from</Body>
                  <Row style={{ flexWrap: 'wrap' }}>
                    {usable.map((a) => <Button key={a.id} title={a.accountEmail} kind={chosenVia === a.id ? 'primary' : 'secondary'} onPress={() => setVia(a.id)} />)}
                    {files.data?.companyMail ? <Button title="Company mail" kind={chosenVia === 'company' ? 'primary' : 'secondary'} onPress={() => setVia('company')} /> : null}
                  </Row>
                </View>
              ) : files.data?.companyMail ? <Body small muted>It will be sent through the company's mail, with your address as the reply address. Connect your own email in More to send from your own mailbox.</Body>
                : <Notice kind="warn">Connect your Gmail or Outlook in More to send files from your own mailbox.</Notice>}
              {recipients.bad.length ? <Body small muted>Not an email address: {recipients.bad.join(', ')}</Body> : null}
              <Button title="Send file" busy={busy === `s${f.deliverableId}`} disabled={!recipients.good.length || recipients.bad.length > 0 || (usable.length === 0 && !files.data?.companyMail)} onPress={() => void send(f)} />
              <Button title="Cancel" kind="secondary" onPress={() => setSending(null)} />
            </View>
          ) : f.canEmail ? <Button title="Send by email" onPress={() => { setSending(f.deliverableId); setError(null); setMessage(null) }} /> : <Body muted small>This file is too large to send by email. Use “Open or save”, then share it from your phone.</Body>}
        </Card>
      ))}
      {(history.data?.sent ?? []).length > 0 ? <Heading>Sent by you</Heading> : null}
      {(history.data?.sent ?? []).slice(0, 20).map((s) => (
        <Card key={s.id}><Body>{s.fileName}</Body><Body muted small>To {s.to.join(', ')} · {s.sentAt.slice(0, 10)}</Body></Card>
      ))}
    </Screen>
  )
}
