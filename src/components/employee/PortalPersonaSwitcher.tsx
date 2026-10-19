import { Eye } from 'lucide-react';
import { PEOPLE, resetPortalDemo, setCurrentUser, usePortalState } from './portalStore';

/** Demo-only control: lets you test tagging, notifications and approvals from each person's side. */
export function PortalPersonaSwitcher() {
  const { currentUserId } = usePortalState();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-[#2b3851] bg-[#0a1220] px-3 py-2 text-xs">
      <Eye className="h-3.5 w-3.5 text-[#7db2ff]" />
      <label htmlFor="portal-persona" className="text-[#86948a]">Demo: viewing as</label>
      <select id="portal-persona" value={currentUserId} onChange={(event) => setCurrentUser(event.target.value)} className="rounded-md border border-[#2b3851] bg-[#131b2e] px-2 py-1 text-white">
        {PEOPLE.map((person) => <option key={person.id} value={person.id}>{person.name} — {person.title}</option>)}
      </select>
      <button type="button" onClick={() => { if (window.confirm('Reset all demo reminders, notifications and job threads?')) resetPortalDemo(); }} className="text-[#667085] underline hover:text-white">Reset demo</button>
    </div>
  );
}
