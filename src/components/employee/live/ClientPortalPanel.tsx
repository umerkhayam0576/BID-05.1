import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'

interface Contact {
  id: string
  email: string
  name: string | null
  state: 'pending' | 'active' | 'expired' | 'revoked' | 'access_removed'
  expiresAt: string
  createdAt: string
  userId: string | null
  grantedProjectIds: string[]
  projectIds: string[]
  email_delivery: 'sent' | 'waiting' | 'failed' | 'not_queued' | 'cancelled'
}
interface PortalData {
  client: { id: string; name: string }
  projects: Array<{ id: string; name: string; status: string }>
  contacts: Contact[]
}

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  const query = method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const response = await fetch(`/api/clients${path}${query}`, {
    method, credentials: 'include',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const field = 'rounded-lg border border-[#2b3851] bg-[#080d18] px-3 py-2 text-xs text-white'
const STATE_LABEL: Record<Contact['state'], string> = { pending: 'invited, not joined yet', active: 'joined', expired: 'invitation expired', revoked: 'invitation withdrawn', access_removed: 'access removed' }
const STATE_TONE: Record<Contact['state'], string> = { pending: 'text-[#f0b44d]', active: 'text-[#4edea3]', expired: 'text-[#86948a]', revoked: 'text-[#86948a]', access_removed: 'text-red-300' }
// Said in plain words: "sent" means the mail server accepted it, not that it was read.
const EMAIL_LABEL: Record<Contact['email_delivery'], string> = { sent: 'email sent', waiting: 'email waiting (email is not set up or is retrying)', failed: 'email could not be delivered', not_queued: 'no email was sent', cancelled: 'email cancelled' }

/** Everything about one client's portal access: who is invited, who has joined, and the actions to change that. */
export function ClientPortalPanel({ workspaceId, clientId, onChanged }: { workspaceId: string; clientId: string; onChanged: () => void }) {
  const [data, setData] = useState<PortalData | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manualLink, setManualLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ email: '', name: '', projectIds: [] as string[] })

  const load = useCallback(async () => {
    try { setData(await call<PortalData>(workspaceId, `/${clientId}/portal`)); setError('') } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load portal access') }
  }, [workspaceId, clientId])
  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice(''); setManualLink('')
    try { setNotice(await action()); await load(); onChanged() } catch (actionError) { setError(actionError instanceof Error ? actionError.message : 'The action failed') } finally { setBusy(false) }
  }

  const send = (path: string, body: Record<string, unknown>, done: string) => run(async () => {
    const result = await call<{ emailQueued: boolean; inviteUrl: string | null; note: string | null }>(workspaceId, path, 'POST', body)
    if (result.inviteUrl) setManualLink(`${window.location.origin}${result.inviteUrl}`)
    return result.emailQueued ? `${done} The email is queued; if email is not set up yet it waits and nothing is lost.` : `${done} ${result.note ?? ''}`
  })

  const invite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void send(`/${clientId}/invite`, { email: form.email, name: form.name || undefined, projectIds: form.projectIds.length ? form.projectIds : undefined }, 'Invitation created.').then(() => setForm({ email: '', name: '', projectIds: [] }))
  }

  if (!data) return <p className="p-3 text-xs text-[#86948a]">{error || 'Loading portal access…'}</p>
  const projectName = (id: string) => data.projects.find((p) => p.id === id)?.name ?? 'a project'

  return (
    <div className="space-y-3 rounded-xl bg-[#080d18] p-4 text-xs text-[#bbcabf]">
      {error && <div role="alert" className="rounded-lg border border-red-400/30 bg-red-950/30 px-3 py-2 text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-3 py-2 text-[#8ff0bf]">{notice}</div>}
      {manualLink && <div className="rounded-lg border border-[#f0b44d]/40 bg-[#f0b44d]/10 p-3 text-[#f6d28b]"><p className="font-semibold">Share this link with the contact yourself (shown once; it works once and expires in 7 days):</p><code className="mt-1 block break-all text-white">{manualLink}</code></div>}

      <h4 className="font-semibold text-white">Portal contacts for {data.client.name}</h4>
      {data.contacts.length === 0 ? <p className="text-[#86948a]">Nobody from this client has been invited to the portal yet.</p> : <ul className="space-y-2">
        {data.contacts.map((contact) => (
          <li key={contact.id} className="rounded-lg bg-[#0d1728] px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span><span className="font-semibold text-white">{contact.name ?? contact.email}</span>{contact.name && <span> · {contact.email}</span>} · <span className={STATE_TONE[contact.state]}>{STATE_LABEL[contact.state]}</span></span>
              <span className="flex gap-1.5">
                {(contact.state === 'pending' || contact.state === 'expired' || contact.state === 'revoked') && <button type="button" disabled={busy} onClick={() => void send(`/${clientId}/invitations/${contact.id}/resend`, {}, 'New invitation created; the old link no longer works.')} className="rounded border border-[#2b3851] px-2 py-1 text-white">Send again</button>}
                {contact.state === 'pending' && <button type="button" disabled={busy} onClick={() => void run(async () => { await call(workspaceId, `/${clientId}/invitations/${contact.id}/revoke`, 'POST', {}); return 'Invitation withdrawn. The link no longer works.' })} className="rounded border border-red-400/40 px-2 py-1 text-red-200">Withdraw</button>}
                {contact.state === 'active' && contact.userId && <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Remove ${contact.name ?? contact.email}'s access to ${data.client.name}'s projects? Their account stays; they just stop seeing these projects.`)) void run(async () => { const r = await call<{ projectsRemoved: number }>(workspaceId, `/${clientId}/contacts/${contact.userId}/revoke-access`, 'POST', {}); return `Access removed from ${r.projectsRemoved} project(s).` }) }} className="rounded border border-red-400/40 px-2 py-1 text-red-200">Remove access</button>}
              </span>
            </div>
            <p className="mt-1 text-[#86948a]">
              {contact.state === 'active' ? `Can see: ${contact.grantedProjectIds.length ? contact.grantedProjectIds.map(projectName).join(', ') : 'no projects'}` : `Will see: ${contact.projectIds.length ? contact.projectIds.map(projectName).join(', ') : 'no projects'}`}
              {contact.state !== 'active' && contact.state !== 'access_removed' && ` · ${EMAIL_LABEL[contact.email_delivery]}`}
              {contact.state === 'pending' && ` · expires ${new Date(contact.expiresAt).toLocaleDateString()}`}
            </p>
          </li>
        ))}
      </ul>}

      <form onSubmit={invite} className="space-y-2 border-t border-[#222a3d] pt-3">
        <h4 className="font-semibold text-white">Invite a contact</h4>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Contact email" type="email" required maxLength={254} placeholder="contact@client.com" className={`${field} min-w-60 flex-1`} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <input aria-label="Contact name" maxLength={160} placeholder="Name (optional)" className={`${field} min-w-40`} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        {data.projects.length === 0 ? <p className="text-[#86948a]">This client has no projects yet, so there is nothing to share. Invite them once a project exists.</p> : (
          <fieldset className="flex flex-wrap gap-3"><legend className="mb-1 text-[#86948a]">Projects they can see (none ticked = all)</legend>
            {data.projects.filter((p) => p.status !== 'cancelled').map((project) => <label key={project.id} className="flex items-center gap-1.5"><input type="checkbox" checked={form.projectIds.includes(project.id)} onChange={(e) => setForm({ ...form, projectIds: e.target.checked ? [...form.projectIds, project.id] : form.projectIds.filter((id) => id !== project.id) })} />{project.name}</label>)}
          </fieldset>
        )}
        <button disabled={busy || data.projects.length === 0} className="rounded-lg bg-[#4edea3] px-3 py-2 font-bold text-[#07101f] disabled:opacity-40">{busy ? 'Working…' : 'Send invitation'}</button>
        <p className="text-[10px] text-[#86948a]">The contact receives a one-time link by email. It never contains a password, expires in 7 days, and only works with the email address you enter here.</p>
      </form>
    </div>
  )
}
