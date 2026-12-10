// Milestone 5 records: GPS tracks, stand assignments, trail camera tags, and
// phone alerts. Same sync rules as pins (see schemas.ts): client-made UUID,
// `updated_at` for last-write-wins, soft delete.
import { FORECAST_SPECIES_KEYS } from './predictor';
import { z } from 'zod';

const isoDateTime = z.iso.datetime({ offset: true });
const lng = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);

interface RecordMeta {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  server_seq: string;
}

// ------------------------------------------------------------------ GPS tracks

export const TRACK_KINDS = [
  { key: 'walk', label: 'Walk' },
  { key: 'blood_trail', label: 'Blood trail' },
  { key: 'other', label: 'Other' },
] as const;
export type TrackKind = (typeof TRACK_KINDS)[number]['key'];
const TRACK_KIND_KEYS = TRACK_KINDS.map((k) => k.key) as [TrackKind, ...TrackKind[]];

/** One GPS fix: [longitude, latitude, time as Unix seconds]. */
export const trackPointSchema = z.tuple([lng, lat, z.number().int().min(0)]);
export type TrackPoint = z.infer<typeof trackPointSchema>;

/** About 28 hours at one fix every 5 seconds: far more than any real walk. */
export const MAX_TRACK_POINTS = 20000;

export const trackInputSchema = z.object({
  updated_at: isoDateTime,
  property_id: z.uuid(),
  name: z.string().trim().max(120).default(''),
  kind: z.enum(TRACK_KIND_KEYS).default('walk'),
  notes: z.string().max(5000).default(''),
  // In time order. A track needs two fixes to be a line.
  points: z
    .array(trackPointSchema)
    .min(2)
    .max(MAX_TRACK_POINTS)
    .refine((pts) => pts.every((p, i) => i === 0 || p[2] >= pts[i - 1][2]), {
      message: 'Track points must be in time order.',
    }),
});
export type TrackInput = z.infer<typeof trackInputSchema>;

export interface Track extends RecordMeta, TrackInput {
  /** First and last fix times (from the points). */
  started_at: string;
  ended_at: string;
  /** Length along the ground, computed by PostGIS. */
  length_m: number;
  created_by_name: string | null;
}

// ------------------------------------------------------------------ stand assignments

export const SIT_PERIODS = [
  { key: 'am', label: 'Morning' },
  { key: 'pm', label: 'Evening' },
  { key: 'all', label: 'All day' },
] as const;
export type SitPeriod = (typeof SIT_PERIODS)[number]['key'];
const SIT_PERIOD_KEYS = SIT_PERIODS.map((p) => p.key) as [SitPeriod, ...SitPeriod[]];

export const standAssignmentInputSchema = z.object({
  updated_at: isoDateTime,
  pin_id: z.uuid(),
  user_id: z.uuid(),
  hunt_date: z.iso.date(),
  period: z.enum(SIT_PERIOD_KEYS).default('all'),
  note: z.string().max(1000).default(''),
});
export type StandAssignmentInput = z.infer<typeof standAssignmentInputSchema>;

export interface StandAssignment extends RecordMeta, StandAssignmentInput {
  /** From the pin, so the app can list a property's assignments. */
  property_id: string;
}

/** Do two sits on the same stand and day overlap? ("All day" overlaps both.) */
export function sitsOverlap(a: SitPeriod, b: SitPeriod) {
  return a === 'all' || b === 'all' || a === b;
}

/**
 * Other assignments that clash with `a`: same stand, same day, overlapping
 * time. The server allows clashes (an offline phone can't check), so the app
 * shows a warning instead.
 */
export function assignmentConflicts<T extends Pick<StandAssignment, 'id' | 'pin_id' | 'hunt_date' | 'period' | 'deleted_at'>>(
  a: Pick<StandAssignment, 'id' | 'pin_id' | 'hunt_date' | 'period'>,
  all: T[],
): T[] {
  return all.filter(
    (b) => b.id !== a.id && !b.deleted_at && b.pin_id === a.pin_id && b.hunt_date === a.hunt_date && sitsOverlap(a.period, b.period),
  );
}

// ------------------------------------------------------------------ trail cameras

export const TRAIL_CAM_TAGS = [
  { key: 'buck', label: 'Buck' },
  { key: 'doe', label: 'Doe' },
  { key: 'fawn', label: 'Fawn' },
  { key: 'hogs', label: 'Hogs' },
  { key: 'turkey', label: 'Turkey' },
  { key: 'coyote', label: 'Coyote' },
  { key: 'bobcat', label: 'Bobcat' },
  { key: 'people', label: 'People' },
  { key: 'other', label: 'Other' },
] as const;
export type TrailCamTag = (typeof TRAIL_CAM_TAGS)[number]['key'];
export const TRAIL_CAM_TAG_KEYS = TRAIL_CAM_TAGS.map((t) => t.key) as [TrailCamTag, ...TrailCamTag[]];

// ------------------------------------------------------------------ phone alerts

export const ALERT_TOPICS = [...FORECAST_SPECIES_KEYS, 'plan'] as const;
export type AlertTopic = (typeof ALERT_TOPICS)[number];

/** What a browser's PushSubscription.toJSON() gives us. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  keys: z.object({
    p256dh: z.string().min(10).max(200),
    auth: z.string().min(10).max(100),
  }),
  /** Which alerts this phone wants: "great day" alerts per forecast, and
   *  'plan' (the evening-before plan, Milestone 10). Left out: keep what the
   *  server has (a new phone starts with ducks). */
  topics: z.array(z.enum(ALERT_TOPICS)).max(ALERT_TOPICS.length).optional(),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** What a notification carries; the service worker shows it. */
export interface PushMessage {
  title: string;
  body: string;
  /** Page to open when the notification is tapped. */
  url: string;
  /** Same tag = the new notification replaces the old one. */
  tag?: string;
}

// ------------------------------------------------------------------ recording a track

/** Fixes less precise than this (meters) are skipped: under trees a phone can be 100 m off. */
export const MAX_FIX_ACCURACY_M = 35;
/** Keep a fix only after moving this far, so standing still doesn't pile up points. */
export const MIN_STEP_M = 8;
/** Faster than this (m/s, ~55 mph) between fixes is a GPS glitch, not a hunter. */
export const MAX_SPEED_MS = 25;

/**
 * Should a new GPS fix be added to the track being recorded?
 * `distance` is passed in (lineLengthM / distanceM from geo.ts) to keep this
 * file free of map math.
 */
export function shouldKeepFix(prev: TrackPoint | undefined, next: TrackPoint, accuracyM: number, distance: (a: TrackPoint, b: TrackPoint) => number) {
  if (!(accuracyM <= MAX_FIX_ACCURACY_M)) return false;
  if (!prev) return true;
  if (next[2] < prev[2]) return false;
  const d = distance(prev, next);
  if (d < MIN_STEP_M) return false;
  const seconds = Math.max(1, next[2] - prev[2]);
  return d / seconds <= MAX_SPEED_MS;
}
