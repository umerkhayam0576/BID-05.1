import { FormEvent, useState } from 'react'
import { useLive } from '../employee/live/liveApi'
import { projectsApi } from '../projects/projectsApi'

export type TermKey = 'project' | 'deliverable' | 'client' | 'rfi' | 'contract'
export type Terms = Record<TermKey, { one: string; many: string }>
interface TermsResponse { terms: Terms; defaults: Terms; custom: boolean }

export const STANDARD_TERMS: Terms = {
  project: { one: 'Project', many: 'Projects' }, deliverable: { one: 'Deliverable', many: 'Deliverables' }, client: { one: 'Client', many: 'Clients' },
  rfi: { one: 'RFI', many: 'RFIs' }, contract: { one: 'Contract', many: 'Contracts' },
}

// Starting points only: a company picks one, then adjusts any word. Nothing here is tied to a line of business.
const PRESETS: Array<{ label: string; terms: Partial<Terms> }> = [
  { label: 'Standard', terms: {} },
  { label: 'Consulting', terms: { project: { one: 'Engagement', many: 'Engagements' }, rfi: { one: 'Client question', many: 'Client questions' } } },
  { label: 'Software', terms: { deliverable: { one: 'Release', many: 'Releases' }, client: { one: 'Customer', many: 'Customers' }, rfi: { one: 'Request', many: 'Requests' } } },
  { label: 'Agency', terms: { project: { one: 'Campaign', many: 'Campaigns' }, deliverable: { one: 'Asset', many: 'Assets' }, rfi: { one: 'Client question', many: 'Client questions' } } },
]

/** The company's own words, with the standard word wherever nothing is set. Never blocks the screen: the standard words show until it loads. */
export function useTerms(workspaceId: string) {
  const live = useLive(() => projectsApi<TermsResponse>(workspaceId, '/terminology'), [workspaceId], 300_000)
  return { terms: live.data?.terms ?? STANDARD_TERMS, custom: live.data?.custom ?? false, reload: live.reload }
}

const field = 'rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white'

/** Lets a person with the right to configure projects choose the words the Studio uses. */
export function WordingPanel({ workspaceId, onSaved }: { workspaceId: string; onSaved: () => void }) {
  const { terms, custom, reload } = useTerms(workspaceId)
  const [draft, setDraft] = useState<Terms | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const shown = draft ?? terms
  const save = async (event: { preventDefault: () => void }, value: Terms | null) => {
    event.preventDefault()
    try {
      await projectsApi(workspaceId, '/terminology', { method: 'PUT', body: { terms: value } })
      setDraft(null); setError(''); setMessage(value ? 'Saved. The Studio now uses your words.' : 'Back to the standard words.')
      await reload(); onSaved()
    } catch (e) { setMessage(''); setError(e instanceof Error ? e.message : 'Could not save') }
  }
  return (
    <section className="space-y-4" aria-label="Wording">
      <header>
        <h2 className="text-lg font-semibold text-white">Wording</h2>
        <p className="text-xs text-[#9aa7c0]">Use the words your business uses. This changes the labels people see in the Studio; your records stay as they are.</p>
      </header>
      <div className="flex flex-wrap gap-2 text-xs">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" onClick={() => setDraft({ ...STANDARD_TERMS, ...p.terms })} className="rounded-full border border-[#2b3851] px-3 py-1 text-[#bbcabf] hover:border-[#4edea3]/60">{p.label}</button>
        ))}
      </div>
      <form onSubmit={(e: FormEvent) => save(e, shown)} className="space-y-3 rounded-lg border border-[#2b3851] bg-[#131b2e] p-4">
        {(Object.keys(STANDARD_TERMS) as TermKey[]).map((key) => (
          <div key={key} className="grid grid-cols-[7rem_1fr_1fr] items-center gap-2 text-xs">
            <span className="text-[#9aa7c0]">{STANDARD_TERMS[key].one}</span>
            <input aria-label={`${STANDARD_TERMS[key].one} (one)`} required maxLength={30} className={field} value={shown[key].one} onChange={(e) => setDraft({ ...shown, [key]: { ...shown[key], one: e.target.value } })} />
            <input aria-label={`${STANDARD_TERMS[key].one} (many)`} required maxLength={30} className={field} value={shown[key].many} onChange={(e) => setDraft({ ...shown, [key]: { ...shown[key], many: e.target.value } })} />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#0b1326]">Save wording</button>
          {custom && <button type="button" onClick={(e) => save(e, null)} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-[#dae2fd]">Back to standard words</button>}
        </div>
        {message && <p role="status" className="text-xs text-[#4edea3]">{message}</p>}
        {error && <p role="alert" className="text-xs text-[#ffb4ab]">{error}</p>}
      </form>
    </section>
  )
}
