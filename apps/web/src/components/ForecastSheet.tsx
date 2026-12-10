// The duck forecast: 7 days, each with a score, the reasons, flight windows,
// shooting hours and the blinds that suit the wind.
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { FACTOR_NAMES, type Prediction, type Property } from '@ok-hunt/shared';
import { Sheet } from './Sheet';
import { ago, clock, dayName, todayIn } from './forecastText';

interface Props {
  property: Property;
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
  const r = Math.round(n * 10) / 10;
  return (r > 0 ? `+${r}` : `${r}`).replace('-', '−');
};

export function ForecastSheet({ property, prediction, cached, refreshing, onRefresh, onOpenPin, onClose }: Props) {
  const tz = property.timezone;
  const today = todayIn(tz);
  // Days that are already over are skipped (the forecast may be a day old).
  const days = (prediction?.days ?? []).filter((d) => d.date >= today);
  const [open, setOpen] = useState<string | null>(days[0]?.date ?? null);

  return (
    <Sheet title="Duck forecast" onClose={onClose}>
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
                  <p className="hint">
                    Shooting hours (estimate): {clock(d.shooting.start, tz)} – {clock(d.shooting.end, tz)}
                  </p>

                  <h4>Blinds for a {s.wind_from ?? 'light'} wind</h4>
                  {d.blinds.length ? (
                    <ul className="blind-picks">
                      {d.blinds.map((b) => (
                        <li key={b.pin_id}>
                          <button type="button" className="link" onClick={() => onOpenPin(b.pin_id)}>{b.name}</button>
                          <span className="hint">{b.fit === 'good' ? 'good wind' : 'workable'}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="hint">No blind is marked for this wind. Tap a blind and set its good wind directions.</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {prediction && <LearningNote learning={prediction.learning} />}

      <p className="hint fine-print">
        The score is a rough guide from the weather, not a promise. Shooting hours are estimated as 30 minutes
        before sunrise to sunset; confirm seasons, hours and limits with the Oklahoma Department of Wildlife
        Conservation. Weather data by Open-Meteo.com.
      </p>
    </Sheet>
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
