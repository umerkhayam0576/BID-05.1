import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { useGuarded } from '../components/StepUp'
import { fmtMoney } from '../core/home'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Item { id: string; employeeName: string; grossAmount: string; currency: string }
interface Run { id: string; periodMonth: string; currency: string; status: string; totalGross: string; items: Item[] }
interface Account { id: string; name: string; currency: string; status: string }
interface Payroll { runs: Run[]; currencies: string[]; canManage: boolean; accounts: Account[] }

const tone = (s: string) => (s === 'paid' ? 'ok' : s === 'cancelled' ? 'danger' : 'warn') as 'ok' | 'danger' | 'warn'
const monthOf = (offset: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7) }

/** Payroll for one month: create a draft per currency, approve it, then pay it from a company account (which records the payment in the ledger). */
export default function PayrollScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const [offset, setOffset] = useState(0)
  const [payFrom, setPayFrom] = useState<Record<string, string>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const month = monthOf(offset)
  const data = useLoad(async (): Promise<Payroll | null> => {
    if (!id) return null
    const res = await api.get<{ runs: Run[]; availableCurrencies: string[]; canManage: boolean }>('/api/workspace/hr/payroll-runs', { workspaceId: id, month })
    // Without finance access the accounts cannot be listed, and the server then refuses to pay.
    const accounts = await api.get<Account[]>('/api/finance/company/accounts', { workspaceId: id }).catch(() => [])
    return { runs: res.runs, currencies: res.availableCurrencies, canManage: res.canManage, accounts: Array.isArray(accounts) ? accounts.filter((a) => a.status === 'active') : [] }
  }, [id, month], ['people', 'finance'])
  const d = data.data

  const act = async (run: () => Promise<unknown>, done: string) => {
    setError(null); setMessage(null)
    try { await guard(run); setMessage(done); setConfirming(null); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const change = (r: Run, status: 'approved' | 'paid' | 'cancelled') =>
    act(() => api.request(`/api/workspace/hr/payroll-runs/${r.id}`, { method: 'PATCH', body: { workspaceId: id, status, ...(status === 'paid' ? { accountId: payFrom[r.id] } : {}) } }), `${r.currency} payroll ${status}.`)
  const missing = (d?.currencies ?? []).filter((c) => !d?.runs.some((r) => r.currency === c))

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Draft, approve and pay the month's salaries">Payroll</Title>
      <Row style={{ justifyContent: 'space-between' }}>
        <Button title="‹" kind="secondary" onPress={() => setOffset(offset - 1)} />
        <Heading>{month}</Heading>
        <Button title="›" kind="secondary" disabled={offset >= 1} onPress={() => setOffset(offset + 1)} />
      </Row>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d && d.runs.length === 0 && missing.length === 0 ? <Empty>No salaries are set for this month.</Empty> : null}
      {d?.canManage ? missing.map((c) => <Button key={c} title={`Create ${c} draft`} onPress={() => void act(() => api.post('/api/workspace/hr/payroll-runs', { workspaceId: id, month, currency: c }), `${c} draft created for ${month}.`)} />) : null}
      {d?.runs.map((r) => {
        const accounts = d.accounts.filter((a) => a.currency === r.currency)
        return (
          <Card key={r.id}>
            <Row style={{ justifyContent: 'space-between' }}><Heading>{r.currency} payroll</Heading><Chip tone={tone(r.status)}>{r.status}</Chip></Row>
            <Text style={{ color: colors.text, fontSize: 22, fontWeight: '800' }}>{fmtMoney(r.totalGross, r.currency)}</Text>
            <Body muted small>{r.items.length} {r.items.length === 1 ? 'person' : 'people'}, before deductions</Body>
            {r.items.map((i) => <Row key={i.id} style={{ justifyContent: 'space-between' }}><Body muted small>{i.employeeName}</Body><Text style={{ color: colors.text }}>{fmtMoney(i.grossAmount, i.currency)}</Text></Row>)}
            {d.canManage && r.status === 'draft' ? <Button title="Approve payroll" onPress={() => void change(r, 'approved')} /> : null}
            {d.canManage && r.status === 'approved' ? (
              accounts.length === 0 ? <Body muted small>To pay this, you need an active {r.currency} company account and finance access.</Body> : (
                <>
                  <Body muted small>Pay from</Body>
                  <Row style={{ flexWrap: 'wrap' }}>{accounts.map((a) => <Button key={a.id} title={a.name} kind={payFrom[r.id] === a.id ? 'primary' : 'secondary'} onPress={() => setPayFrom({ ...payFrom, [r.id]: a.id })} />)}</Row>
                  {confirming === r.id
                    ? <Button title="Yes, pay now. This cannot be undone" kind="danger" onPress={() => void change(r, 'paid')} />
                    : <Button title="Mark as paid" disabled={!payFrom[r.id]} onPress={() => setConfirming(r.id)} />}
                </>
              )
            ) : null}
            {d.canManage && (r.status === 'draft' || r.status === 'approved') ? <Button title="Cancel payroll" kind="secondary" onPress={() => void change(r, 'cancelled')} /> : null}
          </Card>
        )
      })}
      {prompt}
    </Screen>
  )
}
