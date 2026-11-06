import { router } from 'expo-router'
import { useState } from 'react'
import { useGuarded } from '../components/StepUp'
import { fmtMoney } from '../core/home'
import type { Person } from '../core/people'
import { isDate } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Checklist { blockers: string[]; advance: { id: string; status: string; outstanding: string; currency: string } | null; unusedAnnualLeaveDays: number | null; ready: boolean }
interface Offboarding { id: string; employeeName: string; lastWorkingDay: string; reason: string; status: string; advanceTreatment: string; checklist: Checklist | null }
interface Data { offboardings: Offboarding[]; canManage: boolean; canWriteOff: boolean; staff: Person[] }

const tone = (s: string) => (s === 'completed' ? 'ok' : s === 'cancelled' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

function Start({ staff, onDone }: { staff: Person[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [employeeId, setEmployeeId] = useState('')
  const [lastDay, setLastDay] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!employeeId && isDate(lastDay) && !!reason.trim()
  const save = async () => {
    setBusy(true); setError(null)
    try { await api.post('/api/workspace/hr/offboarding', { workspaceId, employeeId, lastWorkingDay: lastDay, reason: reason.trim() }); setEmployeeId(''); setLastDay(''); setReason(''); setOpen(false); await onDone() } catch (e) { setError(e instanceof Error ? e.message : 'Could not start it') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Start an offboarding" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Body muted small>Who is leaving</Body>
      <Row style={{ flexWrap: 'wrap' }}>{staff.filter((p) => p.status === 'active').map((p) => <Button key={p.id} title={p.name} kind={employeeId === p.id ? 'primary' : 'secondary'} onPress={() => setEmployeeId(p.id)} />)}</Row>
      <Field label="Last working day (2026-12-31)" value={lastDay} onChangeText={setLastDay} autoCapitalize="none" />
      <Field label="Why they are leaving" value={reason} onChangeText={setReason} />
      <Button title="Start offboarding" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** People who are leaving: what still blocks the exit (leave, payroll, advances, last day), how a salary advance is handled, and finishing or cancelling it. */
export default function OffboardingScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const { guard, prompt } = useGuarded()
  const [reasonFor, setReasonFor] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => {
    if (!id) return null
    const q = { workspaceId: id }
    const [off, staff] = await Promise.all([
      api.get<{ offboardings: Offboarding[]; canManage: boolean; canWriteOff: boolean }>('/api/workspace/hr/offboarding', q),
      api.get<{ employees: Person[] }>('/api/workspace/employees', q),
    ])
    return { ...off, staff: staff.employees }
  }, [id], ['people', 'finance'])
  const d = data.data

  const act = async (run: () => Promise<unknown>, done: string) => {
    setError(null); setMessage(null)
    try { await guard(run); setMessage(done); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const path = (o: Offboarding, tail: string) => `/api/workspace/hr/offboarding/${o.id}${tail}`

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="People who are leaving the company">Offboarding</Title>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          {d.canManage ? <Start staff={d.staff} onDone={data.reload} /> : null}
          {d.offboardings.length === 0 ? <Empty>Nobody is being offboarded.</Empty> : null}
          {d.offboardings.map((o) => (
            <Card key={o.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{o.employeeName}</Heading><Chip tone={tone(o.status)}>{o.status}</Chip></Row>
              <Body muted small>Last day {o.lastWorkingDay} · {o.reason}</Body>
              {o.status === 'initiated' && o.checklist ? (
                <>
                  {o.checklist.ready ? <Notice kind="ok">Everything is in order. This can be completed.</Notice> : o.checklist.blockers.map((b) => <Notice key={b} kind="warn">{b}</Notice>)}
                  {o.checklist.unusedAnnualLeaveDays !== null ? <Body muted small>{o.checklist.unusedAnnualLeaveDays} annual leave days unused (information only, nothing is paid out).</Body> : null}
                  {o.checklist.advance ? (
                    <>
                      <Body muted small>Salary advance still owed: {fmtMoney(o.checklist.advance.outstanding, o.checklist.advance.currency)}. Treatment: {o.advanceTreatment.replace(/_/g, ' ')}</Body>
                      {d.canManage && o.advanceTreatment !== 'write_off' ? (
                        <Button title={o.advanceTreatment === 'settle_in_final_pay' ? 'Decide later' : 'Settle from final pay'} kind="secondary" onPress={() => void act(() => api.request(path(o, '/advance-treatment'), { method: 'PUT', body: { workspaceId: id, treatment: o.advanceTreatment === 'settle_in_final_pay' ? 'none' : 'settle_in_final_pay' } }), 'Advance treatment saved.')} />
                      ) : null}
                      {d.canWriteOff && o.advanceTreatment !== 'write_off' && o.checklist.advance.status === 'disbursed' ? (
                        <>
                          <Field label="Why the company gives up this money" value={reasonFor[o.id] ?? ''} onChangeText={(t) => setReasonFor({ ...reasonFor, [o.id]: t })} />
                          <Button title="Write off the advance" kind="danger" disabled={!(reasonFor[o.id] ?? '').trim()} onPress={() => void act(() => api.post(path(o, '/write-off'), { workspaceId: id, reason: reasonFor[o.id].trim() }), 'Advance written off.')} />
                        </>
                      ) : null}
                    </>
                  ) : null}
                  {d.canManage ? <Button title="Complete offboarding" disabled={!o.checklist.ready} onPress={() => void act(() => api.post(path(o, '/complete'), { workspaceId: id }), `${o.employeeName} has been offboarded.`)} /> : null}
                  {d.canManage ? <Button title="Cancel offboarding" kind="secondary" onPress={() => void act(() => api.post(path(o, '/cancel'), { workspaceId: id }), 'Offboarding cancelled.')} /> : null}
                </>
              ) : null}
            </Card>
          ))}
        </>
      ) : null}
      {prompt}
    </Screen>
  )
}
