// React glue: re-render when synced data changes or the sync status moves.
import { useSyncExternalStore } from 'react';
import { getStatus, onDataChange, onStatus } from './sync';

let version = 0;
onDataChange(() => version++);

/**
 * A number that goes up whenever the phone's data changes (a save here, or
 * a download from the server). Put it in an effect's dependency list to
 * re-read data when that happens.
 */
export function useDataVersion() {
  return useSyncExternalStore(onDataChange, () => version);
}

export function useSyncStatus() {
  return useSyncExternalStore(onStatus, getStatus);
}
