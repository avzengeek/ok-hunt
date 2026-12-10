// The whole app screen: a full-screen map, a top bar (property + map layer),
// a bottom action bar, and bottom sheets for editing.
//
// The app is always in one "mode" — browsing, placing a pin, moving a pin, or
// drawing a boundary. Keeping that in ONE state value (instead of several
// booleans) makes impossible combinations impossible.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Map as MapLibreMap, LngLatBoundsLike } from 'maplibre-gl';
import {
  OVERLAY_SOURCES,
  TILE_SOURCES,
  type Pin,
  type Position,
  type HuntLog,
  type ForecastSpecies,
  FORECAST_SPECIES_KEYS,
  type Prediction,
  type Property,
  type PropertyInput,
  type Track,
  type User,
  type WindForecast,
  upcomingHours,
  addBoundaryPiece,
  removeBoundaryPiece,
  type BoundaryGeometry,
} from '@ok-hunt/shared';
import { api, NetworkError } from './api';
import * as store from './offline/store';
import { clearRejected, getStatus, startAutoSync, sync } from './offline/sync';
import { useDataVersion, useSyncStatus } from './offline/hooks';
import { newId, nowIso } from './ids';
import { MapView } from './map/MapView';
import { PinSheet, type PinDraft } from './components/PinSheet';
import { PropertySheet } from './components/PropertySheet';
import { LayersSheet } from './components/LayersSheet';
import { MenuSheet } from './components/MenuSheet';
import { PasswordSheet } from './components/PasswordSheet';
import { UsersSheet } from './components/UsersSheet';
import { HuntLogSheet } from './components/HuntLogSheet';
import { HuntLogList } from './components/HuntLogList';
import { Sheet } from './components/Sheet';
import { ForecastSheet } from './components/ForecastSheet';
import { TodayCard } from './components/TodayCard';
import { SyncChip } from './components/SyncChip';
import { ScheduleSheet } from './components/StandSchedule';
import { RecordingBar, TrackSheet, TracksSheet, trackTitle, useRecorder, type TrackDraft } from './components/Tracks';
import { AlertsSheet } from './components/AlertsSheet';
import { HealthSheet } from './components/HealthSheet';
import { WindPanel } from './components/WindPanel';
import { PlanSheet } from './components/PlanSheet';
import { SeasonsSheet } from './components/SeasonsSheet';
import { NotesSheet } from './components/NotesSheet';
import { refreshSubscription } from './alerts';
import { resumeRecording, startRecording, stopRecording } from './tracks/recorder';
import { Footprints, Layers, LocateFixed, Maximize2, Menu, Plus, Undo2 } from 'lucide-react';

type Mode =
  | { kind: 'browse' }
  | { kind: 'place-pin' }
  | { kind: 'move-pin'; draft: PinDraft }
  // add: drawing one more piece of the boundary (true) or a whole new one.
  | { kind: 'draw-boundary'; points: Position[]; add: boolean };

// Small "remember my choice" helpers (localStorage survives app restarts).
const remember = (key: string, value: string) => localStorage.setItem(`okhunt.${key}`, value);
const recall = (key: string) => localStorage.getItem(`okhunt.${key}`);

/** Bounding box [[west, south], [east, north]] of a list of positions. */
function bounds(positions: Position[]): LngLatBoundsLike | null {
  if (!positions.length) return null;
  let [w, s] = positions[0];
  let [e, n] = positions[0];
  for (const [x, y] of positions) {
    w = Math.min(w, x); e = Math.max(e, x);
    s = Math.min(s, y); n = Math.max(n, y);
  }
  return [[w, s], [e, n]];
}

function propertyPositions(p: Property | undefined): Position[] {
  if (!p?.boundary) return [];
  const polys = p.boundary.type === 'Polygon' ? [p.boundary.coordinates] : p.boundary.coordinates;
  return polys.flat(2) as unknown as Position[];
}

/** The fields the API expects when saving a property. */
function propertyInput(p: Property, patch: Partial<PropertyInput> = {}): PropertyInput {
  return {
    name: p.name, notes: p.notes, timezone: p.timezone, boundary: p.boundary,
    north_locations: p.north_locations, updated_at: nowIso(), ...patch,
  };
}

/** Sheets that aren't about the map itself. Only one is open at a time. */
type Panel =
  | { kind: 'menu' }
  | { kind: 'logs' }
  | { kind: 'log'; log: HuntLog | null; pinId?: string | null; back: 'logs' | 'pin' | null }
  | { kind: 'forecast'; back?: 'plan' }
  | { kind: 'users' }
  | { kind: 'password' }
  | { kind: 'schedule' }
  | { kind: 'tracks' }
  | { kind: 'track'; draft: TrackDraft }
  | { kind: 'alerts' }
  | { kind: 'plan' }
  | { kind: 'seasons' }
  | { kind: 'notes' }
  | { kind: 'health' };

