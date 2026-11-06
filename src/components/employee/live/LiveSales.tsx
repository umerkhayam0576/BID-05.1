import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDown, ArrowUp, CalendarClock, Phone, Plus, RefreshCw, Save, Settings2, Target, Trash2 } from 'lucide-react'
import { LeadWorkPanel } from './LeadWorkPanel'

interface Lead {
  id: string
  companyName: string
  clientName: string
  scopeOfWork: string | null
  stage: string
  temperature: string
  estimatedValue: string
  ownerUserId: string
  nextFollowUpAt: string | null
  email: string | null
  phone: string | null
  website: string | null
}

interface DuplicateMatch {
  id: string
  companyName: string
  clientName: string
  matchedOn: string[]
  strength: 'strong' | 'weak'
}

interface LeadActivity {
  id: string
  activityType: string
  subject: string
  notes: string | null
  createdAt: string
}

interface Quote {
  id: string
  quoteNumber: string
  title: string
  clientEmail: string
  currency: string
  status: string
  subtotal: string
  reviewNote: string | null
  leadId: string
  projectId: string | null
  items: Array<{ description: string; quantity: string; unitPrice: string; serviceId?: string | null }>
}

interface SalesStage { key: string; label: string }
const defaultStages: SalesStage[] = ['new', 'qualified', 'discovery', 'proposal', 'negotiation', 'won', 'lost']
  .map((key) => ({ key, label: key.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) }))

