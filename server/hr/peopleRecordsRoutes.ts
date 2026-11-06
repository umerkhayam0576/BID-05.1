import { Router } from 'express'
import type { Request, Response } from 'express'
import { and, asc, desc, eq, notInArray, sql } from 'drizzle-orm'
import { pipeline } from 'node:stream/promises'
import { db } from '../db'
import { assertPermission, resolveAuthorizationContext } from '../auth/authorization'
import { recordAudit } from '../audit/auditLog'
import { employees, hrPeopleRecordFiles, hrPeopleRecords } from '../db/app-schema'
import { FileTooLargeError, InvalidFileError, maxFileBytes, mediaTypeForFileName, openStoredFile, removeStoredFile, safeFileName, storeFile } from '../projects/fileStorage'

export const peopleRecordsRoutes = Router()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TYPES = ['requisition', 'candidate', 'onboarding_task', 'probation', 'performance_review', 'training', 'certification', 'employment_document', 'equipment', 'hr_case'] as const
type RecordType = typeof TYPES[number]

const STATUSES: Record<RecordType, readonly string[]> = {
  requisition: ['open', 'on_hold', 'filled', 'cancelled'],
  candidate: ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected'],
  onboarding_task: ['pending', 'in_progress', 'completed', 'waived'],
  probation: ['scheduled', 'passed', 'extended', 'failed', 'completed'],
  performance_review: ['draft', 'scheduled', 'completed'],
  training: ['planned', 'in_progress', 'completed', 'cancelled'],
  certification: ['active', 'expired', 'revoked'],
  employment_document: ['current', 'expired', 'archived'],
  equipment: ['assigned', 'returned', 'lost'],
  hr_case: ['open', 'investigating', 'resolved', 'closed'],
}

const EMPLOYEE_TYPES = new Set<RecordType>(['onboarding_task', 'probation', 'performance_review', 'training', 'certification', 'employment_document', 'equipment', 'hr_case'])
const PRIVATE_TYPES = ['employment_document', 'hr_case']
const HR_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024
const DETAILS_KEYS: Record<RecordType, readonly string[]> = {
  requisition: ['department', 'employmentType', 'location', 'description'],
  candidate: ['email', 'phone', 'source', 'notes'],
  onboarding_task: ['ownerName', 'notes'],
  probation: ['reviewer', 'outcome', 'notes'],
  performance_review: ['reviewer', 'rating', 'goals', 'notes'],
  training: ['provider', 'hours', 'notes'],
  certification: ['issuer', 'credentialId', 'issuedOn', 'expiresOn', 'notes'],
  employment_document: ['documentType', 'reference', 'issuedOn', 'expiresOn', 'notes'],
  equipment: ['assetTag', 'serialNumber', 'assignedOn', 'dueOn', 'notes'],
  hr_case: ['category', 'priority', 'summary', 'resolution'],
}

class PeopleRecordError extends Error { constructor(public status: number, message: string) { super(message) } }

async function context(req: Request) {
  const raw = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : ''
  const workspaceId = raw.trim()
  if (!workspaceId) throw new PeopleRecordError(400, 'workspaceId is required')
  if (!UUID.test(workspaceId)) throw new PeopleRecordError(403, 'Active workspace membership required')
  return { workspaceId, ctx: await resolveAuthorizationContext(req, workspaceId) }
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof PeopleRecordError) return res.status(error.status).json({ error: error.message })
  if (error instanceof Error && error.message === 'Authentication required') return res.status(401).json({ error: error.message })
  if (error instanceof Error && (error.message.startsWith('Permission denied') || error.message === 'Active workspace membership required')) return res.status(403).json({ error: error.message })
  console.error('[hr-records]', fallback, error instanceof Error ? error.message : error)
  return res.status(500).json({ error: fallback })
}

function recordType(value: unknown): RecordType {
  if (typeof value !== 'string' || !TYPES.includes(value as RecordType)) throw new PeopleRecordError(400, 'Invalid HR record type')
  return value as RecordType
}

