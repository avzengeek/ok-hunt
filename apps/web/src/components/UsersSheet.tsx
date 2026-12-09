// Admin: add hunters, reset passwords, disable accounts.
// There's no public sign-up: the admin makes each account and tells the
// person their username and starting password.
import { useEffect, useState } from 'react';
import type { User } from '@ok-hunt/shared';
import { api } from '../api';
import { Sheet } from './Sheet';

interface Props {
  me: User;
  onToast: (msg: string) => void;
  onClose: () => void;
}

export function UsersSheet({ me, onToast, onClose }: Props) {
  const [users, setUsers] = useState<User[]>([]);
  const [editing, setEditing] = useState<User | 'new' | null>(null);

  const load = () => api.listUsers().then(setUsers, (err) => onToast(err.message));
  useEffect(() => void load(), []);

  if (editing) {
    return (
      <UserForm
        user={editing === 'new' ? null : editing}
        isMe={editing !== 'new' && editing.id === me.id}
        onSaved={(msg) => {
          onToast(msg);
          setEditing(null);
          void load();
        }}
        onClose={() => setEditing(null)}
      />
    );
  }

  return (
    <Sheet title="Hunters" onClose={onClose}>
      <ul className="list">
        {users.map((u) => (
          <li key={u.id}>
            <button type="button" className="list-row" onClick={() => setEditing(u)}>
              <span className="list-main">
                {u.display_name}
                <span className="list-sub">
                  {u.username}{u.role === 'admin' ? ', admin' : ''}{u.disabled ? ', disabled' : ''}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn primary" onClick={() => setEditing('new')}>Add hunter</button>
      </div>
    </Sheet>
  );
}

function UserForm({ user, isMe, onSaved, onClose }: { user: User | null; isMe: boolean; onSaved: (msg: string) => void; onClose: () => void }) {
  const [username, setUsername] = useState(user?.username ?? '');
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [role, setRole] = useState(user?.role ?? 'member');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSaved(msg);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={user ? user.display_name : 'Add hunter'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!user) {
            void run(() => api.createUser({ username, display_name: displayName || username, password, role }), `Added ${displayName || username}. Tell them their username and password.`);
          } else {
            void run(
              () => api.updateUser(user.id, { display_name: displayName, role, ...(password ? { password } : {}) }),
              password ? `Saved. ${user.display_name} must sign in again with the new password.` : 'Saved.',
            );
          }
        }}
      >
        {!user && (
          <>
            <label className="field-label" htmlFor="u-username">Username</label>
            <input id="u-username" autoCapitalize="none" autoCorrect="off" required value={username} onChange={(e) => setUsername(e.target.value)} />
          </>
        )}
        <label className="field-label" htmlFor="u-name">Name</label>
        <input id="u-name" required={!!user} maxLength={60} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />

        <label className="field-label">Role</label>
        <div className="segmented" role="radiogroup" aria-label="Role">
          {(['member', 'admin'] as const).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={role === r} className={role === r ? 'on' : ''}
              disabled={isMe} onClick={() => setRole(r)}>
              {r === 'member' ? 'Hunter' : 'Admin'}
            </button>
          ))}
        </div>
        <p className="hint">Admins can add hunters and reset passwords.</p>

        <label className="field-label" htmlFor="u-pass">{user ? 'New password (leave empty to keep)' : 'Starting password'}</label>
        <input id="u-pass" type="text" autoComplete="off" required={!user} minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />

        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="submit" className="btn primary" disabled={busy}>{user ? 'Save' : 'Add hunter'}</button>
          {user && !isMe && (
            <button type="button" className={'btn' + (user.disabled ? '' : ' danger')} disabled={busy}
              onClick={() => run(() => api.updateUser(user.id, { disabled: !user.disabled }), user.disabled ? 'Account enabled.' : 'Account disabled.')}>
              {user.disabled ? 'Enable account' : 'Disable account'}
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
