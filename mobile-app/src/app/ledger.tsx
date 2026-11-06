import { router } from 'expo-router'
import { useState } from 'react'
import { fmtMoney } from '../core/home'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface CurrencyReport { currency: string; assets: string; liabilities: string; equity: string; income: string; expenses: string; netIncome: string; balanced: boolean }
interface Recon { financeAccountId: string; name: string; currency: string; financeBalance: string; ledgerBalance: string | null; difference: string | null; inLedger: boolean }
interface LedgerAccount { id: string; code: string; name: string; currency: string; accountType: string; status: string }
interface Payment { id: string; amount: string; currency: string; paymentDate: string; paymentMethod: string | null; reference: string | null; status: string; notes: string | null }
interface Expense { id: string; category: string; description: string; amount: string; currency: string; expenseDate: string; status: string }
interface Books { report: CurrencyReport[]; recon: Recon[]; accounts: LedgerAccount[] }

const TABS: Array<[string, string]> = [['books', 'Books'], ['in', 'Money in'], ['out', 'Money out']]
const label = (v: string) => v.replace(/_/g, ' ')

/** Totals per currency for the list shown; currencies are never added together. */
function totals(rows: Array<{ amount: string; currency: string }>) {
  const t: Record<string, number> = {}
  for (const r of rows) t[r.currency] = Math.round(((t[r.currency] ?? 0) + Number(r.amount)) * 100) / 100
  return Object.entries(t)
}

/** The company's books (double-entry ledger by currency, and whether it agrees with the bank accounts), the payments received and the expenses paid out. Read-only. */
export default function LedgerScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [tab, setTab] = useState('books')
  const books = useLoad(async (): Promise<Books | null> => {
    if (!id) return null
    const [r, c, a] = await Promise.all([
      api.get<{ byCurrency: CurrencyReport[] }>('/api/ledger/report', { workspaceId: id }),
      api.get<{ accounts: Recon[] }>('/api/ledger/reconciliation', { workspaceId: id }),
      api.get<{ accounts: LedgerAccount[] }>('/api/ledger/accounts', { workspaceId: id }),
    ])
    return { report: r.byCurrency, recon: c.accounts, accounts: a.accounts }
  }, [id], ['finance'])
  const payments = useLoad(async () => (id ? api.get<Payment[]>('/api/finance/company/payments', { workspaceId: id }) : null), [id], ['finance'])
  const expenses = useLoad(async () => (id ? api.get<Expense[]>('/api/finance/company/expenses', { workspaceId: id }) : null), [id], ['finance'])
  const current = tab === 'books' ? books : tab === 'in' ? payments : expenses
  const received = (payments.data ?? []).filter((p) => !['failed', 'cancelled', 'void'].includes(p.status))
  const spent = (expenses.data ?? []).filter((e) => !['rejected', 'cancelled'].includes(e.status))
  const reloadAll = async () => { await books.reload(); await payments.reload(); await expenses.reload() }

  return (
    <Screen onRefresh={reloadAll}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Every currency on its own, never added together">Books and cash movement</Title>
      <Row style={{ flexWrap: 'wrap' }}>{TABS.map(([k, text]) => <Button key={k} title={text} kind={tab === k ? 'primary' : 'secondary'} onPress={() => setTab(k)} />)}</Row>
      {current.error ? <Notice>{current.error}</Notice> : null}
      {current.loading && !current.data ? <Loading /> : null}

      {tab === 'books' && books.data ? (
        <>
          {books.data.report.length === 0 ? <Empty>No ledger entries yet. Payments, distributions and loans are recorded here as they happen.</Empty> : null}
          {books.data.report.map((r) => (
            <Card key={r.currency}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{r.currency}</Heading><Chip tone={r.balanced ? 'ok' : 'danger'}>{r.balanced ? 'balanced' : 'out of balance'}</Chip></Row>
              <Body>Assets {fmtMoney(r.assets, r.currency)} · Liabilities {fmtMoney(r.liabilities, r.currency)} · Equity {fmtMoney(r.equity, r.currency)}</Body>
              <Body muted small>Income {fmtMoney(r.income, r.currency)} · Expenses {fmtMoney(r.expenses, r.currency)} · Net {fmtMoney(r.netIncome, r.currency)}</Body>
            </Card>
          ))}
          <Heading>Do the books agree with the accounts?</Heading>
          {books.data.recon.map((a) => {
            const off = a.inLedger && a.difference !== null && Number(a.difference) !== 0
            return (
              <Card key={a.financeAccountId}>
                <Row style={{ justifyContent: 'space-between' }}><Body>{a.name} ({a.currency})</Body><Chip tone={!a.inLedger ? 'muted' : off ? 'warn' : 'ok'}>{!a.inLedger ? 'not started' : off ? 'differs' : 'agrees'}</Chip></Row>
                <Body muted small>Account {fmtMoney(a.financeBalance, a.currency)} · books {a.ledgerBalance === null ? 'not started' : fmtMoney(a.ledgerBalance, a.currency)}{off ? ` · difference ${fmtMoney(a.difference ?? '0', a.currency)}` : ''}</Body>
              </Card>
            )
          })}
          <Heading>Chart of accounts</Heading>
          {books.data.accounts.length === 0 ? <Empty>No ledger accounts yet.</Empty> : null}
          {books.data.accounts.map((a) => <Card key={a.id}><Row style={{ justifyContent: 'space-between' }}><Body>{a.code} · {a.name}</Body><Chip tone={a.status === 'active' ? 'info' : 'muted'}>{label(a.accountType)} · {a.currency}</Chip></Row></Card>)}
        </>
      ) : null}

      {tab === 'in' && payments.data ? (
        <>
          {totals(received).map(([c, v]) => <Body key={c} muted small>Received in total, {c}: {fmtMoney(v, c)}</Body>)}
          {received.length === 0 ? <Empty>No payments received yet.</Empty> : null}
          {received.map((p) => (
            <Card key={p.id}>
              <Row style={{ justifyContent: 'space-between' }}><Chip tone={p.status === 'completed' || p.status === 'paid' ? 'ok' : 'info'}>{label(p.status)}</Chip><Heading>+{fmtMoney(p.amount, p.currency)}</Heading></Row>
              <Body muted small>{p.paymentDate}{p.paymentMethod ? ` · ${label(p.paymentMethod)}` : ''}{p.reference ? ` · ${p.reference}` : ''}</Body>
              {p.notes ? <Body muted small>{p.notes}</Body> : null}
            </Card>
          ))}
        </>
      ) : null}

      {tab === 'out' && expenses.data ? (
        <>
          {totals(spent).map(([c, v]) => <Body key={c} muted small>Spent in total, {c}: {fmtMoney(v, c)}</Body>)}
          {spent.length === 0 ? <Empty>No expenses recorded yet.</Empty> : null}
          {spent.map((e) => (
            <Card key={e.id}>
              <Row style={{ justifyContent: 'space-between' }}><Chip tone={e.status === 'approved' || e.status === 'paid' ? 'ok' : 'warn'}>{label(e.status)}</Chip><Heading>−{fmtMoney(e.amount, e.currency)}</Heading></Row>
              <Body>{e.description}</Body>
              <Body muted small>{e.expenseDate} · {e.category}</Body>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  )
}
