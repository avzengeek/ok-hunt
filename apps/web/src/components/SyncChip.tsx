// A small chip on the map saying the phone is offline or has unsent edits.
// Hidden when everything is synced, so the map stays clean.
import { CloudOff, RefreshCw } from 'lucide-react';
import type { SyncStatus } from '../offline/sync';

export function syncText(s: SyncStatus): string | null {
  const edits = `${s.pending} edit${s.pending === 1 ? '' : 's'}`;
  if (!s.online) return s.pending ? `Offline. ${edits} saved on this phone.` : 'Offline. Showing saved data.';
  if (s.pending) return s.busy ? `Sending ${edits}…` : `${edits} waiting to send.`;
  return null;
}

export function SyncChip({ status, onClick }: { status: SyncStatus; onClick: () => void }) {
  const text = syncText(status);
  if (!text) return null;
  return (
    <button type="button" className="sync-chip" onClick={onClick}>
      {status.online ? <RefreshCw size={16} aria-hidden /> : <CloudOff size={16} aria-hidden />}
      {text}
    </button>
  );
}
