import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** Steps for turning on two-step sign-in: scan, confirm with a code, then keep the recovery codes. */
type Step = 'intro' | 'scan' | 'codes';

async function post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status})`);
  return payload as T;
}

const grouped = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

const box = 'rounded-lg border border-[#2d3449] bg-[#0b1326] p-4';
const field = 'w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white tracking-[0.3em] font-mono text-center';
const primary = 'rounded-md bg-[#4edea3] px-4 py-2 text-sm font-semibold text-[#003824] disabled:opacity-50';
const quiet = 'rounded-md border border-[#2d3449] px-4 py-2 text-sm text-[#dae2fd] hover:bg-[#171f33]';

/**
 * The whole setup, start to finish. `onDone` runs once the person has confirmed they saved their recovery codes.
 * Used from Profile, Security, and by the screen that requires setup before anything else.
 */
export function TwoStepSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [step, setStep] = useState<Step>('intro');
  const [secret, setSecret] = useState('');
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // The setup address is turned into a picture here in the browser; it is never sent anywhere.
    if (step === 'scan' && secret) void QRCode.toDataURL(`${qrAddress.current}`, { margin: 1, width: 192 }).then(setQr).catch(() => setQr(''));
  }, [step, secret]);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const out = await post<{ secret: string; otpauthUrl: string }>('/api/auth/mfa/setup');
      qrAddress.current = out.otpauthUrl;
      setSecret(out.secret);
      setStep('scan');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start the setup'); } finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true); setError('');
    try {
      const out = await post<{ recoveryCodes: string[] }>('/api/auth/mfa/enable', { code });
      setCodes(out.recoveryCodes);
      setSecret(''); setQr(''); qrAddress.current = '';
      setStep('codes');
    } catch (e) { setError(e instanceof Error ? e.message : 'That code did not work'); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4 text-sm text-[#dae2fd]">
      {step === 'intro' && (
        <>
          <p>Two-step sign-in asks for a 6-digit code from an authenticator app on your phone, as well as your password. A stolen password alone then cannot open your account.</p>
          <ol className="list-decimal space-y-1 pl-5 text-[#bbcabf]">
            <li>Install an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).</li>
            <li>Scan the picture we show you.</li>
            <li>Type the 6-digit code to confirm, then save your recovery codes.</li>
          </ol>
          <div className="flex gap-2">
            <button type="button" className={primary} disabled={busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start setup'}</button>
            {onCancel && <button type="button" className={quiet} onClick={onCancel}>Not now</button>}
          </div>
        </>
      )}

      {step === 'scan' && (
        <>
          <p>Open your authenticator app, choose <strong>Add account</strong>, and scan this picture.</p>
          <div className="flex flex-col items-start gap-4 sm:flex-row">
            <div className="rounded-lg bg-white p-2">{qr ? <img src={qr} alt="Authenticator setup code" width={192} height={192} /> : <div className="h-48 w-48" />}</div>
            <div className={box}>
              <div className="mb-1 text-[11px] text-[#86948a]">Can&apos;t scan? Type this key into the app instead (time-based):</div>
              <code className="break-all font-mono text-base text-white">{grouped(secret)}</code>
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs text-[#86948a]">6-digit code from the app</span>
            <input value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, '').slice(0, 7))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" className={field} />
          </label>
          <div className="flex gap-2">
            <button type="button" className={primary} disabled={busy || code.replace(/\s/g, '').length !== 6} onClick={() => void confirm()}>{busy ? 'Checking…' : 'Confirm and turn on'}</button>
            {onCancel && <button type="button" className={quiet} onClick={onCancel}>Cancel</button>}
          </div>
        </>
      )}

      {step === 'codes' && (
        <>
          <div className="rounded-lg border border-[#4edea3]/30 bg-[#4edea3]/10 px-3 py-2 text-[#8ff0c3]">Two-step sign-in is on.</div>
          <p>Save these <strong>recovery codes</strong> somewhere safe, such as a password manager. Each works once if you lose your phone. They are shown only now.</p>
          <div className={`${box} grid grid-cols-2 gap-2 font-mono text-base text-white`}>
            {codes.map((c) => <div key={c}>{c}</div>)}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={quiet} onClick={() => { void navigator.clipboard?.writeText(codes.join('\n')); }}>Copy codes</button>
            <button type="button" className={quiet} onClick={() => window.print()}>Print</button>
            <label className="flex items-center gap-2 text-[#bbcabf]"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have saved them</label>
          </div>
          <button type="button" className={primary} disabled={!saved} onClick={() => { setCodes([]); onDone(); }}>Done</button>
        </>
      )}

      {error && <div role="alert" className="rounded-md border border-[#ff7886]/30 bg-[#ff7886]/10 px-3 py-2 text-xs text-[#ff9aa5]">{error}</div>}
    </div>
  );
}

// The address lives outside the render state so the secret is held in as few places as possible.
const qrAddress: { current: string } = { current: '' };
