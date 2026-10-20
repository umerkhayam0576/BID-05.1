import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { projectDeliverables, projectTasks, projectTemplates, projects, serviceCategories, services } from '../db/app-schema'

/**
 * The service catalog and project templates. Prices are internal defaults. A template is a list of tasks and deliverables with a day
 * offset from the project's start; applying it COPIES those items into a project (it is not a live link), so editing a template later
 * never changes work already created.
 */

export class CatalogError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const PRICING_UNITS = ['fixed', 'hour', 'day', 'item', 'unit'] as const
export const MAX_TEMPLATE_ITEMS = 100
const PRIORITIES = ['low', 'normal', 'high', 'urgent']

export const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export function price(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) throw new CatalogError(400, 'defaultPrice must be zero or more with at most two decimals')
  return Number(raw).toFixed(2)
}

export interface TemplateTask { title: string; description: string | null; offsetDays: number; estimatedHours: string | null; priority: string }
export interface TemplateDeliverable { title: string; description: string | null; offsetDays: number }

const offset = (value: unknown, label: string): number => {
  const n = value === undefined || value === '' ? 0 : Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 3650) throw new CatalogError(400, `${label}: the day offset must be a whole number from 0 to 3650`)
  return n
}

/** Checks and cleans the task list of a template. Anything wrong is refused with the position of the item, never half-saved. */
export function cleanTasks(input: unknown): TemplateTask[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw new CatalogError(400, 'tasks must be a list')
  if (input.length > MAX_TEMPLATE_ITEMS) throw new CatalogError(400, `A template can have at most ${MAX_TEMPLATE_ITEMS} tasks`)
  return input.map((raw, index) => {
    const label = `Task ${index + 1}`
    const item = (raw ?? {}) as Record<string, unknown>
    const title = text(item.title, 200)
    if (!title) throw new CatalogError(400, `${label} needs a title`)
    const hours = item.estimatedHours === undefined || item.estimatedHours === null || item.estimatedHours === '' ? null : Number(item.estimatedHours)
    if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 100000)) throw new CatalogError(400, `${label}: estimated hours must be zero or more`)
    const priority = typeof item.priority === 'string' && PRIORITIES.includes(item.priority) ? item.priority : 'normal'
    return { title, description: text(item.description, 2000) || null, offsetDays: offset(item.offsetDays, label), estimatedHours: hours === null ? null : hours.toFixed(2), priority }
  })
}

export function cleanDeliverables(input: unknown): TemplateDeliverable[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw new CatalogError(400, 'deliverables must be a list')
  if (input.length > MAX_TEMPLATE_ITEMS) throw new CatalogError(400, `A template can have at most ${MAX_TEMPLATE_ITEMS} deliverables`)
  return input.map((raw, index) => {
    const label = `Deliverable ${index + 1}`
    const item = (raw ?? {}) as Record<string, unknown>
    const title = text(item.title, 200)
    if (!title) throw new CatalogError(400, `${label} needs a title`)
    return { title, description: text(item.description, 2000) || null, offsetDays: offset(item.offsetDays, label) }
  })
}

const addDays = (date: string, days: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10)

/**
 * Copies a template's tasks and deliverables into a project, with due dates counted from `startDate`. All or nothing. The project records
 * which templates were applied, and a template is not applied to the same project twice unless the caller says so on purpose.
 */
export async function applyTemplate(input: { workspaceId: string; projectId: string; templateId: string; startDate: string; createdByUserId: string; allowRepeat: boolean }) {
  return db.transaction(async (tx: any) => {
    const [template] = await tx.select().from(projectTemplates).where(and(eq(projectTemplates.id, input.templateId), eq(projectTemplates.workspaceId, input.workspaceId))).limit(1)
    if (!template) throw new CatalogError(404, 'Template not found')
    if (template.status !== 'active') throw new CatalogError(409, 'An archived template cannot be applied')
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, input.workspaceId))).for('update').limit(1)
    if (!project) throw new CatalogError(404, 'Project not found')
    if (['completed', 'cancelled'].includes(project.status)) throw new CatalogError(409, `A ${project.status} project cannot take new work`)
    const metadata = (project.metadata ?? {}) as { appliedTemplates?: Array<{ templateId: string; name: string; appliedAt: string }> }
    const applied = metadata.appliedTemplates ?? []
    if (!input.allowRepeat && applied.some((a) => a.templateId === template.id)) {
      throw new CatalogError(409, `The template "${template.name}" was already applied to this project. Apply it again only if you want a second copy of its work.`)
    }
    const tasks = template.tasks as TemplateTask[]
    const deliverables = template.deliverables as TemplateDeliverable[]
    if (tasks.length + deliverables.length === 0) throw new CatalogError(409, 'This template has no tasks or deliverables to apply')
    for (const task of tasks) {
      await tx.insert(projectTasks).values({ workspaceId: input.workspaceId, projectId: project.id, title: task.title, description: task.description, priority: task.priority, dueDate: addDays(input.startDate, task.offsetDays), estimatedHours: task.estimatedHours, createdByUserId: input.createdByUserId })
    }
    for (const deliverable of deliverables) {
      await tx.insert(projectDeliverables).values({ workspaceId: input.workspaceId, projectId: project.id, title: deliverable.title, description: deliverable.description, dueDate: addDays(input.startDate, deliverable.offsetDays), createdByUserId: input.createdByUserId })
    }
    await tx.update(projects).set({ metadata: { ...metadata, appliedTemplates: [...applied, { templateId: template.id, name: template.name, appliedAt: new Date().toISOString() }] }, updatedAt: new Date() }).where(eq(projects.id, project.id))
    return { tasks: tasks.length, deliverables: deliverables.length, templateName: template.name as string, projectName: project.name as string }
  })
}

/** The category must belong to the same company and still be active. */
export async function checkCategory(workspaceId: string, categoryId: string | null): Promise<string | null> {
  if (!categoryId) return null
  const [category] = await db.select().from(serviceCategories).where(and(eq(serviceCategories.id, categoryId), eq(serviceCategories.workspaceId, workspaceId))).limit(1)
  if (!category) throw new CatalogError(400, 'That category is not part of this company')
  if (category.status !== 'active') throw new CatalogError(400, 'That category is archived')
  return category.id
}

export async function checkService(workspaceId: string, serviceId: string | null): Promise<string | null> {
  if (!serviceId) return null
  const [service] = await db.select().from(services).where(and(eq(services.id, serviceId), eq(services.workspaceId, workspaceId))).limit(1)
  if (!service) throw new CatalogError(400, 'That service is not part of this company')
  return service.id
}
