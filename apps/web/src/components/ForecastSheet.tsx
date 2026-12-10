// The forecasts: ducks, deer and fish, one tab each. 7 days, each with a
// score, the reasons, the best times of day, and (ducks, deer) the blinds or
// stands that suit the wind.
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { FACTOR_NAMES, FORECAST_SPECIES, type BlindPick, type ForecastSpecies, type Prediction, type Property } from '@ok-hunt/shared';
import { Sheet } from './Sheet';
import { ago, clock, dayName, todayIn } from './forecastText';

interface Props {
  property: Property;
  species: ForecastSpecies;
  onSpecies: (s: ForecastSpecies) => void;
  /** The forecast for `species`, or null while loading / none yet. */
  prediction: Prediction | null;
  /** True when offline and showing the last forecast saved on the phone. */
  cached?: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenPin: (pinId: string) => void;
  onClose: () => void;
}

export function ScoreBadge({ score, label }: { score: number; label: string }) {
  return (
    <span className={`score score-${label.toLowerCase()}`} aria-label={`${score} out of 10, ${label}`}>
      <b>{score}</b>
      <small>{label}</small>
    </span>
  );
}

const signed = (n: number) => {
  // 0.25-point factors (the moon) show as +0.25, not +0.3.
  const r = Math.round(n * 100) / 100;
  return (r > 0 ? `+${r}` : `${r}`).replace('-', '−');
};

/** Per-forecast wording. */
const TEXT: Record<ForecastSpecies, { hours: string; finePrint: string }> = {
  duck: {
    hours: 'Shooting hours (estimate)',
    finePrint: 'Shooting hours are estimated as 30 minutes before sunrise to sunset; confirm seasons, hours and limits with the Oklahoma Department of Wildlife Conservation.',
  },
  deer: {
    hours: 'Legal hours (estimate)',
    finePrint: 'Rut dates follow ODWC’s statewide pattern (peak around the second week of November) and vary by area and year. Hours are estimated as 30 minutes before sunrise to 30 minutes after sunset; confirm seasons and rules with ODWC.',
  },
  fish: {
    hours: '',
    finePrint: 'Tuned for largemouth bass. Water temperature is estimated from the past week’s air temperature, not measured: check yours and log it. Solunar periods come from the moon’s position; the evidence for them is weak, so they count for little.',
  },
};

