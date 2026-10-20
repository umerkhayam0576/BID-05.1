import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { automationSettings } from '../db/app-schema'

/**
 * Automations are switched and tuned from the app, not in code. Each one has built-in defaults here; a row in app_automation_settings
 * overrides them for one company (or, under PLATFORM, for the whole platform). Scans read the settings every time they run, so a change
 * takes effect on the next scan with no deploy.
 */

export const PLATFORM = '00000000-0000-0000-0000-000000000000'

export interface ParamSpec { name: string; label: string; min: number; max: number; integer?: boolean }
export interface AutomationDef { key: string; scope: 'company' | 'platform'; label: string; description: string; defaults: Record<string, number>; params: ParamSpec[] }

export const AUTOMATIONS: AutomationDef[] = [
  {
    key: 'repeated_denials', scope: 'company', label: 'Repeated refused actions',
    description: 'Tell the people who can audit security when one team member is refused several times in a short period.',
    defaults: { threshold: 5, windowMinutes: 60 },
    params: [{ name: 'threshold', label: 'Refusals before alerting', min: 2, max: 1000, integer: true }, { name: 'windowMinutes', label: 'Within (minutes)', min: 5, max: 1440, integer: true }],
  },
  {
    key: 'ledger_drift', scope: 'company', label: 'Books out of step with the bank',
    description: 'Tell finance daily when a bank account stops matching its ledger, or a currency goes out of balance.',
    defaults: { tolerance: 0 },
    params: [{ name: 'tolerance', label: 'Ignore differences up to', min: 0, max: 1_000_000 }],
  },
  {
    key: 'follow_up_escalation', scope: 'company', label: 'Overdue sales follow-ups go to managers',
    description: 'When a lead follow-up is still not done after this long, the people who can reassign leads are told as well as the owner.',
    defaults: { afterHours: 24 },
    params: [{ name: 'afterHours', label: 'Escalate after (hours)', min: 1, max: 168, integer: true }],
  },
  {
    key: 'quote_follow_up', scope: 'company', label: 'Quotation with no answer',
    description: 'Remind the lead owner when a sent quotation has had no reply for this many days.',
    defaults: { afterDays: 3 },
    params: [{ name: 'afterDays', label: 'Remind after (days)', min: 1, max: 14, integer: true }],
  },
  {
    key: 'forgotten_timer', scope: 'company', label: 'Forgotten time tracker',
    description: 'Tell a person when their timer has been running for too long.',
    defaults: { afterHours: 12 },
    params: [{ name: 'afterHours', label: 'Warn after (hours)', min: 1, max: 72, integer: true }],
  },
  {
    key: 'loan_due_soon', scope: 'company', label: 'Loan installment due soon',
    description: 'Remind the borrower before an installment is due. Overdue notices are always sent.',
    defaults: { daysBefore: 3 },
    params: [{ name: 'daysBefore', label: 'Remind this many days before', min: 1, max: 30, integer: true }],
  },
  {
    key: 'probing', scope: 'platform', label: 'Probing across companies',
    description: 'Record a platform-level event when one person is refused in several companies they do not belong to.',
    defaults: { companies: 3, windowMinutes: 60 },
    params: [{ name: 'companies', label: 'Different companies before recording', min: 2, max: 100, integer: true }, { name: 'windowMinutes', label: 'Within (minutes)', min: 5, max: 1440, integer: true }],
  },
]

/** Settings lookups for one scan run: each company's settings are read once, however many rows the scan visits. */
export function resolver(key: string) {
  const memo = new Map<string, Promise<Effective>>()
  return (workspaceId: string) => { if (!memo.has(workspaceId)) memo.set(workspaceId, effective(workspaceId, key)); return memo.get(workspaceId)! }
}

export const definition = (key: string) => AUTOMATIONS.find((a) => a.key === key)

export interface Effective { key: string; enabled: boolean; params: Record<string, number>; customised: boolean }

function clean(def: AutomationDef, raw: unknown): Record<string, number> {
  const out: Record<string, number> = { ...def.defaults }
  if (raw && typeof raw === 'object') {
    for (const spec of def.params) {
      const v = (raw as Record<string, unknown>)[spec.name]
      if (typeof v === 'number' && Number.isFinite(v) && v >= spec.min && v <= spec.max && (!spec.integer || Number.isInteger(v))) out[spec.name] = v
    }
  }
  return out
}

export async function effective(workspaceId: string, key: string): Promise<Effective> {
  const def = definition(key)
  if (!def) throw new Error(`Unknown automation ${key}`)
  const scopeId = def.scope === 'platform' ? PLATFORM : workspaceId
  const [row] = await db.select().from(automationSettings).where(and(eq(automationSettings.workspaceId, scopeId), eq(automationSettings.key, key))).limit(1)
  return row ? { key, enabled: row.enabled, params: clean(def, row.params), customised: true } : { key, enabled: true, params: { ...def.defaults }, customised: false }
}

export async function listEffective(workspaceId: string, scope: 'company' | 'platform') {
  const defs = AUTOMATIONS.filter((a) => a.scope === scope)
  return Promise.all(defs.map(async (d) => view(d, await effective(workspaceId, d.key))))
}

/** What the screens receive: the definition (with its field specs under "specs") and the current values under "params". */
export const view = (d: AutomationDef, e: Effective) => ({ key: d.key, scope: d.scope, label: d.label, description: d.description, defaults: d.defaults, specs: d.params, enabled: e.enabled, params: e.params, customised: e.customised })

const bad = (status: number, message: string) => Object.assign(new Error(message), { status })

/** Validates and stores new settings. Throws an error with a status and a message fit to show a person. */
export async function saveSettings(workspaceId: string, key: string, input: { enabled?: unknown; params?: unknown }, userId: string): Promise<Effective> {
  const def = definition(key)
  if (!def) throw bad(404, 'Unknown automation')
  const current = await effective(workspaceId, key)
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : current.enabled
  const params = { ...current.params }
  if (input.params !== undefined) {
    if (!input.params || typeof input.params !== 'object') throw bad(400, 'params must be an object')
    for (const [name, value] of Object.entries(input.params as Record<string, unknown>)) {
      const spec = def.params.find((p) => p.name === name)
      if (!spec) throw bad(400, `Unknown setting "${name}"`)
      if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max || (spec.integer && !Number.isInteger(value))) {
        throw bad(400, `${spec.label} must be ${spec.integer ? 'a whole number' : 'a number'} from ${spec.min} to ${spec.max}`)
      }
      params[name] = value
    }
  }
  const scopeId = def.scope === 'platform' ? PLATFORM : workspaceId
  const values = { enabled, params, updatedByUserId: userId, updatedAt: new Date() }
  await db.insert(automationSettings).values({ workspaceId: scopeId, key, ...values }).onConflictDoUpdate({ target: [automationSettings.workspaceId, automationSettings.key], set: values })
  return { key, enabled, params, customised: true }
}

export async function resetSettings(workspaceId: string, key: string) {
  const def = definition(key)
  if (!def) throw bad(404, 'Unknown automation')
  await db.delete(automationSettings).where(and(eq(automationSettings.workspaceId, def.scope === 'platform' ? PLATFORM : workspaceId), eq(automationSettings.key, key)))
}
