import { useState, type FormEvent } from 'react';

type AuthUser = { id: string; email: string; displayName: string | null };

/** Second step of signing in: a 6-digit code from the authenticator app, or a one-time recovery code. */
export function TwoStepCodeScreen({ mfaToken, onAuthenticated, onCancel }: { mfaToken: string; onAuthenticated: (user: AuthUser) => void; onCancel: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(''); setBusy(true);
    try {
      const response = await fetch('/api/auth/login/mfa', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfaToken, ...(useRecovery ? { recoveryCode: value } : { code: value }) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || 'That code is not right.'); setValue(''); return; }
      onAuthenticated(data.user);
    } catch {
      setError('Unable to connect to the authentication service.');
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-xl border border-[#2d3449] bg-[#131b2e] p-6">
        <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">REFAY MANAGEMENT ERP</div>
        <h1 className="text-xl font-semibold text-white">Two-step sign-in</h1>
        <p className="text-sm text-[#bbcabf]">
          {useRecovery ? 'Type one of your recovery codes. Each works only once.' : 'Open your authenticator app and type the 6-digit code for Refay Management.'}
        </p>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(useRecovery ? e.target.value.toUpperCase().slice(0, 12) : e.target.value.replace(/[^0-9 ]/g, '').slice(0, 7))}
          inputMode={useRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          placeholder={useRecovery ? 'XXXXX-XXXXX' : '000000'}
          aria-label={useRecovery ? 'Recovery code' : '6-digit code'}
          className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-3 text-center font-mono text-lg tracking-[0.3em] text-white"
        />
        {error && <div role="alert" className="rounded-md border border-[#ff7886]/30 bg-[#ff7886]/10 px-3 py-2 text-xs text-[#ff9aa5]">{error}</div>}
        <button type="submit" disabled={busy || !value.trim()} className="w-full rounded-md bg-[#4edea3] px-4 py-2.5 text-sm font-semibold text-[#003824] disabled:opacity-50">
          {busy ? 'Checking…' : 'Verify and sign in'}
        </button>
        <div className="flex justify-between text-xs text-[#86948a]">
          <button type="button" className="underline" onClick={() => { setUseRecovery(!useRecovery); setValue(''); setError(''); }}>
            {useRecovery ? 'Use the app code instead' : 'Use a recovery code'}
          </button>
          <button type="button" className="underline" onClick={onCancel}>Back to sign in</button>
        </div>
      </form>
    </div>
  );
}
