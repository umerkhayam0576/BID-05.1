/** Calls /api/projects for one workspace. Throws an Error carrying the server's message. */
export async function projectsApi<T>(workspaceId: string, path: string, init: { method?: string; body?: Record<string, unknown> } = {}): Promise<T> {
  const method = init.method ?? 'GET'
  const separator = path.includes('?') ? '&' : '?'
  const url = method === 'GET' || method === 'DELETE'
    ? `/api/projects${path}${separator}workspaceId=${encodeURIComponent(workspaceId)}`
    : `/api/projects${path}`
  const response = await fetch(url, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method === 'POST' || method === 'PATCH' || method === 'PUT' ? { 'Content-Type': 'application/json' } : {}) },
    body: method === 'POST' || method === 'PATCH' || method === 'PUT' ? JSON.stringify({ workspaceId, ...(init.body ?? {}) }) : undefined,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error((payload && typeof payload.error === 'string' && payload.error) || `Request failed (${response.status})`)
  return payload as T
}

export function uploadProjectFile(
  workspaceId: string,
  deliverableId: string,
  file: File,
  note: string,
  onProgress: (percent: number) => void,
): Promise<{ version: number; fileSizeBytes: number; sha256: string }> {
  const query = new URLSearchParams({ workspaceId })
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `/api/projects/deliverables/${encodeURIComponent(deliverableId)}/versions?${query}`)
    request.withCredentials = true
    request.setRequestHeader('Accept', 'application/json')
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    request.setRequestHeader('X-File-Name', encodeURIComponent(file.name))
    request.setRequestHeader('X-File-Note', encodeURIComponent(note))
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100))
    }
    request.onerror = () => reject(new Error('Upload failed because the network connection was interrupted'))
    request.onabort = () => reject(new Error('Upload was cancelled'))
    request.onload = () => {
      let payload: unknown
      try { payload = JSON.parse(request.responseText) } catch { payload = null }
      if (request.status < 200 || request.status >= 300) {
        const error = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : `Upload failed (${request.status})`
        reject(new Error(error))
        return
      }
      resolve(payload as { version: number; fileSizeBytes: number; sha256: string })
    }
    request.send(file)
  })
}

export function projectFileUrl(workspaceId: string, deliverableId: string, version: number): string {
  const query = new URLSearchParams({ workspaceId })
  return `/api/projects/deliverables/${encodeURIComponent(deliverableId)}/versions/${version}/download?${query}`
}

export const statusLabel = (status: string): string => status.replace(/_/g, ' ')

export const statusTone: Record<string, string> = {
  planning: 'bg-[#334155] text-[#cbd5e1]', active: 'bg-[#7db2ff]/15 text-[#7db2ff]', on_hold: 'bg-[#f0b44d]/15 text-[#f0b44d]', completed: 'bg-[#4edea3]/15 text-[#4edea3]', cancelled: 'bg-red-500/15 text-red-300',
  todo: 'bg-[#334155] text-[#cbd5e1]', in_progress: 'bg-[#7db2ff]/15 text-[#7db2ff]', in_review: 'bg-[#f0b44d]/15 text-[#f0b44d]', changes_requested: 'bg-red-500/15 text-red-300', done: 'bg-[#4edea3]/15 text-[#4edea3]',
  draft: 'bg-[#334155] text-[#cbd5e1]', internal_review: 'bg-[#f0b44d]/15 text-[#f0b44d]', approved_for_submission: 'bg-[#7db2ff]/15 text-[#7db2ff]', submitted: 'bg-[#c084fc]/15 text-[#d8aaff]', revision_requested: 'bg-red-500/15 text-red-300', accepted: 'bg-[#4edea3]/15 text-[#4edea3]', archived: 'bg-[#334155] text-[#86948a]',
}

export const when = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')
