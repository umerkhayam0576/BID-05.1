import { router } from 'expo-router'
import { useState } from 'react'
import { RECORD_KINDS, type Person, type RecordKind } from '../core/people'
import { isDate } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface HrRecord { id: string; recordType: RecordKind; title: string; status: string; dueDate: string | null; employeeName: string | null; parentId: string | null }
interface Data { records: HrRecord[]; canManage: boolean; staff: Person[] }

const words = (s: string) => s.replace(/_/g, ' ')
const good = new Set(['completed', 'passed', 'hired', 'filled', 'resolved', 'closed', 'returned', 'active', 'current'])
const bad = new Set(['rejected', 'failed', 'lost', 'revoked', 'expired', 'cancelled'])
const tone = (s: string) => (good.has(s) ? 'ok' : bad.has(s) ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

function AddRecord({ kind, staff, requisitions, onDone }: { kind: (typeof RECORD_KINDS)[number]; staff: Person[]; requisitions: HrRecord[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [employeeId, setEmployeeId] = useState('')
  const [parentId, setParentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!title.trim() && (!due || isDate(due)) && (!kind.forEmployee || !!employeeId) && (kind.kind !== 'candidate' || !!parentId)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/workspace/hr/records', { workspaceId, recordType: kind.kind, title: title.trim(), ...(due ? { dueDate: due } : {}), ...(kind.forEmployee ? { employeeId } : {}), ...(kind.kind === 'candidate' ? { parentId } : {}) })
      setTitle(''); setDue(''); setEmployeeId(''); setParentId(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add it') } finally { setBusy(false) }
  }
  if (!open) return <Button title={`Add to ${kind.label.toLowerCase()}`} onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Title" value={title} onChangeText={setTitle} />
      <Field label="Due date (optional, 2026-12-31)" value={due} onChangeText={setDue} autoCapitalize="none" />
      {kind.forEmployee ? (
        <>
          <Body muted small>For whom</Body>
          <Row style={{ flexWrap: 'wrap' }}>{staff.filter((p) => p.status === 'active').map((p) => <Button key={p.id} title={p.name} kind={employeeId === p.id ? 'primary' : 'secondary'} onPress={() => setEmployeeId(p.id)} />)}</Row>
        </>
      ) : null}
      {kind.kind === 'candidate' ? (
        <>
          <Body muted small>Which opening</Body>
          {requisitions.length === 0 ? <Body muted small>Add a hiring opening first.</Body> : null}
          <Row style={{ flexWrap: 'wrap' }}>{requisitions.map((r) => <Button key={r.id} title={r.title} kind={parentId === r.id ? 'primary' : 'secondary'} onPress={() => setParentId(r.id)} />)}</Row>
        </>
      ) : null}
      <Button title="Save" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** Hiring, onboarding, probation, reviews, training, certificates, equipment, documents and HR cases: see each, move it on, and add new ones. */
export default function HrRecordsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const [kindKey, setKindKey] = useState<RecordKind>('requisition')
  const [error, setError] = useState<string | null>(null)
  const kind = RECORD_KINDS.find((k) => k.kind === kindKey)!
  const data = useLoad(async (): Promise<Data | null> => {
    if (!id) return null
    const q = { workspaceId: id }
    const [all, staff] = await Promise.all([
      api.get<{ records: HrRecord[]; canManage: boolean }>('/api/workspace/hr/records', q),
      api.get<{ employees: Person[] }>('/api/workspace/employees', q),
    ])
    return { records: all.records, canManage: all.canManage, staff: staff.employees }
  }, [id], ['people'])
  const d = data.data
  const shown = (d?.records ?? []).filter((r) => r.recordType === kindKey)

  const setStatus = async (r: HrRecord, status: string) => {
    setError(null)
    try { await api.request(`/api/workspace/hr/records/${r.id}`, { method: 'PATCH', body: { workspaceId: id, status } }); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'Could not change it') }
  }

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Hiring, onboarding, reviews, training and more">HR records</Title>
      {error ? <Notice>{error}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      <Row style={{ flexWrap: 'wrap' }}>
        {RECORD_KINDS.filter((k) => d?.canManage || !['employment_document', 'hr_case'].includes(k.kind)).map((k) => <Button key={k.kind} title={`${k.label} (${(d?.records ?? []).filter((r) => r.recordType === k.kind).length})`} kind={kindKey === k.kind ? 'primary' : 'secondary'} onPress={() => setKindKey(k.kind)} />)}
      </Row>
      {d ? (
        <>
          {d.canManage ? <AddRecord kind={kind} staff={d.staff} requisitions={d.records.filter((r) => r.recordType === 'requisition' && r.status === 'open')} onDone={data.reload} /> : null}
          {shown.length === 0 ? <Empty>Nothing here yet.</Empty> : null}
          {shown.map((r) => (
            <Card key={r.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{r.title}</Heading><Chip tone={tone(r.status)}>{words(r.status)}</Chip></Row>
              <Body muted small>{[r.employeeName, r.dueDate ? `due ${r.dueDate}` : null].filter(Boolean).join(' · ') || 'No one assigned'}</Body>
              {d.canManage ? <Row style={{ flexWrap: 'wrap' }}>{kind.statuses.filter((s) => s !== r.status).map((s) => <Button key={s} title={`Mark ${words(s)}`} kind="secondary" onPress={() => void setStatus(r, s)} />)}</Row> : null}
            </Card>
          ))}
          <Body muted small>Attaching files to a record is done on the website.</Body>
        </>
      ) : null}
    </Screen>
  )
}
