// Recording a GPS track with the phone.
//
// LIMITS (honest ones): a web app only gets GPS while it's open on screen.
// On an iPhone, locking the phone or switching apps pauses recording; it
// carries on when you come back (the gap is just a straight line). So while
// recording we ask the phone to keep the screen on ("wake lock").
//
// Every kept fix is also written to localStorage, so if the phone reloads
// the app (iOS does this to save memory), recording picks up where it was.
import { distanceM, shouldKeepFix, type TrackPoint } from '@ok-hunt/shared';

export interface RecorderState {
  recording: boolean;
  propertyId: string | null;
  points: TrackPoint[];
  startedAt: number | null;
  /** Precision of the last fix in meters (null until the first one). */
  accuracy: number | null;
  error: string | null;
}

const KEY = 'okhunt.recording';
const idle: RecorderState = { recording: false, propertyId: null, points: [], startedAt: null, accuracy: null, error: null };

let state: RecorderState = idle;
let watchId: number | null = null;
let wakeLock: { release: () => Promise<void> } | null = null;
const listeners = new Set<(s: RecorderState) => void>();

function set(patch: Partial<RecorderState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function getRecorder() {
  return state;
}

export function onRecorder(listener: (s: RecorderState) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function save() {
  localStorage.setItem(KEY, JSON.stringify({ propertyId: state.propertyId, points: state.points, startedAt: state.startedAt }));
}

// ---- Keeping the screen on ----
// Supported by recent iPhones and Androids. The phone drops the lock when the
// app goes to the background, so we ask again each time it comes back.
async function lockScreenOn() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
    wakeLock = (await nav.wakeLock?.request('screen')) ?? null;
  } catch {
    wakeLock = null; // not allowed right now (e.g. low battery mode): record anyway
  }
}

function onVisible() {
  if (document.visibilityState === 'visible' && state.recording) void lockScreenOn();
}

function startWatching() {
  if (!navigator.geolocation) return set({ error: 'This browser has no GPS access.' });
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const fix: TrackPoint = [
        Math.round(pos.coords.longitude * 1e7) / 1e7,
        Math.round(pos.coords.latitude * 1e7) / 1e7,
        Math.floor(pos.timestamp / 1000),
      ];
      const accuracy = pos.coords.accuracy;
      if (shouldKeepFix(state.points.at(-1), fix, accuracy, distanceM)) {
        set({ points: [...state.points, fix], accuracy, error: null });
        save();
      } else {
        set({ accuracy, error: null });
      }
    },
    (err) => set({ error: `GPS: ${err.message}` }),
    // Fresh, precise fixes only; give each one up to 30 s under tree cover.
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
  );
  void lockScreenOn();
  document.addEventListener('visibilitychange', onVisible);
}

function stopWatching() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  void wakeLock?.release().catch(() => {});
  wakeLock = null;
  document.removeEventListener('visibilitychange', onVisible);
}

export function startRecording(propertyId: string) {
  if (state.recording) return;
  set({ ...idle, recording: true, propertyId, startedAt: Date.now() });
  save();
  startWatching();
}

/** Stop and hand back what was recorded (the caller saves or discards it). */
export function stopRecording(): { propertyId: string | null; points: TrackPoint[] } {
  stopWatching();
  const result = { propertyId: state.propertyId, points: state.points };
  localStorage.removeItem(KEY);
  set(idle);
  return result;
}

/** On app open: carry on with a recording the phone interrupted. Returns true if it did. */
export function resumeRecording(): boolean {
  if (state.recording) return true;
  const saved = localStorage.getItem(KEY);
  if (!saved) return false;
  try {
    const { propertyId, points, startedAt } = JSON.parse(saved);
    set({ ...idle, recording: true, propertyId, points, startedAt });
    startWatching();
    return true;
  } catch {
    localStorage.removeItem(KEY);
    return false;
  }
}
