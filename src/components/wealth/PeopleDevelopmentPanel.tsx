import React, { useEffect, useState } from 'react'

type RecordKind =
  | 'requisition'
  | 'candidate'
  | 'onboarding_task'
  | 'probation'
  | 'performance_review'
  | 'training'
  | 'certification'
  | 'employment_document'
  | 'equipment'
  | 'hr_case'

interface Employee {
  id: string
  name: string
  status: string
}

interface RecordFile {
  id: string
  recordId: string
  versionNumber: number
  fileName: string
  mimeType: string
  fileSize: number
  createdAt: string
}

interface PeopleRecord {
  id: string
  recordType: RecordKind
  employeeId: string | null
  employeeName: string | null
  parentId: string | null
  title: string
  status: string
  dueDate: string | null
  details: Record<string, string | number | boolean>
  files: RecordFile[]
}

const TYPES: Array<{ id: RecordKind; label: string; employee: boolean }> = [
  { id: 'requisition', label: 'Hiring requisition', employee: false },
  { id: 'candidate', label: 'Candidate', employee: false },
  { id: 'onboarding_task', label: 'Onboarding task', employee: true },
  { id: 'probation', label: 'Probation', employee: true },
  { id: 'performance_review', label: 'Performance review', employee: true },
  { id: 'training', label: 'Training', employee: true },
  { id: 'certification', label: 'Certification', employee: true },
  { id: 'employment_document', label: 'Employment document', employee: true },
  { id: 'equipment', label: 'Equipment', employee: true },
  { id: 'hr_case', label: 'HR case', employee: true },
]

