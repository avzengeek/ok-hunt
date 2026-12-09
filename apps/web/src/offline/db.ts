// The phone's own database (IndexedDB, through the small `idb` helper).
//
// Every record the app shows lives here, so the app works with no signal.
// The server stays the "source of truth"; this is a copy plus a list of
// edits made on this phone that the server hasn't seen yet (the outbox).
// See docs/sync.md for the whole picture.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { HuntLog, Photo, Pin, Prediction, Property, User } from '@ok-hunt/shared';

/** The record stores that sync with the server, named like the API's. */
export type RecordStore = 'properties' | 'pins' | 'hunt_logs' | 'photos';

/**
 * One edit waiting to be sent. Sent in order (first in, first out), because
 * order matters: a photo's record must reach the server before its image.
 */
export interface OutboxEntry {
  seq?: number; // assigned by IndexedDB
  store: RecordStore;
  recordId: string;
  method: 'PUT' | 'DELETE';
  url: string;
  /** JSON body; for a photo image, the bytes are read from photo_blobs instead. */
  body?: unknown;
  /** True for "upload this photo's image" entries. */
  photoFile?: boolean;
}

interface OkHuntDB extends DBSchema {
  properties: { key: string; value: Property };
  pins: { key: string; value: Pin };
  hunt_logs: { key: string; value: HuntLog };
  photos: { key: string; value: Photo };
  users: { key: string; value: User };
  /** Latest duck forecast per property, keyed by property id. */
  predictions: { key: string; value: Prediction };
  /** Images taken on this phone that aren't uploaded yet, keyed by photo id. */
  photo_blobs: { key: string; value: Blob };
  outbox: { key: number; value: OutboxEntry };
  /** Small settings: the sync bookmark and whose data this is. */
  meta: { key: string; value: unknown };
}

export type DB = IDBPDatabase<OkHuntDB>;

let dbPromise: Promise<DB> | null = null;

export function db(): Promise<DB> {
  // Version 1. Changing the stores later means bumping the number and
  // handling the upgrade from the old version in `upgrade`.
  dbPromise ??= openDB<OkHuntDB>('okhunt', 1, {
    upgrade(d) {
      for (const name of ['properties', 'pins', 'hunt_logs', 'photos', 'users'] as const) {
        d.createObjectStore(name, { keyPath: 'id' });
      }
      d.createObjectStore('predictions'); // key given on put (the property id)
      d.createObjectStore('photo_blobs');
      d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      d.createObjectStore('meta');
    },
  });
  return dbPromise;
}

export const ALL_STORES = [
  'properties', 'pins', 'hunt_logs', 'photos', 'users', 'predictions', 'photo_blobs', 'outbox', 'meta',
] as const;

/** Wipe everything (sign-out, or a different person signs in on this phone). */
export async function clearAll() {
  const d = await db();
  const tx = d.transaction(ALL_STORES, 'readwrite');
  await Promise.all(ALL_STORES.map((s) => tx.objectStore(s).clear()));
  await tx.done;
}
