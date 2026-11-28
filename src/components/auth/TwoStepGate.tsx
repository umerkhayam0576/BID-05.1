import { useEffect, useState, type ReactNode } from 'react';
import { readTwoStepStatus } from './TwoStepSettings';
import { TwoStepSetup } from './TwoStepSetup';

/**
 * Shows the app, except when the company requires two-step sign-in for this person's role and they have not set it up:
 * then only the setup is shown (the server also refuses their requests until it is done).
 */
export function TwoStepGate({ onLogout, children }: { onLogout: () => void; children: ReactNode }) {
  const [mustSetUp, setMustSetUp] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    void readTwoStepStatus().then((status) => { if (live) setMustSetUp(!!status && status.required && status.enforced && !status.enabled); });
    return () => { live = false; };
  }, []);

  if (mustSetUp === null) return <div className="min-h-screen bg-[#0b1326] text-white flex items-center justify-center">Loading…</div>;
  if (!mustSetUp) return <>{children}</>;

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
      <div className="w-full max-w-lg space-y-4 rounded-xl border border-[#2d3449] bg-[#131b2e] p-6">
        <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">REFAY MANAGEMENT ERP</div>
        <h1 className="text-xl font-semibold text-white">Set up two-step sign-in</h1>
        <p className="text-sm text-[#ffb95f]">Your role handles company money and access, so two-step sign-in is required before you continue.</p>
        <TwoStepSetup onDone={() => setMustSetUp(false)} />
        <button type="button" className="text-xs text-[#86948a] underline" onClick={onLogout}>Sign out</button>
      </div>
    </div>
  );
}
