// Sign in, or (on a brand-new install) create the first account.
import { useState } from 'react';
import { api } from '../api';

export function SignInScreen({ setup, onSignedIn }: { setup: boolean; onSignedIn: () => void }) {
  const [logoLoaded, setLogoLoaded] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (setup) await api.setup({ username, display_name: displayName || username, password });
      else await api.login(username, password);
      onSignedIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <form onSubmit={submit}>
        {/* Custom logo, if the server has one (see apps/server/src/branding.ts).
            Hidden until it loads, so there's no broken image without one. */}
        <img src="/logo.png" alt="" className="signin-logo" hidden={!logoLoaded}
          onLoad={() => setLogoLoaded(true)} />
        <h1>OK Hunt</h1>
        {setup && (
          <p className="hint">
            First time here. Create your account. You'll be the admin and can add the other hunters from the menu.
          </p>
        )}
        <label className="field-label" htmlFor="si-user">Username</label>
        <input id="si-user" autoComplete="username" autoCapitalize="none" autoCorrect="off" required
          value={username} onChange={(e) => setUsername(e.target.value)} />
        {setup && (
          <>
            <label className="field-label" htmlFor="si-name">Your name</label>
            <input id="si-name" autoComplete="name" placeholder="Shown on pins and hunt logs"
              value={displayName} maxLength={60} onChange={(e) => setDisplayName(e.target.value)} />
          </>
        )}
        <label className="field-label" htmlFor="si-pass">Password</label>
        <input id="si-pass" type="password" required minLength={setup ? 8 : 1}
          autoComplete={setup ? 'new-password' : 'current-password'}
          value={password} onChange={(e) => setPassword(e.target.value)} />
        {setup && <p className="hint">At least 8 characters. A short phrase is easy to type and hard to guess.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'One moment…' : setup ? 'Create account' : 'Sign in'}
          </button>
        </div>
        {!setup && <p className="hint">Forgot your password? Ask whoever runs the server to reset it.</p>}
      </form>
    </main>
  );
}
