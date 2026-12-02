import { router } from 'expo-router'
import { useState } from 'react'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface State {
  companyName: string; canAct: boolean; graceDays: number; keepDays: number
  exports: Array<{ id: string; status: 'working' | 'ready' | 'failed' | 'expired'; bytes: number | null; createdAt: string; expiresAt: string | null }>
  deletion: { id: string; scheduledFor: string; onHold: boolean } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })

/** Your company's data: ask for a copy (you download it on the website, where it is kept for you) and schedule or cancel the company's deletion. Owners only. */
export default function YourDataScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const live = useLoad(async () => (id ? api.get<State>('/api/data-rights', { workspaceId: id }) : null), [id])
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<null | 'copy' | 'delete' | 'cancel'>(null)
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const d = live.data

  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(''); setNote('')
    try { setNote(await work()); setPassword(''); setConfirmName(''); setMode(null); await live.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong') } finally { setBusy(false) }
  }

  return (
    <Screen onRefresh={live.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Your company's records belong to you">Your data</Title>
      {live.loading && !d ? <Loading /> : null}
      {live.error ? <Notice>{live.error}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {note ? <Notice kind="ok">{note}</Notice> : null}
      {d ? (
        <>
          {d.deletion ? (
            <Card>
              <Heading>Deletion scheduled</Heading>
              <Notice>{d.companyName} will be permanently deleted on {day(d.deletion.scheduledFor)}. {d.deletion.onHold ? 'It is on hold for now.' : 'Until then everything works as normal.'}</Notice>
              {d.canAct ? (mode === 'cancel' ? (
                <>
                  <Field label="Your password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
                  <Button title="Keep my company" busy={busy} disabled={!password} onPress={() => void act(async () => { await api.post('/api/data-rights/deletion/cancel', { workspaceId: id, password }); return 'The deletion was cancelled. Nothing was removed.' })} />
                  <Button title="Back" kind="secondary" onPress={() => setMode(null)} />
                </>
              ) : <Button title="Cancel the deletion" onPress={() => setMode('cancel')} />) : null}
            </Card>
          ) : null}

          {!d.canAct ? <Card><Body muted>Only the owner of the company can take a copy of its data or delete it.</Body></Card> : (
            <>
              <Card>
                <Heading>Take a copy of your data</Heading>
                <Body muted small>One ZIP with every record and stored file. Passwords and connection secrets are not included. It is kept for {d.keepDays} days: download it from the website (Settings, Your data).</Body>
                {mode === 'copy' ? (
                  <>
                    <Field label="Your password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
                    <Button title="Start" busy={busy} disabled={!password} onPress={() => void act(async () => { await api.post('/api/data-rights/exports', { workspaceId: id, password }); return 'Making your copy. It can take a few minutes.' })} />
                    <Button title="Cancel" kind="secondary" onPress={() => { setMode(null); setPassword('') }} />
                  </>
                ) : <Button title={d.exports.some((e) => e.status === 'working') ? 'A copy is being made…' : 'Make a copy'} kind="secondary" disabled={d.exports.some((e) => e.status === 'working')} onPress={() => setMode('copy')} />}
                {d.exports.map((e) => (
                  <Row key={e.id} style={{ justifyContent: 'space-between' }}><Body muted small>{new Date(e.createdAt).toLocaleDateString()}</Body><Chip tone={e.status === 'ready' ? 'ok' : e.status === 'failed' ? 'danger' : 'muted'}>{e.status === 'ready' ? 'Ready on the website' : e.status}</Chip></Row>
                ))}
              </Card>

              {!d.deletion ? (
                <Card>
                  <Heading>Delete this company</Heading>
                  <Body muted small>Permanently erases {d.companyName} and everything in it after a waiting period of {d.graceDays} days, during which you can cancel. Invoices from Refay Management stay as accounting records.</Body>
                  {mode === 'delete' ? (
                    <>
                      <Field label={`Type the company name: ${d.companyName}`} value={confirmName} onChangeText={setConfirmName} autoCapitalize="none" />
                      <Field label="Your password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
                      <Button title="Schedule the deletion" kind="danger" busy={busy} disabled={!password || confirmName.trim().toLowerCase() !== d.companyName.trim().toLowerCase()} onPress={() => void act(async () => { const r = await api.post<{ scheduledFor: string }>('/api/data-rights/deletion', { workspaceId: id, password, confirmName }); return `Scheduled. ${d.companyName} will be deleted on ${day(r.scheduledFor)} unless you cancel.` })} />
                      <Button title="Cancel" kind="secondary" onPress={() => { setMode(null); setPassword(''); setConfirmName('') }} />
                    </>
                  ) : <Button title="Delete this company…" kind="danger" onPress={() => setMode('delete')} />}
                </Card>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </Screen>
  )
}
