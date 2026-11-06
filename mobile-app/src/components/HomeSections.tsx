import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { BUCKETS, fmtMoney, trendText } from '../core/home'
import { todayLabel, type todayStatus } from '../core/people'
import type { CurrencyFinance, Finance, HomeData } from '../core/home'
import { colors, space } from '../theme'
import { Body, Button, Card, Chip, Empty, Heading, Notice, Row } from '../ui'
import { AgeingBar, CashFlowChart, CategoryBars } from './charts'

const when = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** Reminders that are due today or already late, with a button to tick each one off. */
export function RemindersSection({ items, onDone }: { items: HomeData['reminders']; onDone: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null)
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}><Heading>Reminders today</Heading><Chip tone={items.length ? 'warn' : 'ok'}>{items.length ? `${items.length} open` : 'all done'}</Chip></Row>
      {items.length === 0 ? <Body muted small>Nothing to remind you of today.</Body> : items.map((r) => (
        <View key={r.id} style={{ gap: space.xs, paddingVertical: space.xs }}>
          <Row style={{ justifyContent: 'space-between' }}><Text style={{ color: colors.text, flex: 1, fontSize: 14 }}>{r.title}</Text><Text style={{ color: r.overdue ? colors.danger : colors.textMuted, fontSize: 12 }}>{r.overdue ? 'late · ' : ''}{when(r.dueAt)}</Text></Row>
          <Button title="Mark done" kind="secondary" busy={busy === r.id} onPress={() => { setBusy(r.id); void onDone(r.id).finally(() => setBusy(null)) }} />
        </View>
      ))}
      <Button title="All reminders" kind="secondary" onPress={() => router.push('/reminders' as never)} />
    </Card>
  )
}

/** What is due, what is late, what is with the client and what has been delivered. Tapping a line opens its project. */
export function DeliveriesSection({ data }: { data: HomeData['deliveries'] }) {
  const [all, setAll] = useState(false)
  const c = data.counts
  const chips: Array<[string, number, 'danger' | 'warn' | 'info']> = [['Overdue', c.overdue, 'danger'], ['Due today', c.dueToday, 'warn'], ['Revision asked', c.revision, 'warn'], ['With the client', c.awaitingClient, 'info'], ['In review', c.inReview, 'info']]
  const shown = all ? data.items : data.items.slice(0, 8)
  return (
    <Card>
      <Heading>Deliveries</Heading>
      <Row style={{ flexWrap: 'wrap' }}>{chips.filter(([, n]) => n > 0).map(([label, n, tone]) => <Chip key={label} tone={tone}>{n} {label.toLowerCase()}</Chip>)}{chips.every(([, n]) => n === 0) ? <Chip tone="ok">nothing late or due</Chip> : null}</Row>
      <Body muted small>Delivered this week: {c.deliveredThisWeek} · Accepted this month: {c.acceptedThisMonth}</Body>
      {data.items.length === 0 ? <Empty>No deliveries to show.</Empty> : shown.map((i) => {
        const b = BUCKETS[i.bucket] ?? BUCKETS.upcoming
        return (
          <Pressable key={i.id} accessibilityRole="button" accessibilityLabel={`${i.title}, ${b.label}, ${i.projectName}`} onPress={() => router.push({ pathname: '/project/[id]', params: { id: i.projectId } })} style={{ gap: 2, paddingVertical: space.xs, borderTopWidth: 1, borderTopColor: colors.border }}>
            <Row style={{ justifyContent: 'space-between' }}><Chip tone={b.tone}>{b.label}</Chip><Text style={{ color: colors.textDim, fontSize: 11 }}>{i.dueDate ? `due ${i.dueDate}` : ''}</Text></Row>
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: '600' }}>{i.title}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>{i.projectName}{i.responsible ? ` · ${i.responsible}` : ''}</Text>
          </Pressable>
        )
      })}
      {data.items.length > 8 ? <Button title={all ? 'Show fewer' : `Show all ${data.items.length}`} kind="secondary" onPress={() => setAll(!all)} /> : null}
    </Card>
  )
}

export function ProjectsSection({ data }: { data: HomeData['projects'] }) {
  const entries = Object.entries(data.byStatus)
  return (
    <Card>
      <Heading>Projects</Heading>
      {entries.length === 0 ? <Body muted small>No projects yet.</Body> : <Row style={{ flexWrap: 'wrap' }}>{entries.map(([s, n]) => <Chip key={s} tone={s === 'active' ? 'ok' : s === 'completed' ? 'info' : 'muted'}>{n} {s.replace(/_/g, ' ')}</Chip>)}</Row>}
      {data.late.length > 0 ? <Notice kind="warn">{data.late.map((p) => `${p.name} is ${p.daysLate} day${p.daysLate === 1 ? '' : 's'} past its date`).join('. ')}.</Notice> : null}
      <Button title="All projects" kind="secondary" onPress={() => router.push('/work' as never)} />
    </Card>
  )
}

function Trend({ now, before, goodWhenUp }: { now: string; before: string; goodWhenUp: boolean }) {
  const t = trendText(now, before, goodWhenUp)
  if (!t.text) return null
  return <Text style={{ color: t.good === null ? colors.textDim : t.good ? colors.accent : colors.danger, fontSize: 11 }}>{t.text}</Text>
}

function Figure({ title, value, sub, color }: { title: string; value: string; sub?: React.ReactNode; color?: string }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: colors.textMuted, fontSize: 11 }}>{title}</Text>
      <Text style={{ color: color ?? colors.text, fontSize: 16, fontWeight: '700' }}>{value}</Text>
      {sub}
    </View>
  )
}

