// Moving changes between this phone and the server.
//
// Two directions:
//  1. UPLOAD (flush the outbox): send each waiting edit, oldest first. The
//     server answers with its copy of the record, which we keep.
//  2. DOWNLOAD: ask GET /api/sync?since=<bookmark> for everything other
//     people changed, and store it.
//
// Always upload first. Otherwise a download could briefly show the server's
// older copy of something you just edited.
//
// When does it run? When the app opens, when the phone gets signal back
// ("online" event), every 2 minutes while the app is on screen, right after
// you save something, and when you tap "Sync now".
import { api, HttpError, NetworkError, request } from '../api';
import { db, SYNCED_STORES, type RecordStore } from './db';

export interface SyncStatus {
  /** True while a sync is running. */
  busy: boolean;
  /** False when the last attempt couldn't reach the server. */
  online: boolean;
  /** Edits on this phone not yet on the server. */
  pending: number;
  /** When the last full sync finished. */
  lastSync: string | null;
  /** Edits the server refused (bad data); shown once, then dropped. */
  rejected: string[];
}

let status: SyncStatus = { busy: false, online: navigator.onLine, pending: 0, lastSync: null, rejected: [] };

// ---- Tiny event system: the UI listens for "data changed" and "status" ----
const changeListeners = new Set<() => void>();
const statusListeners = new Set<(s: SyncStatus) => void>();

export function onDataChange(fn: () => void) {
  changeListeners.add(fn);
  return () => void changeListeners.delete(fn);
}
export function onStatus(fn: (s: SyncStatus) => void) {
  statusListeners.add(fn);
  fn(status);
  return () => void statusListeners.delete(fn);
}
export function emitChange() {
  changeListeners.forEach((fn) => fn());
}
function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  statusListeners.forEach((fn) => fn(status));
}
export function getStatus() {
  return status;
}
export function clearRejected() {
  setStatus({ rejected: [] });
}

export async function countPending() {
  const n = await (await db()).count('outbox');
  setStatus({ pending: n });
  return n;
}

const LABEL: Record<RecordStore, string> = {
  properties: 'property', pins: 'pin', hunt_logs: 'hunt log', photos: 'photo',
  tracks: 'GPS track', stand_assignments: 'stand assignment', seasons: 'season',
};

/**
 * Send waiting edits, oldest first. Stops at the first one that fails for a
 * reason that might go away (no signal, server down, signed out) and leaves
 * the rest for next time. Returns false if it had to stop.
 */
async function flush(): Promise<boolean> {
  const d = await db();
  for (;;) {
    const entry = (await d.getAll('outbox', undefined, 1))[0];
    if (!entry) return true;
    let result: unknown;
    try {
      let body = entry.body;
      if (entry.photoFile) {
        body = await d.get('photo_blobs', entry.recordId);
        if (!body) {
          // Image gone (shouldn't happen); nothing to send.
          await d.delete('outbox', entry.seq!);
          continue;
        }
      }
      result = await request<unknown>(entry.method, entry.url, body);
    } catch (err) {
      if (err instanceof NetworkError) return false;
      const code = err instanceof HttpError ? err.status : 0;
      // 401 = signed out; 408/429/5xx = try again later.
      if (code === 401 || code === 408 || code === 429 || code >= 500 || code === 0) return false;
      // Any other 4xx: the server will never accept this edit (bad data, or a
      // photo for a record that was deleted). Drop it, tell the person, and
      // take the local copy out; the next full download puts back the
      // server's version if there is one.
      await d.delete('outbox', entry.seq!);
      await d.delete(entry.store, entry.recordId);
      if (entry.photoFile) await d.delete('photo_blobs', entry.recordId);
      await d.put('meta', 0, 'bookmark'); // force a full download
      setStatus({ rejected: [...status.rejected, `A ${LABEL[entry.store]} could not be saved: ${(err as Error).message}`] });
      emitChange();
      continue;
    }

    await d.delete('outbox', entry.seq!);
    // Keep the server's copy, unless more edits to the same record are still
    // waiting (they're newer than this answer).
    const record = entry.photoFile ? result : (result as { record: unknown }).record;
    const stillPending = (await d.getAll('outbox')).some((e) => e.recordId === entry.recordId);
    if (!stillPending && record) await putOrRemove(entry.store, record as never);
    if (entry.photoFile) await d.delete('photo_blobs', entry.recordId); // the server has it now
    await countPending();
    emitChange();
  }
}

/** Store a record, or remove it if it's deleted. */
async function putOrRemove(store: RecordStore | 'users', record: { id: string; deleted_at?: string | null }) {
  const d = await db();
  if (record.deleted_at) await d.delete(store, record.id);
  else await d.put(store, record as never);
}

/**
 * Get changes from the server. `full` downloads everything (done each time
 * the app opens) and also removes local records the server no longer has.
 */
async function download(full: boolean) {
  const d = await db();
  const since = full ? 0 : ((await d.get('meta', 'bookmark')) as number | undefined) ?? 0;
  const changes = await api.sync(since);
  // Records with edits still waiting keep the phone's version for now.
  const pendingIds = new Set((await d.getAll('outbox')).map((e) => e.recordId));

  const stores = SYNCED_STORES;
  const tx = d.transaction([...stores, 'meta' as const], 'readwrite');
  for (const store of stores) {
    const os = tx.objectStore(store);
    const rows = changes[store] as { id: string; deleted_at?: string | null }[];
    if (since === 0) {
      // Full download: anything local that the server didn't send (and isn't
      // waiting to be uploaded) is gone from the server. Remove it.
      const keep = new Set(rows.map((r) => r.id));
      for (const key of await os.getAllKeys()) if (!keep.has(key) && !pendingIds.has(key)) await os.delete(key);
    }
    for (const row of rows) {
      if (pendingIds.has(row.id)) continue;
      if (row.deleted_at) await os.delete(row.id);
      else await os.put(row as never);
    }
  }
  await tx.objectStore('meta').put(changes.seq, 'bookmark');
  await tx.done;
  emitChange();
}

// Only one sync at a time. A request while one runs is remembered and done
// right after (so an edit saved mid-sync still goes up promptly).
let running: Promise<void> | null = null;
let again = false;

export function sync(opts: { full?: boolean } = {}): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    setStatus({ busy: true });
    let full = opts.full ?? false;
    do {
      again = false;
      try {
        const sent = await flush();
        if (!sent) {
          setStatus({ online: navigator.onLine && (await reachable()) });
          break;
        }
        await download(full);
        full = false;
        setStatus({ online: true, lastSync: new Date().toISOString() });
      } catch (err) {
        if (!(err instanceof NetworkError)) console.warn('Sync failed', err);
        setStatus({ online: !(err instanceof NetworkError) });
        break;
      }
    } while (again);
    await countPending();
    setStatus({ busy: false });
    running = null;
  })();
  return running;
}

/** Can we reach the server at all? (Tells "offline" apart from "server error".) */
async function reachable() {
  try {
    await request('GET', '/api/health');
    return true;
  } catch {
    return false;
  }
}

/** Start the automatic syncing. Returns a function that stops it. */
export function startAutoSync() {
  void sync({ full: true });
  const onOnline = () => void sync();
  const onVisible = () => document.visibilityState === 'visible' && void sync();
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(() => document.visibilityState === 'visible' && void sync(), 2 * 60_000);
  return () => {
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
  };
}
