import { useState } from 'react'
import { isDate } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { blankLine, type Line, linesOk, QuoteLines, toItems } from './QuoteLines'
import { Body, Button, Card, Chip, Field, Heading, Notice, Row } from '../ui'

export interface LeadFull { id: string; companyName: string; clientName: string; email?: string | null; phone?: string | null; temperature: string; notes?: string | null; nextFollowUpAt: string | null }
interface Activity { id: string; activityType: string; subject: string; notes: string | null; createdAt: string }

const TYPES = ['call', 'email', 'meeting', 'task', 'note'] as const
const TEMPS = ['cold', 'warm', 'hot'] as const

/** One lead opened up: what has been done with them, a quick way to log a call or note, the follow-up date and temperature, and a new quotation. */
export function LeadDetail({ lead, workspaceId, canManage, onChanged }: { lead: LeadFull; workspaceId: string; canManage: boolean; onChanged: () => Promise<void> }) {
  const { api } = useAuth()
  const acts = useLoad(async () => api.get<{ activities: Activity[] }>(`/api/sales/leads/${lead.id}/activities`, { workspaceId }), [lead.id])
  const [type, setType] = useState<(typeof TYPES)[number]>('call')
  const [subject, setSubject] = useState('')
  const [follow, setFollow] = useState(lead.nextFollowUpAt ? lead.nextFollowUpAt.slice(0, 10) : '')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const run = async (work: () => Promise<unknown>, done: string, after?: () => void) => {
    setError(null); setMessage(null)
    try { await work(); setMessage(done); after?.(); await acts.reload(); await onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const patch = (body: Record<string, unknown>) => api.request(`/api/sales/leads/${lead.id}`, { method: 'PATCH', body: { workspaceId, ...body } })
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {[lead.email, lead.phone].filter(Boolean).length ? <Body muted small>{[lead.email, lead.phone].filter(Boolean).join(' · ')}</Body> : null}
      {lead.notes ? <Body small>{lead.notes}</Body> : null}
      {canManage ? (
        <>
          <Body muted small>How warm</Body>
          <Row>{TEMPS.map((t) => <Button key={t} title={t} kind={lead.temperature === t ? 'primary' : 'secondary'} onPress={() => void run(() => patch({ temperature: t }), `Marked ${t}.`)} />)}</Row>
          <Field label="Next follow-up (2026-12-31)" value={follow} onChangeText={setFollow} autoCapitalize="none" />
          <Button title="Save follow-up date" kind="secondary" disabled={!!follow && !isDate(follow)} onPress={() => void run(() => patch({ nextFollowUpAt: follow || null }), 'Follow-up saved.')} />
          <Heading>Log something</Heading>
          <Row style={{ flexWrap: 'wrap' }}>{TYPES.map((t) => <Button key={t} title={t} kind={type === t ? 'primary' : 'secondary'} onPress={() => setType(t)} />)}</Row>
          <Field label="What happened" value={subject} onChangeText={setSubject} />
          <Button title="Save activity" disabled={!subject.trim()} onPress={() => void run(() => api.post(`/api/sales/leads/${lead.id}/activities`, { workspaceId, activityType: type, subject: subject.trim(), completedAt: new Date().toISOString().slice(0, 10) }), 'Activity saved.', () => setSubject(''))} />
        </>
      ) : null}
      <Heading>History</Heading>
      {(acts.data?.activities ?? []).length === 0 ? <Body muted small>Nothing logged yet.</Body> : null}
      {(acts.data?.activities ?? []).map((a) => <Row key={a.id} style={{ justifyContent: 'space-between' }}><Body small>{a.subject}</Body><Chip>{a.activityType}</Chip></Row>)}
      {canManage ? <NewQuote lead={lead} workspaceId={workspaceId} onDone={onChanged} /> : null}
    </Card>
  )
}

function NewQuote({ lead, workspaceId, onDone }: { lead: LeadFull; workspaceId: string; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [email, setEmail] = useState(lead.email ?? '')
  const [currency, setCurrency] = useState('USD')
  const [lines, setLines] = useState<Line[]>([blankLine()])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!title.trim() && /^\S+@\S+\.\S+$/.test(email) && /^[A-Za-z]{3}$/.test(currency) && linesOk(lines)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/sales/quotes', { workspaceId, leadId: lead.id, title: title.trim(), clientEmail: email.trim(), currency: currency.toUpperCase(), items: toItems(lines) })
      setTitle(''); setLines([blankLine()]); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create it') } finally { setBusy(false) }
  }
  if (!open) return <Button title="New quotation" kind="secondary" onPress={() => setOpen(true)} />
  return (
    <>
      <Heading>New quotation</Heading>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Quotation title" value={title} onChangeText={setTitle} />
      <Field label="Client email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Field label="Quotation currency (3 letters)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
      <QuoteLines lines={lines} onChange={setLines} currency={currency.toUpperCase()} />
      <Button title="Create quotation" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </>
  )
}
