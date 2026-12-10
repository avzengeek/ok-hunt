// The wind layer's control strip, at the bottom of the map: the chosen
// hour's wind in words, a slider over the next 48 hours, and the honest
// limit of this data. The map itself draws the wind streaks and scent cones.
import { useState } from 'react';
import { Info, X } from 'lucide-react';
import { degreesToCompass, type WindHour } from '@ok-hunt/shared';
import { ago } from './forecastText';

interface Props {
  /** The next 48 hours (or fewer), the first being the current hour. */
  hours: WindHour[];
  index: number;
  onIndex: (i: number) => void;
  timezone: string;
  fetchedAt: string | null;
  /** True when this is the phone's saved copy (no signal). */
  cached: boolean;
  /** Still downloading, or nothing to show. */
  status: 'loading' | 'none' | 'ready';
  onClose: () => void;
}

/** "Now", or "Sat 7 AM" in the property's time zone. */
export function hourLabel(iso: string, timeZone: string, first: boolean) {
  if (first) return 'Now';
  return new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', timeZone });
}

/** "NW 12 mph", or "Calm" under 3 mph. */
export function windText(w: WindHour) {
  return w.mph < 3 ? 'Calm' : `${degreesToCompass(w.deg)} ${Math.round(w.mph)} mph`;
}

export function WindPanel({ hours, index, onIndex, timezone, fetchedAt, cached, status, onClose }: Props) {
  const [about, setAbout] = useState(false);
  const w = hours[index];
  return (
    <section className="wind-panel" aria-label="Wind">
      <div className="wind-head">
        {status === 'ready' && w ? (
          <p className="wind-now" aria-live="polite">
            <span className="wind-when">{hourLabel(w.time, timezone, index === 0)}</span>
            <span className="wind-what">{windText(w)}</span>
            {w.mph >= 3 && <span className="wind-from">from the {DIR_WORDS[degreesToCompass(w.deg)]}</span>}
          </p>
        ) : (
          <p className="wind-now">
            {status === 'loading' ? 'Loading the wind…' : 'No wind forecast yet. Open the forecast once with signal.'}
          </p>
        )}
        <button type="button" className="icon-btn flat" aria-label="About this wind" aria-expanded={about} onClick={() => setAbout(!about)}>
          <Info size={20} aria-hidden />
        </button>
        <button type="button" className="icon-btn flat" aria-label="Hide wind" onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
      </div>

      {status === 'ready' && hours.length > 1 && (
        <input
          type="range"
          className="wind-slider"
          min={0}
          max={hours.length - 1}
          value={index}
          onChange={(e) => onIndex(Number(e.target.value))}
          aria-label="Hour"
          aria-valuetext={w ? `${hourLabel(w.time, timezone, index === 0)}, ${windText(w)}` : undefined}
        />
      )}

      {about && (
        <div className="wind-about">
          <p>
            The moving streaks show where the air is going; faster streaks mean stronger wind. The shapes from each stand and blind show where your
            scent drifts: <strong>red</strong> means that stand's good winds don't include this one.
          </p>
          <p>
            This is one wind for the whole ranch. Free weather models use a grid about 3 km
            (2 miles) wide, so they can't see wind bending around hills, timber or creek bottoms,
            or cool air sliding downhill at dawn and dusk. Check with a puffer bottle on stand.
          </p>
          {fetchedAt && <p className="hint">Forecast downloaded {ago(fetchedAt)}{cached ? ' (saved on this phone)' : ''}.</p>}
        </div>
      )}
    </section>
  );
}

const DIR_WORDS: Record<string, string> = {
  N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest',
};
