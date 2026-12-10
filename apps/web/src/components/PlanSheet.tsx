// Menu > Tomorrow: the plan for a day (Milestone 10), on one screen:
//   - the three forecasts' scores, best first
//   - sunrise, sunset and legal light
//   - who sits where, with the wind at each sit and whether it suits the stand
//   - your own bag limit warnings
// Everything comes from the phone's copy (forecasts, bookings, the saved
// wind), so it works in the truck with no signal. The plan itself is built
// by dayPlan in the shared package; the evening alert uses the same code.
import { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, ChevronRight } from 'lucide-react';
import {
  dayPlan, limitWarning, localDay, speciesLabel, tallySeason,
  type DayPlan, type ForecastSpecies, type HuntLog, type Pin, type Prediction, type Property,
  type Season, type StandAssignment, type User, type WindFitLabel, type WindHour,
} from '@ok-hunt/shared';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';
import { Sheet } from './Sheet';
import { ScoreBadge } from './ForecastSheet';
import { ConeIcon } from './StandWind';
import { windText } from './WindPanel';
import { clock } from './forecastText';

interface Props {
  property: Property;
  pins: Pin[];
  me: User;
  onOpenPin: (pinId: string) => void;
  onSchedule: () => void;
  onSeasons: () => void;
  /** Opens the full forecast for one species (tapping its tile). */
  onForecast: (species: ForecastSpecies) => void;
  onClose: () => void;
}

const SPECIES_WORD: Record<ForecastSpecies, string> = { duck: 'Ducks', deer: 'Deer', fish: 'Fishing' };
const FIT_TEXT: Record<WindFitLabel, string> = { good: 'good wind', ok: 'workable', bad: 'wrong wind', unmarked: 'no good winds set' };
const PERIOD_TEXT = { am: 'Morning', pm: 'Evening', all: 'All day' } as const;

