// Decides what to show: the first-run setup, the sign-in screen, or the app.
//
// Offline: if the server can't be reached but someone signed in on this
// phone before, open the app with their saved data. The server still checks
// the session cookie on every upload, so this only unlocks what's already
// on the phone.
import { useCallback, useEffect, useState } from 'react';
import type { AuthStatus, User } from '@ok-hunt/shared';
import { api, NetworkError, SIGNED_OUT_EVENT } from './api';
import { App } from './App';
import { SignInScreen } from './components/SignInScreen';
import { openStore } from './offline/store';

const USER_KEY = 'okhunt.user';

function savedUser(): User | null {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function AuthGate() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The phone's database is ready for this user id.
  const [readyFor, setReadyFor] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.authStatus().then(
      (s) => {
        if (s.user) localStorage.setItem(USER_KEY, JSON.stringify(s.user));
        else localStorage.removeItem(USER_KEY);
        setStatus(s);
      },
      (err) => {
        const user = savedUser();
        if (err instanceof NetworkError && user) setStatus({ setup_needed: false, user });
        else setError(err.message);
      },
    );
  }, []);

  useEffect(refresh, [refresh]);
  // Any API call that comes back "please sign in" brings the login screen
  // back. The phone keeps its data until someone signs in (if it's the same
  // person, unsent edits are still there to upload).
  useEffect(() => {
    const onSignedOut = () => {
      localStorage.removeItem(USER_KEY);
      setStatus((s) => (s ? { ...s, user: null } : s));
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  const user = status?.user ?? null;
  useEffect(() => {
    if (!user) return setReadyFor(null);
    openStore(user).then(() => setReadyFor(user.id), (err) => setError(`This phone's storage isn't working: ${err.message}`));
  }, [user?.id]);

  if (error) {
    return (
      <div className="signin">
        <p>Can't reach the server: {error}</p>
        <button type="button" className="btn primary" onClick={() => { setError(null); refresh(); }}>Try again</button>
      </div>
    );
  }
  if (!status) return null; // a split second while we ask the server
  if (!user) return <SignInScreen setup={status.setup_needed} onSignedIn={refresh} />;
  if (readyFor !== user.id) return null;
  return (
    <App
      key={user.id}
      user={user}
      onSignOut={() => {
        localStorage.removeItem(USER_KEY);
        refresh();
      }}
    />
  );
}

