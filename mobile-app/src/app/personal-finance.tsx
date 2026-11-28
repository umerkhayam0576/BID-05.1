import { router } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { fmtMoney } from '../core/home'
import { isDate, isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Account { id: string; name: string; accountType: string; currency: string; balance: string; demo: boolean }
interface Stake { workspaceId: string; name: string; currency: string; ownershipPercent: string; equityValue: string; distributionsPaid: string; distributionsPending: string }
interface Flow { category: string; currency: string; total: string }
interface Wealth {
  currency: string
  totals: Record<'cash' | 'investments' | 'propertyEquity' | 'liabilities' | 'personalNetWorth' | 'companyInterests' | 'netWorth' | 'inflow30Days' | 'outflow30Days', string>
  accounts: Account[]
  companies: Stake[]
  outflowByCategory: Flow[]
  governance: Array<{ id: string; entityName: string; title: string; proposedChange: string }>
}

const today = () => new Date().toISOString().slice(0, 10)
const line = (label: string, value: string, currency: string, accent = false) => (
  <Row style={{ justifyContent: 'space-between' }}>
    <Body muted small>{label}</Body>
    <Text style={{ color: accent ? colors.accent : colors.text, fontWeight: accent ? '700' : '400' }}>{fmtMoney(value, currency)}</Text>
  </Row>
)

function AddAccount({ onDone }: { onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [opening, setOpening] = useState('0')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!name.trim() && /^[A-Za-z]{3}$/.test(currency) && isMoney(opening)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/personal-finance/accounts', { name: name.trim(), currency: currency.toUpperCase(), openingBalance: Number(opening), accountType: 'cash' })
      setName(''); setOpening('0'); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the account') } finally { setBusy(false) }
  }
  return (
    <View style={{ gap: space.sm }}>
      {error ? <Notice>{error}</Notice> : null}
      {!open ? <Button title="Add a personal account" kind="secondary" onPress={() => setOpen(true)} /> : (
        <Card>
          <Field label="Account name" value={name} onChangeText={setName} />
          <Field label="Currency (3 letters)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
          <Field label="Opening balance" keyboardType="decimal-pad" value={opening} onChangeText={setOpening} />
          <Button title="Save account" busy={busy} disabled={!ok} onPress={() => void save()} />
          <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
        </Card>
      )}
    </View>
  )
}

function AddTransaction({ accounts, onDone }: { accounts: Account[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'income' | 'expense'>('expense')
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
      await api.post('/api/personal-finance/transactions', { accountId: chosen, transactionType: kind, amount: Number(amount), description: description.trim(), transactionDate: date, ...(category.trim() ? { category: category.trim() } : {}) })
      setMessage(kind === 'income' ? 'Money in recorded.' : 'Money out recorded.'); setAmount(''); setDescription(''); setCategory(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record it') } finally { setBusy(false) }
  }
  if (accounts.length === 0) return null
  return (
    <View style={{ gap: space.sm }}>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      {!open ? <Button title="Record money in or out" onPress={() => { setOpen(true); setMessage(null) }} /> : (
        <Card>
          <Row>
            <Button title="Money out" kind={kind === 'expense' ? 'primary' : 'secondary'} onPress={() => setKind('expense')} />
            <Button title="Money in" kind={kind === 'income' ? 'primary' : 'secondary'} onPress={() => setKind('income')} />
          </Row>
          {accounts.length > 1
            ? <Row style={{ flexWrap: 'wrap' }}>{accounts.map((a) => <Button key={a.id} title={`${a.name} (${a.currency})`} kind={chosen === a.id ? 'primary' : 'secondary'} onPress={() => setAccountId(a.id)} />)}</Row>
            : <Body muted small>{accounts[0].name} ({accounts[0].currency})</Body>}
          <Field label="Amount" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
          <Field label="What was it for?" value={description} onChangeText={setDescription} />
          <Field label="Category (optional)" value={category} onChangeText={setCategory} />
          <Field label="Date" value={date} onChangeText={setDate} autoCapitalize="none" />
          <Button title="Save" busy={busy} disabled={!ok} onPress={() => void save()} />
          <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
        </Card>
      )}
    </View>
  )
}

/** The person's own money, separate from any company: what they own and owe, their accounts, and their share of the companies they own. */
export default function PersonalFinanceScreen() {
  const { api } = useAuth()
  const data = useLoad(async () => api.get<Wealth>('/api/personal-finance/wealth'), [], ['finance'])
  const d = data.data
  const c = d?.currency ?? 'USD'
  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Button title="Monthly statements" kind="secondary" onPress={() => router.push('/personal-statements')} />
      <Title sub="Your own money, apart from any company">Personal finance</Title>
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          <Card>
            <Heading>Net worth</Heading>
            <Text style={{ color: colors.accent, fontSize: 28, fontWeight: '800' }}>{fmtMoney(d.totals.netWorth, c)}</Text>
            {line('Personal (cash, investments, property, less debts)', d.totals.personalNetWorth, c)}
            {line('Your share of companies', d.totals.companyInterests, c)}
          </Card>
          <Card>
            <Heading>What you have and owe</Heading>
            {line('Cash', d.totals.cash, c)}
            {line('Investments', d.totals.investments, c)}
            {line('Property (after mortgage)', d.totals.propertyEquity, c)}
            {line('Debts and mortgages', d.totals.liabilities, c)}
          </Card>
          <Card>
            <Heading>Last 30 days</Heading>
            {line('Money in', d.totals.inflow30Days, c, true)}
            {line('Money out', d.totals.outflow30Days, c)}
            {d.outflowByCategory.slice(0, 5).map((f) => <Row key={`${f.category}-${f.currency}`} style={{ justifyContent: 'space-between' }}><Body muted small>{f.category}</Body><Text style={{ color: colors.text }}>{fmtMoney(f.total, f.currency)}</Text></Row>)}
          </Card>
          <Heading>Accounts</Heading>
          {d.accounts.length === 0 ? <Empty>No personal accounts yet. Add one below.</Empty> : null}
          {d.accounts.map((a) => (
            <Card key={a.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{a.name}</Body><Text style={{ color: colors.text, fontWeight: '700' }}>{fmtMoney(a.balance, a.currency)}</Text></Row>
              <Row><Chip>{a.accountType}</Chip>{a.demo ? <Chip tone="warn">sample bank</Chip> : null}</Row>
            </Card>
          ))}
          <AddTransaction accounts={d.accounts} onDone={data.reload} />
          <AddAccount onDone={data.reload} />
          {d.companies.length > 0 ? <Heading>Companies you own part of</Heading> : null}
          {d.companies.map((s) => (
            <Card key={s.workspaceId}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{s.name}</Body><Chip tone="info">{Number(s.ownershipPercent).toFixed(2)}%</Chip></Row>
              {line('Value of your share', s.equityValue, s.currency)}
              {line('Paid out to you', s.distributionsPaid, s.currency, true)}
              {Number(s.distributionsPending) > 0 ? line('Declared, not yet paid', s.distributionsPending, s.currency) : null}
            </Card>
          ))}
          {d.governance.length > 0 ? <Heading>Waiting on a decision</Heading> : null}
          {d.governance.map((g) => <Card key={g.id}><Body>{g.entityName}</Body><Body muted small>{g.title}: {g.proposedChange}</Body></Card>)}
        </>
      ) : null}
    </Screen>
  )
}
