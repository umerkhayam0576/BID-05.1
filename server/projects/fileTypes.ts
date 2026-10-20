import { eq } from 'drizzle-orm'
import { db } from '../db'
import { projectSettings } from '../db/app-schema'

/** The file types one company accepts for deliverables, or undefined when it has not chosen its own (the standard list then applies). */
export async function companyAllowedExtensions(workspaceId: string): Promise<ReadonlySet<string> | undefined> {
  const [row] = await db.select({ list: projectSettings.allowedFileExtensions }).from(projectSettings).where(eq(projectSettings.workspaceId, workspaceId)).limit(1)
  const list = row?.list
  return Array.isArray(list) && list.length > 0 ? new Set(list as string[]) : undefined
}
