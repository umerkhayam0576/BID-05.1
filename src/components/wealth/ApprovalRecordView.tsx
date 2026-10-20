import { useState } from 'react'

export interface ApprovalRecord {
  title: string; requestType: string; amount: string | null; currency: string | null; state: string; approvalBasis: string | null; executionState: string; executionNote: string | null
  requestedBy: { name: string }; requestedAt: string; decidedAt: string | null; justification: string | null
  policy: { name: string; version: number; mode: string }
  journalProposal?: { entryDate: string; memo: string; currency: string; status: string; lines: Array<{ account: string; debit: string | null; credit: string | null; note: string | null }> } | null
  stages: Array<{ name: string; required: number; approvers: Array<{ userId: string; name: string; decision: string | null; decidedAt: string | null; actedBy: string | null; comment: string | null }> }>
  timeline: Array<{ sequence: number | null; at: string; action: string; by: string; role: string | null; source: string; reason: string | null }>
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')
const label = (v: string) => v.replace(/_/g, ' ')

/** The complete track record of one approval: who asked, the rule, every approver and what they decided, and every audit event. */
export function ApprovalRecordView({ url, onClose }: { url: string; onClose: () => void }) {
  const [record, setRecord] = useState<ApprovalRecord | null>(null)
  const [error, setError] = useState('')
  const [started, setStarted] = useState(false)
  if (!started) {
    setStarted(true)
    void fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (r) => { const body = await r.json().catch(() => null); if (!r.ok) throw new Error(body?.error ?? `Request failed (${r.status})`); setRecord((body.approval ?? body.record) as ApprovalRecord) })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the record'))
  }
  return (
    <section className="rounded-2xl border border-[#2b3851] bg-[#0b1220] p-4 text-xs text-[#dae2fd]" aria-label="Track record">
      <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Track record</h3><button type="button" onClick={onClose} className="rounded-lg border border-[#2b3851] px-3 py-1 text-xs text-white">Close</button></div>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      {!record && !error && <p className="text-[#86948a]">Loading…</p>}
      {record && (
        <div className="space-y-3">
          <p><strong className="text-white">{record.title}</strong> · {record.amount ? `${record.currency} ${Number(record.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}` : 'no amount'} · <span className="rounded bg-[#2b3851] px-1.5 py-0.5">{label(record.state)}</span></p>
          <p>Requested by <strong className="text-white">{record.requestedBy.name}</strong> on {when(record.requestedAt)}. Decided {when(record.decidedAt)}. Rule: {record.policy.name} v{record.policy.version} ({label(record.policy.mode)}).{record.approvalBasis === 'policy_continuation' ? ' Continued under its pre-authorised policy (not a vote).' : ''}</p>
          {record.justification && <p className="whitespace-pre-wrap text-[#bbcabf]">{record.justification}</p>}
          {record.journalProposal && (
            <div className="rounded-lg border border-[#222a3d] p-2"><p className="font-semibold text-white">Journal entry dated {record.journalProposal.entryDate}: {record.journalProposal.memo}</p>
              <table className="mt-1 w-full text-left"><thead><tr><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
                <tbody>{record.journalProposal.lines.map((l, i) => <tr key={i}><td>{l.account}{l.note ? ` — ${l.note}` : ''}</td><td className="text-right">{l.debit ?? ''}</td><td className="text-right">{l.credit ?? ''}</td></tr>)}</tbody></table></div>)}
          {record.stages.map((s, i) => (
            <div key={i} className="rounded-lg border border-[#222a3d] p-2"><p className="font-semibold text-white">{s.name}: needs {s.required} of {s.approvers.length}</p>
              <ul className="mt-1 space-y-0.5">{s.approvers.map((a) => <li key={a.userId}>{a.name}: <strong>{a.decision ? label(a.decision) : 'no decision'}</strong>{a.decidedAt ? ` · ${when(a.decidedAt)}` : ''}{a.actedBy ? ` · by delegate ${a.actedBy}` : ''}{a.comment ? ` · "${a.comment}"` : ''}</li>)}</ul></div>))}
          <p>Action: {label(record.executionState)}{record.executionNote ? ` — ${record.executionNote}` : ''}</p>
          <div><p className="mb-1 font-semibold text-white">Every recorded event</p>
            <ul className="space-y-0.5">{record.timeline.map((e, i) => <li key={i}>#{e.sequence ?? '—'} {when(e.at)} · <strong className="text-white">{e.action}</strong> · {e.by}{e.role ? ` (${e.role})` : ''} · {e.source}{e.reason ? ` — ${e.reason}` : ''}</li>)}</ul></div>
        </div>)}
    </section>
  )
}
