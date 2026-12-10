// GPS track screens:
//  - <RecordingBar>  shown while recording: distance, time, Stop.
//  - <TrackSheet>    save a just-recorded track, or view / rename / delete one.
//  - <TracksSheet>   the property's tracks, newest first.
import { useEffect, useState } from 'react';
import { Footprints, Square } from 'lucide-react';
import { lineLengthM, TRACK_KINDS, type Track, type TrackKind, type TrackPoint } from '@ok-hunt/shared';
import { getRecorder, onRecorder, type RecorderState } from '../tracks/recorder';
import { distanceText, durationText } from '../dates';
import { Choice } from './Choice';
import { Sheet } from './Sheet';

export function useRecorder() {
  const [s, setS] = useState<RecorderState>(getRecorder());
  useEffect(() => onRecorder(setS), []);
  return s;
}

/** Re-render every `ms` (for a running clock). */
function useTick(ms: number, on: boolean) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms, on]);
}

export function RecordingBar({ state, onStop }: { state: RecorderState; onStop: () => void }) {
  useTick(10_000, state.recording);
  const length = lineLengthM(state.points);
  const status = state.error
    ? state.error
    : state.accuracy === null
      ? 'Waiting for GPS…'
      : state.accuracy > 35
        ? `Weak GPS (±${Math.round(state.accuracy)} m)`
        : `${distanceText(length)}, ${durationText(Date.now() - (state.startedAt ?? Date.now()))}`;
  return (
    <div className="recording-bar" role="status">
      <span className="rec-dot" aria-hidden />
      <span className="rec-text">
        <b>Recording track</b>
        <small>{status}</small>
      </span>
      <button type="button" className="btn small" onClick={onStop}>
        <Square size={16} aria-hidden /> Stop
      </button>
    </div>
  );
}

export interface TrackDraft {
  id: string;
  isNew: boolean;
  name: string;
  kind: TrackKind;
  notes: string;
  points: TrackPoint[];
  /** The property it was recorded on (it stays there even if you switch). */
  propertyId: string | null;
  createdByName?: string | null;
}

export function TrackSheet({ draft, saving, onSave, onDelete, onShow, onClose }: {
  draft: TrackDraft;
  saving: boolean;
  onSave: (d: TrackDraft) => void;
  onDelete: () => void;
  onShow: () => void;
  onClose: () => void;
}) {
  const [d, setD] = useState(draft);
  const first = d.points[0][2] * 1000;
  const last = d.points[d.points.length - 1][2] * 1000;
  return (
    <Sheet title={d.isNew ? 'Save track' : 'Track'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave({ ...d, name: d.name.trim() }); }}>
        <dl className="meta">
          <dt>Distance</dt>
          <dd>{distanceText(lineLengthM(d.points))}</dd>
          <dt>Time</dt>
          <dd>
            {new Date(first).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}, {durationText(last - first)}
          </dd>
          {d.createdByName && (
            <>
              <dt>Recorded by</dt>
              <dd>{d.createdByName}</dd>
            </>
          )}
        </dl>

        <label className="field-label" htmlFor="track-name">Name</label>
        <input id="track-name" value={d.name} maxLength={120} placeholder="Walk to the north blind" onChange={(e) => setD({ ...d, name: e.target.value })} />

        <label className="field-label">Kind</label>
        <Choice label="Kind" options={TRACK_KINDS} value={d.kind} onChange={(kind) => kind && setD({ ...d, kind })} />

        <label className="field-label" htmlFor="track-notes">Notes</label>
        <textarea id="track-notes" rows={2} maxLength={5000} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />

        <div className="actions">
          <button type="submit" className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          {!d.isNew && <button type="button" className="btn" onClick={onShow}>Show on map</button>}
          <button
            type="button"
            className="btn danger"
            onClick={() => confirm(d.isNew ? 'Throw away this recording?' : `Delete "${d.name || 'this track'}"?`) && onDelete()}
          >
            {d.isNew ? 'Discard' : 'Delete'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

const kindLabel = (k: TrackKind) => TRACK_KINDS.find((x) => x.key === k)!.label;

export function trackTitle(t: Pick<Track, 'name' | 'kind' | 'started_at'>) {
  return t.name || `${kindLabel(t.kind)}, ${new Date(t.started_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

export function TracksSheet({ tracks, recording, showOnMap, onToggleShow, onStart, onOpen, onClose }: {
  tracks: Track[];
  recording: boolean;
  showOnMap: boolean;
  onToggleShow: () => void;
  onStart: () => void;
  onOpen: (t: Track) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="GPS tracks" onClose={onClose}>
      <p className="hint">
        Records your path while the app is open on screen (the screen stays on). Locking the phone pauses it.
      </p>
      <div className="actions">
        <button type="button" className="btn primary" disabled={recording} onClick={onStart}>
          <Footprints size={20} aria-hidden /> {recording ? 'Recording…' : 'Record a track'}
        </button>
      </div>
      <button type="button" className={'toggle-row' + (showOnMap ? ' on' : '')} role="switch" aria-checked={showOnMap} onClick={onToggleShow}>
        <span className="toggle-text"><span className="toggle-label">Show tracks on the map</span></span>
        <span className="switch" aria-hidden />
      </button>
      {tracks.length ? (
        <ul className="list">
          {tracks.map((t) => (
            <li key={t.id}>
              <button type="button" className="list-row" onClick={() => onOpen(t)}>
                <span className="list-main">
                  <span>{trackTitle(t)}</span>
                  <span className="list-sub">
                    {distanceText(t.length_m)}, {durationText(Date.parse(t.ended_at) - Date.parse(t.started_at))}
                    {t.created_by_name ? `, ${t.created_by_name}` : ''}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No tracks on this property yet.</p>
      )}
    </Sheet>
  );
}