function CurrencyBlock({ c }: { c: CurrencyFinance }) {
  const net = Number(c.thisMonth.net)
  return (
    <>
      <Card>
        <Heading>Cash · {c.currency}</Heading>
        <Text style={{ color: colors.text, fontSize: 28, fontWeight: '800' }}>{fmtMoney(c.cash, c.currency)}</Text>
        <Body muted small>{c.runwayMonths === null ? 'No spending in the last three months.' : `Lasts about ${c.runwayMonths} months at the recent rate of spending.`}</Body>
        <Row>
          <Figure title="In this month" value={fmtMoney(c.thisMonth.moneyIn, c.currency)} color={colors.accent} sub={<Trend now={c.thisMonth.moneyIn} before={c.lastMonth.moneyIn} goodWhenUp />} />
          <Figure title="Out this month" value={fmtMoney(c.thisMonth.moneyOut, c.currency)} color={colors.warn} sub={<Trend now={c.thisMonth.moneyOut} before={c.lastMonth.moneyOut} goodWhenUp={false} />} />
        </Row>
        <Row><Figure title="Net this month" value={`${net >= 0 ? '+' : ''}${fmtMoney(net, c.currency)}`} color={net >= 0 ? colors.accent : colors.danger} /></Row>
      </Card>
      <Card>
        <Heading>Cash flow</Heading>
        <CashFlowChart months={c.months} currency={c.currency} />
      </Card>
      {c.spendingByCategory.length > 0 ? <Card><Heading>Where the money went this month</Heading><CategoryBars rows={c.spendingByCategory} currency={c.currency} /></Card> : null}
      {c.incomeByCategory.length > 0 ? <Card><Heading>Where it came from this month</Heading><CategoryBars rows={c.incomeByCategory} currency={c.currency} color={colors.accent} /></Card> : null}
      <Card>
        <Heading>Clients owe you</Heading>
        <Text style={{ color: colors.text, fontSize: 22, fontWeight: '800' }}>{fmtMoney(c.receivables.total, c.currency)}</Text>
        {Number(c.receivables.overdue) > 0 ? <Notice kind="warn">{fmtMoney(c.receivables.overdue, c.currency)} is past its due date.</Notice> : null}
        <AgeingBar ageing={c.receivables.ageing} currency={c.currency} />
        {c.receivables.topClients.length > 0 ? <View style={{ gap: 4 }}><Body muted small>Biggest balances</Body>{c.receivables.topClients.map((t) => <Row key={t.client} style={{ justifyContent: 'space-between' }}><Text style={{ color: colors.text, fontSize: 13 }}>{t.client}</Text><Text style={{ color: Number(t.overdue) > 0 ? colors.warn : colors.textMuted, fontSize: 12 }}>{fmtMoney(t.amount, c.currency)}</Text></Row>)}</View> : null}
      </Card>
      <Card>
        <Heading>Going out later</Heading>
        <Row style={{ justifyContent: 'space-between' }}><Body small>Payments agreed, not yet paid</Body><Text style={{ color: colors.text }}>{fmtMoney(c.agreedToPay, c.currency)}</Text></Row>
        <Row style={{ justifyContent: 'space-between' }}><Body small>Loans outstanding</Body><Text style={{ color: colors.text }}>{fmtMoney(c.loansOutstanding, c.currency)}</Text></Row>
      </Card>
    </>
  )
}

/** The whole money picture, one currency at a time (currencies are never added together). */
export function MoneySection({ finance, showOpen = true }: { finance: Finance; showOpen?: boolean }) {
  return (
    <>
      <Heading>Money</Heading>
      {finance.currencies.length === 0 || finance.accounts.length === 0 ? <Empty>No company accounts yet. Add one on the website to see your money here.</Empty> : null}
      {finance.currencies.filter((c) => c.currency === finance.mainCurrency || Number(c.cash) !== 0 || Number(c.receivables.total) !== 0).map((c) => <CurrencyBlock key={c.currency} c={c} />)}
      {finance.accounts.length > 0 ? (
        <Card>
          <Heading>Accounts</Heading>
          {finance.accounts.map((a) => <Row key={a.id} style={{ justifyContent: 'space-between' }}><Body small>{a.name}</Body><Text style={{ color: colors.text, fontSize: 13 }}>{fmtMoney(a.balance, a.currency)}</Text></Row>)}
        </Card>
      ) : null}
      {showOpen ? <Button title="Open the Money tab" kind="secondary" onPress={() => router.push('/money' as never)} /> : null}
    </>
  )
}

/** Who is in, away or absent right now, with the people who are away named. */
export function PeopleTodaySection({ rows, canViewAttendance, onOpen }: { rows: ReturnType<typeof todayStatus>; canViewAttendance: boolean; onOpen: () => void }) {
  if (!canViewAttendance) return null
  const inNow = rows.filter((r) => ['working', 'late', 'remote', 'half_day'].includes(r.today)).length
  const away = rows.filter((r) => r.today === 'absent' || r.today === 'on_leave')
  return (
    <Card onPress={onOpen} label="People today">
      <Heading>Who is in today</Heading>
      <Body>{inNow} in · {away.length} away or absent · {rows.filter((r) => r.today === 'not_in_yet').length} not in yet</Body>
      {away.slice(0, 5).map((r) => <Row key={r.id} style={{ justifyContent: 'space-between' }}><Body muted small>{r.name}</Body><Chip tone={r.today === 'absent' ? 'danger' : 'warn'}>{todayLabel[r.today]}</Chip></Row>)}
    </Card>
  )
}
