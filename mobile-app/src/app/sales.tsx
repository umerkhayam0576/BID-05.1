import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { EditQuote, type EditableQuote } from '../components/QuoteEdit'
import { LeadDetail, type LeadFull } from '../components/SalesLeadDetail'
import { fmtMoney } from '../core/home'
import { isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Stage { key: string; label: string }
interface Lead extends LeadFull { stage: string; estimatedValue: string }
interface Quote extends EditableQuote { quoteNumber: string; status: string; subtotal: string }
interface Sales { stages: Stage[]; leads: Lead[]; quotes: Quote[]; canManage: boolean; canApprove: boolean; canConvert: boolean; followUps: number }

const quoteTone = (s: string) => (s === 'accepted' || s === 'approved' ? 'ok' : s === 'rejected' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

function AddLead({ stages, onDone }: { stages: Stage[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [company, setCompany] = useState('')
  const [contact, setContact] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState(false)
  const ok = !!company.trim() && !!contact.trim() && (!value || isMoney(value)) && (!email || /^\S+@\S+\.\S+$/.test(email))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/sales/leads', { workspaceId, companyName: company.trim(), clientName: contact.trim(), ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(value ? { estimatedValue: Number(value) } : {}), stage: stages[0]?.key, ...(duplicate ? { confirmDuplicate: true } : {}) })
      setCompany(''); setContact(''); setEmail(''); setPhone(''); setValue(''); setDuplicate(false); setOpen(false); await onDone()
    } catch (e) {
      const text = e instanceof Error ? e.message : 'Could not add the lead'
      setDuplicate(/duplicate/i.test(text)); setError(/duplicate/i.test(text) ? 'A lead like this already exists. Press Save lead again to add it anyway.' : text)
    } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add a lead" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Company" value={company} onChangeText={setCompany} />
      <Field label="Contact person" value={contact} onChangeText={setContact} />
      <Field label="Email (optional)" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Field label="Phone (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <Field label="Estimated value (optional)" value={value} onChangeText={setValue} keyboardType="decimal-pad" />
      <Button title="Save lead" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** Sales from the owner's side: the pipeline by stage, leads to follow up, and quotations waiting to be approved or sent. */
export default function SalesScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const [stage, setStage] = useState('all')
  const [openLead, setOpenLead] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Sales | null> => {
    if (!id) return null
    const q = { workspaceId: id }
    const [stages, leads, quotes, follow] = await Promise.all([
      api.get<{ stages: Stage[]; canManage: boolean }>('/api/sales/stages', q),
      api.get<{ leads: Lead[] }>('/api/sales/leads', { ...q, limit: 100 }),
      api.get<{ quotes: Quote[]; canApprove: boolean; canConvert: boolean }>('/api/sales/quotes', q).catch(() => null),
      api.get<{ leads: unknown[]; quotes: unknown[] }>('/api/sales/follow-ups', q).catch(() => null),
    ])
    return { stages: stages.stages, leads: leads.leads, quotes: quotes?.quotes ?? [], canManage: stages.canManage, canApprove: !!quotes?.canApprove, canConvert: !!quotes?.canConvert, followUps: follow ? follow.leads.length + follow.quotes.length : 0 }
  }, [id], ['sales', 'approvals'])
  const d = data.data
  const shown = (d?.leads ?? []).filter((l) => stage === 'all' || l.stage === stage)
  const label = (key: string) => d?.stages.find((s) => s.key === key)?.label ?? key
  const nextStage = (l: Lead) => { const keys = d?.stages.map((s) => s.key) ?? []; return keys[keys.indexOf(l.stage) + 1] }

  const act = async (run: () => Promise<unknown>, done: string) => {
    setError(null); setMessage(null)
    try { await run(); setMessage(done); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Leads, follow-ups and quotations">Sales</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {d.followUps > 0 ? <Notice kind="warn">{d.followUps} follow-up{d.followUps === 1 ? ' is' : 's are'} due this week.</Notice> : null}
          <Row style={{ flexWrap: 'wrap' }}>
            <Button title={`All (${d.leads.length})`} kind={stage === 'all' ? 'primary' : 'secondary'} onPress={() => setStage('all')} />
            {d.stages.map((s) => <Button key={s.key} title={`${s.label} (${d.leads.filter((l) => l.stage === s.key).length})`} kind={stage === s.key ? 'primary' : 'secondary'} onPress={() => setStage(s.key)} />)}
          </Row>
          {d.canManage ? <AddLead stages={d.stages} onDone={data.reload} /> : null}
          {shown.length === 0 ? <Empty>No leads here.</Empty> : null}
          {shown.map((l) => (
            <Card key={l.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{l.companyName}</Heading><Chip tone={l.temperature === 'hot' ? 'danger' : 'info'}>{l.temperature}</Chip></Row>
              <Body muted small>{l.clientName} · {label(l.stage)}</Body>
              <Text style={{ color: colors.text }}>{fmtMoney(l.estimatedValue, 'USD')}</Text>
              <Button title={openLead === l.id ? 'Hide details' : 'Details and activity'} kind="secondary" onPress={() => setOpenLead(openLead === l.id ? null : l.id)} />
              {openLead === l.id ? <LeadDetail lead={l} workspaceId={id!} canManage={d.canManage} onChanged={data.reload} /> : null}
              {d.canManage && nextStage(l) ? <Button title={`Move to ${label(nextStage(l)!)}`} kind="secondary" onPress={() => void act(() => api.request(`/api/sales/leads/${l.id}`, { method: 'PATCH', body: { workspaceId: id, stage: nextStage(l) } }), `${l.companyName} moved to ${label(nextStage(l)!)}.`)} /> : null}
            </Card>
          ))}
          {d.quotes.length > 0 ? <Heading>Quotations</Heading> : null}
          {d.quotes.map((q) => (
            <Card key={q.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{q.quoteNumber}: {q.title}</Body><Chip tone={quoteTone(q.status)}>{q.status.replace(/_/g, ' ')}</Chip></Row>
              {(q.items ?? []).map((it, n) => <Body key={n} muted small>{it.description}: {Number(it.quantity)} × {fmtMoney(it.unitPrice, q.currency)}</Body>)}
              <Text style={{ color: colors.text }}>{fmtMoney(q.subtotal, q.currency)}</Text>
              {(q.status === 'draft' || q.status === 'changes_requested') && d.canManage ? <EditQuote quote={q} workspaceId={id!} onDone={data.reload} /> : null}
              {q.status === 'pending_approval' && d.canApprove ? <Button title="Approve quotation" onPress={() => void act(() => api.post(`/api/sales/quotes/${q.id}/approve`, { workspaceId: id }), `${q.quoteNumber} approved.`)} /> : null}
              {q.status === 'approved' && d.canManage ? <Button title="Mark as sent" onPress={() => void act(() => api.post(`/api/sales/quotes/${q.id}/send`, { workspaceId: id }), `${q.quoteNumber} marked as sent.`)} /> : null}
              {q.status === 'accepted' && d.canConvert ? <Button title="Create the project" onPress={() => void act(() => api.post(`/api/sales/quotes/${q.id}/convert-to-project`, { workspaceId: id }), `${q.quoteNumber} is now a project.`)} /> : null}
              {(q.status === 'draft' || q.status === 'changes_requested') && d.canManage ? <Button title="Submit for approval" kind="secondary" onPress={() => void act(() => api.post(`/api/sales/quotes/${q.id}/submit-for-approval`, { workspaceId: id }), `${q.quoteNumber} submitted.`)} /> : null}
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  )
}
