import { useSyncExternalStore } from 'react';
import { POLICY_RULES, scanWithRules, severityOf, type RuleId, type Severity } from '../../shared/messagePolicy';

/**
 * Demo data layer shared by every employee-facing portal (employee, HR, finance...).
 * State lives in memory and is mirrored to localStorage so it survives reloads.
 * Every mutation goes through the action functions below, so swapping this module for
 * real API calls later does not require touching the UI components.
 */

export type PersonRole = 'employee' | 'hr' | 'finance' | 'manager' | 'owner';
export interface Person { id: string; name: string; title: string; department: string; role: PersonRole }

export type TagMode = 'none' | 'all' | 'department' | 'specific';
export interface Reminder {
  id: string;
  title: string;
  note: string;
  dueAt: string;
  createdBy: string;
  createdAt: string;
  tagMode: TagMode;
  tagDepartments: string[];
  tagUserIds: string[];
  doneBy: string[];
}

export type NotificationType = 'reminder' | 'job' | 'message' | 'approval' | 'security' | 'system';
export interface PortalNotification {
  id: string;
  recipientId: string;
  type: NotificationType;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  jobId?: string;
  chatId?: string;
  alertId?: string;
}

export type MessageKind = 'message' | 'change_request' | 'addendum' | 'approval' | 'system';
export interface JobMessage { id: string; authorId: string; authorName: string; kind: MessageKind; text: string; at: string }
export type JobStatus = 'in_progress' | 'submitted' | 'change_requested' | 'approved';
export interface JobFile { name: string; uploadedAt: string; uploadedBy: string }
export interface Job {
  id: string;
  name: string;
  client: string;
  assigneeId: string;
  approverId: string;
  status: JobStatus;
  dueAt: string;
  files: JobFile[];
  messages: JobMessage[];
}

export interface ChatMessage { id: string; authorId: string; text: string; at: string }
export interface Chat { id: string; kind: 'channel' | 'dm'; name: string; memberIds: string[]; messages: ChatMessage[] }

/* ---------- Message policy (check & balance) ---------- */

export type { RuleId, Severity, PolicyRule } from '../../shared/messagePolicy';
export { POLICY_RULES } from '../../shared/messagePolicy';

export interface MessagePolicy {
  rules: Record<RuleId, boolean>;
  mode: 'flag' | 'block';
  /** People who receive security alerts (the owner is always included). */
  alertRecipientIds: string[];
  /** People who can read every client conversation (the owner always can). */
  oversightIds: string[];
}

export interface SecurityAlert {
  id: string;
  source: 'job' | 'chat';
  refId: string;
  refName: string;
  messageId: string | null;
  authorId: string;
  ruleIds: RuleId[];
  severity: Severity;
  excerpt: string;
  at: string;
  blocked: boolean;
  status: 'open' | 'reviewed' | 'dismissed';
  reviewedBy?: string;
}

export interface PortalState {
  currentUserId: string;
  reminders: Reminder[];
  notifications: PortalNotification[];
  jobs: Job[];
  chats: Chat[];
  chatReads: Record<string, Record<string, string>>;
  policy: MessagePolicy;
  alerts: SecurityAlert[];
}

export interface SendResult { ok: boolean; flagged: RuleId[]; error?: string }

export const CLIENT_ID = 'client';

export const PEOPLE: Person[] = [
  { id: 'maya', name: 'Maya Chen', title: 'Estimator', department: 'Estimating', role: 'employee' },
  { id: 'omar', name: 'Omar Reyes', title: 'Senior Estimator', department: 'Estimating', role: 'employee' },
  { id: 'elena', name: 'Elena Rostova', title: 'Lead Structural Engineer', department: 'Engineering', role: 'manager' },
  { id: 'sara', name: 'Sara Malik', title: 'HR Manager', department: 'People Operations', role: 'hr' },
  { id: 'ali', name: 'Ali Raza', title: 'Accountant', department: 'Finance', role: 'finance' },
  { id: 'dana', name: 'Dana Whitfield', title: 'Owner', department: 'Executive', role: 'owner' },
];

export const DEPARTMENTS = Array.from(new Set(PEOPLE.map((person) => person.department)));

