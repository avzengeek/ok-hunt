// What the screens use to read and save data. It works the same with or
// without signal:
//
//  - Reads come from the phone's database (instant, works offline).
//  - Saves go into the phone's database right away AND into the outbox,
//    then a sync is started. With no signal, the outbox just waits.
//
// So a save "succeeds" as soon as it's on the phone. If the server later
// refuses it, the sync status shows why (see sync.ts).
//
// Only a few things need the server and stay online-only: managing hunters,
// changing your password, looking up past weather, and refreshing the duck
// forecast (the last downloaded forecast still shows offline).
import {
  boundaryAcres,
  lineLengthM,
  readExifDate,
  zonedTimeToUtc,
  type StandAssignment,
  type StandAssignmentInput,
  type Track,
  type TrackInput,
  type TrailCamTag,
  type HuntLog,
  type HuntLogInput,
  type Photo,
  type PhotoInput,
  type Pin,
  type PinInput,
  type Position,
  type ForecastSpecies,
  type Prediction,
  type Property,
  type PropertyInput,
  type Season,
  type SeasonInput,
  type User,
  type WindForecast,
} from '@ok-hunt/shared';
import { api, NetworkError } from '../api';
import { newId, nowIso } from '../ids';
import { shrink } from '../photoShrink';
import { clearAll, db, type OutboxEntry, type RecordStore } from './db';
import { countPending, emitChange, sync } from './sync';

let me: User | null = null;

/**
 * Get the phone's database ready for this person. If someone else's data is
 * on the phone (a different person signed in), it's wiped first.
 */
export async function openStore(user: User) {
  me = user;
  const d = await db();
  if ((await d.get('meta', 'userId')) !== user.id) {
    await clearAll();
    await d.put('meta', user.id, 'userId');
  }
  await countPending();
}

