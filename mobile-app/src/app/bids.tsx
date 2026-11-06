import { router } from 'expo-router'
import { useState } from 'react'
import { fmtMoney } from '../core/home'
import { isDate, isMoney } from '../core/validate'
import { useLoad } from '../hooks/useLoad'
import { useAuth } from '../state/auth'
import { useWorkspace } from '../state/workspace'
import { Body, Button, Card, Chip, Empty, Field, Heading, Loading, Notice, Row, Screen, Title } from '../ui'

type BidStatus = 'active' | 'submitted' | 'under_review' | 'awarded' | 'lost'
type RfiStatus = 'awaiting_response' | 'draft_ready' | 'under_review' | 'resolved'
interface Bid { number: number; title: string; clientName: string; amount: string; currency: string; dueDate: string | null; status: BidStatus; winPercent: number; estimator: string | null }
interface Rfi { number: number; year: number; title: string; clientName: string; projectName: string; priority: string; status: RfiStatus; deltaCost: string; linkedBidNumber: number | null; deltaApplied: boolean; assignedTo: string | null }
interface Summary { pipeline: { currency: string; total: number }[]; submittedCount: number; bidsTracked: number; openRfis: number; overdueRfis: number; averageRfiTurnHours: number | null; winRatePercent: number | null }
interface Data { canManage: boolean; bids: Bid[]; rfis: Rfi[]; summary: Summary }

const BID_STATUSES: [BidStatus, string][] = [['active', 'Estimating'], ['submitted', 'Submitted'], ['under_review', 'Under review'], ['awarded', 'Awarded'], ['lost', 'Lost']]
const RFI_STATUSES: [RfiStatus, string][] = [['awaiting_response', 'Waiting for answer'], ['draft_ready', 'Draft ready'], ['under_review', 'Under review'], ['resolved', 'Resolved']]
const bidName = (n: number) => `BID-${String(n).padStart(4, '0')}`
const rfiName = (r: Rfi) => `RFI-${r.year}-${String(r.number).padStart(3, '0')}`
const bidTone = (s: BidStatus) => (s === 'awarded' ? 'ok' : s === 'lost' ? 'danger' : 'warn') as 'ok' | 'warn' | 'danger'