export function personName(id: string): string {
  if (id === CLIENT_ID) return 'Client';
  return PEOPLE.find((person) => person.id === id)?.name ?? 'Unknown';
}

export function getPerson(id: string): Person | undefined {
  return PEOPLE.find((person) => person.id === id);
}

/** Roles that may tag the whole company or a department. Everyone may tag specific people. */
export function canBroadcast(person: Person | undefined): boolean {
  return !!person && ['hr', 'owner', 'manager', 'finance'].includes(person.role);
}

export function isOwner(person: Person | undefined): boolean {
  return person?.role === 'owner';
}

/** Owners, plus anyone the owner has granted conversation oversight or alert access to. */
export function canOversee(person: Person | undefined, policy: MessagePolicy): boolean {
  return !!person && (isOwner(person) || policy.oversightIds.includes(person.id) || policy.alertRecipientIds.includes(person.id));
}

export function canReadAllJobs(person: Person | undefined, policy: MessagePolicy): boolean {
  return !!person && (isOwner(person) || policy.oversightIds.includes(person.id));
}

/* ---------- Seed & persistence ---------- */

const STORAGE_KEY = 'bidexact.employee-portal.demo.v2';
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();

function defaultPolicy(): MessagePolicy {
  return {
    rules: { phone: true, email: true, social: true, link: true, credentials: true, payment: true, identity: true, name: true },
    mode: 'flag',
    alertRecipientIds: ['dana', 'sara'],
    oversightIds: ['dana'],
  };
}

function seed(): PortalState {
  const msg = (id: string, authorId: string, kind: MessageKind, text: string, hoursAgo: number): JobMessage => ({
    id, authorId, authorName: personName(authorId), kind, text, at: hoursFromNow(-hoursAgo),
  });
  const everyone = PEOPLE.map((person) => person.id);
  return {
    currentUserId: 'maya',
    reminders: [
      { id: 'rem-1', title: 'Submit RFI-042 response', note: 'Slab penetration detail for Northstar.', dueAt: hoursFromNow(4), createdBy: 'maya', createdAt: hoursFromNow(-20), tagMode: 'none', tagDepartments: [], tagUserIds: [], doneBy: [] },
      { id: 'rem-2', title: 'Quarterly safety & compliance training due', note: 'Complete the module in the learning portal.', dueAt: hoursFromNow(72), createdBy: 'sara', createdAt: hoursFromNow(-48), tagMode: 'all', tagDepartments: [], tagUserIds: [], doneBy: [] },
      { id: 'rem-3', title: 'Submit expense receipts for payroll cut-off', note: 'Receipts after the 25th roll into next month.', dueAt: hoursFromNow(96), createdBy: 'ali', createdAt: hoursFromNow(-30), tagMode: 'department', tagDepartments: ['Estimating', 'Engineering'], tagUserIds: [], doneBy: [] },
      { id: 'rem-4', title: 'Review Metro Heights revision with Omar', note: '', dueAt: hoursFromNow(26), createdBy: 'elena', createdAt: hoursFromNow(-6), tagMode: 'specific', tagDepartments: [], tagUserIds: ['maya', 'omar'], doneBy: [] },
    ],
    notifications: [
      { id: 'n-1', recipientId: 'maya', type: 'message', title: 'Client requested a change', body: 'Northstar Builders asked for a revised slab penetration detail on Project BC-08-26.', createdAt: hoursFromNow(-3), read: false, jobId: 'job-1' },
      { id: 'n-2', recipientId: 'maya', type: 'reminder', title: 'New company reminder', body: 'Sara Malik: Quarterly safety & compliance training due', createdAt: hoursFromNow(-48), read: false },
    ],
    jobs: [
      {
        id: 'job-1', name: 'Project BC-08-26 — Takeoff & Estimate', client: 'Northstar Builders', assigneeId: 'maya', approverId: 'elena', status: 'change_requested', dueAt: hoursFromNow(5),
        files: [{ name: 'BC-08-26-estimate-v1.xlsx', uploadedAt: hoursFromNow(-30), uploadedBy: 'maya' }],
        messages: [
          msg('m-1', 'maya', 'system', 'Uploaded BC-08-26-estimate-v1.xlsx and submitted for approval.', 30),
          msg('m-2', 'elena', 'approval', 'Approved internally and sent to the client.', 26),
          msg('m-3', CLIENT_ID, 'change_request', 'Please revise the slab penetration detail at gridline C-4 and re-issue the quantities.', 3),
        ],
      },
      {
        id: 'job-2', name: 'Metro Heights — Shop Drawings', client: 'Turner Construction', assigneeId: 'maya', approverId: 'elena', status: 'in_progress', dueAt: hoursFromNow(30),
        files: [], messages: [msg('m-4', 'elena', 'message', 'Level 03 first, please. Turner wants it before the coordination meeting.', 8)],
      },
      {
        id: 'job-3', name: 'Civic Centre Takeoff', client: 'CityWorks', assigneeId: 'omar', approverId: 'elena', status: 'submitted', dueAt: hoursFromNow(80),
        files: [{ name: 'civic-centre-takeoff.pdf', uploadedAt: hoursFromNow(-2), uploadedBy: 'omar' }],
        messages: [msg('m-5', 'omar', 'system', 'Uploaded civic-centre-takeoff.pdf and submitted for approval.', 2)],
      },
    ],
    chats: [
      { id: 'chat-company', kind: 'channel', name: 'Company announcements', memberIds: everyone, messages: [{ id: 'cm-1', authorId: 'dana', text: 'Welcome to the new company portal. Please keep client conversations inside job threads.', at: hoursFromNow(-72) }] },
      { id: 'chat-estimating', kind: 'channel', name: 'Estimating team', memberIds: ['maya', 'omar', 'elena', 'dana'], messages: [{ id: 'cm-2', authorId: 'omar', text: 'Rebar pricing was updated in the material database.', at: hoursFromNow(-10) }] },
      { id: 'chat-leadership', kind: 'channel', name: 'Leadership', memberIds: ['dana', 'elena', 'sara', 'ali'], messages: [] },
      { id: 'dm-maya-sara', kind: 'dm', name: '', memberIds: ['maya', 'sara'], messages: [{ id: 'cm-3', authorId: 'sara', text: 'Hi Maya, your leave request was approved.', at: hoursFromNow(-20) }] },
    ],
    chatReads: {},
    policy: defaultPolicy(),
    alerts: [],
  };
}

