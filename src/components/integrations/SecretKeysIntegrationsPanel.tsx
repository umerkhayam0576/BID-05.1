import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyRound,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Lock,
  CreditCard,
  Building2,
  ShieldCheck,
} from 'lucide-react';

/** The key this panel used to save secrets under in the browser. It is cleared on sight, so no secret stays behind on anyone's computer. */
const LEGACY_STORAGE_KEY = 'bid_exact_portal_integration_keys';

interface GatewayStatus {
  configured: boolean;
  hasWebhookSecret: boolean;
  environment: 'live' | 'test';
}

/**
 * Where the payment gateway stands. It only READS the server's status. Payment keys are never typed into, kept in, or sent from the browser:
 * the Stripe keys live in the server's environment (a secrets manager in production), and each company's own payment connection is made under
 * Payments &amp; Bank Feeds, where its signing secret is encrypted on the server.
 */
export const SecretKeysIntegrationsPanel: React.FC = () => {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    setError('');
    try {
      const res = await fetch('/api/stripe/status', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(res.status === 401 ? 'Sign in again to see the gateway status.' : `The status could not be read (${res.status}).`);
      setStatus(await res.json() as GatewayStatus);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The status could not be read.');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch { /* storage may be blocked; nothing to clear then */ }
    void check();
  }, [check]);

  const ready = !!status?.configured && status.hasWebhookSecret;

  return (
    <div className="bg-[#131b2e] border border-[#222a3d] rounded-xl p-5 space-y-5">
      {/* Header */}
      <div className="flex items-start gap-3 pb-4 border-b border-[#222a3d]">
        <div className="w-10 h-10 rounded-lg bg-[#4edea3]/10 border border-[#4edea3]/20 flex items-center justify-center shrink-0">
          <KeyRound className="w-5 h-5 text-[#4edea3]" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-white">Payment &amp; API Keys</h3>
            <span className="font-mono text-[9px] px-2 py-0.5 rounded bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/30 font-bold uppercase tracking-wider">
              Kept on the server
            </span>
          </div>
          <p className="text-xs text-[#86948a] mt-0.5">
            Payment keys are never typed into this page or stored in your browser. This panel only shows whether the server has them.
          </p>
        </div>
      </div>

      {/* Gateway status */}
      <div
        className={`p-3.5 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
          ready ? 'bg-[#4edea3]/10 border-[#4edea3]/30 text-[#4edea3]' : 'bg-[#e0b44a]/10 border-[#e0b44a]/30 text-[#ffd18a]'
        }`}
      >
        <div className="flex items-center gap-2.5">
          {ready ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>
            {error
              ? error
              : !status
                ? 'Checking the payment gateway…'
                : ready
                  ? `Stripe is connected on the server (${status.environment === 'live' ? 'live mode: real cards' : 'test mode: no real money'}), and payment confirmations are being verified.`
                  : status.configured
                    ? 'Stripe has a key on the server but no webhook signing secret yet, so payment confirmations cannot be verified.'
                    : 'Stripe is not connected on the server yet.'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void check()}
          disabled={checking}
          className="px-2.5 py-1 bg-[#0b1326] hover:bg-[#171f33] border border-current rounded text-[11px] font-mono flex items-center gap-1 cursor-pointer transition-colors shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
          <span>Check again</span>
        </button>
      </div>

      {status && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
          <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded-lg">
            <div className="text-[10px] text-[#86948a] uppercase">Secret key</div>
            <div className={status.configured ? 'text-[#4edea3] font-bold' : 'text-[#ffd18a] font-bold'}>{status.configured ? 'Set on the server' : 'Not set'}</div>
          </div>
          <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded-lg">
            <div className="text-[10px] text-[#86948a] uppercase">Webhook signing secret</div>
            <div className={status.hasWebhookSecret ? 'text-[#4edea3] font-bold' : 'text-[#ffd18a] font-bold'}>{status.hasWebhookSecret ? 'Set on the server' : 'Not set'}</div>
          </div>
          <div className="p-3 bg-[#0b1326] border border-[#222a3d] rounded-lg">
            <div className="text-[10px] text-[#86948a] uppercase">Mode</div>
            <div className="text-white font-bold">{status.configured ? (status.environment === 'live' ? 'Live' : 'Test') : '—'}</div>
          </div>
        </div>
      )}

      {/* How to connect */}
      <div className="space-y-3 text-xs text-[#bbcabf]">
        <div className="flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-[#4edea3] shrink-0 mt-0.5" />
          <p>
            <strong className="text-white">Platform Stripe account.</strong> Your administrator sets <code className="text-[#dae2fd]">STRIPE_SECRET_KEY</code> and <code className="text-[#dae2fd]">STRIPE_WEBHOOK_SECRET</code> in the server's environment or secrets manager, and points the Stripe webhook at <code className="text-[#dae2fd]">/api/stripe/webhook</code>. Use a restricted key where Stripe allows it.
          </p>
        </div>
        <div className="flex items-start gap-2.5">
          <Building2 className="w-4 h-4 text-[#4edea3] shrink-0 mt-0.5" />
          <p>
            <strong className="text-white">A company's own payment connection.</strong> Add it under <em>Payments &amp; Bank Feeds</em> in the company workspace. Its signing secret is encrypted on the server and shown only once.
          </p>
        </div>
        <div className="flex items-start gap-2.5">
          <CreditCard className="w-4 h-4 text-[#4edea3] shrink-0 mt-0.5" />
          <p>
            <strong className="text-white">Clients paying invoices.</strong> Each invoice has its own <em>Pay now</em> link. Nothing on this page is needed for that.
          </p>
        </div>
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-[#4edea3] shrink-0 mt-0.5" />
          <p>If a secret key was ever pasted into a web page, a chat or an email, treat it as exposed: roll it in the Stripe dashboard and update the server.</p>
        </div>
      </div>
    </div>
  );
};
