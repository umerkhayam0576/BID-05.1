import { Text, View } from 'react-native'
import { fmtMoney, monthLabel, share, shortMoney } from '../core/home'
import type { MonthFlow } from '../core/home'
import { colors, radius, space } from '../theme'

const IN = colors.accent
const OUT = colors.warn

/** Money in and out for each of the last months, side by side. Described in words for screen readers. */
export function CashFlowChart({ months, currency }: { months: MonthFlow[]; currency: string }) {
  const height = 96
  // Both series share one scale so a bar means the same amount everywhere.
  const top = Math.max(0, ...months.map((m) => Math.max(Number(m.moneyIn), Number(m.moneyOut))))
  const h = (v: number) => (v <= 0 || top <= 0 ? 0 : Math.max(3, Math.round((v / top) * height)))
  const summary = months.map((m) => `${monthLabel(m.month)}: in ${fmtMoney(m.moneyIn, currency)}, out ${fmtMoney(m.moneyOut, currency)}`).join('. ')
  return (
    <View accessible accessibilityLabel={`Cash flow for the last ${months.length} months. ${summary}`} style={{ gap: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', height: height + 4 }}>
        {months.map((m) => (
          <View key={m.month} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: height + 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3 }}>
              <View style={{ width: 11, height: h(Number(m.moneyIn)), backgroundColor: IN, borderTopLeftRadius: 3, borderTopRightRadius: 3 }} />
              <View style={{ width: 11, height: h(Number(m.moneyOut)), backgroundColor: OUT, borderTopLeftRadius: 3, borderTopRightRadius: 3 }} />
            </View>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {months.map((m) => <Text key={m.month} style={{ flex: 1, textAlign: 'center', color: colors.textMuted, fontSize: 11 }}>{monthLabel(m.month)}</Text>)}
      </View>
      <View style={{ flexDirection: 'row', gap: space.lg }}>
        <Legend color={IN} text="Money in" />
        <Legend color={OUT} text="Money out" />
        <Text style={{ color: colors.textDim, fontSize: 11 }}>Biggest bar {shortMoney(top)} {currency}</Text>
      </View>
    </View>
  )
}

function Legend({ color, text }: { color: string; text: string }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} /><Text style={{ color: colors.textMuted, fontSize: 11 }}>{text}</Text></View>
}

/** One bar per category, longest first, each labelled with its amount and its share of the total. */
export function CategoryBars({ rows, currency, color = OUT }: { rows: Array<{ category: string; amount: string }>; currency: string; color?: string }) {
  const total = rows.reduce((t, r) => t + Number(r.amount), 0)
  const top = Math.max(0, ...rows.map((r) => Number(r.amount)))
  return (
    <View style={{ gap: space.sm }}>
      {rows.map((r) => (
        <View key={r.category} accessible accessibilityLabel={`${r.category}: ${fmtMoney(r.amount, currency)}, ${share(Number(r.amount), total)} percent`} style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.text, fontSize: 13 }} numberOfLines={1}>{r.category}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>{fmtMoney(r.amount, currency)} · {share(Number(r.amount), total)}%</Text>
          </View>
          <View style={{ height: 8, borderRadius: radius.sm, backgroundColor: colors.surfaceAlt }}>
            <View style={{ width: `${top > 0 ? Math.max(2, Math.round((Number(r.amount) / top) * 100)) : 0}%`, height: 8, borderRadius: radius.sm, backgroundColor: color }} />
          </View>
        </View>
      ))}
    </View>
  )
}

/** What clients owe, split by how late it is, as one bar. */
export function AgeingBar({ ageing, currency }: { ageing: { current: string; days1to30: string; days31to60: string; days61plus: string }; currency: string }) {
  const parts = [
    { key: 'current', label: 'Not due yet', amount: Number(ageing.current), color: colors.accent },
    { key: 'a', label: '1–30 days late', amount: Number(ageing.days1to30), color: colors.warn },
    { key: 'b', label: '31–60 days late', amount: Number(ageing.days31to60), color: '#f08a4d' },
    { key: 'c', label: 'Over 60 days late', amount: Number(ageing.days61plus), color: colors.danger },
  ]
  const total = parts.reduce((t, p) => t + p.amount, 0)
  if (total <= 0) return null
  return (
    <View style={{ gap: space.sm }}>
      <View accessible accessibilityLabel={parts.filter((p) => p.amount > 0).map((p) => `${p.label}: ${fmtMoney(p.amount, currency)}`).join('. ')} style={{ flexDirection: 'row', height: 10, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: colors.surfaceAlt }}>
        {parts.filter((p) => p.amount > 0).map((p) => <View key={p.key} style={{ flex: p.amount, backgroundColor: p.color }} />)}
      </View>
      <View style={{ gap: 4 }}>
        {parts.filter((p) => p.amount > 0).map((p) => (
          <View key={p.key} style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Legend color={p.color} text={p.label} /><Text style={{ color: colors.text, fontSize: 12 }}>{fmtMoney(p.amount, currency)}</Text></View>
        ))}
      </View>
    </View>
  )
}