function load(): PortalState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PortalState;
      if (parsed && Array.isArray(parsed.reminders) && Array.isArray(parsed.notifications) && Array.isArray(parsed.jobs) && Array.isArray(parsed.chats) && Array.isArray(parsed.alerts) && parsed.policy) return parsed;
    }
  } catch { /* storage unavailable or corrupt: fall back to seed */ }
  return seed();
}

let state: PortalState = load();
const listeners = new Set<() => void>();

function commit(next: PortalState) {
  state = next;
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  listeners.forEach((listener) => listener());
}

export function getPortalState(): PortalState {
  return state;
}

export function usePortalState(): PortalState {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => state,
    () => state,
  );
}

const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

type NotifyInput = Omit<PortalNotification, 'id' | 'recipientId' | 'createdAt' | 'read'>;
function pushNotification(list: PortalNotification[], recipientId: string, n: NotifyInput): PortalNotification[] {
  return [{ id: uid('n'), recipientId, createdAt: new Date().toISOString(), read: false, ...n }, ...list];
}

/* ---------- Policy scanning ---------- */

export function scanMessage(text: string, authorName: string, scope: 'client' | 'internal', policy: MessagePolicy): RuleId[] {
  return scanWithRules(text, authorName, scope, policy.rules);
}

function alertRecipients(policy: MessagePolicy, authorId: string): string[] {
  const owners = PEOPLE.filter((person) => person.role === 'owner').map((person) => person.id);
  return Array.from(new Set([...owners, ...policy.alertRecipientIds])).filter((id) => id !== authorId);
}