async function salesRequest<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/sales${path}${query}`, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `Request failed (${response.status})`
    throw Object.assign(new Error(error), { payload })
  }
  return payload as T
}

const formatDate = (value: string | null) => value
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
  : 'No follow-up scheduled'

export function LiveSales({ workspaceId }: { workspaceId: string }) {
  const [leads, setLeads] = useState<Lead[]>([])
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [canManage, setCanManage] = useState(false)
  const [stages, setStages] = useState<SalesStage[]>(defaultStages)
  const [stageDraft, setStageDraft] = useState<SalesStage[]>(defaultStages)
  const [newStageLabel, setNewStageLabel] = useState('')
  const [editingStages, setEditingStages] = useState(false)
  const [canAssign, setCanAssign] = useState(false)
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([])
  const [canApprove, setCanApprove] = useState(false)
  const [canConvert, setCanConvert] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [activityLeadId, setActivityLeadId] = useState('')
  const [quoteLeadId, setQuoteLeadId] = useState('')
  // The company's services, so a quotation line can be priced from the catalog. Hidden if the person is not allowed to see the catalog.
  const [catalog, setCatalog] = useState<Array<{ id: string; name: string; defaultPrice: string | null; currency: string | null; pricingUnit: string }>>([])
  const [editingQuoteId, setEditingQuoteId] = useState('')
  const [reviewingQuoteId, setReviewingQuoteId] = useState('')
  const [form, setForm] = useState({ companyName: '', clientName: '', email: '', phone: '', website: '', scopeOfWork: '', estimatedValue: '0' })
  const [activity, setActivity] = useState({ subject: '', notes: '' })
  const [quoteForm, setQuoteForm] = useState({ title: '', clientEmail: '', currency: 'USD', description: '', quantity: '1', unitPrice: '0', serviceId: '' })
  const [editQuoteForm, setEditQuoteForm] = useState({ title: '', clientEmail: '', currency: 'USD', items: [] as Array<{ description: string; quantity: string; unitPrice: string; serviceId?: string | null }> })
  const [reviewNote, setReviewNote] = useState('')

  const loadLeads = useCallback(async () => {
    try {
      const [result, quoteResult, stageResult] = await Promise.all([
        salesRequest<{ leads: Lead[]; canManage: boolean; canAssign: boolean }>(workspaceId, '/leads?limit=100'),
        salesRequest<{ quotes: Quote[]; canManage: boolean; canApprove: boolean; canConvert: boolean }>(workspaceId, '/quotes'),
        salesRequest<{ stages: SalesStage[]; canManage: boolean }>(workspaceId, '/stages'),
      ])
      setLeads(result.leads)
      setQuotes(quoteResult.quotes)
      setCanManage(result.canManage || quoteResult.canManage)
      setCanAssign(result.canAssign)
      setCanApprove(quoteResult.canApprove)
      setCanConvert(quoteResult.canConvert)
      setStages(stageResult.stages)
      setStageDraft(stageResult.stages)
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load sales leads')
    } finally {
      setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => { void loadLeads() }, [loadLeads])

  const saveLead = async (confirmDuplicate: boolean) => {
    setSaving(true)
    setError('')
    try {
      const optional = (value: string) => value.trim() || undefined
      await salesRequest<Lead>(workspaceId, '/leads', 'POST', {
        ...form, email: optional(form.email), phone: optional(form.phone), website: optional(form.website), confirmDuplicate,
      })
      setForm({ companyName: '', clientName: '', email: '', phone: '', website: '', scopeOfWork: '', estimatedValue: '0' })
      setDuplicates([])
      setShowForm(false)
      setNotice(confirmDuplicate ? 'Lead added after you confirmed the duplicate warning.' : 'Lead added to the workspace sales pipeline.')
      await loadLeads()
    } catch (saveError) {
      const payload = (saveError as { payload?: { code?: string; duplicates?: DuplicateMatch[] } }).payload
      if (payload?.code === 'duplicate_lead' && payload.duplicates) {
        setDuplicates(payload.duplicates)
        setError('')
      } else {
        setError(saveError instanceof Error ? saveError.message : 'Could not create lead')
      }
    } finally {
      setSaving(false)
    }
  }

  const submitLead = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setDuplicates([])
    void saveLead(false)
  }

  const updateStage = async (lead: Lead, stage: string) => {
    setError('')
    try {
      await salesRequest<Lead>(workspaceId, `/leads/${lead.id}`, 'PATCH', { stage })
      await loadLeads()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not update lead')
    }
  }

  const saveStages = async () => {
    setSaving(true)
    setError('')
    try {
      const result = await salesRequest<{ stages: SalesStage[] }>(workspaceId, '/stages', 'PUT', { stages: stageDraft })
      setStages(result.stages)
      setStageDraft(result.stages)
      setEditingStages(false)
      setNotice('Sales stages saved.')
      await loadLeads()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save sales stages')
    } finally {
      setSaving(false)
    }
  }

  const addStage = () => {
    const label = newStageLabel.trim()
    if (!label) return
    const baseKey = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'stage'
    let key = baseKey
    let suffix = 2
    while (stageDraft.some((stage) => stage.key === key)) key = `${baseKey.slice(0, 36)}_${suffix++}`
    const terminalIndex = stageDraft.findIndex((stage) => stage.key === 'won')
    const next = [...stageDraft]
    next.splice(terminalIndex < 0 ? next.length : terminalIndex, 0, { key, label })
    setStageDraft(next)
    setNewStageLabel('')
  }

  const moveStage = (index: number, direction: -1 | 1) => {
    const destination = index + direction
    if (destination < 0 || destination >= stageDraft.length) return
    const next = [...stageDraft]
    ;[next[index], next[destination]] = [next[destination], next[index]]
    setStageDraft(next)
  }

  const submitActivity = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activityLeadId) return
    setSaving(true)
    setError('')
    try {
      await salesRequest<LeadActivity>(workspaceId, `/leads/${activityLeadId}/activities`, 'POST', {
        activityType: 'call',
        ...activity,
      })
      setActivity({ subject: '', notes: '' })
      setActivityLeadId('')
      setNotice('Call logged.')
      await loadLeads()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not log the call')
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    fetch(`/api/services?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { services: [] }))
      .then((d) => { if (!cancelled) setCatalog(((d.services ?? []) as Array<{ id: string; name: string; defaultPrice: string | null; currency: string | null; pricingUnit: string; status: string }>).filter((x) => x.status === 'active')) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [workspaceId])

  const submitQuote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!quoteLeadId) return
    setSaving(true)
    setError('')
    try {
      await salesRequest<Quote>(workspaceId, '/quotes', 'POST', {
        leadId: quoteLeadId,
        title: quoteForm.title,
        clientEmail: quoteForm.clientEmail,
        currency: quoteForm.currency,
        items: [{ description: quoteForm.description, quantity: quoteForm.quantity, unitPrice: quoteForm.unitPrice, ...(quoteForm.serviceId ? { serviceId: quoteForm.serviceId } : {}) }],
      })
      setQuoteForm({ title: '', clientEmail: '', currency: 'USD', description: '', quantity: '1', unitPrice: '0', serviceId: '' })
      setQuoteLeadId('')
      setNotice('Quotation created as a draft.')
      await loadLeads()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not create quotation')
    } finally {
      setSaving(false)
    }
  }

  const quoteAction = async (quote: Quote, action: 'submit-for-approval' | 'approve' | 'send' | 'convert-to-project') => {
    setError('')
    try {
      await salesRequest<Quote>(workspaceId, `/quotes/${quote.id}/${action}`, 'POST', {})
      setNotice(action === 'send' ? `Quotation ${quote.quoteNumber} marked as sent (manual delivery).` : action === 'convert-to-project' ? `Project created from quotation ${quote.quoteNumber}.` : `Quotation ${quote.quoteNumber} updated.`)
      await loadLeads()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Could not update quotation')
    }
  }

  const saveQuoteEdits = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editingQuoteId) return
    setSaving(true)
    setError('')
    try {
      await salesRequest<Quote>(workspaceId, `/quotes/${editingQuoteId}`, 'PATCH', editQuoteForm)
      setEditingQuoteId('')
      setNotice('Quotation draft updated.')
      await loadLeads()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not update quotation')
    } finally {
      setSaving(false)
    }
  }

  const requestQuoteChanges = async (quote: Quote) => {
    const reason = reviewNote.trim()
    if (!reason) {
      setError('Enter a reason before returning the quotation for changes.')
      return
    }
    setError('')
    try {
      await salesRequest<Quote>(workspaceId, `/quotes/${quote.id}/request-changes`, 'POST', { reason })
      setReviewingQuoteId('')
      setReviewNote('')
      setNotice(`Changes requested for ${quote.quoteNumber}.`)
      await loadLeads()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Could not request changes')
    }
  }

  const pipelineValue = leads.reduce((sum, lead) => sum + Number(lead.estimatedValue), 0)

  return (
    <main className="min-h-screen bg-[#080d18] p-4 text-[#dae2fd] md:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[#222a3d] pb-5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-[#4edea3]">Sales operations</p>
            <h1 className="mt-2 text-2xl font-semibold text-white">Workspace sales pipeline</h1>
            <p className="mt-1 text-sm text-[#86948a]">Manage leads, stages, follow-ups and sales activity.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => void loadLeads()} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            {canManage && <button type="button" onClick={() => { setStageDraft(stages); setEditingStages((value) => !value) }} className="inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">
              <Settings2 className="h-3.5 w-3.5" /> Configure stages
            </button>}
            {canManage && <button type="button" onClick={() => setShowForm((value) => !value)} className="inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">
              <Plus className="h-3.5 w-3.5" /> Add lead
            </button>}
          </div>
        </header>

        {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}

        {editingStages && <section aria-label="Configure sales stages" className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="text-sm font-semibold text-white">Company sales stages</h2><p className="mt-1 text-xs text-[#86948a]">Names and order apply only to this company. Won and Lost stay available as final outcomes.</p></div>
            <button type="button" onClick={() => { setStageDraft(stages); setEditingStages(false) }} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Cancel</button>
          </div>
          <ol className="space-y-2">
            {stageDraft.map((stage, index) => <li key={stage.key} className="flex items-center gap-2 rounded-lg border border-[#222a3d] bg-[#080d18] p-2">
              <input aria-label={`Name for ${stage.key}`} maxLength={60} value={stage.label} onChange={(event) => setStageDraft((current) => current.map((item) => item.key === stage.key ? { ...item, label: event.target.value } : item))} className="min-w-0 flex-1 rounded border border-[#2b3851] bg-[#0d1728] px-2 py-1.5 text-xs text-white" />
              <button type="button" aria-label={`Move ${stage.label} up`} disabled={index === 0} onClick={() => moveStage(index, -1)} className="rounded border border-[#2b3851] p-1.5 text-white disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
              <button type="button" aria-label={`Move ${stage.label} down`} disabled={index === stageDraft.length - 1} onClick={() => moveStage(index, 1)} className="rounded border border-[#2b3851] p-1.5 text-white disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
              {!['won', 'lost'].includes(stage.key) && <button type="button" aria-label={`Remove ${stage.label}`} onClick={() => setStageDraft((current) => current.filter((item) => item.key !== stage.key))} className="rounded border border-[#2b3851] p-1.5 text-[#ffb4ab]"><Trash2 className="h-3.5 w-3.5" /></button>}
              {['won', 'lost'].includes(stage.key) && <span className="px-2 text-[10px] text-[#86948a]">Required</span>}
            </li>)}
          </ol>
          <form onSubmit={(event) => { event.preventDefault(); addStage() }} className="mt-3 flex gap-2">
            <input aria-label="New stage name" maxLength={60} value={newStageLabel} onChange={(event) => setNewStageLabel(event.target.value)} placeholder="Add a company-specific stage" className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" />
            <button type="submit" disabled={!newStageLabel.trim()} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white disabled:opacity-50"><Plus className="mr-1 inline h-3 w-3" />Add</button>
            <button type="button" onClick={() => void saveStages()} disabled={saving || stageDraft.length < 2} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50"><Save className="mr-1 inline h-3 w-3" />Save</button>
          </form>
        </section>}

        {showForm && <form onSubmit={submitLead} className="grid gap-3 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:grid-cols-2">
          <label className="text-xs text-[#bbcabf]">Company<input required maxLength={200} value={form.companyName} onChange={(event) => setForm({ ...form, companyName: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <label className="text-xs text-[#bbcabf]">Contact name<input required maxLength={200} value={form.clientName} onChange={(event) => setForm({ ...form, clientName: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <label className="text-xs text-[#bbcabf]">Email<input type="email" maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <label className="text-xs text-[#bbcabf]">Phone (with country code)<input type="tel" maxLength={40} placeholder="+15551234567" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <label className="text-xs text-[#bbcabf]">Website<input maxLength={300} placeholder="example.com" value={form.website} onChange={(event) => setForm({ ...form, website: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          {duplicates.length > 0 && <div role="alert" className="rounded-xl border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3 text-xs text-[#f6d28b] md:col-span-2">
            <p className="font-semibold">This looks like an existing lead:</p>
            <ul className="mt-1 list-disc pl-5">{duplicates.map((match) => <li key={match.id}>{match.companyName} — {match.clientName} (same {match.matchedOn.join(' and ')}{match.strength === 'weak' ? ', name only' : ''})</li>)}</ul>
            <button type="button" disabled={saving} onClick={() => void saveLead(true)} className="mt-2 rounded-lg border border-[#f0b44d]/60 px-3 py-1.5 font-bold text-[#f6d28b] disabled:opacity-50">Create anyway</button>
          </div>}
          <label className="text-xs text-[#bbcabf]">Scope of work<input maxLength={2000} value={form.scopeOfWork} onChange={(event) => setForm({ ...form, scopeOfWork: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <label className="text-xs text-[#bbcabf]">Estimated value<input type="number" min="0" step="0.01" value={form.estimatedValue} onChange={(event) => setForm({ ...form, estimatedValue: event.target.value })} className="mt-1 block w-full rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-sm text-white" /></label>
          <div className="flex gap-2 md:col-span-2"><button disabled={saving} className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">{saving ? 'Saving…' : 'Save lead'}</button><button type="button" onClick={() => setShowForm(false)} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-white">Cancel</button></div>
        </form>}

        <section className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4"><p className="text-xs text-[#86948a]">Workspace leads</p><p className="mt-1 text-2xl font-semibold text-white">{leads.length}</p></div>
          <div className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4"><p className="text-xs text-[#86948a]">Estimated pipeline value</p><p className="mt-1 text-2xl font-semibold text-[#6ee7b7]">{pipelineValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p></div>
        </section>

        <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
          <div className="mb-4 flex items-center gap-2"><Target className="h-4 w-4 text-[#f0b44d]" /><h2 className="text-sm font-semibold text-white">Leads</h2></div>
          {loading ? <p className="text-sm text-[#86948a]">Loading pipeline…</p> : leads.length === 0 ? <p className="text-sm text-[#86948a]">No leads have been added to this workspace.</p> : <div className="space-y-3">
            {leads.map((lead) => <article key={lead.id} className="rounded-xl border border-[#222a3d] bg-[#080d18] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h3 className="text-sm font-semibold text-white">{lead.companyName}</h3><p className="mt-1 text-xs text-[#bbcabf]">{lead.clientName}{lead.scopeOfWork ? ` · ${lead.scopeOfWork}` : ''}</p><p className="mt-2 inline-flex items-center gap-1.5 text-[10px] text-[#f0b44d]"><CalendarClock className="h-3 w-3" />{formatDate(lead.nextFollowUpAt)}</p></div>
                <div className="flex items-center gap-3"><span className="font-mono text-sm text-[#6ee7b7]">{Number(lead.estimatedValue).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>{canManage && <select aria-label={`Stage for ${lead.companyName}`} value={lead.stage} onChange={(event) => void updateStage(lead, event.target.value)} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-2 py-1.5 text-xs text-white">{stages.map((stage) => <option key={stage.key} value={stage.key}>{stage.label}</option>)}</select>}</div>
              </div>
              <LeadWorkPanel workspaceId={workspaceId} lead={lead} leads={leads} canManage={canManage} canAssign={canAssign} onChanged={loadLeads} />
              {canManage && <div className="mt-3 border-t border-[#222a3d] pt-3">
                {quoteLeadId === lead.id ? <form onSubmit={(event) => void submitQuote(event)} className="mb-3 grid gap-2 rounded-lg bg-[#0d1728] p-3 sm:grid-cols-2">
                  <input required maxLength={200} aria-label="Quotation title" placeholder="Quotation title" value={quoteForm.title} onChange={(event) => setQuoteForm({ ...quoteForm, title: event.target.value })} className="rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" />
                  <input required type="email" maxLength={254} aria-label="Client portal email" placeholder="Client contact email (portal login)" value={quoteForm.clientEmail} onChange={(event) => setQuoteForm({ ...quoteForm, clientEmail: event.target.value })} className="rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" />
                  <input required aria-label="Quotation currency code" maxLength={3} pattern="[A-Za-z]{3}" title="Enter a three-letter currency code, for example USD" value={quoteForm.currency} onChange={(event) => setQuoteForm({ ...quoteForm, currency: event.target.value.toUpperCase() })} className="rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" />
                  {catalog.length > 0 && (
                    <select aria-label="Price from the service catalog" value={quoteForm.serviceId} onChange={(event) => {
                      const service = catalog.find((c) => c.id === event.target.value)
                      setQuoteForm(service ? { ...quoteForm, serviceId: service.id, description: service.name, unitPrice: service.defaultPrice ?? quoteForm.unitPrice, currency: service.currency ?? quoteForm.currency } : { ...quoteForm, serviceId: '' })
                    }} className="rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white sm:col-span-2">
                      <option value="">Type the line by hand, or price it from a service…</option>
                      {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}{c.defaultPrice ? ` · ${Number(c.defaultPrice).toLocaleString()} ${c.currency ?? ''} per ${c.pricingUnit}` : ''}</option>)}
                    </select>
                  )}
                  <input required maxLength={200} aria-label="Line item description" placeholder="Line item description" value={quoteForm.description} onChange={(event) => setQuoteForm({ ...quoteForm, description: event.target.value })} className="rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" />
                  <div className="flex gap-2"><input required type="number" min="0.01" step="0.01" aria-label="Quantity" value={quoteForm.quantity} onChange={(event) => setQuoteForm({ ...quoteForm, quantity: event.target.value })} className="w-24 rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" /><input required type="number" min="0" step="0.01" aria-label="Unit price" value={quoteForm.unitPrice} onChange={(event) => setQuoteForm({ ...quoteForm, unitPrice: event.target.value })} className="min-w-0 flex-1 rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white" /></div>
                  <div className="flex gap-2 sm:col-span-2"><button disabled={saving} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">Save draft</button><button type="button" onClick={() => setQuoteLeadId('')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Cancel</button></div>
                </form> : null}
                {activityLeadId === lead.id ? <form onSubmit={(event) => void submitActivity(event)} className="flex flex-wrap gap-2">
                  <input required maxLength={200} aria-label="Call subject" placeholder="Call subject" value={activity.subject} onChange={(event) => setActivity({ ...activity, subject: event.target.value })} className="min-w-40 flex-1 rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" />
                  <input maxLength={2000} aria-label="Call notes" placeholder="Notes (optional)" value={activity.notes} onChange={(event) => setActivity({ ...activity, notes: event.target.value })} className="min-w-40 flex-1 rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" />
                  <button disabled={saving} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f] disabled:opacity-50">Save call</button>
                  <button type="button" onClick={() => setActivityLeadId('')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Cancel</button>
                </form> : <div className="flex flex-wrap gap-2"><button type="button" onClick={() => { setActivityLeadId(lead.id); setActivity({ subject: `Call with ${lead.clientName}`, notes: '' }) }} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3]/10 px-3 py-2 text-xs text-[#6ee7b7]"><Phone className="h-3.5 w-3.5" />Log call</button><button type="button" onClick={() => { setQuoteLeadId(lead.id); setQuoteForm({ ...quoteForm, title: `${lead.companyName} quotation`, description: lead.scopeOfWork || 'Professional services' }) }} className="inline-flex items-center gap-1.5 rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white"><Plus className="h-3.5 w-3.5" />Draft quotation</button></div>}
              </div>}
            </article>)}
          </div>}
        </section>
        <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
          <h2 className="mb-4 text-sm font-semibold text-white">Quotations</h2>
          {quotes.length === 0 ? <p className="text-sm text-[#86948a]">No quotations yet.</p> : <div className="space-y-3">
            {quotes.map((quote) => <article key={quote.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#222a3d] bg-[#080d18] p-4">
              <div className="w-full">
                <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold text-white">{quote.title}</h3><p className="mt-1 font-mono text-[10px] text-[#86948a]">{quote.quoteNumber} · {quote.status.replaceAll('_', ' ')} · {quote.currency} {Number(quote.subtotal).toFixed(2)}</p>{quote.reviewNote && <p className="mt-1 text-xs text-amber-200">Changes requested: {quote.reviewNote}</p>}</div>
                  <div className="flex flex-wrap gap-2">
                    {canManage && ['draft', 'changes_requested'].includes(quote.status) && <button type="button" onClick={() => { setEditingQuoteId(quote.id); setEditQuoteForm({ title: quote.title, clientEmail: quote.clientEmail, currency: quote.currency, items: quote.items.map((item) => ({ description: item.description, quantity: item.quantity, unitPrice: item.unitPrice, serviceId: item.serviceId ?? null })) }) }} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Edit draft</button>}
                    {canManage && ['draft', 'changes_requested'].includes(quote.status) && <button type="button" onClick={() => void quoteAction(quote, 'submit-for-approval')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Submit for approval</button>}
                    {canApprove && quote.status === 'pending_approval' && <><button type="button" onClick={() => void quoteAction(quote, 'approve')} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Approve</button><button type="button" onClick={() => { setReviewingQuoteId(quote.id); setReviewNote('') }} className="rounded-lg border border-amber-400/40 px-3 py-2 text-xs text-amber-200">Request changes</button></>}
                    {canManage && quote.status === 'approved' && <button type="button" onClick={() => void quoteAction(quote, 'send')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Mark sent</button>}
                    {canConvert && quote.status === 'accepted' && !quote.projectId && <button type="button" onClick={() => void quoteAction(quote, 'convert-to-project')} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Create project</button>}
                  </div>
                </div>
                {editingQuoteId === quote.id && <form onSubmit={(event) => void saveQuoteEdits(event)} className="mt-4 grid gap-2 border-t border-[#222a3d] pt-4">
                  <div className="grid gap-2 sm:grid-cols-2"><input required maxLength={200} aria-label="Edit quotation title" value={editQuoteForm.title} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, title: event.target.value })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /><input required type="email" maxLength={254} aria-label="Edit client portal email" value={editQuoteForm.clientEmail} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, clientEmail: event.target.value })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /><input required aria-label="Edit quotation currency code" maxLength={3} pattern="[A-Za-z]{3}" title="Enter a three-letter currency code, for example USD" value={editQuoteForm.currency} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, currency: event.target.value.toUpperCase() })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /></div>
                  {editQuoteForm.items.map((item, index) => <div key={`${quote.id}-${index}`} className="grid gap-2 sm:grid-cols-[1fr_100px_140px]"><input required maxLength={200} aria-label={`Line ${index + 1} description`} value={item.description} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, items: editQuoteForm.items.map((row, rowIndex) => rowIndex === index ? { ...row, description: event.target.value } : row) })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /><input required type="number" min="0.01" step="0.01" aria-label={`Line ${index + 1} quantity`} value={item.quantity} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, items: editQuoteForm.items.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: event.target.value } : row) })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /><input required type="number" min="0" step="0.01" aria-label={`Line ${index + 1} unit price`} value={item.unitPrice} onChange={(event) => setEditQuoteForm({ ...editQuoteForm, items: editQuoteForm.items.map((row, rowIndex) => rowIndex === index ? { ...row, unitPrice: event.target.value } : row) })} className="rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /></div>)}
                  <div className="flex flex-wrap gap-2"><button type="button" onClick={() => setEditQuoteForm({ ...editQuoteForm, items: [...editQuoteForm.items, { description: '', quantity: '1', unitPrice: '0' }] })} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Add line</button>{editQuoteForm.items.length > 1 && <button type="button" onClick={() => setEditQuoteForm({ ...editQuoteForm, items: editQuoteForm.items.slice(0, -1) })} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Remove last line</button>}<button disabled={saving} className="rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]">Save changes</button><button type="button" onClick={() => setEditingQuoteId('')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Cancel</button></div>
                </form>}
                {reviewingQuoteId === quote.id && <div className="mt-4 flex flex-wrap gap-2 border-t border-[#222a3d] pt-4"><textarea required maxLength={1000} aria-label="Reason for requested changes" placeholder="Explain the changes needed" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} className="min-w-60 flex-1 rounded-lg border border-[#2b3851] bg-[#0d1728] px-3 py-2 text-xs text-white" /><button type="button" onClick={() => void requestQuoteChanges(quote)} className="rounded-lg border border-amber-400/40 px-3 py-2 text-xs text-amber-200">Send back</button><button type="button" onClick={() => setReviewingQuoteId('')} className="rounded-lg border border-[#2b3851] px-3 py-2 text-xs text-white">Cancel</button></div>}
              </div>
            </article>)}
          </div>}
        </section>
      </div>
    </main>
  )
}
