// Zod schemas: one definition gives us both runtime validation (the server
// rejects bad input) and TypeScript types (via z.infer).
//
// SYNC-READY RECORDS
// Every editable record follows the same rules so offline sync (Milestone 4)
// works without a rewrite:
//   - `id` is a UUID created by the CLIENT. A phone with no signal can create a
//     pin and know its permanent id immediately.
//   - `updated_at` is when the user made the edit (the device clock). The server
//     uses it for last-write-wins: an older edit never overwrites a newer one.
//   - deleting sets `deleted_at` instead of removing the row ("soft delete"), so
//     other devices learn about the delete when they sync.
import { z } from 'zod';
import { COMPASS_POINTS } from './compass';
import { PIN_TYPE_KEYS } from './pinTypes';
import { DEFAULT_NORTH_LOCATIONS } from './predictor/config';

const lng = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);
const position = z.tuple([lng, lat]);

export const pointSchema = z.object({
  type: z.literal('Point'),
  coordinates: position,
});

// A linear ring needs at least 4 positions (a triangle + the repeated first point).
const ring = z.array(position).min(4);

export const boundarySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Polygon'), coordinates: z.array(ring).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ring).min(1)).min(1) }),
]);

const isoDate = z.iso.datetime({ offset: true });

/** Fields every synced record carries when the client sends it. */
const syncFields = {
  updated_at: isoDate,
};

export const propertyInputSchema = z.object({
  ...syncFields,
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(5000).default(''),
  boundary: boundarySchema.nullable().default(null),
  // IANA time zone of the property (used for shooting hours / "today").
  timezone: z.string().min(1).max(64).default('America/Chicago'),
  // Places up the flyway where the duck forecast checks for a hard freeze.
  north_locations: z
    .array(z.object({ name: z.string().trim().min(1).max(60), lat, lon: lng }))
    .max(8)
    .default(DEFAULT_NORTH_LOCATIONS),
});
export type PropertyInput = z.infer<typeof propertyInputSchema>;

export const pinInputSchema = z.object({
  ...syncFields,
  property_id: z.uuid(),
  type: z.enum(PIN_TYPE_KEYS),
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(5000).default(''),
  geom: pointSchema,
  // Directions the wind can come FROM and still hunt this spot well.
  good_winds: z.array(z.enum(COMPASS_POINTS)).max(8).default([]),
  // Free-form extras per pin type (e.g. a camera's brand). Kept small on purpose.
  attributes: z.record(z.string(), z.unknown()).default({}),
});
export type PinInput = z.infer<typeof pinInputSchema>;

/** Body of a DELETE: deletes are timestamped edits too, for last-write-wins. */
export const deleteInputSchema = z.object({
  deleted_at: isoDate,
});

// ---- Shapes the server returns ----

interface RecordMeta {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  /** Server-assigned change counter; the sync "bookmark". */
  server_seq: string;
}

export interface Property extends RecordMeta {
  name: string;
  notes: string;
  timezone: string;
  north_locations: PropertyInput['north_locations'];
  boundary: z.infer<typeof boundarySchema> | null;
  center: z.infer<typeof pointSchema> | null;
  /** Area in acres, computed by PostGIS. */
  acres: number | null;
}

export interface Pin extends RecordMeta {
  property_id: string;
  type: PinInput['type'];
  name: string;
  notes: string;
  geom: z.infer<typeof pointSchema>;
  good_winds: PinInput['good_winds'];
  attributes: Record<string, unknown>;
  created_by_name: string | null;
}

/**
 * Result of a write. `applied` is false when the server already had a NEWER
 * version of the record (last-write-wins); `record` is then the server's copy,
 * which the client should adopt.
 */
export interface WriteResult<T> {
  applied: boolean;
  record: T;
}

// ---- Offline sync ----
import type { HuntLog } from './huntLogs';
import type { Photo } from './photos';
import type { User } from './accounts';
import type { StandAssignment, Track } from './fieldwork';
import type { Season } from './seasons';

/** What GET /api/sync returns: everything changed after a bookmark. */
export interface SyncChanges {
  /** The new bookmark: pass it as ?since= next time. */
  seq: number;
  properties: Property[];
  pins: Pin[];
  hunt_logs: HuntLog[];
  photos: Photo[];
  tracks: Track[];
  stand_assignments: StandAssignment[];
  seasons: Season[];
  users: (User & { server_seq: string })[];
}