function statusFor(type: RecordType, value: unknown, fallback?: string): string {
  const status = typeof value === 'string' ? value.trim() : fallback ?? ''
  if (!STATUSES[type].includes(status)) throw new PeopleRecordError(400, `Invalid status for ${type.replaceAll('_', ' ')}`)
  return status
}

function validDate(value: unknown, label: string): string | null {
  if (value == null || value === '') return null
  const date = typeof value === 'string' ? value.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new PeopleRecordError(400, `${label} must be a valid YYYY-MM-DD date`)
  return date
}

function detailsFor(type: RecordType, value: unknown): Record<string, string | number | boolean> {
  if (value == null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new PeopleRecordError(400, 'details must be an object')
  const input = value as Record<string, unknown>
  const output: Record<string, string | number | boolean> = {}
  for (const [key, item] of Object.entries(input)) {
    if (!DETAILS_KEYS[type].includes(key)) throw new PeopleRecordError(400, `Unsupported ${type.replaceAll('_', ' ')} detail: ${key}`)
    if (typeof item === 'string') {
      const text = item.trim()
      if (text.length > 2000) throw new PeopleRecordError(400, `${key} is too long`)
      if (text) output[key] = text
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      output[key] = item
    } else if (item != null) {
      throw new PeopleRecordError(400, `${key} must be text, a number, or a boolean`)
    }
  }
  return output
}

function recordId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!UUID.test(id)) throw new PeopleRecordError(404, 'HR record not found')
  return id
}

async function employeeName(workspaceId: string, employeeId: string | null) {
  if (!employeeId) return null
  const [employee] = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.id, employeeId), eq(employees.workspaceId, workspaceId))).limit(1)
  if (!employee) throw new PeopleRecordError(404, 'Employee record not found')
  return employee
}

peopleRecordsRoutes.get('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.view')
    const kind = typeof req.query.kind === 'string' && req.query.kind ? recordType(req.query.kind) : null
    if ((kind === 'hr_case' || kind === 'employment_document') && !ctx.permissions.includes('hr.employees.manage')) {
      throw new PeopleRecordError(403, 'Permission denied: hr.employees.manage')
    }
    const filters = [eq(hrPeopleRecords.workspaceId, workspaceId)]
    if (kind) filters.push(eq(hrPeopleRecords.recordType, kind))
    else if (!ctx.permissions.includes('hr.employees.manage')) filters.push(notInArray(hrPeopleRecords.recordType, PRIVATE_TYPES))
    if (typeof req.query.employeeId === 'string' && req.query.employeeId) filters.push(eq(hrPeopleRecords.employeeId, recordId(req.query.employeeId)))
    const rows = await db.select({
      record: hrPeopleRecords,
      employeeName: employees.name,
    }).from(hrPeopleRecords)
      .leftJoin(employees, and(eq(employees.id, hrPeopleRecords.employeeId), eq(employees.workspaceId, hrPeopleRecords.workspaceId)))
      .where(and(...filters)).orderBy(asc(hrPeopleRecords.dueDate), desc(hrPeopleRecords.createdAt)).limit(500)
    const fileRows = ctx.permissions.includes('hr.employees.manage')
      ? await db.select({
        id: hrPeopleRecordFiles.id,
        recordId: hrPeopleRecordFiles.recordId,
        versionNumber: hrPeopleRecordFiles.versionNumber,
        fileName: hrPeopleRecordFiles.fileName,
        mimeType: hrPeopleRecordFiles.mimeType,
        fileSize: hrPeopleRecordFiles.fileSize,
        createdAt: hrPeopleRecordFiles.createdAt,
      }).from(hrPeopleRecordFiles).where(eq(hrPeopleRecordFiles.workspaceId, workspaceId)).orderBy(desc(hrPeopleRecordFiles.versionNumber))
      : []
    const filesByRecord = new Map<string, typeof fileRows>()
    for (const file of fileRows) filesByRecord.set(file.recordId, [...(filesByRecord.get(file.recordId) ?? []), file])
    return res.json({
      canManage: ctx.permissions.includes('hr.employees.manage'),
      records: rows.map((row: { record: typeof hrPeopleRecords.$inferSelect; employeeName: string | null }) => ({
        ...row.record,
        employeeName: row.employeeName,
        files: filesByRecord.get(row.record.id) ?? [],
      })),
    })
  } catch (error) { return fail(res, error, 'Could not load HR records') }
})