function AddBid({ onDone }: { onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [client, setClient] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [due, setDue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!title.trim() && !!client.trim() && isMoney(amount) && /^[A-Za-z]{3}$/.test(currency) && (!due || isDate(due))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/bid-tracker/bids', { workspaceId, title: title.trim(), clientName: client.trim(), amount: Number(amount), currency: currency.toUpperCase(), ...(due ? { dueDate: due } : {}) })
      setTitle(''); setClient(''); setAmount(''); setDue(''); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the bid') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Add a bid" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Bid title" value={title} onChangeText={setTitle} />
      <Field label="Client" value={client} onChangeText={setClient} />
      <Field label="Estimated amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="Currency (USD)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
      <Field label="Due date (2026-12-31, optional)" value={due} onChangeText={setDue} autoCapitalize="none" />
      <Button title="Save bid" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

function AddRfi({ bids, onDone }: { bids: Bid[]; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const workspaceId = useWorkspace().current?.id
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [client, setClient] = useState('')
  const [project, setProject] = useState('')
  const [delta, setDelta] = useState('')
  const [bid, setBid] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!title.trim() && !!client.trim() && !!project.trim() && (!delta || isMoney(delta))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.post('/api/bid-tracker/rfis', { workspaceId, title: title.trim(), clientName: client.trim(), projectName: project.trim(), ...(delta ? { deltaCost: Number(delta) } : {}), ...(bid ? { linkedBidNumber: bid } : {}) })
      setTitle(''); setClient(''); setProject(''); setDelta(''); setBid(null); setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not raise the RFI') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Raise an RFI" onPress={() => setOpen(true)} />
  return (
    <Card>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="RFI subject" value={title} onChangeText={setTitle} />
      <Field label="RFI client" value={client} onChangeText={setClient} />
      <Field label="RFI project" value={project} onChangeText={setProject} />
      <Field label="Cost change if answered (optional)" value={delta} onChangeText={setDelta} keyboardType="decimal-pad" />
      {bids.length ? <Body muted small>Link to a bid (optional)</Body> : null}
      <Row style={{ flexWrap: 'wrap' }}>{bids.map((b) => <Button key={b.number} title={bidName(b.number)} kind={bid === b.number ? 'primary' : 'secondary'} onPress={() => setBid(bid === b.number ? null : b.number)} />)}</Row>
      <Button title="Save RFI" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </Card>
  )
}

/** Bids being estimated and the RFIs raised on them: move a bid through its stages, answer RFIs, and add an RFI's cost change to its bid. */
export default function BidsScreen() {
  const { api } = useAuth()
  const id = useWorkspace().current?.id
  const [tab, setTab] = useState<'bids' | 'rfis'>('bids')
  const [error, setError] = useState<string | null>(null)
  const data = useLoad(async (): Promise<Data | null> => (id ? api.get<Data>('/api/bid-tracker', { workspaceId: id }) : null), [id], ['sales'])
  const d = data.data

  const act = async (run: () => Promise<unknown>) => {
    setError(null)
    try { await run(); await data.reload() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') }
  }
  const patch = (path: string, body: Record<string, unknown>) => act(() => api.request(`/api/bid-tracker${path}`, { method: 'PATCH', body: { workspaceId: id, ...body } }))

  return (
    <Screen onRefresh={data.reload}>
      <Button title="‹ Back" kind="secondary" onPress={() => router.back()} />
      <Title sub="Proposals you are estimating, and the questions on them">Bids and RFIs</Title>
      {error ? <Notice>{error}</Notice> : null}
      {data.error ? <Notice>{data.error}</Notice> : null}
      {data.loading && !d ? <Loading /> : null}
      {d ? (
        <>
          <Card>
            <Body>{d.summary.pipeline.length ? d.summary.pipeline.map((p) => fmtMoney(p.total, p.currency)).join(' · ') : 'No open bids'}</Body>
            <Body muted small>In the pipeline · {d.summary.bidsTracked} bids tracked · {d.summary.winRatePercent === null ? 'no win rate yet' : `${d.summary.winRatePercent}% won`}</Body>
            <Body muted small>{d.summary.openRfis} open RFIs{d.summary.overdueRfis ? ` · ${d.summary.overdueRfis} past their due date` : ''}</Body>
          </Card>
          <Row>
            <Button title={`Bids (${d.bids.length})`} kind={tab === 'bids' ? 'primary' : 'secondary'} onPress={() => setTab('bids')} />
            <Button title={`RFIs (${d.rfis.length})`} kind={tab === 'rfis' ? 'primary' : 'secondary'} onPress={() => setTab('rfis')} />
          </Row>

          {tab === 'bids' ? (
            <>
              {d.canManage ? <AddBid onDone={data.reload} /> : null}
              {d.bids.length === 0 ? <Empty>No bids yet.</Empty> : null}
              {d.bids.map((b) => (
                <Card key={b.number}>
                  <Row style={{ justifyContent: 'space-between' }}><Heading>{bidName(b.number)} · {b.title}</Heading><Chip tone={bidTone(b.status)}>{BID_STATUSES.find(([s]) => s === b.status)?.[1] ?? b.status}</Chip></Row>
                  <Body muted small>{b.clientName} · {fmtMoney(b.amount, b.currency)} · {b.winPercent}% chance{b.dueDate ? ` · due ${b.dueDate}` : ''}{b.estimator ? ` · ${b.estimator}` : ''}</Body>
                  {d.canManage ? (
                    <Row style={{ flexWrap: 'wrap' }}>
                      {BID_STATUSES.filter(([s]) => s !== b.status).map(([s, label]) => <Button key={s} title={`Mark ${label.toLowerCase()}`} kind="secondary" onPress={() => void patch(`/bids/${b.number}`, { status: s })} />)}
                    </Row>
                  ) : null}
                </Card>
              ))}
            </>
          ) : (
            <>
              {d.canManage ? <AddRfi bids={d.bids} onDone={data.reload} /> : null}
              {d.rfis.length === 0 ? <Empty>No RFIs yet.</Empty> : null}
              {d.rfis.map((r) => (
                <Card key={r.number}>
                  <Row style={{ justifyContent: 'space-between' }}><Heading>{rfiName(r)} · {r.title}</Heading><Chip tone={r.status === 'resolved' ? 'ok' : r.priority === 'critical' ? 'danger' : 'warn'}>{RFI_STATUSES.find(([s]) => s === r.status)?.[1] ?? r.status}</Chip></Row>
                  <Body muted small>{r.clientName} · {r.projectName} · {r.priority}{r.assignedTo ? ` · ${r.assignedTo}` : ''}{r.linkedBidNumber ? ` · on ${bidName(r.linkedBidNumber)}` : ''}</Body>
                  {Number(r.deltaCost) ? <Body muted small>Cost change {fmtMoney(r.deltaCost, d.bids.find((b) => b.number === r.linkedBidNumber)?.currency ?? 'USD')}{r.deltaApplied ? ' · added to the bid' : ''}</Body> : null}
                  {d.canManage ? (
                    <>
                      <Row style={{ flexWrap: 'wrap' }}>
                        {RFI_STATUSES.filter(([s]) => s !== r.status).map(([s, label]) => <Button key={s} title={`Set ${label.toLowerCase()}`} kind="secondary" onPress={() => void patch(`/rfis/${r.number}`, { status: s })} />)}
                      </Row>
                      {r.linkedBidNumber && !r.deltaApplied && Number(r.deltaCost) ? <Button title="Apply cost change to the bid" onPress={() => void act(() => api.post(`/api/bid-tracker/rfis/${r.number}/apply-to-bid`, { workspaceId: id }))} /> : null}
                    </>
                  ) : null}
                </Card>
              ))}
            </>
          )}
        </>
      ) : null}
    </Screen>
  )
}
