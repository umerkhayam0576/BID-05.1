import { useEffect, useState, type FormEvent } from 'react';

type AuthUser = {
  id: string;
  email: string;
  displayName: string | null;
};

type Invitation = {
  kind: 'workspace' | 'entity';
  id: string;
  companyName: string;
  email: string;
  role: string;
  name?: string | null;
  department?: string | null;
  portalRole?: string | null;
  expiresAt: string;
};

export function InvitationOnboarding({
  token,
  onAuthenticated,
}: {
  token: string;
  onAuthenticated: (user: AuthUser) => void;
}) {
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingSession, setCheckingSession] = useState(true);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // A partner invitation is never accepted automatically: a signed-in person chooses to accept or decline.
  const [signedIn, setSignedIn] = useState<AuthUser | null>(null);
  const [declined, setDeclined] = useState(false);

  const acceptInvitation = async (user: AuthUser, invitationToAccept = invitation) => {
    if (!invitationToAccept) {
      setError('Invitation details are unavailable.');
      return false;
    }
    const url = invitationToAccept.kind === 'entity'
      ? `/api/entities/invitations/${encodeURIComponent(token)}/accept`
      : `/api/workspace/invitations/${encodeURIComponent(invitationToAccept.id)}/accept`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(invitationToAccept.kind === 'entity' ? {} : { token }),
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      setError(data.error || 'Your account could not accept this invitation.');
      return false;
    }

    window.history.replaceState({}, document.title, window.location.pathname);
    onAuthenticated(user);
    return true;
  };

  useEffect(() => {
    const load = async () => {
      try {
        const previewResponse = await fetch(
          `/api/auth/invitations/preview?token=${encodeURIComponent(token)}`,
          { credentials: 'include' }
        );
        const preview = await previewResponse.json().catch(() => ({}));

        if (!previewResponse.ok) {
          setError(preview.error || 'This invitation is invalid.');
          return;
        }

        setInvitation(preview.invitation);
        setEmail(preview.invitation.email);
        setDisplayName(preview.invitation.name || '');

        const sessionResponse = await fetch('/api/auth/me', { credentials: 'include' });
        if (sessionResponse.ok) {
          const sessionData = await sessionResponse.json();
          setCheckingSession(false);
          if (preview.invitation.kind === 'entity') { setSignedIn(sessionData.user); return; }
          await acceptInvitation(sessionData.user, preview.invitation);
          return;
        }
      } catch {
        setError('Unable to load the invitation.');
      } finally {
        setCheckingSession(false);
        setLoading(false);
      }
    };

    void load();
  }, [token]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const response = await fetch(mode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body:
          mode === 'login'
            ? JSON.stringify({ email, password })
            : JSON.stringify({ displayName, email, password, phone, country }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data.error || 'Unable to authenticate.');
        return;
      }

      await acceptInvitation(data.user);
    } catch {
      setError('Unable to connect to the authentication service.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || checkingSession) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-white flex items-center justify-center p-6">
        <div className="text-sm text-[#86948a]">Checking invitation...</div>
      </div>
    );
  }

  if (!invitation) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-[#2d3449] bg-[#131b2e] p-6">
          <div className="text-[10px] font-mono tracking-[0.2em] text-[#ff7886]">INVITATION ERROR</div>
          <h1 className="mt-2 text-2xl font-bold text-white">Invitation unavailable</h1>
          <p className="mt-3 text-sm text-[#86948a]">{error || 'This invitation is no longer available.'}</p>
          <button
            type="button"
            onClick={() => {
              window.history.replaceState({}, document.title, window.location.pathname);
              window.location.reload();
            }}
            className="mt-6 w-full rounded-md bg-[#4edea3] px-4 py-2.5 font-semibold text-[#003824]"
          >
            Return to sign in
          </button>
        </div>
      </div>
    );
  }

  const expires = new Date(invitation.expiresAt).toLocaleDateString();

  const decline = async () => {
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch(`/api/entities/invitations/${encodeURIComponent(token)}/decline`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({}) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || 'Could not decline the invitation.'); return; }
      setDeclined(true);
    } finally {
      setSubmitting(false);
    }
  };

  if (declined) {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-[#2d3449] bg-[#131b2e] p-6">
          <h1 className="text-2xl font-bold text-white">Invitation declined</h1>
          <p className="mt-3 text-sm text-[#86948a]">{invitation.companyName} has been told. You can close this page.</p>
        </div>
      </div>
    );
  }

  if (signedIn && invitation.kind === 'entity') {
    return (
      <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-xl border border-[#2d3449] bg-[#131b2e] p-6 shadow-xl">
          <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">SECURE INVITATION</div>
          <h1 className="mt-2 text-2xl font-bold text-white">Join {invitation.companyName}</h1>
          <p className="mt-2 text-sm text-[#86948a]">You were invited as a <span className="font-semibold text-white">{invitation.role}</span> at {invitation.email}. This invitation expires {expires}.</p>
          <p className="mt-2 text-xs text-[#86948a]">Joining gives you access to the company. Any ownership or profit share is decided separately and only after the existing partners approve it.</p>
          {error && <div className="mt-4 rounded-md border border-[#ff7886]/30 bg-[#ff7886]/10 px-3 py-2 text-xs text-[#ff9aa5]">{error}</div>}
          <div className="mt-5 flex gap-3">
            <button type="button" disabled={submitting} onClick={() => { setSubmitting(true); void acceptInvitation(signedIn).finally(() => setSubmitting(false)); }} className="flex-1 rounded-md bg-[#4edea3] px-4 py-2.5 font-semibold text-[#003824] disabled:opacity-60">Accept invitation</button>
            <button type="button" disabled={submitting} onClick={() => void decline()} className="flex-1 rounded-md border border-[#2d3449] px-4 py-2.5 font-semibold text-white disabled:opacity-60">Decline</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0b1326] text-[#dae2fd] flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-xl border border-[#2d3449] bg-[#131b2e] p-6 shadow-xl">
        <div className="text-[10px] font-mono tracking-[0.2em] text-[#4edea3]">SECURE INVITATION</div>
        <h1 className="mt-2 text-2xl font-bold text-white">Join {invitation.companyName}</h1>
        <p className="mt-2 text-sm text-[#86948a]">
          You have been invited as a <span className="font-semibold text-white">{invitation.role}</span>.
        </p>
        {invitation.role === 'employee' && (
          <p className="mt-1 text-sm text-[#86948a]">
            {invitation.department && <>Department: <span className="font-semibold text-white">{invitation.department}</span>. </>}
            {invitation.portalRole && <>Portal: <span className="font-semibold capitalize text-white">{invitation.portalRole}</span>.</>}
          </p>
        )}

        <div className="mt-5 rounded-lg border border-[#2d3449] bg-[#0b1326] p-4 space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-[#86948a]">Invited email</span>
            <span className="text-white break-all">{invitation.email}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#86948a]">Invitation expires</span>
            <span className="text-white">{expires}</span>
          </div>
        </div>

        <div className="mt-6 flex rounded-md border border-[#2d3449] p-1">
          <button
            type="button"
            onClick={() => { setMode('login'); setError(''); }}
            className={`flex-1 rounded px-3 py-2 text-sm font-semibold ${mode === 'login' ? 'bg-[#4edea3] text-[#003824]' : 'text-[#86948a]'}`}
          >
            I have an account
          </button>
          <button
            type="button"
            onClick={() => { setMode('signup'); setError(''); }}
            className={`flex-1 rounded px-3 py-2 text-sm font-semibold ${mode === 'signup' ? 'bg-[#4edea3] text-[#003824]' : 'text-[#86948a]'}`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={submit} className="mt-5">
          {mode === 'signup' && (
            <>
              <label className="block mb-4">
                <span className="mb-1 block text-xs font-mono text-[#86948a]">FULL NAME</span>
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required type="text" autoComplete="name" className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white" />
              </label>
              <label className="block mb-4">
                <span className="mb-1 block text-xs font-mono text-[#86948a]">COUNTRY</span>
                <select value={country} onChange={(e) => setCountry(e.target.value)} required className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white">
                  <option value="">Select country</option>
                  <option value="Pakistan">Pakistan (+92)</option>
                  <option value="United States">United States (+1)</option>
                  <option value="Canada">Canada (+1)</option>
                  <option value="United Kingdom">United Kingdom (+44)</option>
                  <option value="United Arab Emirates">United Arab Emirates (+971)</option>
                  <option value="Saudi Arabia">Saudi Arabia (+966)</option>
                  <option value="Qatar">Qatar (+974)</option>
                  <option value="Kuwait">Kuwait (+965)</option>
                  <option value="Australia">Australia (+61)</option>
                  <option value="India">India (+91)</option>
                  <option value="Germany">Germany (+49)</option>
                  <option value="France">France (+33)</option>
                </select>
              </label>
              <label className="block mb-4">
                <span className="mb-1 block text-xs font-mono text-[#86948a]">PHONE NUMBER</span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} required type="tel" autoComplete="tel" className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white" />
              </label>
            </>
          )}

          <label className="block mb-4">
            <span className="mb-1 block text-xs font-mono text-[#86948a]">EMAIL</span>
            <input value={email} onChange={(e) => setEmail(e.target.value)} required type="email" readOnly className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white opacity-90" />
          </label>

          <label className="block mb-4">
            <span className="mb-1 block text-xs font-mono text-[#86948a]">PASSWORD</span>
            <input value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} className="w-full rounded-md border border-[#2d3449] bg-[#0b1326] px-3 py-2.5 text-white" />
          </label>

          {error && <div className="mb-4 rounded-md border border-[#ff7886]/30 bg-[#ff7886]/10 px-3 py-2 text-xs text-[#ff9aa5]">{error}</div>}

          <button disabled={submitting} type="submit" className="w-full rounded-md bg-[#4edea3] px-4 py-2.5 font-semibold text-[#003824] disabled:opacity-60">
            {submitting ? 'Processing...' : mode === 'login' ? 'Sign in & accept invitation' : 'Create account & accept invitation'}
          </button>
        </form>
      </div>
    </div>
  );
}