peopleRecordsRoutes.post('/', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const type = recordType(req.body?.recordType)
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : ''
    if (!title || title.length > 160) throw new PeopleRecordError(400, 'title must be between 1 and 160 characters')
    const employeeId = req.body?.employeeId == null || req.body.employeeId === '' ? null : recordId(req.body.employeeId)
    if (EMPLOYEE_TYPES.has(type) && !employeeId) throw new PeopleRecordError(400, 'Choose an employee for this record')
    if (employeeId) await employeeName(workspaceId, employeeId)
    const parentId = req.body?.parentId == null || req.body.parentId === '' ? null : recordId(req.body.parentId)
    if (type === 'candidate' && !parentId) throw new PeopleRecordError(400, 'Choose the hiring requisition for this candidate')
    if (parentId && type !== 'candidate') throw new PeopleRecordError(400, 'Only candidates can be linked to a requisition')
    if (parentId) {
      const [parent] = await db.select({ recordType: hrPeopleRecords.recordType }).from(hrPeopleRecords).where(and(eq(hrPeopleRecords.id, parentId), eq(hrPeopleRecords.workspaceId, workspaceId))).limit(1)
      if (!parent || (type === 'candidate' && parent.recordType !== 'requisition')) throw new PeopleRecordError(400, 'The selected parent record is not valid')
    }
    const status = statusFor(type, req.body?.status, type === 'requisition' ? 'open' : type === 'candidate' ? 'applied' : type === 'onboarding_task' ? 'pending' : type === 'training' ? 'planned' : type === 'certification' ? 'active' : type === 'employment_document' ? 'current' : type === 'equipment' ? 'assigned' : type === 'hr_case' ? 'open' : 'scheduled')
    const [created] = await db.insert(hrPeopleRecords).values({
      workspaceId, employeeId, parentId, recordType: type, title, status, dueDate: validDate(req.body?.dueDate, 'dueDate'),
      details: detailsFor(type, req.body?.details), createdByUserId: ctx.userId, updatedByUserId: ctx.userId,
    }).returning()
    await recordAudit(req, { workspaceId, action: 'hr.record_created', entityType: type, entityId: created.id, after: { title, status, employeeId } })
    return res.status(201).json(created)
  } catch (error) { return fail(res, error, 'Could not create HR record') }
})

peopleRecordsRoutes.patch('/:id', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const id = recordId(req.params.id)
    const [existing] = await db.select().from(hrPeopleRecords).where(and(eq(hrPeopleRecords.workspaceId, workspaceId), eq(hrPeopleRecords.id, id))).limit(1)
    if (!existing) throw new PeopleRecordError(404, 'HR record not found')
    const updates: Partial<typeof hrPeopleRecords.$inferInsert> = { updatedAt: new Date(), updatedByUserId: ctx.userId }
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'title')) {
      const title = typeof req.body.title === 'string' ? req.body.title.trim() : ''
      if (!title || title.length > 160) throw new PeopleRecordError(400, 'title must be between 1 and 160 characters')
      updates.title = title
    }
    const type = recordType(existing.recordType)
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'status')) updates.status = statusFor(type, req.body.status)
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'dueDate')) updates.dueDate = validDate(req.body.dueDate, 'dueDate')
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'details')) updates.details = detailsFor(type, req.body.details)
    if (Object.keys(updates).length === 2) throw new PeopleRecordError(400, 'Provide a field to update')
    const [updated] = await db.update(hrPeopleRecords).set(updates).where(and(eq(hrPeopleRecords.id, id), eq(hrPeopleRecords.workspaceId, workspaceId))).returning()
    await recordAudit(req, { workspaceId, action: 'hr.record_updated', entityType: type, entityId: id, before: { title: existing.title, status: existing.status }, after: { title: updated.title, status: updated.status } })
    return res.json(updated)
  } catch (error) { return fail(res, error, 'Could not update HR record') }
})

