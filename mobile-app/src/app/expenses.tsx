import * as ImagePicker from 'expo-image-picker'
import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Claim { id: string; category: string; description: string; amount: string; currency: string; expenseDate: string; status: string; approvalRequestId: string }
const CATEGORIES = ['travel', 'meals', 'supplies', 'software', 'other']
const tone = (s: string) => (s === 'reimbursed' ? 'ok' : s === 'approved' ? 'info' : s === 'rejected' || s === 'needs_revision' ? 'danger' : 'warn') as 'ok' | 'info' | 'danger' | 'warn'

/** Claim back money you spent for the company. Photograph the receipt and it is attached to the claim; the claim goes through the company's approval. */
export default function ExpensesScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const claims = useLoad(async () => (id ? api.get<{ claims: Claim[] }>('/api/expenses/claims', { workspaceId: id }) : null), [id], ['finance', 'approvals'])
  const [category, setCategory] = useState('travel')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [photo, setPhoto] = useState<{ uri: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const take = async (camera: boolean) => {
    setError(null)
    const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!permission.granted) { setError(camera ? 'Allow the camera in your phone settings to photograph a receipt.' : 'Allow photo access in your phone settings to choose a receipt.'); return }
    const result = camera ? await ImagePicker.launchCameraAsync({ quality: 0.7, mediaTypes: ['images'] }) : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] })
    if (!result.canceled && result.assets[0]) {
      const a = result.assets[0]
      const base = (a.fileName ?? 'receipt').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_') || 'receipt'
      // The server checks the file really is a JPEG or PNG; the name just has to say which.
      setPhoto({ uri: a.uri, name: `${base}.${(a.mimeType ?? '').includes('png') ? 'png' : 'jpg'}` })
    }
  }

  const amountOk = /^\d{1,10}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0
  const submit = async () => {
    setBusy(true); setError(null); setMessage(null)
    try {
      const created = await api.post<{ claim: { id: string } }>('/api/expenses/claims', { workspaceId: id!, category, description, amount, currency: currency.toUpperCase() })
      let note = 'Claim sent for approval.'
      if (photo) {
        try {
          const blob = await (await fetch(photo.uri)).blob()
          await api.upload(`/api/expenses/claims/${created.claim.id}/receipts`, blob, { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(photo.name) }, { workspaceId: id! })
          note = 'Claim sent for approval, with your receipt.'
        } catch (e) {
          note = `Claim sent for approval, but the receipt could not be attached (${e instanceof Error ? e.message : 'upload failed'}). You can still attach it on the website.`
        }
      }
      setMessage(note); setDescription(''); setAmount(''); setPhoto(null)
      await claims.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send the claim') } finally { setBusy(false) }
  }

  return (
    <Screen onRefresh={claims.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Money you spent for the company">Expenses</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      <Card>
        <Heading>New claim</Heading>
        <Row style={{ flexWrap: 'wrap' }}>
          {CATEGORIES.map((c) => (
            <Pressable key={c} accessibilityRole="radio" accessibilityState={{ selected: category === c }} onPress={() => setCategory(c)} style={{ borderWidth: 1, borderColor: category === c ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }}>
              <Text style={{ color: category === c ? colors.accent : colors.textMuted, fontWeight: '600', textTransform: 'capitalize' }}>{c}</Text>
            </Pressable>
          ))}
        </Row>
        <Field label="What was it for?" value={description} onChangeText={setDescription} multiline />
        <Row>
          <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
          <Field label="Currency" value={currency} onChangeText={(v) => setCurrency(v.slice(0, 3))} autoCapitalize="characters" maxLength={3} />
        </Row>
        {photo ? <Notice kind="ok">Receipt ready: {photo.name}</Notice> : null}
        <Row>
          <Button title={photo ? 'Retake photo' : 'Photograph receipt'} kind="secondary" onPress={() => void take(true)} />
          <Button title="Choose photo" kind="secondary" onPress={() => void take(false)} />
        </Row>
        <Button title="Send claim" onPress={submit} busy={busy} disabled={!description.trim() || !amountOk || currency.length !== 3} />
      </Card>
      <Heading>Your claims</Heading>
      {claims.loading && !claims.data ? <Loading /> : null}
      {claims.error ? <Notice>{claims.error}</Notice> : null}
      {claims.data && claims.data.claims.length === 0 ? <Empty>No claims yet.</Empty> : null}
      {(claims.data?.claims ?? []).map((c) => (
        <Card key={c.id}>
          <Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(c.status)}>{c.status.replace(/_/g, ' ')}</Chip><Text style={{ color: colors.textDim, fontSize: 11 }}>{c.expenseDate}</Text></Row>
          <Body>{c.description}</Body>
          <Body muted small>{Number(c.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} {c.currency} · {c.category}</Body>
        </Card>
      ))}
    </Screen>
  )
}
