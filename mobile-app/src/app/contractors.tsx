import { router } from 'expo-router'
import { useState } from 'react'
import { fmtMoney } from '../core/home'
import { isDate, isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Contractor { id: string; name: string; discipline: string; activeProject: string | null; hourlyRate: string; currency: string; taxFormStatus: 'missing' | 'received' | 'expired'; status: 'active' | 'ended' }
interface Invoice { id: string; contractorId: string; invoiceNumber: string | null; description: string; hours: string; amount: string; currency: string; invoiceDate: string; status: 'submitted' | 'approved' | 'paid' | 'rejected' }
interface Data { canManage: boolean; contractors: Contractor[]; invoices: Invoice[] }

const TAX = { missing: 'Tax form missing', received: 'Tax form on file', expired: 'Tax form expired' } as const
const STATUS = { submitted: 'Waiting for approval', approved: 'Approved', paid: 'Paid', rejected: 'Rejected' } as const
const tone = (s: Invoice['status']) => (s === 'paid' ? 'ok' : s === 'rejected' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'
const today = () => new Date().toISOString().slice(0, 10)

function AddContractor({ onDone }: { onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [discipline, setDiscipline] = useState('')
  const [project, setProject] = useState('')
  const [rate, setRate] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!name.trim() && (!rate || isMoney(rate)) && /^[A-Za-z]{3}$/.test(currency)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/workspace/contractors', { workspaceId, name: name.trim(), discipline: discipline.trim(), ...(project.trim() ? { activeProject: project.trim() } : {}), hourlyRate: Number(rate || 0), currency: currency.toUpperCase() })
      setName(''); setDiscipline(''); setProject(''); setRate(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the contractor') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add a contractor" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Name or firm" value={name} onChangeText={setName} />
      <Field label="Specialty" value={discipline} onChangeText={setDiscipline} />
      <Field label="Active project" value={project} onChangeText={setProject} />
      <Field label="Hourly rate" value={rate} onChangeText={setRate} keyboardType="decimal-pad" />
      <Field label="Currency (USD)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
      <Button title="Save contractor" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

function AddInvoice({ contractor, onDone }: { contractor: Contractor; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [hours, setHours] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = isDate(date) && (!hours || isMoney(hours)) && (!amount || isMoney(amount)) && (!!amount || !!hours)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post(`/api/workspace/contractors/${contractor.id}/invoices`, {
        workspaceId, invoiceDate: date, description: description.trim(),
        ...(hours ? { hours: Number(hours) } : {}), ...(amount ? { amount: Number(amount) } : {}),
      })
      setHours(''); setAmount(''); setDescription(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the invoice') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add an invoice" kind="secondary" onPress={() => setOpen(true)} />
  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Invoice date (2026-12-31)" value={date} onChangeText={setDate} autoCapitalize="none" />
      <Field label="Hours" value={hours} onChangeText={setHours} keyboardType="decimal-pad" />
      <Field label={`Amount (leave empty to use hours × ${fmtMoney(contractor.hourlyRate, contractor.currency)})`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="What it is for" value={description} onChangeText={setDescription} />
      <Button title="Save invoice" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </>
  )
}

/** Outside specialists and the invoices they send: add them, approve an invoice, and mark it paid. Marking paid records it; it does not move money. */
export default function ContractorsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const [error, setError] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => (id ? api.get<Data>('/api/workspace/contractors', { workspaceId: id }) : null), [id], ['people', 'finance'])
  const d = data.data

  const act = async (run: () => Promise<unknown>) => {
    setError(null)
    try { await run(); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const setInvoice = (invoice: Invoice, status: Invoice['status']) => act(() => api.request(`/api/workspace/contractors/invoices/${invoice.id}`, { method: 'PATCH', body: { workspaceId: id, status } }))
  const setContractor = (c: Contractor, body: Record<string, unknown>) => act(() => api.request(`/api/workspace/contractors/${c.id}`, { method: 'PATCH', body: { workspaceId: id, ...body } }))

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Outside specialists and what they bill you">Contractors</Title>
      {error ? <Notice>{error}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {d.canManage ? <AddContractor onDone={data.reload} /> : null}
          {d.contractors.length === 0 ? <Empty>No contractors yet.</Empty> : null}
          {d.contractors.map((c) => {
            const mine = d.invoices.filter((i) => i.contractorId === c.id)
            return (
              <Card key={c.id}>
                <Row style={{ justifyContent: 'space-between' }}><Heading>{c.name}</Heading><Chip tone={c.status === 'ended' ? 'danger' : 'ok'}>{c.status === 'ended' ? 'ended' : 'active'}</Chip></Row>
                <Body muted small>{c.discipline || 'No specialty set'} · {fmtMoney(c.hourlyRate, c.currency)}/hr</Body>
                <Body muted small>{c.activeProject ? `Project: ${c.activeProject} · ` : ''}{TAX[c.taxFormStatus]}</Body>
                {mine.map((i) => (
                  <Card key={i.id}>
                    <Row style={{ justifyContent: 'space-between' }}><Body>{fmtMoney(i.amount, i.currency)}</Body><Chip tone={tone(i.status)}>{STATUS[i.status]}</Chip></Row>
                    <Body muted small>{i.invoiceDate}{i.invoiceNumber ? ` · #${i.invoiceNumber}` : ''}{Number(i.hours) ? ` · ${i.hours} h` : ''}{i.description ? ` · ${i.description}` : ''}</Body>
                    {d.canManage && i.status === 'submitted' ? (
                      <Row>
                        <Button title="Approve" onPress={() => void setInvoice(i, 'approved')} />
                        <Button title="Reject" kind="secondary" onPress={() => void setInvoice(i, 'rejected')} />
                      </Row>
                    ) : null}
                    {d.canManage && i.status === 'approved' ? <Button title="Mark as paid" onPress={() => void setInvoice(i, 'paid')} /> : null}
                  </Card>
                ))}
                {d.canManage ? (
                  <>
                    {c.status === 'active' ? <AddInvoice contractor={c} onDone={data.reload} /> : null}
                    {c.taxFormStatus !== 'received' ? <Button title="Mark tax form received" kind="secondary" onPress={() => void setContractor(c, { taxFormStatus: 'received' })} /> : null}
                    <Button title={c.status === 'active' ? 'End contract' : 'Reactivate'} kind="secondary" onPress={() => void setContractor(c, { status: c.status === 'active' ? 'ended' : 'active' })} />
                  </>
                ) : null}
              </Card>
            )
          })}
        </>
      ) : null}
    </Screen>
  )
}