const STATUSES: Record<RecordKind, string[]> = {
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

const DEFAULT_STATUS: Record<RecordKind, string> = {
  requisition: 'open',
  candidate: 'applied',
  onboarding_task: 'pending',
  probation: 'scheduled',
  performance_review: 'scheduled',
  training: 'planned',
  certification: 'active',
  employment_document: 'current',
  equipment: 'assigned',
  hr_case: 'open',
}

const DETAIL_FIELD: Record<RecordKind, { key: string; label: string }> = {
  requisition: { key: 'description', label: 'Role description' },
  candidate: { key: 'notes', label: 'Candidate notes' },
  onboarding_task: { key: 'notes', label: 'Task notes' },
  probation: { key: 'notes', label: 'Review notes' },
  performance_review: { key: 'notes', label: 'Review notes' },
  training: { key: 'notes', label: 'Training notes' },
  certification: { key: 'issuer', label: 'Issuing organization' },
  employment_document: { key: 'documentType', label: 'Document type' },
  equipment: { key: 'assetTag', label: 'Asset tag' },
  hr_case: { key: 'summary', label: 'Case summary' },
}

function responseError(payload: unknown): string | null {
  return typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string'
    ? payload.error
    : null
}

function humanize(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase())
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface PeopleDevelopmentPanelProps {
  workspaceId: string
}

export const PeopleDevelopmentPanel: React.FC<PeopleDevelopmentPanelProps> = ({ workspaceId }) => {
  const [records, setRecords] = useState<PeopleRecord[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<RecordKind>('requisition')
  const [title, setTitle] = useState('')
  const [employeeId, setEmployeeId] = useState('')
  const [parentId, setParentId] = useState('')
  const [status, setStatus] = useState(DEFAULT_STATUS.requisition)
  const [dueDate, setDueDate] = useState('')
  const [detail, setDetail] = useState('')

  const load = async () => {
    if (!workspaceId) {
      setRecords([])
      setEmployees([])
      setError('Select a company workspace to manage HR records.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [recordResponse, employeeResponse] = await Promise.all([
        fetch(`/api/workspace/hr/records?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' }),
        fetch(`/api/workspace/employees?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'include' }),
      ])
      const [recordPayload, employeePayload] = await Promise.all([recordResponse.json(), employeeResponse.json()])
      if (!recordResponse.ok) throw new Error(responseError(recordPayload) || 'Unable to load HR records.')
      if (!employeeResponse.ok) throw new Error(responseError(employeePayload) || 'Unable to load employees.')
      if (!Array.isArray(recordPayload.records) || !Array.isArray(employeePayload.employees)) {
        throw new Error('The HR records response was invalid.')
      }
      setRecords(recordPayload.records)
      setEmployees(employeePayload.employees)
      setCanManage(recordPayload.canManage === true)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load HR records.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [workspaceId])
  useEffect(() => {
    setStatus(DEFAULT_STATUS[kind])
    setParentId('')
    setDetail('')
  }, [kind])

  const changeKind = (value: string) => {
    if (TYPES.some((item) => item.id === value)) setKind(value as RecordKind)
  }

  const saveRecord = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!workspaceId) return
    setSaving(true)
    setError(null)
    const field = DETAIL_FIELD[kind]
    try {
      const response = await fetch('/api/workspace/hr/records', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          recordType: kind,
          title: title.trim(),
          employeeId: TYPES.find((item) => item.id === kind)?.employee ? employeeId : undefined,
          parentId: kind === 'candidate' ? parentId : undefined,
          status,
          dueDate: dueDate || null,
          details: detail.trim() ? { [field.key]: detail.trim() } : {},
        }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(responseError(payload) || 'Unable to save HR record.')
      setTitle('')
      setDueDate('')
      setDetail('')
      await load()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save HR record.')
    } finally {
      setSaving(false)
    }
  }

  const updateStatus = async (record: PeopleRecord, nextStatus: string) => {
    setBusyId(record.id)
    setError(null)
    try {
      const response = await fetch(`/api/workspace/hr/records/${encodeURIComponent(record.id)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(responseError(payload) || 'Unable to update HR record.')
      await load()
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Unable to update HR record.')
    } finally {
      setBusyId(null)
    }
  }

  const uploadDocument = async (record: PeopleRecord, file: File | undefined) => {
    if (!file) return
    setBusyId(record.id)
    setError(null)
    try {
      const response = await fetch(`/api/workspace/hr/records/${encodeURIComponent(record.id)}/files?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
        },
        body: file,
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(responseError(payload) || 'Unable to upload the employment document.')
      await load()
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Unable to upload the employment document.')
    } finally {
      setBusyId(null)
    }
  }

  const activeEmployees = employees.filter((employee) => employee.status === 'active')
  const requisitions = records.filter((record) => record.recordType === 'requisition')
  const groupedRecords = TYPES.map((type) => ({
    ...type,
    records: records.filter((record) => record.recordType === type.id),
  }))

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-[#dae2fd]">Recruitment &amp; employee development</h2>
        <p className="text-xs text-[#bbcabf] mt-1">Track hiring, onboarding, probation, reviews, training, certifications, documents, equipment and HR cases.</p>
      </div>

      {error && <div role="alert" className="rounded border border-red-500/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</div>}

      {canManage && (
        <form onSubmit={saveRecord} className="rounded-lg border border-[#222a3d] bg-[#131b2e] p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            <label className="text-xs text-[#bbcabf]">
              Record type
              <select value={kind} onChange={(event) => changeKind(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                {TYPES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label className="text-xs text-[#bbcabf]">
              Title
              <input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
            </label>
            {TYPES.find((item) => item.id === kind)?.employee && (
              <label className="text-xs text-[#bbcabf]">
                Employee
                <select required value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                  <option value="">Choose an employee</option>
                  {activeEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
                </select>
              </label>
            )}
            {kind === 'candidate' && (
              <label className="text-xs text-[#bbcabf]">
                Hiring requisition
                <select required value={parentId} onChange={(event) => setParentId(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                  <option value="">Choose a requisition</option>
                  {requisitions.map((record) => <option key={record.id} value={record.id}>{record.title}</option>)}
                </select>
              </label>
            )}
            <label className="text-xs text-[#bbcabf]">
              Status
              <select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]">
                {STATUSES[kind].map((item) => <option key={item} value={item}>{humanize(item)}</option>)}
              </select>
            </label>
            <label className="text-xs text-[#bbcabf]">
              Due or review date
              <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
            </label>
            <label className="text-xs text-[#bbcabf] md:col-span-2 xl:col-span-3">
              {DETAIL_FIELD[kind].label}
              <textarea rows={2} value={detail} onChange={(event) => setDetail(event.target.value)} className="mt-1 w-full rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-sm text-[#dae2fd]" />
            </label>
          </div>
          <div className="flex justify-end">
            <button disabled={saving} className="rounded bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#003824] disabled:opacity-50">{saving ? 'Saving…' : 'Add HR record'}</button>
          </div>
        </form>
      )}

      {loading ? <p className="text-sm text-[#bbcabf]">Loading HR records…</p> : (
        <div className="space-y-5">
          {groupedRecords.map((group) => (
            <section key={group.id} className="rounded-lg border border-[#222a3d] bg-[#131b2e]">
              <div className="flex items-center justify-between border-b border-[#222a3d] px-4 py-3">
                <h3 className="text-sm font-bold text-[#dae2fd]">{group.label}</h3>
                <span className="font-mono text-xs text-[#bbcabf]">{group.records.length}</span>
              </div>
              {group.records.length === 0 ? <p className="px-4 py-4 text-xs text-[#bbcabf]">No {group.label.toLowerCase()} records yet.</p> : (
                <div className="divide-y divide-[#222a3d]">
                  {group.records.map((record) => (
                    <article key={record.id} className="space-y-3 px-4 py-4">
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-[#dae2fd]">{record.title}</h4>
                          <p className="mt-1 text-xs text-[#bbcabf]">
                            {record.employeeName ? `${record.employeeName} · ` : ''}
                            {record.dueDate ? `Due ${record.dueDate} · ` : ''}
                            {humanize(record.status)}
                          </p>
                          {record.parentId && <p className="mt-1 text-xs text-[#bbcabf]">Linked to a hiring requisition</p>}
                          {Object.entries(record.details ?? {}).map(([key, value]) => (
                            <p key={key} className="mt-2 whitespace-pre-wrap text-xs text-[#bbcabf]">{humanize(key)}: {String(value)}</p>
                          ))}
                        </div>
                        {canManage && (
                          <select aria-label={`Update ${record.title} status`} disabled={busyId === record.id} value={record.status} onChange={(event) => void updateStatus(record, event.target.value)} className="rounded border border-[#34405a] bg-[#0b1326] px-3 py-2 text-xs text-[#dae2fd]">
                            {STATUSES[record.recordType].map((item) => <option key={item} value={item}>{humanize(item)}</option>)}
                          </select>
                        )}
                      </div>
                      {record.recordType === 'employment_document' && (
                        <div className="flex flex-col gap-2 border-t border-[#222a3d] pt-3">
                          {record.files.map((file) => (
                            <div key={file.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="text-[#bbcabf]">{file.fileName} · v{file.versionNumber} · {formatBytes(file.fileSize)}</span>
                              <a className="text-[#adc6ff] hover:underline" href={`/api/workspace/hr/records/${encodeURIComponent(record.id)}/files/${encodeURIComponent(file.id)}/download?workspaceId=${encodeURIComponent(workspaceId)}`}>Download</a>
                            </div>
                          ))}
                          {canManage && (
                            <label className="w-fit cursor-pointer rounded border border-[#34405a] px-3 py-2 text-xs text-[#adc6ff] hover:bg-[#0b1326]">
                              {busyId === record.id ? 'Uploading…' : 'Upload document version'}
                              <input type="file" className="hidden" disabled={busyId === record.id} onChange={(event) => {
                                void uploadDocument(record, event.target.files?.[0])
                                event.currentTarget.value = ''
                              }} />
                            </label>
                          )}
                          {!canManage && record.files.length === 0 && <p className="text-xs text-[#bbcabf]">No file versions are available.</p>}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </section>
  )
}
