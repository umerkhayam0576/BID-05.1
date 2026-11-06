import { router } from 'expo-router'
import { useState } from 'react'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Doc { id: string; title: string; documentType: string; status: string; expirationDate: string | null }
interface Agreement { id: string; title: string; agreementType: string; status: string; expirationDate: string | null }
interface Detail {
  approvals: Array<{ id: string; approverUserId: string; name: string | null; status: string; comments: string | null }>
  signatures: Array<{ id: string; signerName: string; status: string; signedAt: string | null }>
  parties: Array<{ id: string; partyName: string; role: string }>
}

const tone = (s: string) => (['approved', 'signed', 'active'].includes(s) ? 'ok' : ['rejected', 'terminated', 'expired'].includes(s) ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'
const words = (s: string) => s.replace(/_/g, ' ')
const daysTo = (date: string | null) => (date ? Math.ceil((new Date(`${date}T00:00:00Z`).getTime() - Date.now()) / 86_400_000) : null)

function AgreementCard({ a, base, me, onChanged }: { a: Agreement; base: string; me: string; onChanged: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [comment, setComment] = useState('')
  const [signer, setSigner] = useState('')
  const [reference, setReference] = useState('')
  const [signing, setSigning] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const load = async () => { try { setDetail(await api.get<Detail>(`${base}/agreements/${a.id}/detail`)) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load it') } }
  const act = async (path: string, body: Record<string, unknown> = {}) => {
    setError(null)
    try { await api.post(`${base}/agreements/${a.id}${path}`, body); await load(); await onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const mine = detail?.approvals.find((x) => x.approverUserId === me && x.status === 'pending')
  const left = daysTo(a.expirationDate)
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}><Heading>{a.title}</Heading><Chip tone={tone(a.status)}>{words(a.status)}</Chip></Row>
      <Body muted small>{words(a.agreementType)}{a.expirationDate ? ` · ends ${a.expirationDate}${left !== null && left >= 0 && left <= 60 ? ` (${left} days)` : ''}` : ''}</Body>
      <Button title={open ? 'Hide details' : 'Open'} kind="secondary" onPress={() => { const next = !open; setOpen(next); if (next) void load() }} />
      {open ? (
        <>
          {error ? <Notice>{error}</Notice> : null}
          {detail ? (
            <>
              {detail.parties.map((p) => <Body key={p.id} muted small>{p.partyName} · {p.role}</Body>)}
              {detail.approvals.map((x) => <Row key={x.id} style={{ justifyContent: 'space-between' }}><Body muted small>{x.name ?? 'Approver'}{x.comments ? `: “${x.comments}”` : ''}</Body><Chip tone={tone(x.status)}>{x.status}</Chip></Row>)}
              {mine && a.status === 'pending_approval' ? (
                <>
                  <Field label="Comment (needed to reject)" value={comment} onChangeText={setComment} />
                  <Row><Button title="Approve agreement" onPress={() => void act('/decide', { decision: 'approved', comments: comment })} /><Button title="Reject agreement" kind="danger" disabled={!comment.trim()} onPress={() => void act('/decide', { decision: 'rejected', comments: comment })} /></Row>
                </>
              ) : null}
              {detail.signatures.map((x) => (
                <Row key={x.id} style={{ justifyContent: 'space-between' }}>
                  <Body muted small>{x.signerName}{x.signedAt ? ` · ${x.signedAt.slice(0, 10)}` : ''}</Body>
                  {x.status === 'signed' ? <Chip tone="ok">signed</Chip> : a.status === 'awaiting_signature' ? <Button title={`Record ${x.signerName} as signed`} kind="secondary" onPress={() => setSigning(x.id)} /> : <Chip tone="warn">{x.status}</Chip>}
                </Row>
              ))}
              {signing ? (
                <>
                  <Field label="Reference of the signed copy" value={reference} onChangeText={setReference} />
                  <Button title="Save signature" disabled={!reference.trim()} onPress={() => { void act(`/signatures/${signing}/sign`, { provider: 'manual', reference: reference.trim() }); setSigning(null); setReference('') }} />
                </>
              ) : null}
              {['approved', 'awaiting_signature'].includes(a.status) ? (
                <>
                  <Field label="Who signs" value={signer} onChangeText={setSigner} />
                  <Button title="Add signer" kind="secondary" disabled={!signer.trim()} onPress={() => { void act('/signatures', { signerName: signer.trim() }); setSigner('') }} />
                </>
              ) : null}
              {a.status === 'signed' ? <Button title="Put in force" onPress={() => void act('/activate')} /> : null}
              {a.status === 'active' ? <Button title="Mark expired" kind="secondary" onPress={() => void act('/expire')} /> : null}
              {['signed', 'active'].includes(a.status) ? (
                <>
                  <Field label="Why it is ending" value={reason} onChangeText={setReason} />
                  <Button title="End agreement" kind="danger" disabled={!reason.trim()} onPress={() => void act('/terminate', { reason: reason.trim() })} />
                </>
              ) : null}
            </>
          ) : <Loading />}
        </>
      ) : null}
    </Card>
  )
}

/** Agreements and legal documents for the company's owners and administrators: approve, record signatures, put in force or end, and watch expiry dates. */
export default function LegalScreen() {
  const { api, user } = useAuth()
  const id = useWorkspace().current?.id
  const base = `/api/ownership-legal/${id}`
  const data = useLoad(async () => {
    if (!id) return null
    const [agreements, documents] = await Promise.all([
      api.get<{ agreements: Agreement[] }>(`${base}/agreements`),
      api.get<{ documents: Doc[] }>(`${base}/legal-documents`),
    ])
    return { agreements: agreements.agreements, documents: documents.documents }
  }, [id], ['approvals'])
  const d = data.data
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Agreements, approvals, signatures and documents">Legal</Title>
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          <Heading>Agreements</Heading>
          {d.agreements.length === 0 ? <Empty>No agreements yet.</Empty> : null}
          {d.agreements.map((a) => <AgreementCard key={a.id} a={a} base={base} me={user?.id ?? ''} onChanged={data.reload} />)}
          <Heading>Legal documents</Heading>
          {d.documents.length === 0 ? <Empty>No documents yet.</Empty> : null}
          {d.documents.map((x) => {
            const left = daysTo(x.expirationDate)
            return (
              <Card key={x.id}>
                <Row style={{ justifyContent: 'space-between' }}><Body>{x.title}</Body>{left !== null && left < 0 ? <Chip tone="danger">expired</Chip> : left !== null && left <= 60 ? <Chip tone="warn">{left} days left</Chip> : <Chip>{words(x.status)}</Chip>}</Row>
                <Body muted small>{words(x.documentType)}{x.expirationDate ? ` · expires ${x.expirationDate}` : ''}</Body>
              </Card>
            )
          })}
          <Body muted small>Creating agreements and uploading document files is done on the website.</Body>
        </>
      ) : null}
    </Screen>
  )
}
