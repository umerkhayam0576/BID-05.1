import { useCallback, useEffect, useState } from 'react';
import { TwoStepSetup } from './TwoStepSetup';

export type TwoStepStatus = { enabled: boolean; required: boolean; enforced: boolean; recoveryCodesLeft: number; available: boolean };

export async function readTwoStepStatus(): Promise<TwoStepStatus | null> {
  try {
    const response = await fetch('/api/auth/mfa', { credentials: 'include' });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

const input = 'w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2 text-sm text-white';
const quiet = 'rounded-md border border-[#2d3449] px-4 py-2 text-xs font-semibold text-[#dae2fd] hover:bg-[#171f33]';

/** Security tab section: see whether two-step sign-in is on, turn it on, get new recovery codes, or turn it off. */
export function TwoStepSettings() {
  const [status, setStatus] = useState<TwoStepStatus | null>(null);
  const [mode, setMode] = useState<'view' | 'setup' | 'off' | 'codes'>('view');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [newCodes, setNewCodes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setStatus(await readTwoStepStatus()), []);
  useEffect(() => { void refresh(); }, [refresh]);

  const act = async (path: string) => {
    setBusy(true); setError('');
    try {
      const response = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password, code }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || 'That did not work.'); return; }
      setPassword(''); setCode('');
      if (data.recoveryCodes) { setNewCodes(data.recoveryCodes); setMode('codes'); } else setMode('view');
      await refresh();
    } catch { setError('Unable to connect.'); } finally { setBusy(false); }
  };

  if (!status) return null;

  return (
    <div className="rounded-lg border border-[#222a3d] bg-[#0b1326] p-4 space-y-3" data-testid="two-step-settings">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-white">Two-step sign-in</div>
          <div className="text-[11px] text-[#86948a]">A 6-digit code from an authenticator app, as well as your password.</div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${status.enabled ? 'bg-[#4edea3]/15 text-[#4edea3]' : 'bg-[#ffb95f]/15 text-[#ffb95f]'}`}>{status.enabled ? 'On' : 'Off'}</span>
      </div>

      {mode === 'view' && !status.enabled && (
        <>
          {status.required && <p className="text-[11px] text-[#ffb95f]">Your role needs this turned on{status.enforced ? '.' : ' (it will be required once the company switches enforcement on).'}</p>}
          {!status.available
            ? <p className="text-[11px] text-[#ff9aa5]">It cannot be set up on this server yet: the server's encryption key is not configured.</p>
            : <button type="button" className="rounded-md bg-[#4edea3] px-4 py-2 text-xs font-semibold text-[#003824]" onClick={() => setMode('setup')}>Turn on two-step sign-in</button>}
        </>
      )}

      {mode === 'view' && status.enabled && (
        <>
          <p className="text-[11px] text-[#86948a]">{status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? '' : 's'} left.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={quiet} onClick={() => { setMode('codes'); setNewCodes([]); setError(''); }}>New recovery codes</button>
            {!(status.required && status.enforced) && <button type="button" className={quiet} onClick={() => { setMode('off'); setError(''); }}>Turn off</button>}
          </div>
          {status.required && status.enforced && <p className="text-[11px] text-[#86948a]">Your role requires two-step sign-in, so it cannot be turned off.</p>}
        </>
      )}

      {mode === 'setup' && <TwoStepSetup onDone={() => { setMode('view'); void refresh(); }} onCancel={() => setMode('view')} />}

      {(mode === 'off' || (mode === 'codes' && newCodes.length === 0)) && (
        <div className="space-y-2">
          <p className="text-[11px] text-[#bbcabf]">{mode === 'off' ? 'Confirm with your password and a current code to turn it off.' : 'Confirm with your password and a current code. The old recovery codes stop working.'}</p>
          <input className={input} type="password" placeholder="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input className={input} inputMode="numeric" placeholder="6-digit code" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, '').slice(0, 7))} />
          <div className="flex gap-2">
            <button type="button" disabled={busy || !password || !code} className="rounded-md bg-[#ff7886] px-4 py-2 text-xs font-semibold text-[#2b0710] disabled:opacity-50" onClick={() => void act(mode === 'off' ? '/api/auth/mfa/disable' : '/api/auth/mfa/recovery-codes')}>{busy ? 'Working…' : mode === 'off' ? 'Turn off' : 'Make new codes'}</button>
            <button type="button" className={quiet} onClick={() => { setMode('view'); setError(''); }}>Cancel</button>
          </div>
        </div>
      )}

      {mode === 'codes' && newCodes.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] text-[#bbcabf]">Save these somewhere safe. They are shown only now, and each works once.</p>
          <div className="grid grid-cols-2 gap-2 rounded-md border border-[#2d3449] p-3 font-mono text-sm text-white">{newCodes.map((c) => <div key={c}>{c}</div>)}</div>
          <button type="button" className={quiet} onClick={() => { setNewCodes([]); setMode('view'); }}>I have saved them</button>
        </div>
      )}

      {error && <div role="alert" className="text-xs text-[#ff9aa5]">{error}</div>}
    </div>
  );
}
