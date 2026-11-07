import { useEffect, useState, type ReactNode } from 'react';
import { CompanyStatusBanner } from './CompanyStatusBanner';
import { PlatformPortal } from './PlatformPortal';

const KEY = 'bidexact_portal';

const remembered = (): 'platform' | 'company' | null => {
  try { const v = sessionStorage.getItem(KEY); return v === 'company' || v === 'platform' ? v : null; } catch { return null; }
};
const remember = (v: 'platform' | 'company') => { try { sessionStorage.setItem(KEY, v); } catch { /* the choice just is not remembered */ } };

/**
 * Chooses which portal a signed-in person lands in. People with a platform role open the platform console (and can step over to the
 * company portal and back); everybody else goes straight to the company portal as before. The role is only a hint for choosing a
 * screen: every platform request is checked again by the server.
 */
export function PortalGate({ onLogout, children }: { onLogout: () => void; children: ReactNode }) {
  const [hasPlatformRole, setHasPlatformRole] = useState<boolean | null>(null);
  const [portal, setPortal] = useState<'platform' | 'company'>(remembered() ?? 'platform');

  useEffect(() => {
    let live = true;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { user?: { platformRole?: string | null } } | null) => { if (live) setHasPlatformRole(!!body?.user?.platformRole); })
      .catch(() => { if (live) setHasPlatformRole(false); });
    return () => { live = false; };
  }, []);

  const choose = (next: 'platform' | 'company') => { remember(next); setPortal(next); };

  if (hasPlatformRole === null) return <div className="min-h-screen bg-[#0b1326] text-white flex items-center justify-center text-sm">Loading…</div>;
  if (!hasPlatformRole) return <>{children}<CompanyStatusBanner /></>;
  if (portal === 'platform') return <PlatformPortal onLogout={onLogout} onOpenCompanies={() => choose('company')} />;

  return (
    <>
      {children}
      <CompanyStatusBanner />
      <button type="button" onClick={() => choose('platform')} className="fixed bottom-4 left-4 z-[60] rounded-full border border-[#4edea3]/60 bg-[#0b1326] px-4 py-2 text-xs font-semibold text-[#4edea3] shadow-lg hover:bg-[#131b2e]">← Platform console</button>
    </>
  );
}
