// Create / edit a pin.
import { useEffect, useState } from 'react';
import { NotebookPen } from 'lucide-react';
import {
  PIN_TYPES,
  WIND_AWARE_PIN_TYPES,
  pinTypeInfo,
  type CompassPoint,
  type HuntLog,
  type PinTypeKey,
  type User,
  type WindHour,
} from '@ok-hunt/shared';
import { Sheet } from './Sheet';
import { PinIcon } from '../pinIcons';
import { WindPicker } from './WindPicker';
import { Photos } from './Photos';
import { HuntLogList } from './HuntLogList';
import { TrailCamLog } from './TrailCamLog';
import { PinSchedule } from './StandSchedule';
import { StandWind } from './StandWind';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';

export interface PinDraft {
  id: string;
  isNew: boolean;
  type: PinTypeKey;
  name: string;
  notes: string;
  good_winds: CompassPoint[];
  coordinates: [number, number];
  createdByName?: string | null;
  updatedAt?: string;
}

interface Props {
  draft: PinDraft;
  propertyId: string;
  me: User;
  onNewLog: () => void;
  onOpenLog: (log: HuntLog) => void;
  onToast: (msg: string) => void;
  saving: boolean;
  onSave: (draft: PinDraft) => void;
  onDelete: () => void;
  onMove: () => void;
  onClose: () => void;
  /** Saved hourly wind for the property (null if none yet). */
  wind: WindHour[] | null;
  timezone: string;
  /** Show the wind layer on the map at this time. */
  onShowWind: (t: number) => void;
}

export function PinSheet({ draft, propertyId, me, onNewLog, onOpenLog, onToast, saving, onSave, onDelete, onMove, onClose, wind, timezone, onShowWind }: Props) {
  const [d, setD] = useState(draft);
  // While the name is still the automatic one, changing the type renames it.
  const [nameTouched, setNameTouched] = useState(!draft.isNew);
  const set = (patch: Partial<PinDraft>) => setD((prev) => ({ ...prev, ...patch }));

  const showWinds = WIND_AWARE_PIN_TYPES.includes(d.type);

  // The last few hunts at this spot.
  const [logs, setLogs] = useState<HuntLog[]>([]);
  const version = useDataVersion();
  useEffect(() => {
    if (!draft.isNew) store.listHuntLogs(propertyId, draft.id).then(setLogs);
  }, [draft.id, draft.isNew, propertyId, version]);

  return (
    <Sheet title={d.isNew ? 'New pin' : 'Edit pin'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ ...d, name: d.name.trim() || pinTypeInfo(d.type).label });
        }}
      >
        <label className="field-label">Type</label>
        <div className="type-grid">
          {PIN_TYPES.map((t) => (
            <button
              key={t.key}
              type="button"
              className={'type-btn' + (d.type === t.key ? ' on' : '')}
              aria-pressed={d.type === t.key}
              onClick={() => set(nameTouched ? { type: t.key } : { type: t.key, name: t.label })}
            >
              <PinIcon type={t.key} size={22} strokeWidth={1.75} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <label className="field-label" htmlFor="pin-name">Name</label>
        <input
          id="pin-name"
          value={d.name}
          maxLength={120}
          onChange={(e) => {
            setNameTouched(true);
            set({ name: e.target.value });
          }}
        />

        {showWinds && (
          <>
            <label className="field-label">Good wind directions</label>
            <p className="hint">
              Tap every direction the wind can blow <b>from</b> and still hunt this spot.
              {d.type === 'duck_blind' && ' Ducks land into the wind, so wind at your back or quartering is ideal.'}
            </p>
            <WindPicker value={d.good_winds} onChange={(good_winds) => set({ good_winds })} />

            {/* Not for a new pin: its cone only appears on the map once saved. */}
            {!d.isNew && (
              <>
                <div className="section-head"><h3>Wind at this spot</h3></div>
                <p className="hint">The shape shows where your scent drifts. Tap one to see it on the map.</p>
                <StandWind
                  at={d.coordinates}
                  goodWinds={d.good_winds}
                  hours={wind}
                  timezone={timezone}
                  onShow={(t) => {
                    // Going to the map closes this sheet: keep any changes (like new good winds).
                    if (JSON.stringify(d) !== JSON.stringify(draft)) onSave({ ...d, name: d.name.trim() || pinTypeInfo(d.type).label });
                    onShowWind(t);
                  }}
                />
              </>
            )}
          </>
        )}

        <label className="field-label" htmlFor="pin-notes">Notes</label>
        <textarea id="pin-notes" rows={3} value={d.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })} />

        {!d.isNew && (
          <>
            {/* Uses the SAVED type: switching a pin to "trail camera" shows the
                camera log once it's saved. */}
            {draft.type === 'trail_camera' ? (
              <>
                <div className="section-head"><h3>Camera pictures</h3></div>
                <TrailCamLog propertyId={propertyId} pinId={d.id} onError={onToast} />
              </>
            ) : (
              <>
                <label className="field-label">Photos</label>
                <Photos owner={{ property_id: propertyId, pin_id: d.id }} onError={onToast} />
              </>
            )}

            {WIND_AWARE_PIN_TYPES.includes(draft.type) && (
              <>
                <div className="section-head"><h3>Who’s hunting here</h3></div>
                <PinSchedule pin={{ id: d.id, name: d.name }} propertyId={propertyId} me={me} onError={onToast} />
              </>
            )}

            <div className="section-head">
              <h3>Hunts here</h3>
              <button type="button" className="btn small" onClick={onNewLog}>
                <NotebookPen size={18} aria-hidden /> Log a hunt
              </button>
            </div>
            {logs.length ? (
              <HuntLogList logs={logs.slice(0, 5)} showPin={false} onOpen={onOpenLog} />
            ) : (
              <p className="hint">No hunts logged here yet.</p>
            )}
          </>
        )}

        <dl className="meta">
          <dt>Location</dt>
          <dd>{d.coordinates[1].toFixed(5)}, {d.coordinates[0].toFixed(5)}</dd>
          {d.createdByName && (
            <>
              <dt>Added by</dt>
              <dd>{d.createdByName}</dd>
            </>
          )}
          {d.updatedAt && (
            <>
              <dt>Updated</dt>
              <dd>{new Date(d.updatedAt).toLocaleString()}</dd>
            </>
          )}
        </dl>

        <div className="actions">
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          {!d.isNew && (
            <>
              <button type="button" className="btn" onClick={onMove}>Move</button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  if (confirm(`Delete "${d.name}"?`)) onDelete();
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
      </form>
    </Sheet>
  );
}
