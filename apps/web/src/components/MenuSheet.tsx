// The main menu: things that aren't on the map.
import { Bird, ChevronRight, KeyRound, LogOut, NotebookPen, Users } from 'lucide-react';
import type { User } from '@ok-hunt/shared';
import { Sheet } from './Sheet';

interface Props {
  user: User;
  onHuntLogs: () => void;
  onForecast: () => void;
  onUsers: () => void;
  onPassword: () => void;
  onSignOut: () => void;
  onClose: () => void;
}

export function MenuSheet({ user, onHuntLogs, onForecast, onUsers, onPassword, onSignOut, onClose }: Props) {
  const Row = ({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) => (
    <button type="button" className="menu-row" onClick={onClick}>
      {icon}
      <span>{label}</span>
      <ChevronRight size={20} aria-hidden className="chevron" />
    </button>
  );
  return (
    <Sheet title="Menu" onClose={onClose}>
      <p className="hint">Signed in as {user.display_name}{user.role === 'admin' ? ' (admin)' : ''}.</p>
      <nav className="menu">
        <Row icon={<Bird size={22} aria-hidden />} label="Duck forecast" onClick={onForecast} />
        <Row icon={<NotebookPen size={22} aria-hidden />} label="Hunt logs" onClick={onHuntLogs} />
        {user.role === 'admin' && <Row icon={<Users size={22} aria-hidden />} label="Hunters" onClick={onUsers} />}
        <Row icon={<KeyRound size={22} aria-hidden />} label="Change password" onClick={onPassword} />
        <Row icon={<LogOut size={22} aria-hidden />} label="Sign out" onClick={onSignOut} />
      </nav>
    </Sheet>
  );
}
