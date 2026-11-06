import { router } from 'expo-router'
import { useState } from 'react'
import { fmtMoney } from '../core/home'
import { isDate, isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Invoice { id: string; invoiceNumber: string; issueDate: string; dueDate: string | null; totalAmount: string; paidAmount: string; currency: string; status: string; notes: string | null }
interface Client { id: string; name: string }

const FILTERS: Array<[string, string]> = [['all', 'All'], ['open', 'Open'], ['overdue', 'Overdue'], ['paid', 'Paid']]
const CLOSED = ['draft', 'void', 'cancelled']
const today = () => new Date().toISOString().slice(0, 10)
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const owed = (i: Invoice) => Math.max(0, Math.round((Number(i.totalAmount) - Number(i.paidAmount)) * 100) / 100)
const isOverdue = (i: Invoice) => !CLOSED.includes(i.status) && owed(i) > 0 && !!i.dueDate && i.dueDate < today()
const kindOf = (i: Invoice) => (CLOSED.includes(i.status) ? i.status : owed(i) === 0 ? 'paid' : isOverdue(i) ? 'overdue' : 'open')
const tone = (k: string) => (k === 'paid' ? 'ok' : k === 'overdue' ? 'danger' : k === 'open' ? 'info' : 'muted') as 'ok' | 'danger' | 'info' | 'muted'
/** The client and project names are stored with the invoice as JSON text. */
const partiesOf = (notes: string | null) => { try { const n = JSON.parse(notes ?? '{}') as { client?: string; project?: string }; return [n.client, n.project].filter(Boolean).join(' · ') } catch { return '' } }

function NewInvoice({ workspaceId, onDone }: { workspaceId: string; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const clients = useLoad(async () => api.get<{ clients: Client[] }>('/api/projects/clients', { workspaceId }).catch(() => ({ clients: [] as Client[] })), [workspaceId])
  const [open, setOpen] = useState(false)
  const [clientId, setClientId] = useState('')
  const [project, setProject] = useState('')
  const [number, setNumber] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [issue, setIssue] = useState(today())
  const [due, setDue] = useState(plusDays(30))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = clients.data?.clients ?? []
  const chosen = list.find((c) => c.id === clientId) ?? list[0]
  const ok = !!chosen && !!project.trim() && !!number.trim() && isMoney(amount) && Number(amount) > 0 && /^[A-Za-z]{3}$/.test(currency) && isDate(issue) && isDate(due)
  const save = async () => {
    if (!chosen) return
    setBusy(true); setError(null)
    try {
      await api.post('/api/finance/company/invoices', { workspaceId, invoiceNumber: number.trim(), client: chosen.name, project: project.trim(), amount, currency: currency.toUpperCase(), issueDate: issue, dueDate: due, terms: 'Net 30' })
      setNumber(''); setAmount(''); setProject(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the invoice') } finally { setBusy(false) }
  }
  if (!open) return <Button title="New invoice" onPress={() => setOpen(true)} />
  return (
    <Card>
      <Heading>New invoice</Heading>
      {error ? <Notice>{error}</Notice> : null}
      {list.length === 0 ? <Body muted small>Add a client first (More, Clients).</Body> : (
        <>
          <Body muted small>Client</Body>
          <Row style={{ flexWrap: 'wrap' }}>{list.map((c) => <Button key={c.id} title={c.name} kind={chosen?.id === c.id ? 'primary' : 'secondary'} onPress={() => setClientId(c.id)} />)}</Row>
        </>
      )}
      <Field label="Project or job" value={project} onChangeText={setProject} />
      <Field label="Invoice number" value={number} onChangeText={setNumber} autoCapitalize="characters" />
      <Field label="Amount" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <Field label="Currency" value={currency} onChangeText={setCurrency} autoCapitalize="characters" />
      <Field label="Issue date" value={issue} onChangeText={setIssue} autoCapitalize="none" />
      <Field label="Due date" value={due} onChangeText={setDue} autoCapitalize="none" />
      <Button title="Save invoice" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** Every invoice the company has raised, any status, filtered by what is open, overdue or paid, and a way to raise a new one. */
export default function InvoicesScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [filter, setFilter] = useState('all')
  const data = useLoad(async () => (id ? api.get<Invoice[]>('/api/finance/company/invoices', { workspaceId: id }) : null), [id], ['finance'])
  const all = data.data ?? []
  const count = (k: string) => (k === 'all' ? all.length : all.filter((i) => kindOf(i) === k).length)
  const shown = all.filter((i) => filter === 'all' || kindOf(i) === filter)
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Everything you have invoiced">Invoices</Title>
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !data.data ? <Loading /> : null}
      {id && ws.can('finance.manage') ? <NewInvoice workspaceId={id} onDone={data.reload} /> : null}
      <Row style={{ flexWrap: 'wrap' }}>{FILTERS.map(([k, text]) => <Button key={k} title={`${text} (${count(k)})`} kind={filter === k ? 'primary' : 'secondary'} onPress={() => setFilter(k)} />)}</Row>
      {data.data && shown.length === 0 ? <Empty>No invoices here.</Empty> : null}
      {shown.map((i) => {
        const k = kindOf(i)
        return (
          <Card key={i.id}>
            <Row style={{ justifyContent: 'space-between' }}><Chip tone={tone(k)}>{k}</Chip><Heading>{fmtMoney(i.totalAmount, i.currency)}</Heading></Row>
            <Body>{i.invoiceNumber}</Body>
            {partiesOf(i.notes) ? <Body muted small>{partiesOf(i.notes)}</Body> : null}
            <Body muted small>Issued {i.issueDate}{i.dueDate ? ` · due ${i.dueDate}` : ''}</Body>
            <Body muted small>{Number(i.paidAmount) > 0 ? `Paid ${fmtMoney(i.paidAmount, i.currency)}` : 'Nothing paid yet'}{owed(i) > 0 && !CLOSED.includes(i.status) ? ` · ${fmtMoney(owed(i), i.currency)} still owed` : ''}</Body>
          </Card>
        )
      })}
    </Screen>
  )
}
