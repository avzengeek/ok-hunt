// Create / edit a hunt log.
//
// UNITS: the form shows °F, mph, inHg and inches; the database stores metric
// (see packages/shared/src/units.ts). Conversion happens only when loading
// and saving, so the form fields hold exactly what the hunter typed.
//
// TIMES: dates and times are entered in the phone's own time zone (the
// hunters are in Oklahoma with their phones), then saved as exact instants.
import { useEffect, useState } from 'react';
import { CloudSun, Plus, Trash2 } from 'lucide-react';
import {
  COMPASS_POINTS,
  DUCK_SPECIES,
  FLIGHT_LEVELS,
  HARVEST_SEXES,
  HUNT_SPECIES,
  WATER_CONDITIONS,
  WORKED_DECOYS,
  cToF,
  compassToDegrees,
  degreesToCompass,
  fToC,
  hpaToInHg,
  inHgToHpa,
  inToMm,
  mmToIn,
  mphToMs,
  msToMph,
  round,
  type CompassPoint,
  type Harvest,
  type HuntLog,
  type HuntLogInput,
  type Pin,
  type Position,
  type User,
  type WaterfowlDetails,
} from '@ok-hunt/shared';
import { api, NetworkError } from '../api';
import { newId, nowIso } from '../ids';
import * as store from '../offline/store';
import { Sheet } from './Sheet';
import { Photos } from './Photos';
import { Chips, Choice } from './Choice';

