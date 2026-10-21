import { useState } from 'react'
import { Text, View } from 'react-native'
import { fmtMoney } from '../core/home'
import { isDate, isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Notice, Row } from '../ui'

interface Account { id: string; name: string; currency: string; balance: string }
interface Invoice { id: string; invoiceNumber: string; issueDate: string; dueDate: string | null; totalAmount: string; paidAmount: string; currency: string; status: string }

const today = () => new Date().toISOString().slice(0, 10)
const METHODS: Array<[string, string]> = [['wire_transfer', 'Bank transfer'], ['ach_debit', 'Direct debit'], ['credit_card', 'Card']]

function Picker({ label, options, value, onChange }: { label: string; options: Array<[string, string]>; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Body muted small>{label}</Body>
      <Row style={{ flexWrap: 'wrap' }}>{options.map(([k, text]) => <Button key={k} title={text} kind={value === k ? 'primary' : 'secondary'} onPress={() => onChange(k)} />)}</Row>
    </View>
  )
}

/** Money received that is not tied to an invoice (a sale, a refund, interest): recorded against one of the company's accounts. */
export function RecordIncome({ workspaceId, accounts, onDone }: { workspaceId: string; accounts: Account[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [accountId, setAccountId] = useState('')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('')
  const [date, setDate] = useState(today())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const chosen = accountId || accounts[0]?.id || ''
  const ok = !!chosen && isMoney(amount) && Number(amount) > 0 && !!description.trim() && isDate(date)
  const save = async () => {
    setBusy(true); setError(null); setMessage(null)
    try {
      await api.post('/api/finance/company/transactions', { workspaceId, accountId: chosen, transactionType: 'income', amount: Number(amount), description: description.trim(), transactionDate: date, ...(category.trim() ? { category: category.trim() } : {}) })
      const acct = accounts.find((a) => a.id === chosen)
      setMessage(`Recorded ${fmtMoney(amount, acct?.currency ?? '')} received.`); setAmount(''); setDescription(''); setCategory(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record it') } finally { setBusy(false) }
  }
  if (accounts.length === 0) return null
  return (
    <Card>
      <Heading>Money received</Heading>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {!open ? <Button title="Record money received" onPress={() => { setOpen(true); setMessage(null) }} /> : (
        <View style={{ gap: space.sm }}>
          {accounts.length > 1 ? <Picker label="Into which account?" options={accounts.map((a) => [a.id, `${a.name} (${a.currency})`] as [string, string])} value={chosen} onChange={setAccountId} /> : <Body muted small>Into {accounts[0].name} ({accounts[0].currency})</Body>}
          <Field label="Amount" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
          <Field label="What was it for?" value={description} onChangeText={setDescription} />
          <Field label="Category (optional)" value={category} onChangeText={setCategory} />
          <Field label="Date" value={date} onChangeText={setDate} autoCapitalize="none" />
          <Button title="Save" busy={busy} disabled={!ok} onPress={() => void save()} />
          <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
        </View>
      )}
    </Card>
  )
}

/** Invoices still waiting to be paid, with a way to record a payment that arrived. */
export function InvoicesToCollect({ workspaceId, accounts, onDone }: { workspaceId: string; accounts: Account[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const list = useLoad(async () => api.get<Invoice[]>('/api/finance/company/invoices', { workspaceId }).catch(() => [] as Invoice[]), [workspaceId], ['finance'])
  const [payingId, setPayingId] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('wire_transfer')
  const [accountId, setAccountId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const t = today()
  const rows = (list.data ?? []).map((i) => ({ ...i, balance: Math.max(0, Math.round((Number(i.totalAmount) - Number(i.paidAmount)) * 100) / 100) })).filter((i) => i.balance > 0 && !['draft', 'void', 'cancelled', 'paid'].includes(i.status)).sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9'))
  const pay = async (i: (typeof rows)[number]) => {
    setBusy(true); setError(null); setMessage(null)
    const acct = accountId || accounts.find((a) => a.currency === i.currency)?.id || ''
    try {
      await api.post(`/api/finance/company/invoices/${encodeURIComponent(i.invoiceNumber)}/payments`, { workspaceId, amount: Number(amount), paymentMethod: method, ...(acct ? { accountId: acct } : {}), paymentDate: t })
      setMessage(`Payment on ${i.invoiceNumber} recorded.`); setPayingId(null); setAmount(''); await list.reload(); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record the payment') } finally { setBusy(false) }
  }
  return (
    <>
      <Heading>Invoices to collect</Heading>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {list.data && rows.length === 0 ? <Empty>Nothing is waiting to be paid.</Empty> : null}
      {rows.map((i) => {
        const late = !!i.dueDate && i.dueDate < t
        const sameCurrency = accounts.filter((a) => a.currency === i.currency)
        return (
          <Card key={i.id}>
            <Row style={{ justifyContent: 'space-between' }}><Chip tone={late ? 'danger' : 'info'}>{late ? 'overdue' : 'open'}</Chip><Text style={{ color: colors.text, fontWeight: '700' }}>{fmtMoney(i.balance, i.currency)}</Text></Row>
            <Body>{i.invoiceNumber}</Body>
            <Body muted small>Issued {i.issueDate}{i.dueDate ? ` · due ${i.dueDate}` : ''} · total {fmtMoney(i.totalAmount, i.currency)}</Body>
            {payingId === i.id ? (
              <View style={{ gap: space.sm }}>
                <Field label="Amount received" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
                <Picker label="How was it paid?" options={METHODS} value={method} onChange={setMethod} />
                {sameCurrency.length > 1 ? <Picker label="Into which account?" options={sameCurrency.map((a) => [a.id, a.name] as [string, string])} value={accountId || sameCurrency[0].id} onChange={setAccountId} /> : null}
                <Button title="Record payment" busy={busy} disabled={!isMoney(amount) || Number(amount) <= 0 || Number(amount) > i.balance} onPress={() => void pay(i)} />
                {isMoney(amount) && Number(amount) > i.balance ? <Body muted small>That is more than the {fmtMoney(i.balance, i.currency)} still owed.</Body> : null}
                <Button title="Cancel" kind="secondary" onPress={() => setPayingId(null)} />
              </View>
            ) : <Button title="Record a payment" kind="secondary" onPress={() => { setPayingId(i.id); setAmount(String(i.balance)); setMessage(null); setError(null) }} />}
          </Card>
        )
      })}
    </>
  )
}

interface Invoiceable { id: string; title: string; projectName: string; currency: string }
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

/** Work the client has accepted that has not been invoiced yet, each with a short form to raise the invoice. */
export function InvoiceAcceptedWork({ workspaceId, onDone }: { workspaceId: string; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const list = useLoad(async () => api.get<{ deliverables: Invoiceable[] }>('/api/finance/company/invoiceable-deliverables', { workspaceId }).catch(() => ({ deliverables: [] as Invoiceable[] })), [workspaceId], ['finance', 'projects'])
  const [openId, setOpenId] = useState<string | null>(null)
  const [number, setNumber] = useState('')
  const [amount, setAmount] = useState('')
  const [issue, setIssue] = useState(today())
  const [due, setDue] = useState(plusDays(30))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const rows = list.data?.deliverables ?? []
  const datesOk = isDate(issue) && isDate(due) && due >= issue
  const create = async (d: Invoiceable) => {
    setBusy(true); setError(null); setMessage(null)
    try {
      await api.post('/api/finance/company/invoices/from-deliverable', { workspaceId, deliverableId: d.id, invoiceNumber: number.trim(), amount: Number(amount), currency: d.currency, issueDate: issue, dueDate: due })
      setMessage(`Invoice ${number.trim()} raised for "${d.title}".`); setOpenId(null); setNumber(''); setAmount(''); await list.reload(); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not raise the invoice') } finally { setBusy(false) }
  }
  if (list.data && rows.length === 0 && !message) return null
  return (
    <>
      <Heading>Ready to invoice</Heading>
      <Body muted small>The client has accepted this work and it has not been invoiced yet.</Body>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {rows.map((d) => (
        <Card key={d.id}>
          <Chip tone="ok">accepted</Chip>
          <Body>{d.title}</Body>
          <Body muted small>{d.projectName}</Body>
          {openId === d.id ? (
            <View style={{ gap: space.sm }}>
              <Field label="Invoice number" value={number} onChangeText={setNumber} autoCapitalize="characters" />
              <Field label={`Amount (${d.currency})`} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
              <Field label="Issue date" value={issue} onChangeText={setIssue} autoCapitalize="none" />
              <Field label="Due date" value={due} onChangeText={setDue} autoCapitalize="none" />
              {!datesOk ? <Body muted small>Dates must look like 2026-12-31, and the due date cannot be before the issue date.</Body> : null}
              <Button title="Raise invoice" busy={busy} disabled={!number.trim() || !isMoney(amount) || Number(amount) <= 0 || !datesOk} onPress={() => void create(d)} />
              <Button title="Cancel" kind="secondary" onPress={() => setOpenId(null)} />
            </View>
          ) : <Button title="Invoice this work" onPress={() => { setOpenId(d.id); setMessage(null); setError(null) }} />}
        </Card>
      ))}
    </>
  )
}
