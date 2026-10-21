/** Small checks shared by the phone's forms, so a mistake is caught before it is sent and the message is in plain words. */
export const isDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}
export const isMoney = (v: string) => /^\d{1,12}(\.\d{1,2})?$/.test(v)

/** Why a project form cannot be sent yet, or null when it can. Empty dates and budget are fine; they are optional. */
export function projectProblem(f: { name: string; startDate?: string; dueDate?: string; budget?: string }): string | null {
  if (!f.name.trim()) return 'Give the project a name.'
  if (f.startDate && !isDate(f.startDate)) return 'The start date must look like 2026-12-31.'
  if (f.dueDate && !isDate(f.dueDate)) return 'The due date must look like 2026-12-31.'
  if (f.startDate && f.dueDate && f.dueDate < f.startDate) return 'The due date cannot be before the start date.'
  if (f.budget && !isMoney(f.budget)) return 'The budget must be a number such as 5000 or 5000.50.'
  return null
}

/** A file name that is safe to send in a header: no folders, no odd characters, and it keeps its ending. */
export function safeUploadName(name: string, fallback = 'file'): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').trim().slice(0, 120)
  return cleaned || fallback
}
