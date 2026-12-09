// Decides what to show: the first-run setup, the sign-in screen, or the app.
import { useCallback, useEffect, useState } from 'react';
import type { AuthStatus } from '@ok-hunt/shared';
import { api, SIGNED_OUT_EVENT } from './api';
import { App } from './App';
import { SignInScreen } from './components/SignInScreen';

export function AuthGate() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.authStatus().then(setStatus, (err) => setError(err.message));
  }, []);

  useEffect(refresh, [refresh]);
  // Any API call that comes back "please sign in" brings the login screen back.
  useEffect(() => {
    const onSignedOut = () => setStatus((s) => (s ? { ...s, user: null } : s));
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  if (error) {
    return (
      <div className="signin">
        <p>Can't reach the server: {error}</p>
        <button type="button" className="btn primary" onClick={() => { setError(null); refresh(); }}>Try again</button>
      </div>
    );
  }
  if (!status) return null; // a split second while we ask the server
  if (!status.user) return <SignInScreen setup={status.setup_needed} onSignedIn={refresh} />;
  return <App key={status.user.id} user={status.user} onSignOut={refresh} />;
}