/** Records an alert and notifies owners and permitted reviewers. */
function raiseAlert(current: PortalState, input: Omit<SecurityAlert, 'id' | 'severity' | 'at' | 'status'>): PortalState {
  const alert: SecurityAlert = { ...input, id: uid('alert'), severity: severityOf(input.ruleIds), at: new Date().toISOString(), status: 'open' };
  const labels = input.ruleIds.map((id) => POLICY_RULES.find((rule) => rule.id === id)?.label ?? id).join(', ');
  let notifications = current.notifications;
  for (const recipient of alertRecipients(current.policy, input.authorId)) {
    notifications = pushNotification(notifications, recipient, {
      type: 'security',
      title: `${alert.blocked ? 'Blocked' : 'Flagged'} message: ${labels}`,
      body: `${personName(input.authorId)} in ${input.refName}`,
      alertId: alert.id,
      jobId: input.source === 'job' ? input.refId : undefined,
      chatId: input.source === 'chat' ? input.refId : undefined,
    });
  }
  return { ...current, alerts: [alert, ...current.alerts], notifications };
}

/* ---------- Selectors ---------- */

export function reminderRecipients(reminder: Pick<Reminder, 'tagMode' | 'tagDepartments' | 'tagUserIds' | 'createdBy'>): string[] {
  switch (reminder.tagMode) {
    case 'all': return PEOPLE.map((person) => person.id);
    case 'department': return PEOPLE.filter((person) => reminder.tagDepartments.includes(person.department)).map((person) => person.id);
    case 'specific': return reminder.tagUserIds.filter((id) => PEOPLE.some((person) => person.id === id));
    default: return [];
  }
}

export function remindersFor(userId: string, all: Reminder[]): Reminder[] {
  return all
    .filter((reminder) => reminder.createdBy === userId || reminderRecipients(reminder).includes(userId))
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
}

export function jobsFor(userId: string, all: Job[], policy?: MessagePolicy): Job[] {
  const person = getPerson(userId);
  const seesAll = policy ? canReadAllJobs(person, policy) : false;
  return all.filter((job) => seesAll || job.assigneeId === userId || job.approverId === userId);
}

export function chatsFor(userId: string, all: Chat[]): Chat[] {
  return all
    .filter((chat) => chat.memberIds.includes(userId))
    .sort((a, b) => (b.messages.at(-1)?.at ?? '').localeCompare(a.messages.at(-1)?.at ?? ''));
}

export function chatTitle(chat: Chat, viewerId: string): string {
  if (chat.kind === 'channel') return chat.name;
  const other = chat.memberIds.find((id) => id !== viewerId) ?? viewerId;
  return personName(other);
}

export function chatUnread(chat: Chat, viewerId: string, reads: PortalState['chatReads']): number {
  const lastRead = reads[viewerId]?.[chat.id] ?? '';
  return chat.messages.filter((message) => message.authorId !== viewerId && message.at > lastRead).length;
}

/* ---------- Actions ---------- */

export function setCurrentUser(userId: string) {
  if (PEOPLE.some((person) => person.id === userId)) commit({ ...state, currentUserId: userId });
}

export function addReminder(input: Pick<Reminder, 'title' | 'note' | 'dueAt' | 'tagMode' | 'tagDepartments' | 'tagUserIds'>): string | null {
  const creator = getPerson(state.currentUserId);
  const title = input.title.trim();
  if (!creator || !title || Number.isNaN(new Date(input.dueAt).getTime())) return null;
  let tagMode = input.tagMode;
  if ((tagMode === 'all' || tagMode === 'department') && !canBroadcast(creator)) tagMode = 'specific';
  const reminder: Reminder = {
    id: uid('rem'), title, note: input.note.trim(), dueAt: new Date(input.dueAt).toISOString(), createdBy: creator.id, createdAt: new Date().toISOString(),
    tagMode, tagDepartments: tagMode === 'department' ? input.tagDepartments : [], tagUserIds: tagMode === 'specific' ? input.tagUserIds : [], doneBy: [],
  };
  let notifications = state.notifications;
  for (const recipient of reminderRecipients(reminder)) {
    if (recipient === creator.id) continue;
    notifications = pushNotification(notifications, recipient, {
      type: 'reminder',
      title: reminder.tagMode === 'all' ? 'New company reminder' : 'You were tagged in a reminder',
      body: `${creator.name}: ${reminder.title}`,
    });
  }
  commit({ ...state, reminders: [...state.reminders, reminder], notifications });
  return reminder.id;
}

export function toggleReminderDone(reminderId: string, userId: string) {
  commit({
    ...state,
    reminders: state.reminders.map((reminder) => reminder.id !== reminderId ? reminder : {
      ...reminder,
      doneBy: reminder.doneBy.includes(userId) ? reminder.doneBy.filter((id) => id !== userId) : [...reminder.doneBy, userId],
    }),
  });
}

