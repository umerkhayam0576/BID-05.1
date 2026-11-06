import { router } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { fmtMoney } from '../core/home'
import { isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { colors } from '../theme'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

interface Service { id: string; name: string; description: string | null; pricingUnit: string; defaultPrice: string | null; currency: string | null; status: string }
interface Problem { id: string; kind: string; status: string; attempts: number; maxAttempts: number; lastError: string | null; summary: string | null }
interface Health { canManage: boolean; scheduler: { enabled: boolean; running: boolean; lastScanAt: string | null; note: string | null }; email: { configured: boolean; lastTest: { at: string; ok: boolean; error: string | null } | null; note: string | null }; jobs: { byStatus: Record<string, number> }; problems: Problem[] }
interface AuditRow { id: string; actorName: string | null; action: string; entityType: string; createdAt: string; reason: string | null; source: string }

type Section = 'services' | 'health' | 'audit'

function AddService({ units, onDone }: { units: string[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [unit, setUnit] = useState(units[0] ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!name.trim() && (!price || (isMoney(price) && /^[A-Za-z]{3}$/.test(currency)))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/services', { workspaceId, name: name.trim(), ...(unit ? { pricingUnit: unit } : {}), ...(price ? { defaultPrice: Number(price), currency: currency.toUpperCase() } : {}) })
      setName(''); setPrice(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add it') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add a service" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Service name" value={name} onChangeText={setName} />
      <Field label="Default price (optional)" keyboardType="decimal-pad" value={price} onChangeText={setPrice} />
      <Field label="Currency (3 letters)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
      <Row style={{ flexWrap: 'wrap' }}>{units.map((u) => <Button key={u} title={u.replace(/_/g, ' ')} kind={unit === u ? 'primary' : 'secondary'} onPress={() => setUnit(u)} />)}</Row>
      <Button title="Save service" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** The company's own set-up and upkeep: the services it sells, whether the background machinery and email work, and who did what. */
export default function AdminScreen() {
  const { api } = useAuth()
  const ws = useWorkspace()
  const id = ws.current?.id
  const [section, setSection] = useState<Section>('services')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const services = useLoad(async () => (id && section === 'services' ? api.get<{ canManage: boolean; pricingUnits: string[]; services: Service[] }>('/api/services', { workspaceId: id, includeArchived: 'true' }) : null), [id, section])
  const health = useLoad(async () => (id && section === 'health' ? api.get<Health>('/api/system/status', { workspaceId: id }) : null), [id, section])
  const audit = useLoad(async () => (id && section === 'audit' ? api.get<{ logs: AuditRow[] }>('/api/workspace/audit-logs', { workspaceId: id, limit: 50 }) : null), [id, section])
  const current = section === 'services' ? services : section === 'health' ? health : audit

  const act = async (run: () => Promise<unknown>, done: string, reload: () => Promise<void>) => {
    setError(null); setMessage(null)
    try { await run(); setMessage(done); await reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const h = health.data
  const blocked = h?.jobs.byStatus.blocked ?? 0

  return (
    <Screen onRefresh={current.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Services, system health and the audit log">Admin</Title>
      <Row style={{ flexWrap: 'wrap' }}>
        {ws.can('services.view', 'services.manage') ? <Button title="Services" kind={section === 'services' ? 'primary' : 'secondary'} onPress={() => setSection('services')} /> : null}
        <Button title="System health" kind={section === 'health' ? 'primary' : 'secondary'} onPress={() => setSection('health')} />
        {ws.can('security.audit') ? <Button title="Audit log" kind={section === 'audit' ? 'primary' : 'secondary'} onPress={() => setSection('audit')} /> : null}
      </Row>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {current.error ? <Notice>{current.error}</Notice> : null}
      {current.loading && !current.data ? <Loading /> : null}

      {section === 'services' && services.data ? (
        <>
          {services.data.canManage ? <AddService units={services.data.pricingUnits} onDone={services.reload} /> : null}
          {services.data.services.length === 0 ? <Empty>No services yet.</Empty> : null}
          {services.data.services.map((s) => (
            <Card key={s.id}>
              <Row style={{ justifyContent: 'space-between' }}><Heading>{s.name}</Heading><Chip tone={s.status === 'active' ? 'ok' : 'warn'}>{s.status}</Chip></Row>
              <Body muted small>{s.defaultPrice && s.currency ? `${fmtMoney(s.defaultPrice, s.currency)} ` : 'No price set '}· {s.pricingUnit.replace(/_/g, ' ')}</Body>
              {services.data!.canManage ? <Button title={s.status === 'active' ? 'Archive' : 'Make active'} kind="secondary" onPress={() => void act(() => api.request(`/api/services/${s.id}`, { method: 'PATCH', body: { workspaceId: id, status: s.status === 'active' ? 'archived' : 'active' } }), `${s.name} updated.`, services.reload)} /> : null}
            </Card>
          ))}
        </>
      ) : null}

      {section === 'health' && h ? (
        <>
          <Card>
            <Row style={{ justifyContent: 'space-between' }}><Heading>Background work</Heading><Chip tone={h.scheduler.enabled && h.scheduler.running ? 'ok' : 'warn'}>{h.scheduler.enabled ? (h.scheduler.running ? 'running' : 'not running') : 'off'}</Chip></Row>
            <Body muted small>{h.scheduler.lastScanAt ? `Last check ${new Date(h.scheduler.lastScanAt).toLocaleString()}` : 'It has not checked yet.'}{h.scheduler.note ? ` · ${h.scheduler.note}` : ''}</Body>
          </Card>
          <Card>
            <Row style={{ justifyContent: 'space-between' }}><Heading>Email</Heading><Chip tone={h.email.lastTest?.ok ? 'ok' : 'warn'}>{h.email.lastTest?.ok ? 'verified' : h.email.configured ? 'not verified' : 'not set up'}</Chip></Row>
            {h.email.note ? <Body muted small>{h.email.note}</Body> : null}
            {h.email.lastTest ? <Body muted small>Last test {new Date(h.email.lastTest.at).toLocaleString()}: {h.email.lastTest.ok ? 'delivered' : `failed, ${h.email.lastTest.error}`}</Body> : null}
            {h.canManage ? <Button title="Send a test email" kind="secondary" disabled={!h.email.configured} onPress={() => void act(() => api.post('/api/system/test-email', { workspaceId: id }), 'Test email sent. Check your inbox to confirm it arrived.', health.reload)} /> : null}
            {h.canManage && blocked > 0 ? <Button title={`Send ${blocked} waiting message${blocked === 1 ? '' : 's'}`} disabled={!h.email.configured} onPress={() => void act(() => api.post('/api/system/jobs/retry-blocked', { workspaceId: id }), 'Waiting messages queued to send.', health.reload)} /> : null}
          </Card>
          <Heading>Problems</Heading>
          {h.problems.length === 0 ? <Body muted small>Nothing is failing.</Body> : null}
          {h.problems.map((p) => (
            <Card key={p.id}>
              <Row style={{ justifyContent: 'space-between' }}><Body>{p.kind}{p.summary ? `: ${p.summary}` : ''}</Body><Chip tone="danger">{p.status}</Chip></Row>
              <Body muted small>Attempt {p.attempts} of {p.maxAttempts}{p.lastError ? ` · ${p.lastError}` : ''}</Body>
              {h.canManage && p.status !== 'running' ? <Button title="Try again" kind="secondary" onPress={() => void act(() => api.post(`/api/system/jobs/${p.id}/retry`, { workspaceId: id }), 'Queued to try again.', health.reload)} /> : null}
            </Card>
          ))}
        </>
      ) : null}

      {section === 'audit' && audit.data ? (
        <>
          {audit.data.logs.length === 0 ? <Empty>Nothing recorded yet.</Empty> : null}
          {audit.data.logs.map((r) => (
            <Card key={r.id}>
              <Body>{r.action.replace(/[._]/g, ' ')}</Body>
              <Text style={{ color: colors.textMuted, fontSize: 12 }}>{r.actorName ?? (r.source === 'automation' ? 'Automatic' : 'Someone')} · {new Date(r.createdAt).toLocaleString()}{r.reason ? ` · ${r.reason}` : ''}</Text>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  )
}