interface Props {
  /** An existing log, or null for a new one. */
  log: HuntLog | null;
  propertyId: string;
  /** Where weather is looked up when no pin is chosen. */
  propertyCenter: Position | null;
  pins: Pin[];
  /** Preselected pin for a new log (when started from a pin). */
  defaultPinId?: string | null;
  me: User;
  onSaved: (log: HuntLog) => void;
  onDeleted: (id: string) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** "2026-12-05" + "06:45" (phone's time zone) -> exact ISO instant. */
const toInstant = (date: string, time: string) => (time ? new Date(`${date}T${time}`).toISOString() : null);
/** Number field text -> number, or null when empty/garbage. */
const num = (s: string) => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};
const txt = (n: number | null, decimals: number, convert: (x: number) => number = (x) => x) =>
  n === null ? '' : String(round(convert(n), decimals));

const NO_WATERFOWL: WaterfowlDetails = {
  ducks_seen: null, ducks_harvested: null, species: [],
  flight_first_light: null, flight_mid_morning: null, flight_afternoon: null,
  worked_decoys: null, decoy_spread: '', water_condition: null,
};

const FLIGHT_LABEL: Record<(typeof FLIGHT_LEVELS)[number], string> = { none: 'None', low: 'Low', medium: 'Med', high: 'High' };
const DECOY_LABEL: Record<(typeof WORKED_DECOYS)[number], string> = { no: 'No', some: 'Some', yes: 'Yes' };
const SEX_LABEL: Record<(typeof HARVEST_SEXES)[number], string> = { male: 'Male', female: 'Female', unknown: 'Unknown' };

export function HuntLogSheet({ log, propertyId, propertyCenter, pins, defaultPinId, me, onSaved, onDeleted, onToast, onClose }: Props) {
  const [id] = useState(() => log?.id ?? newId());
  const [date, setDate] = useState(log?.hunt_date ?? localDate(new Date()));
  const [start, setStart] = useState(localTime(log?.start_at ?? null));
  const [end, setEnd] = useState(localTime(log?.end_at ?? null));
  const [pinId, setPinId] = useState<string | null>(log ? log.pin_id : defaultPinId ?? null);
  const [species, setSpecies] = useState<string[]>(
    log?.species ?? (pins.find((p) => p.id === defaultPinId)?.type === 'duck_blind' ? ['waterfowl'] : []),
  );
  const [hunterIds, setHunterIds] = useState<string[]>(log?.hunter_ids ?? [me.id]);
  const [users, setUsers] = useState<User[]>([]);

  // Weather, as typed (US units).
  const [windDeg, setWindDeg] = useState<number | null>(log?.wind_dir_deg ?? null);
  const [windMph, setWindMph] = useState(txt(log?.wind_speed_ms ?? null, 0, msToMph));
  const [tempF, setTempF] = useState(txt(log?.temp_c ?? null, 0, cToF));
  const [pressureIn, setPressureIn] = useState(txt(log?.pressure_hpa ?? null, 2, hpaToInHg));
  const [cloudPct, setCloudPct] = useState(txt(log?.cloud_pct ?? null, 0));
  const [precipIn, setPrecipIn] = useState(txt(log?.precip_mm ?? null, 2, mmToIn));
  const [weatherSource, setWeatherSource] = useState(log?.weather_source ?? null);
  const [weatherNote, setWeatherNote] = useState<string | null>(null);
  const [fetchingWeather, setFetchingWeather] = useState(false);

  const [waterfowl, setWaterfowl] = useState<WaterfowlDetails>(log?.waterfowl ?? NO_WATERFOWL);
  // Deer and fishing counts (Milestone 7), as typed.
  const [deerSeen, setDeerSeen] = useState(txt(log?.deer_seen ?? null, 0));
  const [bucksSeen, setBucksSeen] = useState(txt(log?.bucks_seen ?? null, 0));
  const [fishCaught, setFishCaught] = useState(txt(log?.fish_caught ?? null, 0));
  const [waterF, setWaterF] = useState(txt(log?.water_temp_c ?? null, 0, cToF));
  const [harvests, setHarvests] = useState<Harvest[]>(log?.harvests ?? []);
  const [animalsSeen, setAnimalsSeen] = useState(log?.animals_seen ?? '');
  const [notes, setNotes] = useState(log?.notes ?? '');
  const [pendingPhotos, setPendingPhotos] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    store.listUsers().then(setUsers);
  }, []);

  // Editing any weather field by hand marks the weather as "manual".
  const manual = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setWeatherSource('manual');
  };
  const setW = (patch: Partial<WaterfowlDetails>) => setWaterfowl((w) => ({ ...w, ...patch }));
  const isWaterfowl = species.includes('waterfowl');
  const isDeer = species.includes('deer');
  const isFishing = species.includes('fishing');
  /** A count field's text -> whole number, or null when empty. */
  const whole = (v: string) => (num(v) === null ? null : Math.max(0, Math.round(num(v)!)));

  async function fillWeather() {
    const pin = pins.find((p) => p.id === pinId);
    const where = pin?.geom.coordinates ?? propertyCenter;
    if (!where) return onToast('Pick a spot (or draw the property boundary) so we know where to look up weather.');
    // Use the start time; with none, 7 am (a typical morning hunt).
    const when = toInstant(date, start || '07:00')!;
    setFetchingWeather(true);
    try {
      const w = await api.weatherAt(where[1], where[0], when);
      setWindDeg(w.wind_dir_deg);
      setWindMph(txt(w.wind_speed_ms, 0, msToMph));
      setTempF(txt(w.temp_c, 0, cToF));
      setPressureIn(txt(w.pressure_hpa, 2, hpaToInHg));
      setCloudPct(txt(w.cloud_pct, 0));
      setPrecipIn(txt(w.precip_mm, 2, mmToIn));
      setWeatherSource('auto');
      setWeatherNote(`Weather for ${new Date(w.time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Weather data by Open-Meteo.com.`);
    } catch (err) {
      onToast(err instanceof NetworkError
        ? 'No signal. Type the weather in, or open this log later and fill it in.'
        : (err as Error).message);
    } finally {
      setFetchingWeather(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const c = num(tempF), ws = num(windMph), p = num(pressureIn), r = num(precipIn), cl = num(cloudPct);
    const input: HuntLogInput = {
      property_id: propertyId,
      pin_id: pinId,
      hunt_date: date,
      start_at: toInstant(date, start),
      end_at: toInstant(date, end),
      species,
      hunter_ids: hunterIds,
      wind_dir_deg: windDeg,
      wind_speed_ms: ws === null ? null : round(mphToMs(ws), 2),
      temp_c: c === null ? null : round(fToC(c), 1),
      pressure_hpa: p === null ? null : round(inHgToHpa(p), 1),
      cloud_pct: cl === null ? null : Math.min(100, Math.max(0, Math.round(cl))),
      precip_mm: r === null ? null : round(inToMm(r), 1),
      weather_source: weatherSource,
      animals_seen: animalsSeen,
      notes,
      harvests: harvests.filter((h) => h.species.trim()),
      waterfowl: isWaterfowl ? waterfowl : null,
      // Only kept for the kind of trip they belong to.
      deer_seen: isDeer ? whole(deerSeen) : null,
      bucks_seen: isDeer ? whole(bucksSeen) : null,
      fish_caught: isFishing ? whole(fishCaught) : null,
      water_temp_c: isFishing && num(waterF) !== null ? round(fToC(num(waterF)!), 1) : null,
      updated_at: nowIso(),
    };
    setSaving(true);
    try {
      const record = await store.saveHuntLog(id, input);
      for (const file of pendingPhotos) {
        await store.addPhoto(file, { property_id: propertyId, hunt_log_id: id }).catch((err: Error) =>
          onToast(`Could not add a photo: ${err.message}`),
        );
      }
      onSaved(record);
    } catch (err) {
      onToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!log || !confirm('Delete this hunt log?')) return;
    try {
      await store.deleteHuntLog(log.id);
      onDeleted(log.id);
    } catch (err) {
      onToast(`Delete failed: ${(err as Error).message}`);
    }
  }

  // Disabled hunters only show if they're already on this log.
  const hunterOptions = users
    .filter((u) => !u.disabled || hunterIds.includes(u.id))
    .map((u) => ({ key: u.id, label: u.display_name }));

  return (
    <Sheet title={log ? 'Hunt log' : 'New hunt log'} onClose={onClose}>
      <form onSubmit={save} className="log-form">
        <div className="field-row">
          <div className="grow">
            <label className="field-label" htmlFor="log-date">Date</label>
            <input id="log-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="field-row">
          <div>
            <label className="field-label" htmlFor="log-start">Start</label>
            <input id="log-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="log-end">End</label>
            <input id="log-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>

        <label className="field-label" htmlFor="log-pin">Spot</label>
        <select id="log-pin" className="field-select" value={pinId ?? ''} onChange={(e) => setPinId(e.target.value || null)}>
          <option value="">Anywhere on the property</option>
          {pins.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>

        <label className="field-label">Hunting or fishing</label>
        <Chips label="Hunting or fishing" options={HUNT_SPECIES} value={species} onChange={setSpecies} />

        <label className="field-label">Hunters</label>
        <Chips label="Hunters" options={hunterOptions} value={hunterIds} onChange={setHunterIds} />

        {/* ---------------- weather ---------------- */}
        <div className="section-head">
          <h3>Weather</h3>
          <button type="button" className="btn small" onClick={fillWeather} disabled={fetchingWeather}>
            <CloudSun size={18} aria-hidden /> {fetchingWeather ? 'Looking up…' : 'Fill from weather'}
          </button>
        </div>
        {weatherNote && <p className="hint">{weatherNote}</p>}
        <div className="field-grid">
          <div>
            <label className="field-label" htmlFor="log-wdir">Wind from</label>
            <select id="log-wdir" className="field-select" value={windDeg === null ? '' : degreesToCompass(windDeg)}
              onChange={manual((e: React.ChangeEvent<HTMLSelectElement>) =>
                setWindDeg(e.target.value ? compassToDegrees(e.target.value as CompassPoint) : null))}>
              <option value="">–</option>
              {COMPASS_POINTS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <NumField id="log-wspd" label="Wind, mph" value={windMph} onChange={manual(setWindMph)} />
          <NumField id="log-temp" label="Temp, °F" value={tempF} onChange={manual(setTempF)} allowNegative />
          <NumField id="log-pres" label="Pressure, inHg" value={pressureIn} onChange={manual(setPressureIn)} />
          <NumField id="log-cloud" label="Clouds, %" value={cloudPct} onChange={manual(setCloudPct)} />
          <NumField id="log-rain" label="Rain, in" value={precipIn} onChange={manual(setPrecipIn)} />
        </div>

        {/* ---------------- waterfowl ---------------- */}
        {isWaterfowl && (
          <>
            <div className="section-head"><h3>Ducks</h3></div>
            <div className="field-grid">
              <NumField id="log-dseen" label="Ducks seen" value={txt(waterfowl.ducks_seen, 0)}
                onChange={(v) => setW({ ducks_seen: num(v) === null ? null : Math.round(num(v)!) })} />
              <NumField id="log-dshot" label="Ducks shot" value={txt(waterfowl.ducks_harvested, 0)}
                onChange={(v) => setW({ ducks_harvested: num(v) === null ? null : Math.round(num(v)!) })} />
            </div>
            <label className="field-label">Species seen</label>
            <Chips label="Duck species seen" options={DUCK_SPECIES} value={waterfowl.species} onChange={(s) => setW({ species: s })} />

            {([
              ['flight_first_light', 'Flight at first light'],
              ['flight_mid_morning', 'Flight mid-morning'],
              ['flight_afternoon', 'Flight in the afternoon'],
            ] as const).map(([key, label]) => (
              <div key={key}>
                <label className="field-label">{label}</label>
                <Choice label={label} options={FLIGHT_LEVELS.map((k) => ({ key: k, label: FLIGHT_LABEL[k] }))}
                  value={waterfowl[key]} onChange={(v) => setW({ [key]: v })} />
              </div>
            ))}

            <label className="field-label">Worked the decoys</label>
            <Choice label="Worked the decoys" options={WORKED_DECOYS.map((k) => ({ key: k, label: DECOY_LABEL[k] }))}
              value={waterfowl.worked_decoys} onChange={(v) => setW({ worked_decoys: v })} />

            <label className="field-label">Water</label>
            <Choice label="Water" options={WATER_CONDITIONS.map((w) => ({ key: w.key, label: w.label }))}
              value={waterfowl.water_condition} onChange={(v) => setW({ water_condition: v })} />

            <label className="field-label" htmlFor="log-spread">Decoy spread</label>
            <input id="log-spread" maxLength={500} placeholder="e.g. 3 dozen mallards in a J, 6 spinners off"
              value={waterfowl.decoy_spread} onChange={(e) => setW({ decoy_spread: e.target.value })} />
          </>
        )}

        {/* ---------------- deer ---------------- */}
        {isDeer && (
          <>
            <div className="section-head"><h3>Deer</h3></div>
            <div className="field-grid">
              <NumField id="log-deer" label="Deer seen" value={deerSeen} onChange={setDeerSeen} />
              <NumField id="log-bucks" label="Bucks seen" value={bucksSeen} onChange={setBucksSeen} />
            </div>
          </>
        )}

        {/* ---------------- fishing ---------------- */}
        {isFishing && (
          <>
            <div className="section-head"><h3>Fishing</h3></div>
            <div className="field-grid">
              <NumField id="log-fish" label="Fish caught" value={fishCaught} onChange={setFishCaught} />
              <NumField id="log-water" label="Water temp, °F" value={waterF} onChange={setWaterF} />
            </div>
            <p className="hint">A water temperature from a thermometer helps check the forecast’s estimate.</p>
          </>
        )}

        {/* ---------------- harvest ---------------- */}
        <div className="section-head">
          <h3>Harvest</h3>
          <button type="button" className="btn small" onClick={() => setHarvests((h) => [...h, { species: '', count: 1, sex: null, notes: '', hunter_id: null }])}>
            <Plus size={18} aria-hidden /> Add
          </button>
        </div>
        {!harvests.length && <p className="hint">Nothing taken. Add a row for each species.</p>}
        <datalist id="harvest-species">
          {[...DUCK_SPECIES.map((d) => d.label), 'Whitetail deer', 'Mule deer', 'Turkey', 'Dove', 'Quail', 'Hog', 'Coyote',
            'Largemouth bass', 'Crappie', 'Channel catfish', 'Bluegill'].map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {harvests.map((h, i) => {
          const setH = (patch: Partial<Harvest>) => setHarvests((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          return (
            <div key={i} className="harvest-row">
              <input aria-label="Species" list="harvest-species" placeholder="Species" maxLength={60}
                value={h.species} onChange={(e) => setH({ species: e.target.value })} />
              <input aria-label="How many" type="number" inputMode="numeric" min={1} className="count"
                value={h.count} onChange={(e) => setH({ count: Math.max(1, Math.round(num(e.target.value) ?? 1)) })} />
              <select aria-label="Sex" className="field-select" value={h.sex ?? ''}
                onChange={(e) => setH({ sex: (e.target.value || null) as Harvest['sex'] })}>
                <option value="">Sex</option>
                {HARVEST_SEXES.map((s) => <option key={s} value={s}>{SEX_LABEL[s]}</option>)}
              </select>
              <button type="button" className="icon-btn" aria-label="Remove harvest row"
                onClick={() => setHarvests((list) => list.filter((_, j) => j !== i))}>
                <Trash2 size={20} aria-hidden />
              </button>
              {/* With more than one hunter, say whose it is: bag limits are per hunter. */}
              {hunterIds.length > 1 && (
                <select aria-label="Taken by" className="field-select harvest-who" value={h.hunter_id ?? ''}
                  onChange={(e) => setH({ hunter_id: e.target.value || null })}>
                  <option value="">Taken by…</option>
                  {hunterIds.map((id) => (
                    <option key={id} value={id}>{users.find((u) => u.id === id)?.display_name ?? 'Hunter'}</option>
                  ))}
                </select>
              )}
            </div>
          );
        })}

        <label className="field-label" htmlFor="log-seen">Animals seen</label>
        <textarea id="log-seen" rows={2} maxLength={5000} placeholder="e.g. 2 does at 7:10 heading to the creek"
          value={animalsSeen} onChange={(e) => setAnimalsSeen(e.target.value)} />

        <label className="field-label" htmlFor="log-notes">Notes</label>
        <textarea id="log-notes" rows={3} maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} />

        <label className="field-label">Photos</label>
        {log ? (
          <Photos owner={{ property_id: propertyId, hunt_log_id: log.id }} onError={onToast} />
        ) : (
          <Photos pending={pendingPhotos} onPendingChange={setPendingPhotos} onError={onToast} />
        )}

        {log && (
          <dl className="meta">
            {log.created_by_name && (<><dt>Logged by</dt><dd>{log.created_by_name}</dd></>)}
            <dt>Updated</dt><dd>{new Date(log.updated_at).toLocaleString()}</dd>
          </dl>
        )}

        <div className="actions">
          <button type="submit" className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          {log && <button type="button" className="btn danger" onClick={remove}>Delete</button>}
        </div>
      </form>
    </Sheet>
  );
}

function NumField({ id, label, value, onChange, allowNegative }: {
  id: string; label: string; value: string; onChange: (v: string) => void; allowNegative?: boolean;
}) {
  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}</label>
      {/* "decimal" keypad on phones; iOS has no minus key there, so negative
          numbers (cold mornings) get the full keyboard. */}
      <input id={id} type="text" inputMode={allowNegative ? 'text' : 'decimal'} value={value}
        onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