export function deleteReminder(reminderId: string, userId: string) {
  commit({ ...state, reminders: state.reminders.filter((reminder) => !(reminder.id === reminderId && reminder.createdBy === userId)) });
}

export function markNotificationRead(id: string) {
  commit({ ...state, notifications: state.notifications.map((n) => n.id === id ? { ...n, read: true } : n) });
}

export function markAllNotificationsRead(userId: string) {
  commit({ ...state, notifications: state.notifications.map((n) => n.recipientId === userId ? { ...n, read: true } : n) });
}

function appendJobMessage(job: Job, authorId: string, kind: MessageKind, text: string): { job: Job; messageId: string } {
  const messageId = uid('m');
  return { messageId, job: { ...job, messages: [...job.messages, { id: messageId, authorId, authorName: personName(authorId), kind, text, at: new Date().toISOString() }] } };
}

function notifyMany(list: PortalNotification[], recipients: string[], n: NotifyInput): PortalNotification[] {
  let next = list;
  for (const recipient of new Set(recipients)) next = pushNotification(next, recipient, n);
  return next;
}

export function postJobMessage(jobId: string, authorId: string, kind: MessageKind, text: string): SendResult {
  const job = state.jobs.find((item) => item.id === jobId);
  const body = text.trim();
  if (!job || !body) return { ok: false, flagged: [], error: 'Write a message first.' };
  const fromClient = authorId === CLIENT_ID;
  const author = getPerson(authorId);
  const flagged = !fromClient && kind !== 'system' && author ? scanMessage(body, author.name, 'client', state.policy) : [];

  if (flagged.length > 0 && state.policy.mode === 'block') {
    const blockedState = raiseAlert(state, { source: 'job', refId: job.id, refName: job.name, messageId: null, authorId, ruleIds: flagged, excerpt: body.slice(0, 300), blocked: true });
    commit(blockedState);
    const labels = flagged.map((id) => POLICY_RULES.find((rule) => rule.id === id)?.label.toLowerCase()).join(', ');
    return { ok: false, flagged, error: `Not sent. Company policy does not allow sharing ${labels} in client messages. The owner has been notified.` };
  }

  const asksChange = fromClient && (kind === 'change_request' || kind === 'addendum');
  const label = kind === 'change_request' ? 'requested a change' : kind === 'addendum' ? 'sent an addendum' : 'sent a message';
  const { job: updated, messageId } = appendJobMessage(job, authorId, kind, body);
  let next: PortalState = {
    ...state,
    jobs: state.jobs.map((item) => item.id === jobId ? (asksChange ? { ...updated, status: 'change_requested' } : updated) : item),
    notifications: notifyMany(state.notifications, [job.assigneeId, job.approverId].filter((id) => id !== authorId), {
      type: 'message',
      title: fromClient ? `Client ${label}` : `${personName(authorId)} ${label}`,
      body: `${job.name}: ${body.slice(0, 120)}`,
      jobId,
    }),
  };
  if (flagged.length > 0) next = raiseAlert(next, { source: 'job', refId: job.id, refName: job.name, messageId, authorId, ruleIds: flagged, excerpt: body.slice(0, 300), blocked: false });
  commit(next);
  return { ok: true, flagged };
}

export function uploadJobFile(jobId: string, fileName: string, userId: string) {
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job || !fileName.trim()) return;
  const { job: updated } = appendJobMessage(job, userId, 'system', `Uploaded ${fileName} and submitted for approval.`);
  commit({
    ...state,
    jobs: state.jobs.map((item) => item.id === jobId ? { ...updated, status: 'submitted', files: [...job.files, { name: fileName, uploadedAt: new Date().toISOString(), uploadedBy: userId }] } : item),
    notifications: notifyMany(state.notifications, [job.approverId, ...state.policy.oversightIds].filter((id) => id !== userId && id !== job.assigneeId), {
      type: 'job', title: 'Job submitted for approval', body: `${personName(userId)} uploaded ${fileName} on ${job.name}.`, jobId,
    }),
  });
}