export function ForecastSheet({ property, species, onSpecies, prediction, cached, refreshing, onRefresh, onOpenPin, onClose }: Props) {
  const tz = property.timezone;
  const today = todayIn(tz);
  // Days that are already over are skipped (the forecast may be a day old).
  const days = (prediction?.days ?? []).filter((d) => d.date >= today);
  const [open, setOpen] = useState<string | null>(today);
  const text = TEXT[species];

  return (
    <Sheet title="Forecast" onClose={onClose}>
      <div className="segmented forecast-tabs" role="radiogroup" aria-label="Which forecast">
        {FORECAST_SPECIES.map((s) => (
          <button key={s.key} type="button" role="radio" aria-checked={species === s.key}
            className={species === s.key ? 'on' : ''} onClick={() => onSpecies(s.key)}>
            {s.label}
          </button>
        ))}
      </div>

      <div className="forecast-meta">
        <p className="hint">
          {prediction ? `Weather from ${ago(prediction.forecast_fetched_at)}. ${cached ? 'No signal: showing the copy saved on this phone.' : 'Updates every 3 hours.'}` : cached ? 'No signal, and no forecast saved on this phone yet.' : 'No forecast yet.'}
        </p>
        <button type="button" className="btn small" onClick={onRefresh} disabled={refreshing || !property.boundary}>
          <RefreshCw size={18} aria-hidden /> {refreshing ? 'Updating…' : 'Refresh'}
        </button>
      </div>
      {!property.boundary && (
        <p className="hint">Draw the property boundary first: the forecast is for the middle of the property.</p>
      )}

      <ul className="list forecast-days">
        {days.map((d) => {
          const isOpen = open === d.date;
          const s = d.summary;
          return (
            <li key={d.date}>
              <button type="button" className="list-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : d.date)}>
                <span className="list-main">
                  {dayName(d.date, today)}
                  <span className="list-sub">
                    {species === 'fish' && s.water_f != null ? `Water ~${s.water_f}°F, ` : ''}
                    {s.wind_from ? `${s.wind_from} ${s.wind_mph} mph` : 'Calm'}
                    {s.low_f !== null ? `, ${s.low_f}–${s.high_f}°F` : ''}
                  </span>
                </span>
                <ScoreBadge score={d.score} label={d.label} />
              </button>

              {isOpen && (
                <div className="day-detail">
                  <h4>Why</h4>
                  {d.factors.length ? (
                    <ul className="factors">
                      {d.factors.map((f) => (
                        <li key={f.key}>
                          <span className={f.points >= 0 ? 'pts up' : 'pts down'}>{signed(f.points)}</span>
                          <span>{f.text}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="hint">No strong signals either way: an average day.</p>
                  )}
                  {d.base_score !== undefined && d.base_score !== d.score && (
                    <p className="hint">Weather rules alone: {d.base_score}. Your hunt logs make it {d.score}.</p>
                  )}

                  <h4>When</h4>
                  <dl className="windows">
                    {d.windows.map((w) => (
                      <div key={w.key}>
                        <dt>{w.label}<small>{clock(w.start, tz)} – {clock(w.end, tz)}</small></dt>
                        <dd>{w.rating}</dd>
                      </div>
                    ))}
                  </dl>
                  {d.shooting && text.hours && (
                    <p className="hint">{text.hours}: {clock(d.shooting.start, tz)} – {clock(d.shooting.end, tz)}</p>
                  )}

                  {d.solunar && d.solunar.length > 0 && (
                    <>
                      <h4>Solunar periods</h4>
                      <ul className="solunar">
                        {d.solunar.map((p) => (
                          <li key={p.start}>
                            <span>{p.kind === 'major' ? 'Major' : 'Minor'}</span>
                            <span>{clock(p.start, tz)} – {clock(p.end, tz)}</span>
                          </li>
                        ))}
                      </ul>
                      {s.moon_pct !== undefined && <p className="hint">Moon {s.moon_pct}% full.</p>}
                    </>
                  )}

                  {d.notes && d.notes.length > 0 && (
                    <>
                      <h4>Other fish</h4>
                      <ul className="notes">
                        {d.notes.map((n) => <li key={n}>{n}</li>)}
                      </ul>
                    </>
                  )}

                  {species === 'duck' && (
                    <Picks title={`Blinds for a ${s.wind_from ?? 'light'} wind`} picks={d.blinds} onOpenPin={onOpenPin}
                      empty="No blind is marked for this wind. Tap a blind and set its good wind directions." />
                  )}
                  {species === 'deer' && (
                    <>
                      <Picks title={`Morning stands for a ${s.wind_from ?? 'light'} wind`} picks={d.blinds} onOpenPin={onOpenPin}
                        empty="No stand is marked for this wind. Tap a stand and set its good wind directions." />
                      <Picks title={`Evening stands for a ${s.evening_wind_from ?? 'light'} wind`} picks={d.evening_blinds ?? []}
                        onOpenPin={onOpenPin} empty="No stand is marked for the evening wind." />
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {prediction && species === 'duck' && <LearningNote learning={prediction.learning} />}

      <p className="hint fine-print">
        The score is a rough guide from the weather, not a promise. {text.finePrint} Weather data by Open-Meteo.com.
      </p>
    </Sheet>
  );
}

/** Blinds or stands that suit a wind; tap one to open it on the map. */
function Picks({ title, picks, empty, onOpenPin }: { title: string; picks: BlindPick[]; empty: string; onOpenPin: (id: string) => void }) {
  return (
    <>
      <h4>{title}</h4>
      {picks.length ? (
        <ul className="blind-picks">
          {picks.map((b) => (
            <li key={b.pin_id}>
              <button type="button" className="link" onClick={() => onOpenPin(b.pin_id)}>{b.name}</button>
              <span className="hint">{b.fit === 'good' ? 'good wind' : 'workable'}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">{empty}</p>
      )}
    </>
  );
}

/** What the forecast has learned from this property's duck hunt logs. */
function LearningNote({ learning }: { learning?: Prediction['learning'] }) {
  // A forecast saved on the phone by an older version has no learning info.
  if (!learning) return null;
  return (
    <section className="learning">
      <h4>Learning from your hunts</h4>
      {learning.hunts === 0 ? (
        <p className="hint">
          Log your duck hunts (how much the birds flew, and how many you saw) and the forecast will learn how this
          property responds to the weather. It starts small and grows as you log more.
        </p>
      ) : (
        <>
          <p className="hint">
            {learning.hunts} logged hunt{learning.hunts === 1 ? '' : 's'} so far.{' '}
            {learning.overall
              ? `They run ${learning.overall > 0 ? 'better' : 'worse'} than the weather rules expect, so every day gets ${signed(learning.overall)}.`
              : 'Overall they match the weather rules.'}
          </p>
          {learning.factors.length > 0 && (
            <ul className="factors">
              {learning.factors.map((f) => (
                <li key={f.key}>
                  <span className={f.adjust >= 0 ? 'pts up' : 'pts down'}>{signed(f.adjust)}</span>
                  <span>On {FACTOR_NAMES[f.key] ?? f.key} ({f.hunts} hunts)</span>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            Each change is held back until there are enough hunts to trust it, and capped, so a few unusual days
            can’t take over.
          </p>
        </>
      )}
    </section>
  );
}
