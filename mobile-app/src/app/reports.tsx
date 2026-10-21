import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors, space } from '../theme'
import { Body, Button, Card, Empty, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Report { id: string; title: string; ranged: boolean; from: string; to: string; columns: Array<{ key: string; label: string; money?: boolean }>; rows: Array<Record<string, string | number | null>>; totals: Array<{ label: string; value: string }>; truncated: boolean }

/** The same reports as the website, read on the phone: pick one, and read the totals and the rows. (Saving to Sheets or OneDrive is under Connected accounts.) */
export default function ReportsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const available = useLoad(async () => (id ? api.get<{ reports: Array<{ id: string; label: string }> }>('/api/reports', { workspaceId: id }) : null), [id])
  const [kind, setKind] = useState<string | null>(null)
  const list = available.data?.reports ?? []
  const chosen = kind ?? list[0]?.id ?? null
  const report = useLoad(async () => (id && chosen ? api.get<Report>(`/api/reports/${chosen}`, { workspaceId: id }) : null), [id, chosen])
  const r = report.data

  return (
    <Screen onRefresh={report.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="From the company's real records">Reports</Title>
      {available.loading && !available.data ? <Loading /> : null}
      {available.data && list.length === 0 ? <Empty>Your role does not include any reports.</Empty> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Row>
          {list.map((x) => (
            <Pressable key={x.id} accessibilityRole="tab" accessibilityState={{ selected: chosen === x.id }} onPress={() => setKind(x.id)} style={{ borderWidth: 1, borderColor: chosen === x.id ? colors.accent : colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }}>
              <Text style={{ color: chosen === x.id ? colors.accent : colors.textMuted, fontWeight: '600' }}>{x.label}</Text>
            </Pressable>
          ))}
        </Row>
      </ScrollView>
      {report.error ? <Notice>{report.error}</Notice> : null}
      {report.loading && !r ? <Loading /> : null}
      {r ? (
        <>
          <Body muted small>{r.ranged ? `${r.from} to ${r.to}` : 'As of today'} · {r.rows.length} row{r.rows.length === 1 ? '' : 's'}{r.truncated ? ' (first 20,000 shown)' : ''}</Body>
          {r.totals.length > 0 ? <Card>{r.totals.map((t) => <Row key={t.label} style={{ justifyContent: 'space-between' }}><Body muted small>{t.label}</Body><Text style={{ color: colors.text, fontWeight: '700' }}>{t.value}</Text></Row>)}</Card> : null}
          {r.rows.length === 0 ? <Empty>Nothing to report for this period.</Empty> : null}
          {r.rows.slice(0, 100).map((row, i) => (
            <Card key={i}>
              {r.columns.slice(0, 7).map((c) => (row[c.key] === '' || row[c.key] === null ? null : (
                <View key={c.key} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.md }}>
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>{c.label}</Text>
                  <Text style={{ color: colors.text, fontSize: 13, flexShrink: 1, textAlign: 'right' }}>{String(row[c.key])}</Text>
                </View>
              )))}
            </Card>
          ))}
          {r.rows.length > 100 ? <Heading>Showing the first 100 rows. Use Connected accounts to save the whole report.</Heading> : null}
        </>
      ) : null}
    </Screen>
  )
}