export function App({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [baseLayerId, setBaseLayerId] = useState(recall('baseLayer') ?? TILE_SOURCES[0].id);
  const [overlayIds, setOverlayIds] = useState<string[]>(() => JSON.parse(recall('overlays') ?? '[]'));
  const [layersOpen, setLayersOpen] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [properties, setProperties] = useState<Property[]>([]);
  const [propertyId, setPropertyId] = useState<string | null>(recall('propertyId'));
  const [pins, setPins] = useState<Pin[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: 'browse' });
  const [pinDraft, setPinDraft] = useState<PinDraft | null>(null);
  const [propertySheet, setPropertySheet] = useState<'new' | 'edit' | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [logs, setLogs] = useState<HuntLog[]>([]);
  // Which forecast the card and sheet show: ducks, deer or fish.
  const [species, setSpecies] = useState<ForecastSpecies>(() => {
    const saved = recall('forecastSpecies');
    return (FORECAST_SPECIES_KEYS as readonly string[]).includes(saved ?? '') ? (saved as ForecastSpecies) : 'duck';
  });
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  // True when the forecast shown is the phone's saved copy (no signal).
  const [predictionCached, setPredictionCached] = useState(false);
  const version = useDataVersion();
  const syncStatus = useSyncStatus();
  const [refreshing, setRefreshing] = useState(false);
  // ---- GPS tracks ----
  const [tracks, setTracks] = useState<Track[]>([]);
  const [showTracks, setShowTracks] = useState(recall('showTracks') !== 'off');
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const recorder = useRecorder();
  // Latest fix from the map's blue-dot tracker, if it's running.
  const lastFix = useRef<{ position: Position; at: number } | null>(null);

  // ---- Wind layer (Milestone 9) ----
  const [windOn, setWindOn] = useState(recall('wind') === 'on');
  const [wind, setWind] = useState<{ data: WindForecast | null; cached: boolean } | null>(null);
  /** The hour picked on the slider (ms), or null for "now". */
  const [windT, setWindT] = useState<number | null>(null);
  /** Moves on every few minutes, so "now" on the slider keeps up. */
  const [clockTick, setClockTick] = useState(() => Date.now());
  const property = properties.find((p) => p.id === propertyId);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 4000);
  }, []);

  // ---- Syncing with the server (see offline/sync.ts) ----
  useEffect(() => startAutoSync(), []);

  // ---- Things to pick up when the app opens ----
  useEffect(() => {
    // A track recording the phone interrupted (iOS reloads apps it paused).
    if (resumeRecording()) showToast('Still recording your track.');
    // Phone alerts: remind the server this phone wants them.
    void refreshSubscription();
    // Opened from a "great day" notification: show that property's forecast.
    const params = new URLSearchParams(location.search);
    const forecastFor = params.get('forecast');
    if (forecastFor) {
      setPropertyId(forecastFor);
      const which = params.get('species') ?? 'duck';
      if ((FORECAST_SPECIES_KEYS as readonly string[]).includes(which)) setSpecies(which as ForecastSpecies);
      setPanel({ kind: 'forecast' });
      history.replaceState(null, '', '/');
    }
    // Opened from the evening "tomorrow's plan" notification.
    if (params.get('plan')) {
      const planFor = params.get('property');
      if (planFor) setPropertyId(planFor);
      setPanel({ kind: 'plan' });
      history.replaceState(null, '', '/');
    }
    // Opened from a "server needs attention" notification (admins).
    if (params.get('health')) {
      setPanel({ kind: 'health' });
      history.replaceState(null, '', '/');
    }
  }, [showToast]);
  // Tell the person about edits the server refused, once.
  useEffect(() => {
    if (syncStatus.rejected.length) {
      showToast(syncStatus.rejected.join(' '));
      clearRejected();
    }
  }, [syncStatus.rejected, showToast]);

  // ---- Loading data ----
  // Everything is read from the phone's database (see offline/store.ts), and
  // re-read whenever `version` changes: after a save here, or when a sync
  // brings in someone else's changes.
  const firstRunChecked = useRef(false);
  useEffect(() => {
    store.listProperties().then((list) => {
      setProperties(list);
      if (list.length && !list.some((p) => p.id === recall('propertyId'))) setPropertyId(list[0].id);
      if (!list.length) setPropertyId(null);
    });
  }, [version]);

  // First run: offer to create a property, but only once the server has
  // answered (a new phone's database is empty until its first download).
  useEffect(() => {
    if (firstRunChecked.current || !syncStatus.lastSync) return;
    firstRunChecked.current = true;
    store.listProperties().then((list) => !list.length && setPropertySheet('new'));
  }, [syncStatus.lastSync]);

  useEffect(() => {
    if (!propertyId) return setPins([]);
    remember('propertyId', propertyId);
    store.listPins(propertyId).then(setPins);
  }, [propertyId, version]);

  useEffect(() => {
    if (!propertyId) return setTracks([]);
    store.listTracks(propertyId).then(setTracks);
  }, [propertyId, version]);

  // Map data for the tracks: all of them when switched on, else only the
  // one being looked at.
  const mapTracks = useMemo(
    () =>
      tracks
        .filter((t) => showTracks || t.id === selectedTrackId)
        .map((t) => ({ id: t.id, kind: t.kind, coordinates: t.points.map((p) => [p[0], p[1]] as Position) })),
    [tracks, showTracks, selectedTrackId],
  );
  const liveTrack = useMemo(
    () => (recorder.recording ? recorder.points.map((p) => [p[0], p[1]] as Position) : null),
    [recorder.recording, recorder.points],
  );

  // Track the zoom level, to tell people when an overlay needs them to zoom in.
  useEffect(() => {
    if (!map) return;
    const update = () => setZoom(map.getZoom());
    update();
    map.on('zoomend', update);
    return () => void map.off('zoomend', update);
  }, [map]);

  function toggleOverlay(id: string) {
    setOverlayIds((ids) => {
      const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
      remember('overlays', JSON.stringify(next));
      return next;
    });
  }

  // Overlays that are switched on but hidden because the map is zoomed out.
  const tooFarOut = OVERLAY_SOURCES.filter((o) => overlayIds.includes(o.id) && zoom < o.minzoom);

  // ---- Fit the map to the selected property ----
  const fitToProperty = useCallback(() => {
    if (!map || !property) return;
    const box = bounds(propertyPositions(property)) ?? bounds(pins.map((p) => p.geom.coordinates));
    if (box) map.fitBounds(box, { padding: 60, maxZoom: 16, duration: 600 });
  }, [map, property, pins]);

  // Is any sheet open? Then the bottom bar and hints step aside.
  const anySheet = !!(pinDraft || propertySheet || layersOpen || panel);

  // Only re-fit when the PROPERTY changes, not every time a pin is added.
  useEffect(fitToProperty, [map, propertyId, property?.boundary, pins.length > 0]);

  // ---- Forecasts ----
  useEffect(() => remember('forecastSpecies', species), [species]);

  const refreshForecast = useCallback(async (id: string) => {
    setRefreshing(true);
    try {
      setPrediction(await store.refreshPrediction(id, species));
      setPredictionCached(false);
    } catch (err) {
      showToast(`Could not update the forecast: ${(err as Error).message}`);
    } finally {
      setRefreshing(false);
    }
  }, [showToast, species]);

  useEffect(() => {
    setPrediction(null);
    if (!propertyId) return;
    let cancelled = false;
    store.getPrediction(propertyId, species).then(({ prediction, cached }) => {
      if (cancelled) return;
      setPrediction(prediction);
      setPredictionCached(cached);
      // A brand-new property has no forecast until the worker's next run:
      // ask for one now (only works once it has a boundary, and with signal).
      if (!prediction && !cached && properties.find((p) => p.id === propertyId)?.boundary) void refreshForecast(propertyId);
    }, () => {});
    return () => void (cancelled = true);
    // Re-check when the boundary changes (drawing one makes a forecast possible).
  }, [propertyId, species, !!property?.boundary, refreshForecast]);

  // Opening the forecast re-reads it (no weather download), so blind
  // suggestions reflect pins edited since it was loaded.
  useEffect(() => {
    if (panel?.kind !== 'forecast' || !propertyId) return;
    let cancelled = false;
    store.getPrediction(propertyId, species).then(({ prediction, cached }) => {
      if (!prediction || cancelled) return;
      setPrediction(prediction);
      setPredictionCached(cached);
    }, () => {});
    return () => void (cancelled = true);
  }, [panel?.kind, propertyId, species]);

  // ---- Wind: loaded for the property (the pin sheet uses it too), and
  // again whenever the forecast is re-downloaded. ----
  useEffect(() => {
    setWind(null);
    if (!propertyId) return;
    let cancelled = false;
    store.getWind(propertyId).then(
      ({ wind, cached }) => !cancelled && setWind({ data: wind, cached }),
      () => !cancelled && setWind({ data: null, cached: true }),
    );
    return () => void (cancelled = true);
  }, [propertyId, prediction?.forecast_fetched_at]);

  useEffect(() => {
    const id = setInterval(() => setClockTick(Date.now()), 5 * 60_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => remember('wind', windOn ? 'on' : 'off'), [windOn]);

  const windHours = useMemo(() => (wind?.data ? upcomingHours(wind.data.hours, clockTick) : []), [wind, clockTick]);
  const windIndex = Math.max(0, windHours.findIndex((h) => Date.parse(h.time) === windT));
  const shownWind = windOn ? windHours[windIndex] ?? null : null;

  /** From a stand's "Wind at this spot": show that hour on the map. */
  function showWindAt(t: number) {
    const hour = windHours.reduce<number | null>((best, h) => {
      const ht = Date.parse(h.time);
      return best === null || Math.abs(ht - t) < Math.abs(best - t) ? ht : best;
    }, null);
    setWindT(hour);
    setWindOn(true);
    setPinDraft(null);
  }

  // ---- Hunt logs ----
  useEffect(() => {
    if (panel?.kind !== 'logs' || !propertyId) return;
    store.listHuntLogs(propertyId).then(setLogs);
  }, [panel?.kind, propertyId, version]);

  /** Leave the log form: back to where it was opened from. */
  function closeLog(back: 'logs' | 'pin' | null, pinId?: string | null) {
    if (back === 'pin' && pinId) {
      const pin = pins.find((p) => p.id === pinId);
      setPanel(null);
      if (pin) openPin(pin, true);
    } else setPanel(back === 'logs' ? { kind: 'logs' } : null);
  }

  async function signOut() {
    // Signing out wipes this phone's copy of the data. Edits that haven't
    // reached the server yet would be lost, so try to send them first.
    if (syncStatus.pending) await sync();
    const left = getStatus().pending;
    if (left && !confirm(`${left} change${left === 1 ? '' : 's'} on this phone haven't reached the server yet (no signal?). Sign out anyway and lose them?`)) return;
    await api.logout().catch(() => {});
    await store.closeStore();
    onSignOut();
  }

  // ---- Pins ----
  function startNewPinAt(coordinates: Position) {
    setMode({ kind: 'browse' });
    setPinDraft({ id: newId(), isNew: true, type: 'stand', name: 'Stand', notes: '', good_winds: [], coordinates });
  }

  function openPin(pin: Pin, force = false) {
    if (mode.kind !== 'browse' && !force) return;
    if (panel && !force) return;
    setPinDraft({
      id: pin.id,
      isNew: false,
      type: pin.type,
      name: pin.name,
      notes: pin.notes,
      good_winds: pin.good_winds,
      coordinates: pin.geom.coordinates,
      createdByName: pin.created_by_name,
      updatedAt: pin.updated_at,
    });
  }

  async function savePin(d: PinDraft) {
    if (!propertyId) return;
    setSaving(true);
    try {
      const existing = pins.find((p) => p.id === d.id);
      await store.savePin(d.id, {
        property_id: propertyId,
        type: d.type,
        name: d.name,
        notes: d.notes,
        good_winds: d.good_winds,
        geom: { type: 'Point', coordinates: d.coordinates },
        attributes: existing?.attributes ?? {},
        updated_at: nowIso(),
      });
      setPinDraft(null);
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function deletePin(id: string) {
    try {
      await store.deletePin(id);
      setPinDraft(null);
    } catch (err) {
      showToast(`Delete failed: ${(err as Error).message}`);
    }
  }

  function placeAtMyLocation() {
    // If the blue dot got a fix in the last 30 s, use it: instant, and the
    // phone doesn't have to start a second GPS request.
    const fix = lastFix.current;
    if (fix && Date.now() - fix.at < 30_000) return startNewPinAt(fix.position);
    if (!navigator.geolocation) return showToast('This browser has no GPS access.');
    navigator.geolocation.getCurrentPosition(
      (pos) => startNewPinAt([pos.coords.longitude, pos.coords.latitude]),
      (err) => showToast(`Could not get your location: ${err.message} (GPS needs https:// or localhost)`),
      // maximumAge: a fix from the last 15 s is fine (instant if the blue-dot
      // tracker is already running), otherwise wait up to 20 s for a new one.
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    );
  }

  const mapCenter = (): Position => {
    const c = map!.getCenter();
    return [c.lng, c.lat];
  };

  // ---- Properties ----
  async function saveProperty(fields: { name: string; notes: string; north_locations: PropertyInput['north_locations'] }) {
    setSaving(true);
    try {
      const id = property && propertySheet === 'edit' ? property.id : newId();
      const input =
        property && propertySheet === 'edit'
          ? propertyInput(property, fields)
          : { ...fields, timezone: 'America/Chicago', boundary: null, updated_at: nowIso() };
      remember('propertyId', id); // so the reload after saving selects it
      const record = await store.saveProperty(id, input);
      setPropertyId(id);
      setPropertySheet(null);
      if (!record.boundary) showToast('Next: open the property menu, choose Edit property, then Draw boundary.');
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function finishBoundary(points: Position[]) {
    if (!property) return;
    setSaving(true);
    try {
      // A GeoJSON polygon ring must end where it starts.
      const ring = [...points, points[0]];
      const add = mode.kind === 'draw-boundary' && mode.add;
      const boundary: BoundaryGeometry = add ? addBoundaryPiece(property.boundary, ring) : { type: 'Polygon', coordinates: [ring] };
      const record = await store.saveProperty(property.id, propertyInput(property, { boundary }));
      setMode({ kind: 'browse' });
      showToast(add ? `Piece added. ${record.acres?.toLocaleString()} acres in all.` : `Boundary saved. ${record.acres?.toLocaleString()} acres.`);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function removePiece(index: number) {
    if (!property) return;
    try {
      const record = await store.saveProperty(property.id, propertyInput(property, { boundary: removeBoundaryPiece(property.boundary, index) }));
      showToast(record.boundary ? `Piece removed. ${record.acres?.toLocaleString()} acres left.` : 'Boundary removed.');
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    }
  }

  /** Combine: done on the server in one step, then sync brings the moved records. */
  async function mergeProperty(fromId: string) {
    if (!property) return;
    try {
      if (syncStatus.pending) await sync(); // send this phone's edits first
      await api.mergeProperty(property.id, fromId);
      await sync();
      showToast('Combined. Everything is on this property now.');
    } catch (err) {
      showToast(err instanceof NetworkError ? 'Combining needs signal. Try again when you have some.' : `Combine failed: ${(err as Error).message}`);
    }
  }

  async function deleteProperty() {
    if (!property) return;
    try {
      await store.deleteProperty(property.id);
      const rest = properties.filter((p) => p.id !== property.id);
      setPropertyId(rest[0]?.id ?? null);
      setPropertySheet(rest.length ? null : 'new');
    } catch (err) {
      showToast(`Delete failed: ${(err as Error).message}`);
    }
  }

  // ---- GPS tracks ----
  function startTrack() {
    if (!propertyId) return;
    startRecording(propertyId);
    setPanel(null);
  }

  function stopTrack() {
    const { points, propertyId: recordedOn } = stopRecording();
    if (points.length < 2) return showToast('Not enough GPS points to make a track (walk a bit further, out from under the trees).');
    setPanel({
      kind: 'track',
      draft: { id: newId(), isNew: true, name: '', kind: 'walk', notes: '', points, propertyId: recordedOn },
    });
  }

  async function saveTrack(d: TrackDraft) {
    // A recording belongs to the property it started on, even if you switched since.
    const owner = d.propertyId ?? propertyId;
    if (!owner) return;
    setSaving(true);
    try {
      await store.saveTrack(d.id, { property_id: owner, name: d.name, kind: d.kind, notes: d.notes, points: d.points, updated_at: nowIso() });
      setPanel(d.isNew ? null : { kind: 'tracks' });
      if (d.isNew) showToast('Track saved.');
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function deleteTrack(d: TrackDraft) {
    if (d.isNew) return setPanel(null); // nothing saved yet: just drop it
    try {
      await store.deleteTrack(d.id);
      if (selectedTrackId === d.id) setSelectedTrackId(null);
      setPanel({ kind: 'tracks' });
    } catch (err) {
      showToast(`Delete failed: ${(err as Error).message}`);
    }
  }

  function showTrack(id: string) {
    const t = tracks.find((x) => x.id === id);
    if (!t) return;
    setSelectedTrackId(id);
    setPanel(null);
    const box = bounds(t.points.map((p) => [p[0], p[1]] as Position));
    if (box) map?.fitBounds(box, { padding: 80, maxZoom: 17, duration: 600 });
  }

  function openPinById(pinId: string) {
    const pin = pins.find((p) => p.id === pinId);
    if (!pin) return;
    map?.easeTo({ center: pin.geom.coordinates });
    setPanel(null);
    openPin(pin, true);
  }

  // ---- Map clicks depend on the mode ----
  function onMapClick(lngLat: Position) {
    if (mode.kind === 'draw-boundary') setMode({ ...mode, points: [...mode.points, lngLat] });
  }

  const draft = mode.kind === 'draw-boundary' ? mode.points : null;
  // While moving a pin, hide it so the crosshair shows the new spot clearly.
  const visiblePins = useMemo(
    () => (mode.kind === 'move-pin' ? pins.filter((p) => p.id !== mode.draft.id) : pins),
    [pins, mode],
  );

  return (
    <div className={'app' + (recorder.recording ? ' recording' : '') + (windOn && mode.kind === 'browse' && !anySheet ? ' wind-on' : '')}>
      <MapView
        baseLayerId={baseLayerId}
        overlayIds={overlayIds}
        boundary={property?.boundary ?? null}
        pins={visiblePins}
        draft={draft}
        selectedPinId={pinDraft?.id ?? null}
        tracks={mapTracks}
        selectedTrackId={selectedTrackId}
        liveTrack={liveTrack}
        wind={shownWind}
        onPinClick={openPin}
        onMapClick={onMapClick}
        onReady={setMap}
        onUserPosition={(position, at) => (lastFix.current = { position, at })}
      />

      {/* ---- Top bar ---- */}
      <div className="top-bar">
        <button type="button" className="icon-btn" aria-label="Menu" onClick={() => setPanel({ kind: 'menu' })}>
          <Menu size={22} aria-hidden />
        </button>
        <select
          aria-label="Property"
          value={propertyId ?? ''}
          onChange={(e) => {
            // The two special options open sheets instead of switching property.
            if (e.target.value === '__new') setPropertySheet('new');
            else if (e.target.value === '__edit') setPropertySheet('edit');
            else setPropertyId(e.target.value);
          }}
        >
          {!properties.length && <option value="">No properties</option>}
          {properties.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          {property && <option value="__edit">Edit property…</option>}
          <option value="__new">New property…</option>
        </select>
        <button
          type="button"
          className="icon-btn layers-btn"
          aria-label={`Map layers${overlayIds.length ? ` (${overlayIds.length} overlays on)` : ''}${windOn ? ' (wind on)' : ''}`}
          onClick={() => setLayersOpen(true)}
        >
          <Layers size={22} aria-hidden />
          {/* A dot means at least one overlay (or the wind) is switched on. */}
          {(overlayIds.length > 0 || windOn) && <span className="dot" aria-hidden />}
        </button>
      </div>

      {/* Always visible while recording, so Stop is never hidden. */}
      {recorder.recording && <RecordingBar state={recorder} onStop={stopTrack} />}

      {mode.kind === 'browse' && !anySheet && (
        <div className={'top-stack' + (recorder.recording ? ' below-rec' : '')}>
          {selectedTrackId && tracks.some((t) => t.id === selectedTrackId) && (
            <button type="button" className="track-chip" onClick={() => setSelectedTrackId(null)}>
              {trackTitle(tracks.find((t) => t.id === selectedTrackId)!)} <span aria-hidden>×</span>
              <span className="sr-only">(hide)</span>
            </button>
          )}
          <SyncChip status={syncStatus} onClick={() => setPanel({ kind: 'menu' })} />
          {prediction && property && (
            <TodayCard prediction={prediction} species={species} timezone={property.timezone} onOpen={() => setPanel({ kind: 'forecast' })} />
          )}
          {tooFarOut.length > 0 && (
            <p className="mode-hint">Zoom in to see {tooFarOut.map((o) => o.label.toLowerCase()).join(' and ')}.</p>
          )}
        </div>
      )}

      {/* ---- Crosshair for placing / moving a pin ---- */}
      {(mode.kind === 'place-pin' || mode.kind === 'move-pin') && <div className="crosshair" aria-hidden />}

      {/* ---- Wind: the hour slider, above the bottom bar ---- */}
      {windOn && property && mode.kind === 'browse' && !anySheet && (
        <WindPanel
          hours={windHours}
          index={windIndex}
          onIndex={(i) => setWindT(i === 0 ? null : Date.parse(windHours[i].time))}
          timezone={property.timezone}
          fetchedAt={wind?.data?.fetched_at ?? null}
          cached={!!wind?.cached}
          status={!wind ? 'loading' : windHours.length ? 'ready' : 'none'}
          onClose={() => setWindOn(false)}
        />
      )}

      {/* ---- Bottom bar: changes with the mode ---- */}
      {!anySheet && (
        <div className="bottom-bar">
          {mode.kind === 'browse' && (
            <>
              <button type="button" className="icon-btn" aria-label="Fit to property" onClick={fitToProperty} disabled={!property}>
                <Maximize2 size={22} aria-hidden />
              </button>
              <button type="button" className="btn primary big" disabled={!property} onClick={() => setMode({ kind: 'place-pin' })}>
                <Plus size={22} aria-hidden /> Add pin
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Record a GPS track"
                disabled={!property || recorder.recording}
                onClick={startTrack}
              >
                <Footprints size={22} aria-hidden />
              </button>
            </>
          )}

          {mode.kind === 'place-pin' && (
            <>
              <p className="mode-hint">Move the map to put the crosshair on the spot.</p>
              <button type="button" className="btn" onClick={() => setMode({ kind: 'browse' })}>Cancel</button>
              <button type="button" className="btn" onClick={placeAtMyLocation}>
                <LocateFixed size={20} aria-hidden /> Use GPS
              </button>
              <button type="button" className="btn primary" onClick={() => startNewPinAt(mapCenter())}>Place pin</button>
            </>
          )}

          {mode.kind === 'move-pin' && (
            <>
              <p className="mode-hint">Move the map to put “{mode.draft.name}” under the crosshair.</p>
              <button type="button" className="btn" onClick={() => { setPinDraft(mode.draft); setMode({ kind: 'browse' }); }}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const d = { ...mode.draft, coordinates: mapCenter() };
                  setMode({ kind: 'browse' });
                  void savePin(d);
                }}
              >
                Save location
              </button>
            </>
          )}

          {mode.kind === 'draw-boundary' && (
            <>
              <p className="mode-hint">Tap each corner of {mode.add ? 'the new piece' : 'the property'}. {mode.points.length} so far.</p>
              <button type="button" className="btn" onClick={() => setMode({ kind: 'browse' })}>Cancel</button>
              <button type="button" className="btn" disabled={!mode.points.length} onClick={() => setMode({ ...mode, points: mode.points.slice(0, -1) })}>
                <Undo2 size={20} aria-hidden /> Undo
              </button>
              <button type="button" className="btn primary" disabled={mode.points.length < 3 || saving} onClick={() => finishBoundary(mode.points)}>
                Finish
              </button>
            </>
          )}
        </div>
      )}

      {/* ---- Sheets ---- */}
      {pinDraft && (
        <PinSheet
          key={pinDraft.id}
          draft={pinDraft}
          propertyId={propertyId!}
          me={user}
          onToast={showToast}
          onNewLog={() => {
            setPanel({ kind: 'log', log: null, pinId: pinDraft.id, back: 'pin' });
            setPinDraft(null);
          }}
          onOpenLog={(log) => {
            setPanel({ kind: 'log', log, pinId: pinDraft.id, back: 'pin' });
            setPinDraft(null);
          }}
          saving={saving}
          onSave={savePin}
          onDelete={() => deletePin(pinDraft.id)}
          onMove={() => {
            map?.easeTo({ center: pinDraft.coordinates });
            setMode({ kind: 'move-pin', draft: pinDraft });
            setPinDraft(null);
          }}
          onClose={() => setPinDraft(null)}
          wind={wind?.data?.hours ?? null}
          timezone={property?.timezone ?? 'America/Chicago'}
          onShowWind={showWindAt}
        />
      )}
      {layersOpen && (
        <LayersSheet
          baseLayerId={baseLayerId}
          overlayIds={overlayIds}
          onBaseLayer={(id) => {
            setBaseLayerId(id);
            remember('baseLayer', id);
          }}
          onToggleOverlay={toggleOverlay}
          windOn={windOn}
          onToggleWind={() => setWindOn(!windOn)}
          onClose={() => setLayersOpen(false)}
        />
      )}
      {propertySheet && (
        <PropertySheet
          key={propertySheet + (property?.id ?? '')}
          property={propertySheet === 'edit' ? property ?? null : null}
          saving={saving}
          onSave={saveProperty}
          onDrawBoundary={(add) => {
            setPropertySheet(null);
            setMode({ kind: 'draw-boundary', points: [], add });
          }}
          onRemovePiece={removePiece}
          others={properties.filter((p) => p.id !== property?.id)}
          onMerge={mergeProperty}
          onDelete={deleteProperty}
          onToast={showToast}
          onClose={() => setPropertySheet(null)}
        />
      )}

      {panel?.kind === 'menu' && (
        <MenuSheet
          user={user}
          onHuntLogs={() => setPanel({ kind: 'logs' })}
          onForecast={() => setPanel({ kind: 'forecast' })}
          onPlan={() => setPanel({ kind: 'plan' })}
          onSeasons={() => setPanel({ kind: 'seasons' })}
          onNotes={() => setPanel({ kind: 'notes' })}
          onSchedule={() => setPanel({ kind: 'schedule' })}
          onTracks={() => setPanel({ kind: 'tracks' })}
          onAlerts={() => setPanel({ kind: 'alerts' })}
          onHealth={() => setPanel({ kind: 'health' })}
          onUsers={() => setPanel({ kind: 'users' })}
          onPassword={() => setPanel({ kind: 'password' })}
          onSignOut={signOut}
          sync={syncStatus}
          onSyncNow={() => void sync({ full: true })}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'logs' && (
        <Sheet title={`Hunt logs${property ? `: ${property.name}` : ''}`} onClose={() => setPanel(null)}>
          {logs.length ? (
            <HuntLogList logs={logs} showPin onOpen={(log) => setPanel({ kind: 'log', log, back: 'logs' })} />
          ) : (
            <p className="hint">No hunts logged yet. After a hunt, log it here or from the pin you hunted.</p>
          )}
          <div className="actions">
            <button type="button" className="btn primary" disabled={!property}
              onClick={() => setPanel({ kind: 'log', log: null, back: 'logs' })}>
              New hunt log
            </button>
          </div>
        </Sheet>
      )}
      {panel?.kind === 'log' && propertyId && (
        <HuntLogSheet
          key={panel.log?.id ?? 'new'}
          log={panel.log}
          propertyId={propertyId}
          propertyCenter={property?.center?.coordinates ?? null}
          pins={pins}
          defaultPinId={panel.pinId}
          me={user}
          onToast={showToast}
          onSaved={() => {
            showToast('Hunt log saved.');
            closeLog(panel.back, panel.pinId);
          }}
          onDeleted={() => {
            showToast('Hunt log deleted.');
            closeLog(panel.back, panel.pinId);
          }}
          onClose={() => closeLog(panel.back, panel.pinId)}
        />
      )}
      {panel?.kind === 'forecast' && property && (
        <ForecastSheet
          property={property}
          species={species}
          onSpecies={setSpecies}
          prediction={prediction?.species === species || (!prediction?.species && species === 'duck') ? prediction : null}
          cached={predictionCached}
          refreshing={refreshing}
          onRefresh={() => refreshForecast(property.id)}
          onOpenPin={openPinById}
          onClose={() => setPanel(panel.back === 'plan' ? { kind: 'plan' } : null)}
        />
      )}
      {panel?.kind === 'schedule' && propertyId && (
        <ScheduleSheet propertyId={propertyId} pins={pins} onOpenPin={openPinById} onClose={() => setPanel({ kind: 'menu' })} />
      )}
      {panel?.kind === 'tracks' && (
        <TracksSheet
          tracks={tracks}
          recording={recorder.recording}
          showOnMap={showTracks}
          onToggleShow={() => {
            remember('showTracks', showTracks ? 'off' : 'on');
            setShowTracks(!showTracks);
          }}
          onStart={startTrack}
          onOpen={(t) => setPanel({ kind: 'track', draft: { id: t.id, isNew: false, name: t.name, kind: t.kind, notes: t.notes, points: t.points, propertyId: t.property_id, createdByName: t.created_by_name } })}
          onClose={() => setPanel({ kind: 'menu' })}
        />
      )}
      {panel?.kind === 'track' && (
        <TrackSheet
          key={panel.draft.id}
          draft={panel.draft}
          saving={saving}
          onSave={saveTrack}
          onDelete={() => deleteTrack(panel.draft)}
          onShow={() => showTrack(panel.draft.id)}
          onClose={() => {
            // Closing an unsaved recording would lose it: ask first.
            if (!panel.draft.isNew) setPanel({ kind: 'tracks' });
            else if (confirm('Throw away this recording without saving?')) setPanel(null);
          }}
        />
      )}
      {panel?.kind === 'plan' && property && (
        <PlanSheet
          property={property}
          pins={pins}
          me={user}
          onOpenPin={openPinById}
          onSchedule={() => setPanel({ kind: 'schedule' })}
          onSeasons={() => setPanel({ kind: 'seasons' })}
          onForecast={(s) => {
            setSpecies(s);
            setPanel({ kind: 'forecast', back: 'plan' });
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'seasons' && <SeasonsSheet me={user} onToast={showToast} onClose={() => setPanel({ kind: 'menu' })} />}
      {panel?.kind === 'notes' && property && (
        <NotesSheet
          property={property}
          onSave={async (notes) => {
            await store.saveProperty(property.id, propertyInput(property, { notes }));
            showToast('Notes saved.');
          }}
          onClose={() => setPanel({ kind: 'menu' })}
        />
      )}
      {panel?.kind === 'alerts' && <AlertsSheet onToast={showToast} onClose={() => setPanel({ kind: 'menu' })} />}
      {panel?.kind === 'health' && <HealthSheet onClose={() => setPanel({ kind: 'menu' })} />}
      {panel?.kind === 'users' && <UsersSheet me={user} onToast={showToast} onClose={() => setPanel({ kind: 'menu' })} />}
      {panel?.kind === 'password' && (
        <PasswordSheet
          onDone={() => {
            showToast('Password changed. Your other devices are signed out.');
            setPanel(null);
          }}
          onClose={() => setPanel({ kind: 'menu' })}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
