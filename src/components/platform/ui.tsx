import type { ReactNode } from 'react';
import type { CompanyStatus, SubscriptionStatus } from './platformApi';

/** Small shared pieces for the platform console, in the same dark theme as the rest of the app. */

export const card = 'rounded-xl border border-[#2d3449] bg-[#131b2e]';
export const input = 'w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-sm text-white placeholder:text-[#86948a] focus:border-[#4edea3] focus:outline-none';
export const primaryButton = 'rounded-md bg-[#4edea3] px-3 py-2 text-sm font-semibold text-[#003824] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed';
export const quietButton = 'rounded-md border border-[#2d3449] px-3 py-2 text-sm text-[#dae2fd] hover:bg-[#171f33] disabled:opacity-50 disabled:cursor-not-allowed';
export const dangerButton = 'rounded-md border border-[#93000a] px-3 py-2 text-sm text-[#ffb4ab] hover:bg-[#93000a]/30 disabled:opacity-50 disabled:cursor-not-allowed';
export const th = 'px-3 py-2 text-left text-[10px] font-mono uppercase tracking-wider text-[#86948a] whitespace-nowrap';
export const td = 'px-3 py-2.5 text-sm text-[#dae2fd] align-top';

export function Heading({ title, note, actions }: { title: string; note?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-white">{title}</h1>
        {note && <p className="mt-1 max-w-3xl text-sm text-[#86948a]">{note}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  const color = tone === 'good' ? 'text-[#4edea3]' : tone === 'warn' ? 'text-[#ffb95f]' : tone === 'bad' ? 'text-[#ffb4ab]' : 'text-white';
  return (
    <div className={`${card} p-4`}>
      <div className="text-[10px] font-mono uppercase tracking-wider text-[#86948a]">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-[#86948a]">{sub}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  active: 'border-[#4edea3]/40 text-[#4edea3]',
  pending: 'border-[#ffb95f]/50 text-[#ffb95f]',
  trialing: 'border-[#7bd0ff]/50 text-[#7bd0ff]',
  past_due: 'border-[#ffb95f]/50 text-[#ffb95f]',
  suspended: 'border-[#ffb4ab]/50 text-[#ffb4ab]',
  rejected: 'border-[#ffb4ab]/50 text-[#ffb4ab]',
  cancelled: 'border-[#86948a]/50 text-[#86948a]',
  retired: 'border-[#86948a]/50 text-[#86948a]',
};

export function Badge({ status }: { status: CompanyStatus | SubscriptionStatus | 'retired' | string }) {
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide ${STATUS_STYLE[status] ?? 'border-[#2d3449] text-[#dae2fd]'}`}>{status.replace('_', ' ')}</span>;
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'good'; children: ReactNode }) {
  const style = kind === 'error' ? 'border-[#93000a] bg-[#93000a]/20 text-[#ffb4ab]' : kind === 'good' ? 'border-[#4edea3]/40 bg-[#4edea3]/10 text-[#4edea3]' : 'border-[#2d3449] bg-[#0b1326] text-[#c4c9d8]';
  return <div role={kind === 'error' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2 text-sm ${style}`}>{children}</div>;
}

export function Loading({ what }: { what: string }) {
  return <div className="py-10 text-center text-sm text-[#86948a]">Loading {what}…</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-[#2d3449] px-4 py-8 text-center text-sm text-[#86948a]">{children}</div>;
}

/** A wide table that scrolls sideways on a phone instead of breaking the page. */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className={`${card} overflow-x-auto`}><table className="w-full min-w-[640px] border-collapse">{children}</table></div>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-[#86948a]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-[#86948a]">{hint}</span>}
    </label>
  );
}