export function PlanSheet({ property, pins, me, onOpenPin, onSchedule, onSeasons, onForecast, onClose }: Props) {
  // Tomorrow by default; "Today" for checking the plan on the morning itself.
  const [offset, setOffset] = useState<0 | 1>(1);
  const date = localDay(Date.now(), property.timezone, offset);
  const version = useDataVersion();

  const [predictions, setPredictions] = useState<Record<ForecastSpecies, Prediction | null> | null>(null);
  const [wind, setWind] = useState<WindHour[] | null>(null);
  const [assignments, setAssignments] = useState<StandAssignment[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [logs, setLogs] = useState<HuntLog[]>([]);

  useEffect(() => {
    void store.getAllPredictions(property.id).then(setPredictions);
    void store.getWind(property.id).then(({ wind }) => setWind(wind?.hours ?? null), () => setWind(null));
  }, [property.id]);
  useEffect(() => {
    void store.listAssignments(property.id, localDay(Date.now(), property.timezone)).then(setAssignments);
    void store.listUsers().then(setUsers);
    void store.listSeasons().then(setSeasons);
    // Bag limits count every property's logs (a limit is per hunter).
    void store.listProperties().then(async (ps) => setLogs((await Promise.all(ps.map((p) => store.listHuntLogs(p.id)))).flat()));
  }, [property.id, property.timezone, version]);

  const plan: DayPlan | null = useMemo(
    () => predictions && dayPlan({ date, predictions, assignments, pins, wind }),
    [date, predictions, assignments, pins, wind],
  );
  const name = (id: string) => users.find((u) => u.id === id)?.display_name ?? 'Someone';

  // Your limits that matter on this day: open seasons where you're one away, at, or over.
  const myWarnings = seasons
    .filter((s) => s.start_date <= date && s.end_date >= date && s.bag_limit !== null)
    .map((s) => {
      const t = tallySeason(s, logs, date).hunters.find((h) => h.hunter_id === me.id);
      return t ? { season: s, tally: t, warn: limitWarning(s, t) } : null;
    })
    .filter((x) => x?.warn) as { season: Season; tally: { total: number; today: number }; warn: string }[];

  return (
    <Sheet title={offset ? 'Tomorrow' : 'Today'} onClose={onClose}>
      <div className="segmented" role="radiogroup" aria-label="Day">
        {([[0, 'Today'], [1, 'Tomorrow']] as const).map(([o, label]) => (
          <button key={o} type="button" role="radio" aria-checked={offset === o} className={offset === o ? 'on' : ''} onClick={() => setOffset(o)}>
            {label}
          </button>
        ))}
      </div>

      {!plan ? <p className="hint">Loading…</p> : (
        <>
          {/* ---- Forecasts, best first ---- */}
          {plan.scores.length ? (
            <div className="plan-scores">
              {plan.scores.map((s, i) => (
                // A button: tap a tile to see that species' full forecast.
                <button type="button" key={s.species} className={'plan-score' + (i === 0 ? ' best' : '')}
                  aria-label={`${SPECIES_WORD[s.species]} forecast: ${s.score} ${s.label}`}
                  onClick={() => onForecast(s.species)}>
                  <ScoreBadge score={s.score} label={s.label} />
                  <span>{SPECIES_WORD[s.species]}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="hint">No forecast for this day yet. Open the forecast once with signal.</p>
          )}

          {/* ---- Light ---- */}
          {plan.sunrise && plan.sunset && (
            <dl className="plan-light">
              <div><dt>Sunrise</dt><dd>{clock(plan.sunrise, property.timezone)}</dd></div>
              <div><dt>Sunset</dt><dd>{clock(plan.sunset, property.timezone)}</dd></div>
              {plan.legal.deer && (
                <div><dt>Deer legal</dt><dd>{clock(plan.legal.deer.start, property.timezone)} to {clock(plan.legal.deer.end, property.timezone)}</dd></div>
              )}
              {plan.legal.duck && (
                <div><dt>Ducks legal</dt><dd>{clock(plan.legal.duck.start, property.timezone)} to {clock(plan.legal.duck.end, property.timezone)}</dd></div>
              )}
            </dl>
          )}
          {(plan.legal.deer || plan.legal.duck) && (
            <p className="hint">Legal hours are estimates from sunrise and sunset. Check the current ODWC regulations.</p>
          )}

          {/* ---- Who's where ---- */}
          <div className="section-head">
            <h3>Who’s where</h3>
            <button type="button" className="btn small" onClick={onSchedule}>
              <CalendarPlus size={18} aria-hidden /> Book
            </button>
          </div>
          {!plan.sits.length && <p className="hint">Nobody is booked on a stand {offset ? 'tomorrow' : 'today'}.</p>}
          <ul className="list plan-sits">
            {plan.sits.map((s) => (
              <li key={s.assignment_id}>
                <button type="button" className="list-row" onClick={() => onOpenPin(s.pin_id)}>
                  <span className="plan-cones">
                    {s.checks.map((c) => c.wind && c.fit
                      ? <ConeIcon key={c.kind} wind={c.wind} fit={c.fit} />
                      : <span key={c.kind} className="cone-icon" />)}
                  </span>
                  <span className="list-main">
                    <span>{s.pin_name}: {s.user_id === me.id ? 'you' : name(s.user_id)}</span>
                    {s.checks.map((c) => (
                      <span key={c.kind} className={'list-sub' + (c.fit === 'bad' ? ' bad' : '')}>
                        {s.period === 'all' ? (c.kind === 'morning' ? 'Morning' : 'Evening') : PERIOD_TEXT[s.period]}{' '}
                        {clock(new Date(c.t).toISOString(), property.timezone)}:{' '}
                        {c.wind ? `${windText(c.wind)}, ${FIT_TEXT[c.fit!]}` : 'no wind forecast'}
                      </span>
                    ))}
                    {s.note && <span className="list-sub">{s.note}</span>}
                  </span>
                  <ChevronRight size={20} aria-hidden className="chevron" />
                </button>
              </li>
            ))}
          </ul>

          {/* ---- Your limits ---- */}
          {myWarnings.length > 0 && (
            <>
              <div className="section-head"><h3>Your limits</h3></div>
              <ul className="plan-limits">
                {myWarnings.map(({ season, tally, warn }) => {
                  const n = season.limit_per === 'day' ? tally.today : tally.total;
                  return (
                    <li key={season.id} className={'limit-' + warn}>
                      <b>{season.name}</b> ({speciesLabel(season.species).toLowerCase()}): {n} of {season.bag_limit}
                      {season.limit_per === 'day' ? ' today' : ' this season'}.{' '}
                      {warn === 'near' ? 'One more and you’re at the limit.' : warn === 'at' ? 'At the limit.' : 'Over the limit.'}
                    </li>
                  );
                })}
              </ul>
              <button type="button" className="link" onClick={onSeasons}>All seasons and limits</button>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}
