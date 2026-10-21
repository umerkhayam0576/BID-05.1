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
