import { beforeEach, describe, expect, it } from 'vitest'
import * as s from './portalStore'

const inOneHour = () => new Date(Date.now() + 3600_000).toISOString()
const get = () => s.getPortalState()

beforeEach(() => s.resetPortalDemo())

describe('message policy scanner', () => {
  const hit = (text: string, scope: 'client' | 'internal' = 'client') => s.scanMessage(text, 'Maya Chen', scope, get().policy)

  it('detects personal contact details', () => {
    expect(hit('Call me on 0300 123 4567')).toContain('phone')
    expect(hit('reach me at maya.chen@gmail.com')).toContain('email')
    expect(hit('add me on WhatsApp')).toContain('social')
    expect(hit('Regards, Maya')).toContain('name')
  })
  it('detects credentials and payment details', () => {
    expect(hit('my password is abc123')).toContain('credentials')
    expect(hit('send it to my PayPal')).toContain('payment')
  })
  it('does not flag ordinary project text', () => {
    expect(hit('Please see detail at gridline C-4, due 2026-10-19, qty 12345')).toEqual([])
    expect(hit('Revised numbers attached, thanks.')).toEqual([])
  })
  it('only checks sensitive rules in internal chat', () => {
    expect(hit('call me on 0300 123 4567', 'internal')).toEqual([])
    expect(hit('my password is abc', 'internal')).toContain('credentials')
  })
  it('respects disabled rules', () => {
    s.updatePolicy('dana', (p) => ({ ...p, rules: { ...p.rules, phone: false } }))
    expect(hit('Call me on 0300 123 4567')).not.toContain('phone')
  })
})

describe('client message policy enforcement', () => {
  it('flag mode sends the message and alerts the owner and chosen reviewers, not the author', () => {
    const result = s.postJobMessage('job-2', 'maya', 'message', 'text me on 0300 123 4567')
    expect(result.ok).toBe(true)
    const st = get()
    expect(st.alerts).toHaveLength(1)
    expect(st.alerts[0].blocked).toBe(false)
    expect(st.notifications.some((n) => n.recipientId === 'dana' && n.type === 'security')).toBe(true)
    expect(st.notifications.some((n) => n.recipientId === 'sara' && n.type === 'security')).toBe(true)
    expect(st.notifications.some((n) => n.recipientId === 'maya' && n.type === 'security')).toBe(false)
  })
  it('block mode does not store the message but still alerts', () => {
    s.updatePolicy('dana', (p) => ({ ...p, mode: 'block' }))
    const result = s.postJobMessage('job-2', 'maya', 'message', 'email me maya@example.com')
    expect(result.ok).toBe(false)
    expect(get().jobs.find((j) => j.id === 'job-2')!.messages.some((m) => m.text.includes('maya@example.com'))).toBe(false)
    expect(get().alerts[0].blocked).toBe(true)
  })
  it('only an owner can change the policy', () => {
    s.updatePolicy('maya', (p) => ({ ...p, mode: 'block' }))
    expect(get().policy.mode).toBe('flag')
  })
  it('only oversight members can review alerts', () => {
    s.postJobMessage('job-2', 'maya', 'message', 'text me on 0300 123 4567')
    const id = get().alerts[0].id
    s.reviewAlert(id, 'maya', 'dismissed')
    expect(get().alerts[0].status).toBe('open')
    s.reviewAlert(id, 'dana', 'dismissed')
    expect(get().alerts[0].status).toBe('dismissed')
  })
})

describe('job visibility and workflow', () => {
  it('owner sees every job; employees only their own', () => {
    const st = get()
    expect(s.jobsFor('dana', st.jobs, st.policy)).toHaveLength(3)
    expect(s.jobsFor('omar', st.jobs, st.policy).map((j) => j.id)).toEqual(['job-3'])
  })
  it('client change request reopens the job; only the approver can approve a submitted job', () => {
    s.postJobMessage('job-2', s.CLIENT_ID, 'change_request', 'please fix')
    expect(get().jobs.find((j) => j.id === 'job-2')!.status).toBe('change_requested')
    s.uploadJobFile('job-2', 'rev.xlsx', 'maya')
    s.reviewJob('job-2', 'omar', 'approved', '')
    expect(get().jobs.find((j) => j.id === 'job-2')!.status).toBe('submitted')
    s.reviewJob('job-2', 'elena', 'approved', '')
    expect(get().jobs.find((j) => j.id === 'job-2')!.status).toBe('approved')
  })
})

describe('reminders', () => {
  const input = { title: 'x', note: '', dueAt: inOneHour(), tagDepartments: [] as string[], tagUserIds: [] as string[] }
  it('company reminders reach everyone else and notify them', () => {
    s.setCurrentUser('sara')
    s.addReminder({ ...input, title: 'All hands', tagMode: 'all' })
    const st = get()
    expect(st.notifications.filter((n) => n.body.includes('All hands'))).toHaveLength(s.PEOPLE.length - 1)
    expect(s.remindersFor('dana', st.reminders).some((r) => r.title === 'All hands')).toBe(true)
  })
  it('employees cannot tag everyone; they are limited to specific people', () => {
    s.setCurrentUser('maya')
    s.addReminder({ ...input, title: 'sneaky', tagMode: 'all', tagUserIds: ['omar'] })
    const reminder = get().reminders.find((r) => r.title === 'sneaky')!
    expect(reminder.tagMode).toBe('specific')
    expect(s.remindersFor('ali', get().reminders)).not.toContain(reminder)
    expect(s.remindersFor('omar', get().reminders)).toContain(reminder)
  })
})

describe('team chat', () => {
  it('direct messages are private, reused, notify and track unread', () => {
    const id = s.startDirectChat('maya', 'ali')!
    expect(s.startDirectChat('ali', 'maya')).toBe(id)
    s.sendChatMessage(id, 'maya', 'hello')
    const st = get()
    expect(st.notifications.some((n) => n.recipientId === 'ali' && n.chatId === id)).toBe(true)
    expect(s.chatUnread(st.chats.find((c) => c.id === id)!, 'ali', st.chatReads)).toBe(1)
    expect(s.chatsFor('omar', st.chats).some((c) => c.id === id)).toBe(false)
    expect(s.sendChatMessage(id, 'dana', 'intruder').ok).toBe(false)
  })
  it('flags credentials shared in chat', () => {
    const id = s.startDirectChat('maya', 'ali')!
    s.sendChatMessage(id, 'maya', 'my password is hunter2')
    expect(get().alerts.some((a) => a.source === 'chat')).toBe(true)
  })
})
