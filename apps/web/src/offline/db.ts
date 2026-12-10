// The phone's own database (IndexedDB, through the small `idb` helper).
//
// Every record the app shows lives here, so the app works with no signal.
// The server stays the "source of truth"; this is a copy plus a list of
// edits made on this phone that the server hasn't seen yet (the outbox).
// See docs/sync.md for the whole picture.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { HuntLog, Photo, Pin, Prediction, Property, Season, StandAssignment, Track, User } from '@ok-hunt/shared';

/** The record stores that sync with the server, named like the API's. */
export type RecordStore = 'properties' | 'pins' | 'hunt_logs' | 'photos' | 'tracks' | 'stand_assignments' | 'seasons';

/** Every store that the sync download fills. */
export const SYNCED_STORES = ['properties', 'pins', 'hunt_logs', 'photos', 'tracks', 'stand_assignments', 'seasons', 'users'] as const;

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
  tracks: { key: string; value: Track };
  stand_assignments: { key: string; value: StandAssignment };
  seasons: { key: string; value: Season };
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
  // Changing the stores means bumping the version number and adding a step
  // to `upgrade`. A phone runs every step it hasn't run yet, in order:
  // a new install runs them all, a phone on version 1 runs only step 2.
  dbPromise ??= openDB<OkHuntDB>('okhunt', 3, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        for (const name of ['properties', 'pins', 'hunt_logs', 'photos', 'users'] as const) {
          d.createObjectStore(name, { keyPath: 'id' });
        }
        d.createObjectStore('predictions'); // key given on put (the property id)
        d.createObjectStore('photo_blobs');
        d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        d.createObjectStore('meta');
      }
      if (oldVersion < 2) {
        // Milestone 5. They fill on the next full download (every app open).
        d.createObjectStore('tracks', { keyPath: 'id' });
        d.createObjectStore('stand_assignments', { keyPath: 'id' });
      }
      if (oldVersion < 3) {
        // Milestone 10: seasons and bag limits.
        d.createObjectStore('seasons', { keyPath: 'id' });
      }
    },
    // An older copy of the app (another tab, or the page from before an
    // update) is holding the database open and blocking an upgrade. Let go
    // and reload so it becomes the new version too.
    blocking() {
      void dbPromise?.then((d) => d.close());
      dbPromise = null;
      location.reload();
    },
  });
  return dbPromise;
}

export const ALL_STORES = [
  ...SYNCED_STORES, 'predictions', 'photo_blobs', 'outbox', 'meta',
] as const;

/** Wipe everything (sign-out, or a different person signs in on this phone). */
export async function clearAll() {
  const d = await db();
  const tx = d.transaction(ALL_STORES, 'readwrite');
  await Promise.all(ALL_STORES.map((s) => tx.objectStore(s).clear()));
  await tx.done;
}