/** Sign-out: remove this person's data from the phone. */
export async function closeStore() {
  me = null;
  await clearAll();
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

// ---- Reading ----

export async function listProperties(): Promise<Property[]> {
  return (await (await db()).getAll('properties')).sort(byName);
}

export async function listPins(propertyId: string): Promise<Pin[]> {
  return (await (await db()).getAll('pins')).filter((p) => p.property_id === propertyId).sort(byName);
}

export async function listHuntLogs(propertyId: string, pinId?: string): Promise<HuntLog[]> {
  const logs = (await (await db()).getAll('hunt_logs')).filter(
    (l) => l.property_id === propertyId && (!pinId || l.pin_id === pinId),
  );
  // Newest hunt first, like the server.
  return logs.sort(
    (a, b) =>
      b.hunt_date.localeCompare(a.hunt_date) ||
      (b.start_at ?? '').localeCompare(a.start_at ?? '') ||
      b.created_at.localeCompare(a.created_at),
  );
}

export async function listPhotos(owner: { pin_id: string } | { hunt_log_id: string }): Promise<Photo[]> {
  const photos = (await (await db()).getAll('photos')).filter((p) =>
    'pin_id' in owner ? p.pin_id === owner.pin_id : p.hunt_log_id === owner.hunt_log_id,
  );
  return photos.sort((a, b) => (a.taken_at ?? a.created_at).localeCompare(b.taken_at ?? b.created_at));
}

/** A property's GPS tracks, newest first. */
export async function listTracks(propertyId: string): Promise<Track[]> {
  const tracks = (await (await db()).getAll('tracks')).filter((t) => t.property_id === propertyId);
  return tracks.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

/** A property's stand assignments from `fromDate` (YYYY-MM-DD) on, soonest first. */
export async function listAssignments(propertyId: string, fromDate = ''): Promise<StandAssignment[]> {
  const order = { am: 0, all: 1, pm: 2 };
  const list = (await (await db()).getAll('stand_assignments')).filter((a) => a.property_id === propertyId && a.hunt_date >= fromDate);
  return list.sort((a, b) => a.hunt_date.localeCompare(b.hunt_date) || order[a.period] - order[b.period]);
}

export async function listUsers(): Promise<User[]> {
  return (await (await db()).getAll('users')).sort((a, b) => a.display_name.localeCompare(b.display_name));
}

/**
 * Where to show a photo from: the copy on this phone if it isn't uploaded
 * yet, otherwise the server (which the service worker caches for offline).
 */
export async function photoSrc(id: string): Promise<string> {
  const blob = await (await db()).get('photo_blobs', id);
  return blob ? URL.createObjectURL(blob) : api.photoUrl(id);
}

// ---- Saving ----

/** Put a record in the phone's database and queue it for the server. */
async function write<T extends { id: string }>(store: RecordStore, record: T, entry: Omit<OutboxEntry, 'store' | 'recordId'>) {
  const d = await db();
  const tx = d.transaction([store, 'outbox'], 'readwrite');
  if (entry.method === 'DELETE') await tx.objectStore(store).delete(record.id);
  else await tx.objectStore(store).put(record as never);
  await tx.objectStore('outbox').add({ ...entry, store, recordId: record.id });
  await tx.done;
  await countPending();
  emitChange();
  void sync();
  return record;
}

/** The fields every record has, filled in for a local save. */
function meta(existing: { created_at: string; created_by: string | null; server_seq: string } | undefined, updatedAt: string) {
  return {
    created_at: existing?.created_at ?? updatedAt,
    updated_at: updatedAt,
    deleted_at: null,
    created_by: existing?.created_by ?? me?.id ?? null,
    updated_by: me?.id ?? null,
    server_seq: existing?.server_seq ?? '0',
  };
}

async function existing<S extends RecordStore>(store: S, id: string) {
  return (await db()).get(store, id);
}

function deleteEntry(url: string): Omit<OutboxEntry, 'store' | 'recordId'> {
  return { method: 'DELETE', url, body: { deleted_at: nowIso() } };
}

export async function saveProperty(id: string, input: PropertyInput): Promise<Property> {
  const old = await existing('properties', id);
  // The server works out the center and acres with PostGIS; work out close
  // enough versions here so they show right away, even offline.
  const ring = input.boundary?.type === 'Polygon' ? input.boundary.coordinates[0] : input.boundary?.coordinates[0]?.[0];
  const center: Position | null = ring?.length
    ? [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length]
    : null;
  const record: Property = {
    ...meta(old, input.updated_at),
    id,
    name: input.name,
    notes: input.notes,
    timezone: input.timezone,
    north_locations: input.north_locations,
    boundary: input.boundary,
    center: center ? { type: 'Point', coordinates: center } : null,
    acres: input.boundary ? boundaryAcres(input.boundary) : null,
  };
  return write('properties', record, { method: 'PUT', url: `/api/properties/${id}`, body: input });
}

export async function deleteProperty(id: string) {
  await write('properties', { id }, deleteEntry(`/api/properties/${id}`));
}

export async function savePin(id: string, input: PinInput): Promise<Pin> {
  const old = await existing('pins', id);
  const record: Pin = {
    ...meta(old, input.updated_at),
    ...input,
    id,
    created_by_name: old?.created_by_name ?? me?.display_name ?? null,
  };
  return write('pins', record, { method: 'PUT', url: `/api/pins/${id}`, body: input });
}

export async function deletePin(id: string) {
  await write('pins', { id }, deleteEntry(`/api/pins/${id}`));
}

export async function saveHuntLog(id: string, input: HuntLogInput): Promise<HuntLog> {
  const old = await existing('hunt_logs', id);
  const pin = input.pin_id ? await existing('pins', input.pin_id) : undefined;
  const { updated_at: _, ...fields } = input;
  const record: HuntLog = {
    ...meta(old, input.updated_at),
    ...fields,
    id,
    created_by_name: old?.created_by_name ?? me?.display_name ?? null,
    pin_name: pin?.name ?? null,
  };
  return write('hunt_logs', record, { method: 'PUT', url: `/api/hunt-logs/${id}`, body: input });
}

export async function deleteHuntLog(id: string) {
  await write('hunt_logs', { id }, deleteEntry(`/api/hunt-logs/${id}`));
}

export async function saveTrack(id: string, input: TrackInput): Promise<Track> {
  const old = await existing('tracks', id);
  const { updated_at: _, ...fields } = input;
  const record: Track = {
    ...meta(old, input.updated_at),
    ...fields,
    id,
    started_at: new Date(input.points[0][2] * 1000).toISOString(),
    ended_at: new Date(input.points[input.points.length - 1][2] * 1000).toISOString(),
    // The server works it out with PostGIS; this is the same within a few meters.
    length_m: Math.round(lineLengthM(input.points)),
    created_by_name: old?.created_by_name ?? me?.display_name ?? null,
  };
  return write('tracks', record, { method: 'PUT', url: `/api/tracks/${id}`, body: input });
}

export async function deleteTrack(id: string) {
  await write('tracks', { id }, deleteEntry(`/api/tracks/${id}`));
}

export async function saveAssignment(id: string, input: StandAssignmentInput): Promise<StandAssignment> {
  const old = await existing('stand_assignments', id);
  const pin = await existing('pins', input.pin_id);
  const { updated_at: _, ...fields } = input;
  const record: StandAssignment = { ...meta(old, input.updated_at), ...fields, id, property_id: pin?.property_id ?? '' };
  return write('stand_assignments', record, { method: 'PUT', url: `/api/stand-assignments/${id}`, body: input });
}

export async function deleteAssignment(id: string) {
  await write('stand_assignments', { id }, deleteEntry(`/api/stand-assignments/${id}`));
}

/** Seasons and bag limits (Milestone 10). Not tied to a property. */
export async function listSeasons(): Promise<Season[]> {
  const all = await (await db()).getAll('seasons');
  return all.sort((a, b) => a.start_date.localeCompare(b.start_date) || a.name.localeCompare(b.name));
}

export async function saveSeason(id: string, input: SeasonInput): Promise<Season> {
  const old = await existing('seasons', id);
  const { updated_at: _, ...fields } = input;
  const record: Season = { ...meta(old, input.updated_at), ...fields, id };
  return write('seasons', record, { method: 'PUT', url: `/api/seasons/${id}`, body: input });
}

export async function deleteSeason(id: string) {
  await write('seasons', { id }, deleteEntry(`/api/seasons/${id}`));
}

/**
 * When was this picture taken? Best: the date the camera wrote inside the
 * JPEG (EXIF), read as the property's local time. It has to be read BEFORE
 * shrinking, because shrinking redraws the image and drops the EXIF.
 * Fallback: the file's own date, which is often when it was copied instead.
 */
async function takenAt(file: File, propertyId: string): Promise<string | null> {
  try {
    // EXIF sits in the first few kilobytes; don't read a whole 8 MB file.
    const local = readExifDate(await file.slice(0, 256 * 1024).arrayBuffer());
    if (local) {
      const property = await existing('properties', propertyId);
      return zonedTimeToUtc(local, property?.timezone ?? 'America/Chicago');
    }
  } catch {
    // Unreadable header: fall through to the file date.
  }
  return file.lastModified ? new Date(file.lastModified).toISOString() : null;
}

/**
 * Add a photo: shrink it, keep the image on the phone, and queue two
 * uploads (the record, then the image). It shows right away from the
 * phone's copy; once uploaded, that copy is deleted to save space.
 */
export async function addPhoto(
  file: File,
  owner: { property_id: string; pin_id?: string; hunt_log_id?: string },
  tags: TrailCamTag[] = [],
): Promise<Photo> {
  const taken = await takenAt(file, owner.property_id);
  const { blob, width, height } = await shrink(file);
  const id = newId();
  const input: PhotoInput = {
    updated_at: nowIso(),
    property_id: owner.property_id,
    pin_id: owner.pin_id ?? null,
    hunt_log_id: owner.hunt_log_id ?? null,
    caption: '',
    taken_at: taken,
    width,
    height,
    tags,
  };
  const record: Photo = {
    ...input,
    id,
    has_file: true, // as far as this phone is concerned
    mime_type: 'image/jpeg',
    size_bytes: blob.size,
    created_at: input.updated_at,
    deleted_at: null,
    created_by: me?.id ?? null,
    created_by_name: me?.display_name ?? null,
    server_seq: '0',
  };
  const d = await db();
  const tx = d.transaction(['photos', 'photo_blobs', 'outbox'], 'readwrite');
  await tx.objectStore('photos').put(record);
  await tx.objectStore('photo_blobs').put(blob, id);
  await tx.objectStore('outbox').add({ store: 'photos', recordId: id, method: 'PUT', url: `/api/photos/${id}`, body: input });
  await tx.objectStore('outbox').add({ store: 'photos', recordId: id, method: 'PUT', url: `/api/photos/${id}/file`, photoFile: true });
  await tx.done;
  await countPending();
  emitChange();
  void sync();
  return record;
}

/** Change a photo's tags or caption (its image never changes). */
export async function updatePhoto(id: string, changes: { tags?: TrailCamTag[]; caption?: string }): Promise<Photo | undefined> {
  const old = await existing('photos', id);
  if (!old) return undefined;
  const input: PhotoInput = {
    updated_at: nowIso(),
    property_id: old.property_id,
    pin_id: old.pin_id,
    hunt_log_id: old.hunt_log_id,
    caption: changes.caption ?? old.caption,
    taken_at: old.taken_at,
    width: old.width,
    height: old.height,
    tags: changes.tags ?? old.tags ?? [],
  };
  return write('photos', { ...old, ...input }, { method: 'PUT', url: `/api/photos/${id}`, body: input });
}

export async function deletePhoto(id: string) {
  await (await db()).delete('photo_blobs', id);
  await write('photos', { id }, deleteEntry(`/api/photos/${id}`));
}

// ---- Forecasts: online when possible, else the last one downloaded ----
// Saved per property and forecast ("<property id>:deer"). Duck forecasts
// saved before deer and fish existed sit under the bare property id.

const cacheKey = (propertyId: string, species: ForecastSpecies) => `${propertyId}:${species}`;

async function cachePrediction(propertyId: string, species: ForecastSpecies, prediction: Prediction | null) {
  if (prediction) await (await db()).put('predictions', prediction, cacheKey(propertyId, species));
  return prediction;
}

/** Returns the forecast and whether it came from the phone's cache. */
export async function getPrediction(propertyId: string, species: ForecastSpecies): Promise<{ prediction: Prediction | null; cached: boolean }> {
  try {
    const { prediction } = await api.getPrediction(propertyId, species);
    return { prediction: await cachePrediction(propertyId, species, prediction), cached: false };
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    const d = await db();
    const saved = (await d.get('predictions', cacheKey(propertyId, species))) ??
      (species === 'duck' ? await d.get('predictions', propertyId) : undefined);
    return { prediction: saved ?? null, cached: true };
  }
}

/** Download fresh weather and re-score (all three; returns the one asked
 *  for). Needs signal. */
export async function refreshPrediction(propertyId: string, species: ForecastSpecies): Promise<Prediction | null> {
  const { prediction } = await api.refreshPrediction(propertyId, species);
  return cachePrediction(propertyId, species, prediction);
}

/**
 * Hour-by-hour wind for the map. A copy is kept on the phone (in the `meta`
 * store, so no database upgrade was needed), so the wind layer and scent
 * cones still work with no signal, from the last forecast downloaded.
 */
export async function getWind(propertyId: string): Promise<{ wind: WindForecast | null; cached: boolean }> {
  const key = `wind:${propertyId}`;
  try {
    const { wind } = await api.getWind(propertyId);
    if (wind) await (await db()).put('meta', wind, key);
    return { wind, cached: false };
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    const saved = (await (await db()).get('meta', key)) as WindForecast | undefined;
    return { wind: saved ?? null, cached: true };
  }
}

/**
 * All three forecasts at once (for the Tomorrow screen). Each comes from the
 * server when there's signal, else from the phone's saved copy; a missing
 * one is null.
 */
export async function getAllPredictions(propertyId: string): Promise<Record<ForecastSpecies, Prediction | null>> {
  const [duck, deer, fish] = await Promise.all((['duck', 'deer', 'fish'] as const).map((s) =>
    getPrediction(propertyId, s).then((r) => r.prediction, () => null)));
  return { duck, deer, fish };
}
