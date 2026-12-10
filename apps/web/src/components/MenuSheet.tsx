// The main menu: things that aren't on the map.
import { Activity, Bell, CalendarDays, ChevronRight, ClipboardList, CloudSun, Footprints, KeyRound, LogOut, NotebookPen, RefreshCw, StickyNote, Sunrise, Users } from 'lucide-react';
import type { SyncStatus } from '../offline/sync';
import { syncText } from './SyncChip';
import type { User } from '@ok-hunt/shared';
import { Sheet } from './Sheet';

interface Props {
  user: User;
  onHuntLogs: () => void;
  onForecast: () => void;
  onPlan: () => void;
  onSeasons: () => void;
  onNotes: () => void;
  onSchedule: () => void;
  onTracks: () => void;
  onAlerts: () => void;
  onUsers: () => void;
  onHealth: () => void;
  onPassword: () => void;
  onSignOut: () => void;
  sync: SyncStatus;
  onSyncNow: () => void;
  onClose: () => void;
}

export function MenuSheet({ user, onHuntLogs, onForecast, onPlan, onSeasons, onNotes, onSchedule, onTracks, onAlerts, onUsers, onHealth, onPassword, onSignOut, sync, onSyncNow, onClose }: Props) {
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
        <Row icon={<Sunrise size={22} aria-hidden />} label="Tomorrow" onClick={onPlan} />
        <Row icon={<CloudSun size={22} aria-hidden />} label="Forecasts: ducks, deer, fish" onClick={onForecast} />
        <Row icon={<NotebookPen size={22} aria-hidden />} label="Hunt logs" onClick={onHuntLogs} />
        <Row icon={<CalendarDays size={22} aria-hidden />} label="Stand schedule" onClick={onSchedule} />
        <Row icon={<Footprints size={22} aria-hidden />} label="GPS tracks" onClick={onTracks} />
        <Row icon={<ClipboardList size={22} aria-hidden />} label="Seasons and limits" onClick={onSeasons} />
        <Row icon={<StickyNote size={22} aria-hidden />} label="Property notes" onClick={onNotes} />
        <Row icon={<Bell size={22} aria-hidden />} label="Phone alerts" onClick={onAlerts} />
        {user.role === 'admin' && <Row icon={<Users size={22} aria-hidden />} label="Hunters" onClick={onUsers} />}
        {user.role === 'admin' && <Row icon={<Activity size={22} aria-hidden />} label="Server health" onClick={onHealth} />}
        <Row
          icon={<RefreshCw size={22} aria-hidden className={sync.busy ? 'spin' : undefined} />}
          label={sync.busy ? 'Syncing…' : 'Sync now'}
          onClick={onSyncNow}
        />
        <Row icon={<KeyRound size={22} aria-hidden />} label="Change password" onClick={onPassword} />
        <Row icon={<LogOut size={22} aria-hidden />} label="Sign out" onClick={onSignOut} />
      </nav>
      <p className="hint">
        {syncText(sync) ?? 'Everything on this phone is on the server.'}
        {sync.lastSync ? ` Last synced ${new Date(sync.lastSync).toLocaleTimeString([], { timeStyle: 'short' })}.` : ''}
      </p>
    </Sheet>
  );
}
