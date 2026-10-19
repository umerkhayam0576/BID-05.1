import { FormEvent, useMemo, useState } from 'react';
import { BellRing, Building2, CalendarClock, CheckCircle2, Plus, Trash2, Users } from 'lucide-react';
import {
  DEPARTMENTS, PEOPLE, TagMode, addReminder, canBroadcast, deleteReminder, personName, reminderRecipients, remindersFor, toggleReminderDone, usePortalState,
} from './portalStore';

type Filter = 'open' | 'personal' | 'company' | 'done';

function defaultDue(): string {
  const date = new Date(Date.now() + 24 * 3600_000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function dueLabel(dueAt: string, done: boolean) {
  const diff = new Date(dueAt).getTime() - Date.now();
  const when = new Date(dueAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (done) return { text: when, className: 'text-[#86948a]' };
  if (diff < 0) return { text: `Overdue · ${when}`, className: 'text-red-300' };
  if (diff < 24 * 3600_000) return { text: `Due soon · ${when}`, className: 'text-[#f0b44d]' };
  return { text: when, className: 'text-[#86948a]' };
}

export function PortalReminders({ readOnlyPreview = false }: { readOnlyPreview?: boolean }) {
  const { reminders, currentUserId } = usePortalState();
  const me = PEOPLE.find((person) => person.id === currentUserId);
  const broadcast = canBroadcast(me);
  const [filter, setFilter] = useState<Filter>('open');
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [dueAt, setDueAt] = useState(defaultDue);
  const [tagMode, setTagMode] = useState<TagMode>('none');
  const [tagDepartments, setTagDepartments] = useState<string[]>([]);
  const [tagUserIds, setTagUserIds] = useState<string[]>([]);
  const [error, setError] = useState('');

  const mine = useMemo(() => remindersFor(currentUserId, reminders), [currentUserId, reminders]);
  const isDone = (id: string) => mine.find((reminder) => reminder.id === id)?.doneBy.includes(currentUserId) ?? false;
  const visible = mine.filter((reminder) => {
    const done = reminder.doneBy.includes(currentUserId);
    if (filter === 'done') return done;
    if (done) return false;
    if (filter === 'personal') return reminder.tagMode === 'none';
    if (filter === 'company') return reminder.tagMode !== 'none';
    return true;
  });
  const openCount = mine.filter((reminder) => !reminder.doneBy.includes(currentUserId)).length;

  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!title.trim()) return setError('Give the reminder a title.');
    if (tagMode === 'department' && tagDepartments.length === 0) return setError('Choose at least one department.');
    if (tagMode === 'specific' && tagUserIds.length === 0) return setError('Choose at least one person to tag.');
    if (!addReminder({ title, note, dueAt, tagMode, tagDepartments, tagUserIds })) return setError('Enter a valid title and due date.');
    setTitle(''); setNote(''); setDueAt(defaultDue()); setTagMode('none'); setTagDepartments([]); setTagUserIds([]); setShowForm(false);
  };

  const filters: Array<[Filter, string]> = [['open', 'Open'], ['personal', 'Personal'], ['company', 'Shared & company'], ['done', 'Done']];
  const field = 'w-full rounded-lg border border-[#2b3851] bg-[#131b2e] px-3 py-2 text-xs text-white placeholder:text-[#667085]';

  return (
    <section id="employee-reminders" className="scroll-mt-5 rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">Reminders</p>
          <h2 className="mt-1 text-lg font-semibold text-white">Personal & company reminders <span className="ml-1 text-xs font-normal text-[#4edea3]">{openCount} open</span></h2>
        </div>
        <button type="button" onClick={() => setShowForm((value) => !value)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#4edea3] px-3 py-2 text-xs font-bold text-[#07101f]"><Plus className="h-3.5 w-3.5" />New reminder</button>
      </div>

      {showForm && (
        <form onSubmit={submit} className="mt-4 space-y-3 rounded-xl border border-[#2b3851] bg-[#0a1220] p-4">
          <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
            <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Title<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={140} placeholder="What should be remembered?" className={`mt-1 ${field}`} /></label>
            <label className="text-[10px] uppercase tracking-wider text-[#86948a]">Due<input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} className={`mt-1 ${field}`} /></label>
          </div>
          <label className="block text-[10px] uppercase tracking-wider text-[#86948a]">Note (optional)<input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} className={`mt-1 ${field}`} /></label>
          <fieldset>
            <legend className="text-[10px] uppercase tracking-wider text-[#86948a]">Who sees it</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {([['none', 'Only me'], ['specific', 'Tag people'], ...(broadcast ? [['department', 'Departments'], ['all', 'Everyone (company)']] : [])] as Array<[TagMode, string]>).map(([mode, label]) => (
                <button key={mode} type="button" onClick={() => setTagMode(mode)} className={`rounded-lg px-3 py-1.5 text-[11px] ${tagMode === mode ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>
              ))}
            </div>
            {!broadcast && <p className="mt-2 text-[10px] text-[#667085]">Company-wide and department reminders are available to HR, Finance, managers and owners.</p>}
            {tagMode === 'department' && <div className="mt-3 flex flex-wrap gap-2">{DEPARTMENTS.map((department) => <button key={department} type="button" onClick={() => setTagDepartments((list) => toggle(list, department))} className={`rounded-full px-3 py-1 text-[11px] ${tagDepartments.includes(department) ? 'bg-[#7db2ff] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{department}</button>)}</div>}
            {tagMode === 'specific' && <div className="mt-3 grid gap-1 sm:grid-cols-2">{PEOPLE.filter((person) => person.id !== currentUserId).map((person) => (
              <label key={person.id} className="flex items-center gap-2 rounded-lg bg-[#0d1728] px-3 py-2 text-xs text-[#bbcabf]"><input type="checkbox" checked={tagUserIds.includes(person.id)} onChange={() => setTagUserIds((list) => toggle(list, person.id))} />{person.name}<span className="text-[10px] text-[#667085]">{person.title}</span></label>
            ))}</div>}
          </fieldset>
          {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          <div className="flex gap-2"><button type="submit" className="rounded-lg bg-[#4edea3] px-4 py-2 text-xs font-bold text-[#07101f]">Save reminder</button><button type="button" onClick={() => setShowForm(false)} className="rounded-lg border border-[#2b3851] px-4 py-2 text-xs text-[#bbcabf]">Cancel</button></div>
        </form>
      )}

      <div className="mt-4 flex flex-wrap gap-2">{filters.map(([id, label]) => <button key={id} type="button" onClick={() => setFilter(id)} className={`rounded-lg px-3 py-1.5 text-[11px] ${filter === id ? 'bg-[#4edea3]/15 font-semibold text-[#4edea3] ring-1 ring-[#4edea3]/30' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}</div>

      <ul className="mt-4 space-y-2">
        {visible.length === 0 && <li className="rounded-xl bg-[#0a1220] p-4 text-xs text-[#86948a]">Nothing here. {filter === 'open' ? 'You are all caught up.' : ''}</li>}
        {visible.map((reminder) => {
          const done = isDone(reminder.id);
          const due = dueLabel(reminder.dueAt, done);
          const shared = reminder.tagMode !== 'none';
          const fromOther = reminder.createdBy !== currentUserId;
          const audience = reminder.tagMode === 'all' ? 'Everyone' : reminder.tagMode === 'department' ? reminder.tagDepartments.join(', ') : reminderRecipients(reminder).map(personName).join(', ');
          return (
            <li key={reminder.id} className="flex items-start gap-3 rounded-xl bg-[#0a1220] p-3">
              <button type="button" aria-label={done ? 'Mark as not done' : 'Mark as done'} onClick={() => toggleReminderDone(reminder.id, currentUserId)} className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${done ? 'border-[#4edea3] bg-[#4edea3] text-[#07101f]' : 'border-[#526078]'}`}>{done && <CheckCircle2 className="h-3 w-3" />}</button>
              <div className={`min-w-0 flex-1 ${done ? 'opacity-50' : ''}`}>
                <p className={`text-xs font-medium text-white ${done ? 'line-through' : ''}`}>{reminder.title}</p>
                {reminder.note && <p className="mt-0.5 text-[11px] text-[#aeb8c8]">{reminder.note}</p>}
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                  <span className={`inline-flex items-center gap-1 font-mono ${due.className}`}><CalendarClock className="h-3 w-3" />{due.text}</span>
                  {shared ? <span className="inline-flex items-center gap-1 text-[#7db2ff]">{reminder.tagMode === 'all' ? <Building2 className="h-3 w-3" /> : reminder.tagMode === 'department' ? <Users className="h-3 w-3" /> : <BellRing className="h-3 w-3" />}{fromOther ? `From ${personName(reminder.createdBy)}` : `Shared with ${audience}`}</span> : <span className="text-[#667085]">Personal</span>}
                </p>
              </div>
              {!fromOther && !readOnlyPreview && <button type="button" aria-label="Delete reminder" onClick={() => deleteReminder(reminder.id, currentUserId)} className="shrink-0 text-[#667085] hover:text-red-300"><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
