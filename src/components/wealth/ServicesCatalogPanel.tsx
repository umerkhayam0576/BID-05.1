import { useCallback, useEffect, useState } from 'react'
import { Layers } from 'lucide-react'

interface Category { id: string; name: string; sortOrder: number; status: string }
interface Service { id: string; name: string; categoryId: string | null; description: string | null; pricingUnit: string; defaultPrice: string | null; currency: string | null; defaultDurationDays: number | null; status: string }
interface TaskItem { title: string; offsetDays: number; estimatedHours: string | null }
interface DeliverableItem { title: string; offsetDays: number }
interface Template { id: string; name: string; description: string | null; serviceId: string | null; tasks: TaskItem[]; deliverables: DeliverableItem[]; status: string }
interface ProjectOption { id: string; name: string; projectNumber: string | null; status: string; startDate?: string | null }
interface Row { title: string; offsetDays: string; hours: string }

async function call<T>(workspaceId: string, path: string, method = 'GET', body?: object): Promise<T> {
  const url = `/api/services${path}${method === 'GET' ? `${path.includes('?') ? '&' : '?'}workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
  const response = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) }, body: method !== 'GET' ? JSON.stringify({ workspaceId, ...(body ?? {}) }) : undefined })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`)
  return payload as T
}

const card = 'rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5'
const input = 'w-full rounded-lg border border-[#2b3851] bg-[#0b1220] px-3 py-2 text-sm text-white'
const btn = 'inline-flex items-center gap-2 rounded-lg border border-[#2b3851] px-3 py-1.5 text-xs text-white disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#06231a] disabled:opacity-50'
const money = (a: string, c: string | null) => `${c ?? ''} ${Number(a).toLocaleString(undefined, { minimumFractionDigits: 2 })}`.trim()
const blankRow = (): Row => ({ title: '', offsetDays: '0', hours: '' })

/** The company's services, the categories it groups them in, and reusable project templates. Prices here are internal and never shown to clients. */
export function ServicesCatalogPanel({ workspaceId }: { workspaceId: string }) {
  const [categories, setCategories] = useState<Category[]>([])
  const [services, setServices] = useState<Service[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [pricingUnits, setPricingUnits] = useState<string[]>(['fixed'])
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [categoryName, setCategoryName] = useState('')
  const [svc, setSvc] = useState({ name: '', categoryId: '', pricingUnit: 'fixed', defaultPrice: '', currency: 'USD', defaultDurationDays: '' })
  const [tpl, setTpl] = useState({ name: '', description: '', serviceId: '' })
  const [taskRows, setTaskRows] = useState<Row[]>([blankRow()])
  const [deliverableRows, setDeliverableRows] = useState<Row[]>([])
  const [applyTo, setApplyTo] = useState<Record<string, { projectId: string; startDate: string }>>({})

  const load = useCallback(async () => {
    try {
      const [c, s, t] = await Promise.all([
        call<{ canManage: boolean; categories: Category[] }>(workspaceId, '/categories'),
        call<{ pricingUnits: string[]; services: Service[] }>(workspaceId, '/?includeArchived=true'),
        call<{ templates: Template[] }>(workspaceId, '/templates/list?includeArchived=true'),
      ])
      setCategories(c.categories); setCanManage(c.canManage); setServices(s.services); setPricingUnits(s.pricingUnits); setTemplates(t.templates)
      const response = await fetch(`/api/projects?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: { Accept: 'application/json' } })
      const payload = await response.json().catch(() => null)
      if (response.ok && Array.isArray(payload?.projects)) setProjects((payload.projects as ProjectOption[]).filter((p) => !['completed', 'cancelled'].includes(p.status)))
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the service catalog') }
  }, [workspaceId])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(''); setNotice('')
    try { setNotice(await fn()) } catch (e) { setError(e instanceof Error ? e.message : 'The action failed') } finally { setBusy(false); await load() }
  }
  const categoryName_ = (id: string | null) => categories.find((c) => c.id === id)?.name
  const rowsEditor = (label: string, rows: Row[], setRows: (r: Row[]) => void, withHours: boolean) => (
    <div className="space-y-2" aria-label={label}>
      <p className="text-xs font-semibold text-white">{label}</p>
      {rows.map((row, i) => (
        <div key={i} className="grid gap-2 md:grid-cols-[1fr_7rem_7rem_auto]">
          <input aria-label={`${label} ${i + 1} title`} className={input} placeholder="Title" value={row.title} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, title: e.target.value } : r)))} />
          <input aria-label={`${label} ${i + 1} day offset`} className={input} placeholder="Day" inputMode="numeric" value={row.offsetDays} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, offsetDays: e.target.value } : r)))} />
          {withHours ? <input aria-label={`${label} ${i + 1} hours`} className={input} placeholder="Hours" inputMode="decimal" value={row.hours} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, hours: e.target.value } : r)))} /> : <span />}
          <button type="button" className={btn} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
        </div>))}
      <button type="button" className={btn} onClick={() => setRows([...rows, blankRow()])}>Add {label.toLowerCase().replace(/s$/, '')}</button>
    </div>)

  return (
    <div className="space-y-4 text-[#dae2fd]">
      <header className="flex items-center gap-2 text-sm font-semibold text-white"><Layers className="h-4 w-4 text-[#4edea3]" /> Services &amp; project templates</header>
      {error && <div role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[#4edea3]/30 bg-[#4edea3]/10 px-4 py-3 text-sm text-[#8ff0bf]">{notice}</div>}
      <p className="text-xs text-[#86948a]">The company&apos;s services, grouped in categories you define, with internal default prices that clients never see. A project template is a list of tasks and deliverables with due dates counted in days from a start date. Applying a template copies its items into a project; editing the template later does not change projects that already used it.</p>

      <section className={card} aria-label="Service categories">
        <h3 className="mb-2 text-xs font-semibold text-white">Categories</h3>
        {canManage && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/categories', 'POST', { name: categoryName }); setCategoryName(''); return 'Category added.' }) }}>
            <input aria-label="New category name" className={input} placeholder="New category (for example Surveying)" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} required />
            <button type="submit" disabled={busy} className={primary}>Add category</button>
          </form>)}
        {categories.length === 0 ? <p className="mt-2 text-sm text-[#86948a]">No categories yet.</p> : (
          <ul className="mt-3 flex flex-wrap gap-2 text-xs">{categories.map((c) => (
            <li key={c.id} className={`flex items-center gap-2 rounded-full border border-[#2b3851] px-3 py-1 ${c.status === 'archived' ? 'opacity-50' : ''}`}>
              {c.name}{c.status === 'archived' && <em className="text-[#86948a]">archived</em>}
              {canManage && <button type="button" disabled={busy} className="text-[#8ab4ff] hover:underline" onClick={() => void act(async () => { await call(workspaceId, `/categories/${c.id}`, 'PATCH', { status: c.status === 'active' ? 'archived' : 'active' }); return c.status === 'active' ? 'Category archived.' : 'Category restored.' })}>{c.status === 'active' ? 'Archive' : 'Restore'}</button>}
            </li>))}</ul>)}
      </section>

      <section className={card} aria-label="Services">
        <h3 className="mb-2 text-xs font-semibold text-white">Services</h3>
        {canManage && (
          <form className="grid gap-2 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(workspaceId, '/', 'POST', { name: svc.name, categoryId: svc.categoryId || null, pricingUnit: svc.pricingUnit, defaultPrice: svc.defaultPrice || null, currency: svc.defaultPrice ? svc.currency : null, defaultDurationDays: svc.defaultDurationDays || null }); setSvc({ ...svc, name: '', defaultPrice: '', defaultDurationDays: '' }); return 'Service added.' }) }}>
            <input aria-label="Service name" className={input} placeholder="Service name" value={svc.name} onChange={(e) => setSvc({ ...svc, name: e.target.value })} required />
            <select aria-label="Service category" className={input} value={svc.categoryId} onChange={(e) => setSvc({ ...svc, categoryId: e.target.value })}>
              <option value="">No category</option>{categories.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select aria-label="Pricing unit" className={input} value={svc.pricingUnit} onChange={(e) => setSvc({ ...svc, pricingUnit: e.target.value })}>{pricingUnits.map((u) => <option key={u} value={u}>{u === 'fixed' ? 'fixed price' : `per ${u}`}</option>)}</select>
            <div className="flex gap-2">
              <input aria-label="Default price" className={input} placeholder="Default price (optional)" inputMode="decimal" value={svc.defaultPrice} onChange={(e) => setSvc({ ...svc, defaultPrice: e.target.value })} />
              <input aria-label="Price currency" className={`${input} w-24`} maxLength={3} value={svc.currency} onChange={(e) => setSvc({ ...svc, currency: e.target.value.toUpperCase() })} />
            </div>
            <input aria-label="Typical duration in days" className={input} placeholder="Typical duration, days (optional)" inputMode="numeric" value={svc.defaultDurationDays} onChange={(e) => setSvc({ ...svc, defaultDurationDays: e.target.value })} />
            <button type="submit" disabled={busy} className={primary}>Add service</button>
          </form>)}
        {services.length === 0 ? <p className="mt-2 text-sm text-[#86948a]">No services yet.</p> : (
          <ul className="mt-3 divide-y divide-[#222a3d] text-xs">{services.map((s) => (
            <li key={s.id} className={`flex flex-wrap items-center justify-between gap-2 py-2 ${s.status === 'archived' ? 'opacity-50' : ''}`}>
              <span><strong className="text-white">{s.name}</strong>{categoryName_(s.categoryId) ? ` · ${categoryName_(s.categoryId)}` : ''}{s.defaultPrice ? ` · ${money(s.defaultPrice, s.currency)} ${s.pricingUnit === 'fixed' ? '' : `per ${s.pricingUnit}`}` : ' · no default price'}{s.defaultDurationDays ? ` · about ${s.defaultDurationDays} days` : ''}{s.status === 'archived' ? ' · archived' : ''}</span>
              {canManage && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/${s.id}`, 'PATCH', { status: s.status === 'active' ? 'archived' : 'active' }); return s.status === 'active' ? 'Service archived.' : 'Service restored.' })}>{s.status === 'active' ? 'Archive' : 'Restore'}</button>}
            </li>))}</ul>)}
      </section>

      <section className={card} aria-label="Project templates">
        <h3 className="mb-2 text-xs font-semibold text-white">Project templates</h3>
        {canManage && (
          <form className="space-y-3" onSubmit={(e) => {
            e.preventDefault()
            void act(async () => {
              const tasks = taskRows.filter((r) => r.title.trim()).map((r) => ({ title: r.title, offsetDays: Number(r.offsetDays || 0), estimatedHours: r.hours || null }))
              const deliverables = deliverableRows.filter((r) => r.title.trim()).map((r) => ({ title: r.title, offsetDays: Number(r.offsetDays || 0) }))
              await call(workspaceId, '/templates', 'POST', { name: tpl.name, description: tpl.description, serviceId: tpl.serviceId || null, tasks, deliverables })
              setTpl({ name: '', description: '', serviceId: '' }); setTaskRows([blankRow()]); setDeliverableRows([])
              return 'Template saved.'
            })
          }}>
            <div className="grid gap-2 md:grid-cols-3">
              <input aria-label="Template name" className={input} placeholder="Template name (for example Site survey)" value={tpl.name} onChange={(e) => setTpl({ ...tpl, name: e.target.value })} required />
              <select aria-label="Template service" className={input} value={tpl.serviceId} onChange={(e) => setTpl({ ...tpl, serviceId: e.target.value })}>
                <option value="">Not tied to a service</option>{services.filter((s) => s.status === 'active').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <input aria-label="Template description" className={input} placeholder="Description (optional)" value={tpl.description} onChange={(e) => setTpl({ ...tpl, description: e.target.value })} />
            </div>
            {rowsEditor('Tasks', taskRows, setTaskRows, true)}
            {rowsEditor('Deliverables', deliverableRows, setDeliverableRows, false)}
            <p className="text-[11px] text-[#86948a]">&quot;Day&quot; is how many days after the project start date the item is due.</p>
            <button type="submit" disabled={busy} className={primary}>Save template</button>
          </form>)}
        {templates.length === 0 ? <p className="mt-2 text-sm text-[#86948a]">No templates yet.</p> : (
          <ul className="mt-3 space-y-3 text-xs">{templates.map((t) => {
            const choice = applyTo[t.id] ?? { projectId: '', startDate: '' }
            return (
              <li key={t.id} className={`rounded-lg border border-[#222a3d] bg-[#0b1220] p-3 ${t.status === 'archived' ? 'opacity-50' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><strong className="text-white">{t.name}</strong> · {t.tasks.length} task{t.tasks.length === 1 ? '' : 's'}, {t.deliverables.length} deliverable{t.deliverables.length === 1 ? '' : 's'}{t.status === 'archived' ? ' · archived' : ''}</span>
                  {canManage && <button type="button" disabled={busy} className={btn} onClick={() => void act(async () => { await call(workspaceId, `/templates/${t.id}`, 'PATCH', { status: t.status === 'active' ? 'archived' : 'active' }); return t.status === 'active' ? 'Template archived.' : 'Template restored.' })}>{t.status === 'active' ? 'Archive' : 'Restore'}</button>}
                </div>
                {t.description && <p className="mt-1 text-[#86948a]">{t.description}</p>}
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[#cbd5e1]">
                  {t.tasks.map((x, i) => <li key={`t${i}`}>Task: {x.title} (day {x.offsetDays}{x.estimatedHours ? `, ${Number(x.estimatedHours)} h` : ''})</li>)}
                  {t.deliverables.map((x, i) => <li key={`d${i}`}>Deliverable: {x.title} (day {x.offsetDays})</li>)}
                </ul>
                {t.status === 'active' && projects.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <select aria-label={`Apply ${t.name} to project`} className="rounded border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-xs text-white" value={choice.projectId} onChange={(e) => setApplyTo({ ...applyTo, [t.id]: { ...choice, projectId: e.target.value } })}>
                      <option value="">Apply to a project…</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.projectNumber ? `${p.projectNumber} · ` : ''}{p.name}</option>)}
                    </select>
                    <input aria-label={`Start date for ${t.name}`} type="date" className="rounded border border-[#2b3851] bg-[#0b1220] px-2 py-1 text-xs text-white" value={choice.startDate} onChange={(e) => setApplyTo({ ...applyTo, [t.id]: { ...choice, startDate: e.target.value } })} />
                    <button type="button" disabled={busy || !choice.projectId} className={primary} onClick={() => void act(async () => {
                      const response = await fetch(`/api/projects/${choice.projectId}/apply-template`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, templateId: t.id, ...(choice.startDate ? { startDate: choice.startDate } : {}) }) })
                      const payload = await response.json().catch(() => null)
                      if (!response.ok) throw new Error(payload?.error ?? `Request failed (${response.status})`)
                      return `Added ${payload.tasks} task${payload.tasks === 1 ? '' : 's'} and ${payload.deliverables} deliverable${payload.deliverables === 1 ? '' : 's'} to ${payload.projectName}.`
                    })}>Apply template</button>
                  </div>)}
              </li>)
          })}</ul>)}
      </section>
    </div>
  )
}
