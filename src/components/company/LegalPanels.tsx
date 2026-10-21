import { useState } from 'react'
import { useLive } from '../employee/live/liveApi'
import { btn, btnPrimary, card, companyCall, inner, input, useDashboard } from './companyApi'

interface Doc { id: string; title: string; documentType: string; status: string; effectiveDate: string | null; expirationDate: string | null; currentVersionId: string | null }
interface Version { id: string; versionLabel: string; fileName: string; fileSize: number; status: string; notes: string | null; createdAt: string }
interface Agreement { id: string; title: string; agreementType: string; status: string; documentId: string | null; effectiveDate: string | null; expirationDate: string | null; signedDate: string | null }
interface AgreementDetail {
  agreement: Agreement
  parties: Array<{ id: string; partyName: string; role: string }>
  approvals: Array<{ id: string; approverUserId: string; name: string | null; status: string; comments: string | null }>
  signatures: Array<{ id: string; signerName: string; status: string; signedAt: string | null; signatureProvider: string | null; signatureReference: string | null }>
}
interface Person { userId: string; role: string; name: string | null; email: string | null }

const base = (ws: string) => `/api/ownership-legal/${encodeURIComponent(ws)}`
const size = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`)
const today = () => new Date().toISOString().slice(0, 10)
const tone = (s: string) => (['active', 'signed', 'approved'].includes(s) ? 'text-[#4edea3]' : ['rejected', 'terminated', 'expired'].includes(s) ? 'text-red-300' : ['pending_approval', 'awaiting_signature'].includes(s) ? 'text-[#f0b44d]' : 'text-[#bbcabf]')
const Chip = ({ s }: { s: string }) => <span className={`rounded-full border border-current px-2 py-0.5 text-[10px] font-semibold uppercase ${tone(s)}`}>{s.replace(/_/g, ' ')}</span>
const Err = ({ message }: { message: string }) => (message ? <p role="alert" className="rounded border border-red-400/30 bg-red-500/10 p-2 text-xs text-red-200">{message}</p> : null)
const PROVIDERS: Array<[string, string]> = [['manual', 'Signed by hand / scanned copy'], ['docusign', 'DocuSign'], ['adobe_sign', 'Adobe Sign'], ['dropbox_sign', 'Dropbox Sign'], ['other', 'Other']]

function VersionList({ workspaceId, doc, onChanged }: { workspaceId: string; doc: Doc; onChanged: () => void }) {
  const detail = useLive(() => companyCall<{ versions: Version[] }>(`${base(workspaceId)}/legal-documents/${doc.id}`), [workspaceId, doc.id], 60_000)
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState(doc.status)
  const [expires, setExpires] = useState(doc.expirationDate ?? '')

  const upload = async (file: File) => {
    setBusy(true); setError('')
    try {
      const response = await fetch(`${base(workspaceId)}/legal-documents/${doc.id}/versions`, {
        method: 'POST', credentials: 'include', body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), ...(label.trim() ? { 'X-Version-Label': encodeURIComponent(label.trim()) } : {}), ...(note.trim() ? { 'X-File-Note': encodeURIComponent(note.trim()) } : {}) },
      })
      const payload = await response.json().catch(() => null) as { error?: string } | null
      if (!response.ok) throw new Error(payload?.error ?? `Upload failed (${response.status})`)
      setLabel(''); setNote(''); await detail.reload(); onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Upload failed') } finally { setBusy(false) }
  }
  const save = async () => {
    setBusy(true); setError('')
    try { await companyCall(`${base(workspaceId)}/legal-documents/${doc.id}`, { method: 'PATCH', body: { status, expirationDate: expires || null } }); onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'Could not save') } finally { setBusy(false) }
  }
  return (
    <div className="mt-3 space-y-3">
      <Err message={error || detail.error} />
      <ul className="space-y-1 text-xs">{(detail.data?.versions ?? []).slice().reverse().map((v) => (
        <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222a3d] py-1.5"><span className="text-[#dae2fd]">{v.versionLabel} · {v.fileName} <i className="text-[#86948a]">({size(v.fileSize)}, {v.createdAt.slice(0, 10)}{v.notes ? `, ${v.notes}` : ''})</i> {v.status === 'active' && <span className="text-[#4edea3]">current</span>}</span><a className={btn} href={`${base(workspaceId)}/legal-documents/${doc.id}/versions/${v.id}/download`} download>Download</a></li>
      ))}{(detail.data?.versions.length ?? 0) === 0 && <li className="text-[#86948a]">No file uploaded yet.</li>}</ul>
      <div className="grid gap-2 md:grid-cols-4">
        <input aria-label="Version label" className={input} placeholder="Version label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
        <input aria-label="Version note" className={`${input} md:col-span-2`} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <label className={`${btnPrimary} cursor-pointer justify-center`}>{busy ? 'Working…' : 'Upload a new version'}<input aria-label="Upload a file" type="file" className="hidden" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-[#bbcabf]">Status
        <select aria-label="Document status" className={input} value={status} onChange={(e) => setStatus(e.target.value)}>{['draft', 'active', 'superseded', 'expired', 'archived'].map((s) => <option key={s} value={s}>{s}</option>)}</select>
        Expires<input aria-label="Document expiry" type="date" className={input} value={expires} onChange={(e) => setExpires(e.target.value)} />
        <button type="button" className={btn} disabled={busy || (status === doc.status && expires === (doc.expirationDate ?? ''))} onClick={() => void save()}>Save</button>
      </div>
    </div>
  )
}

/** The company's legal documents: every uploaded version is kept, and what is about to expire is flagged. */
export function LegalDocumentsPanel({ workspaceId }: { workspaceId: string }) {
  const docs = useLive(() => companyCall<{ documents: Doc[] }>(`${base(workspaceId)}/legal-documents`), [workspaceId], 30_000)
  const [openId, setOpenId] = useState<string | null>(null)
  const [form, setForm] = useState({ title: '', documentType: '', effectiveDate: '', expirationDate: '' })
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true); setError('')
    try {
      const made = await companyCall<{ document: Doc }>(`${base(workspaceId)}/legal-documents`, { method: 'POST', body: { title: form.title, documentType: form.documentType, ...(form.effectiveDate ? { effectiveDate: form.effectiveDate } : {}), ...(form.expirationDate ? { expirationDate: form.expirationDate } : {}) } })
      setForm({ title: '', documentType: '', effectiveDate: '', expirationDate: '' }); setAdding(false); setOpenId(made.document.id); await docs.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create') } finally { setBusy(false) }
  }
  const list = docs.data?.documents ?? []
  const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10)
  return (
    <section className={`${card} space-y-4`} aria-label="Legal documents">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Legal documents</h2><p className="text-xs text-[#bbcabf]">Certificates, filings, operating records. Each upload becomes a new version; older ones are never overwritten.</p></div><button type="button" className={btnPrimary} onClick={() => setAdding(!adding)}>New document</button></div>
      <Err message={error || docs.error} />
      {adding && (
        <div className="grid gap-2 md:grid-cols-4">
          <input aria-label="Document title" className={input} placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input aria-label="Document type" className={input} placeholder="Type, e.g. Certificate of good standing" value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })} />
          <input aria-label="Effective date" type="date" className={input} value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} />
          <input aria-label="Expiry date" type="date" className={input} value={form.expirationDate} onChange={(e) => setForm({ ...form, expirationDate: e.target.value })} />
          <div className="md:col-span-4"><button type="button" className={btnPrimary} disabled={busy || !form.title.trim() || !form.documentType.trim()} onClick={() => void create()}>Create document</button></div>
        </div>
      )}
      {list.length === 0 && !docs.loading && <p className="text-xs text-[#86948a]">No legal documents yet.</p>}
      <ul className="space-y-2">{list.map((d) => (
        <li key={d.id} className={inner}>
          <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === d.id ? null : d.id)}>
            <span className="text-sm font-semibold text-white">{d.title} <span className="text-xs font-normal text-[#86948a]">{d.documentType}</span></span>
            <span className="flex items-center gap-2 text-[11px] text-[#bbcabf]"><Chip s={d.status} />{d.expirationDate && <span className={d.expirationDate < today() ? 'text-red-300' : d.expirationDate <= soon ? 'text-[#f0b44d]' : ''}>expires {d.expirationDate}</span>}{!d.currentVersionId && <span className="text-[#86948a]">no file</span>}</span>
          </button>
          {openId === d.id && <VersionList key={d.id + d.status + d.expirationDate} workspaceId={workspaceId} doc={d} onChanged={() => void docs.reload()} />}
        </li>
      ))}</ul>
    </section>
  )
}

function AgreementCard({ workspaceId, a, me, people, docs, onChanged }: { workspaceId: string; a: Agreement; me: string; people: Person[]; docs: Doc[]; onChanged: () => void }) {
  const detail = useLive(() => companyCall<AgreementDetail>(`${base(workspaceId)}/agreements/${a.id}/detail`), [workspaceId, a.id, a.status], 30_000)
  const [party, setParty] = useState({ partyName: '', role: '' })
  const [approvers, setApprovers] = useState<string[]>([])
  const [signer, setSigner] = useState('')
  const [comment, setComment] = useState('')
  const [sign, setSign] = useState<{ id: string; provider: string; reference: string } | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const d = detail.data
  const act = async (key: string, path: string, body: Record<string, unknown> = {}, method = 'POST') => {
    setBusy(key); setError('')
    try { await companyCall(`${base(workspaceId)}/agreements/${a.id}${path}`, { method, body }); await detail.reload(); onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy('') }
  }
  const editable = a.status === 'draft' || a.status === 'rejected'
  const mine = d?.approvals.find((x) => x.approverUserId === me && x.status === 'pending')
  const linked = docs.find((x) => x.id === a.documentId)
  return (
    <div className="mt-3 space-y-3 text-xs">
      <Err message={error || detail.error} />
      {linked && <p className="text-[#bbcabf]">Document: {linked.title}</p>}
      <div><p className="mb-1 font-semibold text-white">Parties</p>
        <ul className="space-y-1">{(d?.parties ?? []).map((p) => <li key={p.id} className="flex justify-between border-b border-[#222a3d] py-1"><span className="text-[#dae2fd]">{p.partyName} <i className="text-[#86948a]">{p.role}</i></span>{editable && <button type="button" className="text-red-300 underline" onClick={() => void act(`rp${p.id}`, `/parties/${p.id}`, {}, 'DELETE')}>Remove</button>}</li>)}{(d?.parties.length ?? 0) === 0 && <li className="text-[#86948a]">No parties yet.</li>}</ul>
        {editable && <div className="mt-2 flex flex-wrap gap-2"><input aria-label="Party name" className={input} placeholder="Party name" value={party.partyName} onChange={(e) => setParty({ ...party, partyName: e.target.value })} /><input aria-label="Party role" className={input} placeholder="Role (e.g. counterparty)" value={party.role} onChange={(e) => setParty({ ...party, role: e.target.value })} /><button type="button" className={btn} disabled={!party.partyName.trim() || busy === 'party'} onClick={() => void act('party', '/parties', party).then(() => setParty({ partyName: '', role: '' }))}>Add party</button></div>}
      </div>
      {editable && (
        <div><p className="mb-1 font-semibold text-white">Send for approval</p>
          <div className="flex flex-wrap gap-2">{people.filter((p) => ['owner', 'admin'].includes(p.role)).map((p) => <label key={p.userId} className="flex items-center gap-1.5 rounded border border-[#2b3851] px-2 py-1"><input type="checkbox" aria-label={`Approver ${p.name ?? p.email}`} checked={approvers.includes(p.userId)} onChange={(e) => setApprovers(e.target.checked ? [...approvers, p.userId] : approvers.filter((x) => x !== p.userId))} />{p.name ?? p.email}</label>)}</div>
          <button type="button" className={`${btnPrimary} mt-2`} disabled={!approvers.length || busy === 'req'} onClick={() => void act('req', '/request-approval', { approverUserIds: approvers })}>Send for approval</button>
        </div>
      )}
      {(d?.approvals.length ?? 0) > 0 && (
        <div><p className="mb-1 font-semibold text-white">Approvals</p>
          <ul className="space-y-1">{d!.approvals.map((x) => <li key={x.id} className="border-b border-[#222a3d] py-1 text-[#dae2fd]">{x.name ?? 'Approver'} <Chip s={x.status} />{x.comments && <i className="ml-2 text-[#86948a]">“{x.comments}”</i>}</li>)}</ul>
          {mine && a.status === 'pending_approval' && (
            <div className="mt-2 flex flex-wrap gap-2"><input aria-label="Approval comment" className={`${input} min-w-[14rem]`} placeholder="Comment (needed to reject)" value={comment} onChange={(e) => setComment(e.target.value)} /><button type="button" className={btnPrimary} disabled={!!busy} onClick={() => void act('ok', '/decide', { decision: 'approved', comments: comment }).then(() => setComment(''))}>Approve</button><button type="button" className={btn} disabled={!!busy || !comment.trim()} onClick={() => void act('no', '/decide', { decision: 'rejected', comments: comment }).then(() => setComment(''))}>Reject</button></div>
          )}
        </div>
      )}
      {['approved', 'awaiting_signature', 'signed', 'active'].includes(a.status) && (
        <div><p className="mb-1 font-semibold text-white">Signatures</p>
          <ul className="space-y-1">{(d?.signatures ?? []).map((x) => (
            <li key={x.id} className="border-b border-[#222a3d] py-1 text-[#dae2fd]">{x.signerName} <Chip s={x.status} />{x.signedAt && <i className="ml-2 text-[#86948a]">{x.signedAt.slice(0, 10)} · {x.signatureProvider} · {x.signatureReference}</i>}
              {x.status !== 'signed' && a.status === 'awaiting_signature' && (sign?.id === x.id
                ? <span className="mt-1 flex flex-wrap gap-2"><select aria-label="Signature provider" className={input} value={sign.provider} onChange={(e) => setSign({ ...sign, provider: e.target.value })}>{PROVIDERS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><input aria-label="Signature reference" className={`${input} min-w-[14rem]`} placeholder="Reference of the signed copy" value={sign.reference} onChange={(e) => setSign({ ...sign, reference: e.target.value })} /><button type="button" className={btnPrimary} disabled={!sign.reference.trim() || !!busy} onClick={() => void act('sig', `/signatures/${x.id}/sign`, { provider: sign.provider, reference: sign.reference }).then(() => setSign(null))}>Record signature</button></span>
                : <button type="button" className={`${btn} ml-2`} onClick={() => setSign({ id: x.id, provider: 'manual', reference: '' })}>Record as signed</button>)}
            </li>))}{(d?.signatures.length ?? 0) === 0 && <li className="text-[#86948a]">Nobody named to sign yet.</li>}</ul>
          {['approved', 'awaiting_signature'].includes(a.status) && <div className="mt-2 flex gap-2"><input aria-label="Signer name" className={input} placeholder="Who signs" value={signer} onChange={(e) => setSigner(e.target.value)} /><button type="button" className={btn} disabled={!signer.trim() || !!busy} onClick={() => void act('addsig', '/signatures', { signerName: signer }).then(() => setSigner(''))}>Add signer</button></div>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {a.status === 'signed' && <button type="button" className={btnPrimary} disabled={!!busy} onClick={() => void act('act', '/activate')}>Put in force</button>}
        {a.status === 'active' && <button type="button" className={btn} disabled={!!busy} onClick={() => void act('exp', '/expire')}>Mark expired</button>}
        {['signed', 'active'].includes(a.status) && <><input aria-label="Reason for ending" className={input} placeholder="Why it is ending" value={reason} onChange={(e) => setReason(e.target.value)} /><button type="button" className={btn} disabled={!reason.trim() || !!busy} onClick={() => void act('end', '/terminate', { reason })}>End agreement</button></>}
      </div>
    </div>
  )
}

/** Agreements from draft to in force. `only` narrows the list (used for the approvals and signatures views). */
export function AgreementsPanel({ workspaceId, only, title }: { workspaceId: string; only?: string[]; title?: string }) {
  const dash = useDashboard(workspaceId)
  const list = useLive(() => companyCall<{ agreements: Agreement[] }>(`${base(workspaceId)}/agreements`), [workspaceId], 30_000)
  const people = useLive(() => companyCall<{ people: Person[] }>(`${base(workspaceId)}/legal-people`), [workspaceId], 300_000)
  const docs = useLive(() => companyCall<{ documents: Doc[] }>(`${base(workspaceId)}/legal-documents`), [workspaceId], 60_000)
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ title: '', agreementType: '', documentId: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true); setError('')
    try {
      const made = await companyCall<{ agreement: Agreement }>(`${base(workspaceId)}/agreements`, { method: 'POST', body: { title: form.title, agreementType: form.agreementType, ...(form.documentId ? { documentId: form.documentId } : {}) } })
      setForm({ title: '', agreementType: '', documentId: '' }); setAdding(false); setOpenId(made.agreement.id); await list.reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create') } finally { setBusy(false) }
  }
  const shown = (list.data?.agreements ?? []).filter((a) => !only || only.includes(a.status))
  return (
    <section className={`${card} space-y-4`} aria-label={title ?? 'Agreements'}>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">{title ?? 'Agreements'}</h2><p className="text-xs text-[#bbcabf]">{only ? 'Only the agreements at this step.' : 'Draft, send for approval, record signatures, then put in force.'}</p></div>{!only && <button type="button" className={btnPrimary} onClick={() => setAdding(!adding)}>New agreement</button>}</div>
      <Err message={error || list.error} />
      {adding && (
        <div className="grid gap-2 md:grid-cols-3">
          <input aria-label="Agreement title" className={input} placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input aria-label="Agreement type" className={input} placeholder="Type, e.g. Partner agreement" value={form.agreementType} onChange={(e) => setForm({ ...form, agreementType: e.target.value })} />
          <select aria-label="Linked document" className={input} value={form.documentId} onChange={(e) => setForm({ ...form, documentId: e.target.value })}><option value="">No document linked</option>{(docs.data?.documents ?? []).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
          <div className="md:col-span-3"><button type="button" className={btnPrimary} disabled={busy || !form.title.trim() || !form.agreementType.trim()} onClick={() => void create()}>Create agreement</button></div>
        </div>
      )}
      {shown.length === 0 && !list.loading && <p className="text-xs text-[#86948a]">{only ? 'Nothing is at this step.' : 'No agreements yet.'}</p>}
      <ul className="space-y-2">{shown.map((a) => (
        <li key={a.id} className={inner}>
          <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === a.id ? null : a.id)}><span className="text-sm font-semibold text-white">{a.title} <span className="text-xs font-normal text-[#86948a]">{a.agreementType}</span></span><span className="flex items-center gap-2 text-[11px] text-[#bbcabf]"><Chip s={a.status} />{a.signedDate && <span>signed {a.signedDate}</span>}</span></button>
          {openId === a.id && <AgreementCard workspaceId={workspaceId} a={a} me={dash.data?.you.userId ?? ''} people={people.data?.people ?? []} docs={docs.data?.documents ?? []} onChanged={() => void list.reload()} />}
        </li>
      ))}</ul>
    </section>
  )
}

/** Who did what to the company's legal documents and agreements. */
export function LegalHistoryPanel({ workspaceId }: { workspaceId: string }) {
  const h = useLive(() => companyCall<{ history: Array<{ id: string; at: string; action: string; actor: string | null }> }>(`${base(workspaceId)}/legal-history`), [workspaceId], 30_000)
  return (
    <section className={`${card} space-y-3`} aria-label="Legal history">
      <h2 className="font-['Manrope'] text-xl font-bold text-[#dae2fd]">Legal history</h2>
      <Err message={h.error} />
      {(h.data?.history.length ?? 0) === 0 && !h.loading && <p className="text-xs text-[#86948a]">Nothing has happened yet.</p>}
      <ul className="space-y-1 text-xs">{(h.data?.history ?? []).map((x) => <li key={x.id} className="flex justify-between gap-3 border-b border-[#222a3d] py-1.5"><span className="text-[#dae2fd]">{x.action.replace(/[._]/g, ' ')}</span><span className="text-[#86948a]">{x.actor ?? 'system'} · {x.at.slice(0, 16).replace('T', ' ')}</span></li>)}</ul>
    </section>
  )
}