export function reviewJob(jobId: string, approverId: string, decision: 'approved' | 'change_requested', note: string) {
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job || job.approverId !== approverId || job.status !== 'submitted') return;
  const text = note.trim() || (decision === 'approved' ? 'Approved.' : 'Changes requested.');
  const { job: updated } = appendJobMessage(job, approverId, decision === 'approved' ? 'approval' : 'change_request', text);
  commit({
    ...state,
    jobs: state.jobs.map((item) => item.id === jobId ? { ...updated, status: decision } : item),
    notifications: pushNotification(state.notifications, job.assigneeId, {
      type: 'approval', title: decision === 'approved' ? 'Job approved' : 'Changes requested on your job', body: `${job.name}: ${text}`, jobId,
    }),
  });
}

export function sendChatMessage(chatId: string, authorId: string, text: string): SendResult {
  const chat = state.chats.find((item) => item.id === chatId);
  const body = text.trim();
  if (!chat || !chat.memberIds.includes(authorId) || !body) return { ok: false, flagged: [], error: 'Write a message first.' };
  const author = getPerson(authorId);
  const flagged = author ? scanMessage(body, author.name, 'internal', state.policy) : [];
  const label = chat.kind === 'dm' ? `Direct message with ${personName(chat.memberIds.find((id) => id !== authorId) ?? authorId)}` : chat.name;

  if (flagged.length > 0 && state.policy.mode === 'block') {
    commit(raiseAlert(state, { source: 'chat', refId: chat.id, refName: label, messageId: null, authorId, ruleIds: flagged, excerpt: body.slice(0, 300), blocked: true }));
    return { ok: false, flagged, error: 'Not sent. Company policy does not allow sharing credentials, payment or identity details in chat. The owner has been notified.' };
  }

  const messageId = uid('cm');
  let next: PortalState = {
    ...state,
    chats: state.chats.map((item) => item.id === chatId ? { ...item, messages: [...item.messages, { id: messageId, authorId, text: body, at: new Date().toISOString() }] } : item),
    chatReads: { ...state.chatReads, [authorId]: { ...state.chatReads[authorId], [chatId]: new Date().toISOString() } },
  };
  if (chat.kind === 'dm') {
    next = { ...next, notifications: notifyMany(next.notifications, chat.memberIds.filter((id) => id !== authorId), { type: 'message', title: `New message from ${personName(authorId)}`, body: body.slice(0, 120), chatId }) };
  }
  if (flagged.length > 0) next = raiseAlert(next, { source: 'chat', refId: chat.id, refName: label, messageId, authorId, ruleIds: flagged, excerpt: body.slice(0, 300), blocked: false });
  commit(next);
  return { ok: true, flagged };
}

export function startDirectChat(userId: string, otherId: string): string | null {
  if (userId === otherId || !getPerson(otherId) || !getPerson(userId)) return null;
  const existing = state.chats.find((chat) => chat.kind === 'dm' && chat.memberIds.includes(userId) && chat.memberIds.includes(otherId));
  if (existing) return existing.id;
  const chat: Chat = { id: uid('dm'), kind: 'dm', name: '', memberIds: [userId, otherId], messages: [] };
  commit({ ...state, chats: [...state.chats, chat] });
  return chat.id;
}

export function markChatRead(userId: string, chatId: string) {
  const now = new Date().toISOString();
  const chat = state.chats.find((item) => item.id === chatId);
  if (!chat || chatUnread(chat, userId, state.chatReads) === 0) return;
  commit({ ...state, chatReads: { ...state.chatReads, [userId]: { ...state.chatReads[userId], [chatId]: now } } });
}

export function reviewAlert(alertId: string, reviewerId: string, status: 'reviewed' | 'dismissed' | 'open') {
  if (!canOversee(getPerson(reviewerId), state.policy)) return;
  commit({ ...state, alerts: state.alerts.map((alert) => alert.id === alertId ? { ...alert, status, reviewedBy: status === 'open' ? undefined : reviewerId } : alert) });
}

/** Only an owner may change the policy. */
export function updatePolicy(userId: string, change: (policy: MessagePolicy) => MessagePolicy) {
  if (!isOwner(getPerson(userId))) return;
  commit({ ...state, policy: change(state.policy) });
}

export function resetPortalDemo() {
  commit(seed());
}