peopleRecordsRoutes.post('/:id/files', async (req, res) => {
  let stored: Awaited<ReturnType<typeof storeFile>> | null = null
  let committed = false
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const id = recordId(req.params.id)
    const [record] = await db.select().from(hrPeopleRecords).where(and(eq(hrPeopleRecords.id, id), eq(hrPeopleRecords.workspaceId, workspaceId))).limit(1)
    if (!record || record.recordType !== 'employment_document') throw new PeopleRecordError(404, 'Employment document not found')
    if (!req.is('application/octet-stream')) throw new PeopleRecordError(415, 'Upload the file as application/octet-stream')
    let fileName: string
    try {
      fileName = safeFileName(decodeURIComponent(String(req.header('x-file-name') ?? '')))
    } catch (error) {
      if (error instanceof InvalidFileError || error instanceof URIError) throw new PeopleRecordError(400, error.message)
      throw error
    }
    const limit = Math.min(maxFileBytes(), HR_DOCUMENT_MAX_BYTES)
    const length = req.header('content-length')
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) throw new PeopleRecordError(413, 'File exceeds the 25 MB employment-document limit')
    try {
      stored = await storeFile(workspaceId, req, limit)
    } catch (error) {
      if (error instanceof FileTooLargeError) throw new PeopleRecordError(413, 'File exceeds the 25 MB employment-document limit')
      if (error instanceof InvalidFileError) throw new PeopleRecordError(400, error.message)
      throw error
    }
    const created = await db.transaction(async (tx: typeof db) => {
      const [{ versionNumber }] = await tx.select({ versionNumber: sql<number>`coalesce(max(${hrPeopleRecordFiles.versionNumber}), 0)::int + 1` })
        .from(hrPeopleRecordFiles).where(and(eq(hrPeopleRecordFiles.workspaceId, workspaceId), eq(hrPeopleRecordFiles.recordId, id)))
      const [file] = await tx.insert(hrPeopleRecordFiles).values({
        workspaceId, recordId: id, versionNumber, filePath: stored!.storageRef, fileName,
        mimeType: mediaTypeForFileName(fileName), fileSize: stored!.sizeBytes, sha256: stored!.sha256,
        uploadedByUserId: ctx.userId,
      }).returning()
      return file
    })
    committed = true
    await recordAudit(req, { workspaceId, action: 'hr.employment_document.version_uploaded', entityType: 'employment_document', entityId: id, after: { version: created.versionNumber, fileName, fileSize: stored.sizeBytes, sha256: stored.sha256 } })
    return res.status(201).json({ file: { id: created.id, versionNumber: created.versionNumber, fileName, fileSize: created.fileSize, createdAt: created.createdAt } })
  } catch (error) {
    if (stored && !committed) {
      try { await removeStoredFile(stored.storageRef) } catch (cleanup) { console.error('[hr-records] could not remove an unsaved file', cleanup instanceof Error ? cleanup.message : cleanup) }
    }
    return fail(res, error, 'Could not upload the employment document')
  }
})

peopleRecordsRoutes.get('/:id/files/:fileId/download', async (req, res) => {
  try {
    const { workspaceId, ctx } = await context(req)
    assertPermission(ctx, 'hr.employees.manage')
    const id = recordId(req.params.id)
    const fileId = recordId(req.params.fileId)
    const [file] = await db.select().from(hrPeopleRecordFiles).where(and(
      eq(hrPeopleRecordFiles.id, fileId),
      eq(hrPeopleRecordFiles.recordId, id),
      eq(hrPeopleRecordFiles.workspaceId, workspaceId),
    )).limit(1)
    if (!file) throw new PeopleRecordError(404, 'Employment document file not found')
    const stream = await openStoredFile(file.filePath)
    const name = encodeURIComponent(file.fileName).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.fileSize),
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${name}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    await recordAudit(req, { workspaceId, action: 'hr.employment_document.downloaded', entityType: 'employment_document', entityId: id, after: { fileId, version: file.versionNumber } })
    await pipeline(stream, res)
  } catch (error) {
    if (res.headersSent) return res.destroy(error instanceof Error ? error : undefined)
    return fail(res, error, 'Could not download the employment document')
  }
})
