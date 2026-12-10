// Menu > Seasons and limits (Milestone 10).
//
// You type in each year's seasons (name, dates, bag limit); the app counts
// everyone's harvests from the hunt logs and shows who's close to a limit.
// Counting rules: seasons.ts in the shared package. Works offline: seasons
// and logs are both on the phone.
import { useEffect, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import {
  HUNT_SPECIES, LIMIT_PERIODS, LIMIT_SEXES, limitWarning, speciesLabel, tallySeason,
  type HuntLog, type Season, type SeasonInput, type SeasonTally, type User,
} from '@ok-hunt/shared';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';
import { newId, nowIso } from '../ids';
import { localDate } from '../dates';
import { Sheet } from './Sheet';

const STATE_TITLE = { open: 'Open now', upcoming: 'Coming up', closed: 'Closed' } as const;
const WARN_TEXT = { near: 'one away', at: 'at the limit', over: 'over the limit' } as const;

/** "Nov 21 to Dec 6" */
function dates(s: Season) {
  const f = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${f(s.start_date)} to ${f(s.end_date)}`;
}

/** "Limit 6 a season, any deer" / "No limit set" */
function limitText(s: Season) {
  if (s.bag_limit === null) return 'No limit set, just counting';
  const sex = s.limit_sex === 'male' ? ', males only' : s.limit_sex === 'female' ? ', females only' : '';
  return `Limit ${s.bag_limit} a ${s.limit_per === 'day' ? 'day' : 'season'}${sex}`;
}

export function SeasonsSheet({ me, onToast, onClose }: { me: User; onToast: (m: string) => void; onClose: () => void }) {
  const version = useDataVersion();
  const [seasons, setSeasons] = useState<Season[] | null>(null);
  const [logs, setLogs] = useState<HuntLog[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  /** The season being edited: a Season, 'new', or null for the list. */
  const [editing, setEditing] = useState<Season | 'new' | null>(null);

  useEffect(() => {
    void store.listSeasons().then(setSeasons);
    void store.listUsers().then(setUsers);
    // A limit is per hunter, wherever they hunt: count every property's logs.
    void store.listProperties().then(async (ps) => setLogs((await Promise.all(ps.map((p) => store.listHuntLogs(p.id)))).flat()));
  }, [version]);

  if (editing) {
    return (
      <SeasonForm
        season={editing === 'new' ? null : editing}
        onDone={(msg) => { setEditing(null); if (msg) onToast(msg); }}
        onToast={onToast}
      />
    );
  }

  const today = localDate(new Date());
  const tallies = (seasons ?? []).map((s) => tallySeason(s, logs, today));
  const name = (id: string | null) =>
    id === null ? 'Not assigned' : id === me.id ? 'You' : users.find((u) => u.id === id)?.display_name ?? 'Unknown hunter';

  return (
    <Sheet title="Seasons and limits" onClose={onClose}>
      <p className="hint">
        Add each year’s seasons and bag limits from the ODWC regulations; they change every year. Harvests are
        counted from the hunt logs, on every property.
      </p>
      <button type="button" className="btn" onClick={() => setEditing('new')}>
        <Plus size={20} aria-hidden /> Add a season
      </button>
      {seasons && !seasons.length && <p className="hint" style={{ marginTop: 12 }}>No seasons yet.</p>}

      {(['open', 'upcoming', 'closed'] as const).map((state) => {
        const group = tallies.filter((t) => t.state === state);
        if (!group.length) return null;
        return (
          <section key={state}>
            <div className="section-head"><h3>{STATE_TITLE[state]}</h3></div>
            {group.map((t) => <SeasonCard key={t.season.id} tally={t} name={name} onEdit={() => setEditing(t.season)} />)}
          </section>
        );
      })}
    </Sheet>
  );
}

function SeasonCard({ tally, name, onEdit }: { tally: SeasonTally; name: (id: string | null) => string; onEdit: () => void }) {
  const s = tally.season;
  return (
    <div className="season">
      <button type="button" className="list-row" onClick={onEdit}>
        <span className="list-main">
          <span>{s.name}</span>
          <span className="list-sub">{speciesLabel(s.species)}, {dates(s)}. {limitText(s)}.</span>
        </span>
        <ChevronRight size={20} aria-hidden className="chevron" />
      </button>
      {tally.hunters.length ? (
        <ul className="tally">
          {tally.hunters.map((h) => {
            const warn = h.hunter_id ? limitWarning(s, h) : null;
            const n = s.limit_per === 'day' ? h.today : h.total;
            return (
              <li key={h.hunter_id ?? 'none'} className={warn ? 'limit-' + warn : ''}>
                <span>{name(h.hunter_id)}</span>
                <span className="tally-n">
                  {s.limit_per === 'day'
                    ? <>{n}{s.bag_limit !== null && ` of ${s.bag_limit}`} today <small>({h.total} this season)</small></>
                    : <>{n}{s.bag_limit !== null && ` of ${s.bag_limit}`}</>}
                  {warn && <small>, {WARN_TEXT[warn]}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="hint">Nothing logged{tally.state === 'upcoming' ? ' yet' : ''}.</p>
      )}
      {tally.hunters.some((h) => h.hunter_id === null) && (
        <p className="hint">“Not assigned”: logs with several hunters where nobody picked who took it. Open the log and set “Taken by”.</p>
      )}
    </div>
  );
}

function SeasonForm({ season, onDone, onToast }: { season: Season | null; onDone: (msg?: string) => void; onToast: (m: string) => void }) {
  const year = new Date().getFullYear();
  const [f, setF] = useState<Omit<SeasonInput, 'updated_at'>>(season ? {
    name: season.name, species: season.species, start_date: season.start_date, end_date: season.end_date,
    bag_limit: season.bag_limit, limit_per: season.limit_per, limit_sex: season.limit_sex, notes: season.notes,
  } : {
    name: '', species: 'deer', start_date: `${year}-11-01`, end_date: `${year}-12-31`,
    bag_limit: null, limit_per: 'season', limit_sex: 'any', notes: '',
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (f.end_date < f.start_date) return onToast('The season ends before it starts.');
    await store.saveSeason(season?.id ?? newId(), { ...f, name: f.name.trim(), updated_at: nowIso() });
    onDone(season ? 'Season saved.' : 'Season added.');
  }

  return (
    <Sheet title={season ? 'Edit season' : 'New season'} onClose={() => onDone()}>
      <form onSubmit={save}>
        <label className="field-label" htmlFor="season-name">Name</label>
        <input id="season-name" required maxLength={80} placeholder="e.g. Deer gun, Ducks zone 1" value={f.name}
          onChange={(e) => set({ name: e.target.value })} />

        <label className="field-label" htmlFor="season-species">Game</label>
        <select id="season-species" className="field-select" value={f.species} onChange={(e) => set({ species: e.target.value })}>
          {HUNT_SPECIES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>

        <div className="field-row">
          <div>
            <label className="field-label" htmlFor="season-start">Opens</label>
            <input id="season-start" type="date" required value={f.start_date} onChange={(e) => e.target.value && set({ start_date: e.target.value })} />
          </div>
          <div>
            <label className="field-label" htmlFor="season-end">Closes</label>
            <input id="season-end" type="date" required value={f.end_date} onChange={(e) => e.target.value && set({ end_date: e.target.value })} />
          </div>
        </div>

        <label className="field-label" htmlFor="season-limit">Bag limit</label>
        <input id="season-limit" type="number" inputMode="numeric" min={1} max={1000} placeholder="None: just count"
          value={f.bag_limit ?? ''} onChange={(e) => set({ bag_limit: e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : null })} />
        {f.bag_limit !== null && (
          <>
            <div className="segmented" role="radiogroup" aria-label="Limit per" style={{ marginTop: 8 }}>
              {LIMIT_PERIODS.map((p) => (
                <button key={p.key} type="button" role="radio" aria-checked={f.limit_per === p.key}
                  className={f.limit_per === p.key ? 'on' : ''} onClick={() => set({ limit_per: p.key })}>{p.label}</button>
              ))}
            </div>
            <label className="field-label" htmlFor="season-sex">Counts</label>
            <select id="season-sex" className="field-select" value={f.limit_sex}
              onChange={(e) => set({ limit_sex: e.target.value as SeasonInput['limit_sex'] })}>
              {LIMIT_SEXES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
            <p className="hint" style={{ marginTop: 8 }}>
              For “males only” or “females only”, set the sex on each harvest in the hunt log.
            </p>
          </>
        )}

        <label className="field-label" htmlFor="season-notes">Notes</label>
        <textarea id="season-notes" rows={2} maxLength={2000} placeholder="e.g. 2 antlered max, zone boundaries"
          value={f.notes} onChange={(e) => set({ notes: e.target.value })} />

        <div className="actions">
          <button type="submit" className="btn primary">Save</button>
          <button type="button" className="btn" onClick={() => onDone()}>Cancel</button>
          {season && (
            <button type="button" className="btn danger" onClick={async () => {
              if (!confirmDelete) return setConfirmDelete(true);
              await store.deleteSeason(season.id);
              onDone('Season deleted.');
            }}>{confirmDelete ? 'Tap again to delete' : 'Delete'}</button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
