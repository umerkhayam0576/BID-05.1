import * as DocumentPicker from 'expo-document-picker'
import { useState } from 'react'
import { isDate, projectProblem, safeUploadName } from '../core/validate'
import { useAuth } from '../state/auth'
import { Body, Button, Card, Field, Heading, Notice, Row } from '../ui'

const STATUSES: Array<[string, string]> = [['planning', 'Planning'], ['on_hold', 'On hold'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]

/** What a project manager can do from the phone: rename, change the due date or status, add tasks and deliverables. */
export function ProjectManage({ workspaceId, project, onChanged }: { workspaceId: string; project: { id: string; name: string; status: string; dueDate: string | null }; onChanged: () => Promise<void> }) {
  const { api } = useAuth()
  const [name, setName] = useState(project.name)
  const [due, setDue] = useState(project.dueDate ?? '')
  const [taskTitle, setTaskTitle] = useState('')
  const [taskDue, setTaskDue] = useState('')
  const [delTitle, setDelTitle] = useState('')
  const [delDue, setDelDue] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const closed = project.status === 'completed' || project.status === 'cancelled'

  const run = async (key: string, work: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(key); setError(null); setMessage(null)
    try { await work(); after?.(); setMessage(done); await onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work') } finally { setBusy(null) }
  }
  const patch = (body: Record<string, unknown>) => api.request(`/api/projects/${project.id}`, { method: 'PATCH', body: { workspaceId, ...body } })
  const saveProblem = projectProblem({ name, dueDate: due })
  const changed = name.trim() !== project.name || due !== (project.dueDate ?? '')
  const optionalDateOk = (v: string) => !v || isDate(v)

  return (
    <Card>
      <Heading>Manage this project</Heading>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {closed ? <Body muted small>This project is {project.status}, so it can no longer be changed.</Body> : (
        <>
          <Field label="Project name" value={name} onChangeText={setName} />
          <Field label="Due date" placeholder="2027-02-15" value={due} onChangeText={setDue} autoCapitalize="none" />
          <Button title="Save changes" busy={busy === 'save'} disabled={!changed || !!saveProblem} onPress={() => void run('save', () => patch({ name: name.trim(), dueDate: due || null }), 'Project saved.')} />
          {changed && saveProblem ? <Body muted small>{saveProblem}</Body> : null}
          <Heading>Status</Heading>
          <Row style={{ flexWrap: 'wrap' }}>
            {STATUSES.filter(([s]) => s !== project.status).map(([s, label]) => (
              <Button key={s} title={`Mark ${label.toLowerCase()}`} kind={s === 'cancelled' ? 'danger' : 'secondary'} busy={busy === s} onPress={() => void run(s, () => patch({ status: s }), `Project is now ${label.toLowerCase()}.`)} />
            ))}
          </Row>
          <Body muted small>Starting a project is done on the website, because it checks the company's start rule (deposit, purchase order, credit).</Body>
          <Heading>Add a task</Heading>
          <Field label="Task title" value={taskTitle} onChangeText={setTaskTitle} />
          <Field label="Task due date (optional)" placeholder="2027-01-20" value={taskDue} onChangeText={setTaskDue} autoCapitalize="none" />
          <Button title="Add task" busy={busy === 'task'} disabled={!taskTitle.trim() || !optionalDateOk(taskDue)} onPress={() => void run('task', () => api.post(`/api/projects/${project.id}/tasks`, { workspaceId, title: taskTitle.trim(), ...(taskDue ? { dueDate: taskDue } : {}) }), 'Task added.', () => { setTaskTitle(''); setTaskDue('') })} />
          <Heading>Add a deliverable</Heading>
          <Field label="Deliverable title" value={delTitle} onChangeText={setDelTitle} />
          <Field label="Deliverable due date (optional)" placeholder="2027-02-01" value={delDue} onChangeText={setDelDue} autoCapitalize="none" />
          <Button title="Add deliverable" busy={busy === 'deliverable'} disabled={!delTitle.trim() || !optionalDateOk(delDue)} onPress={() => void run('deliverable', () => api.post(`/api/projects/${project.id}/deliverables`, { workspaceId, title: delTitle.trim(), ...(delDue ? { dueDate: delDue } : {}) }), 'Deliverable added.', () => { setDelTitle(''); setDelDue('') })} />
        </>
      )}
    </Card>
  )
}

/** Attach a file (a drawing, a report, a photo) to a deliverable as its next version. The server checks the type, the size and who may upload. */
export function UploadVersion({ workspaceId, deliverableId, onDone }: { workspaceId: string; deliverableId: string; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const pick = async () => {
    setError(null); setMessage(null)
    try {
      const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false })
      if (picked.canceled || !picked.assets[0]) return
      const file = picked.assets[0]
      setBusy(true)
      const blob = await (await fetch(file.uri)).blob()
      await api.upload(`/api/projects/deliverables/${deliverableId}/versions`, blob, {
        'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(safeUploadName(file.name)), ...(note.trim() ? { 'X-File-Note': encodeURIComponent(note.trim().slice(0, 1000)) } : {}),
      }, { workspaceId })
      setMessage('File uploaded as the next version.'); setNote('')
      await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'The upload did not work') } finally { setBusy(false) }
  }
  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Notice kind="ok">{message}</Notice> : null}
      <Field label="Note for this version (optional)" value={note} onChangeText={setNote} />
      <Button title="Upload a file" kind="secondary" busy={busy} onPress={() => void pick()} />
    </>
  )
}
