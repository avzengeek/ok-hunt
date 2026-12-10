// "Wind at this stand", in the pin sheet: the next morning and evening sits,
// each with the forecast wind, a small drawing of where your scent goes, and
// whether that wind suits the stand. Tapping one shows that hour on the map.
import { ChevronRight } from 'lucide-react';
import {
  SCENT_CONE, downwind, standSits, windFit,
  type CompassPoint, type Position, type StandSit, type WindFitLabel, type WindHour,
} from '@ok-hunt/shared';
import { dayName, todayIn } from './forecastText';
import { windText } from './WindPanel';

interface Props {
  at: Position;
  goodWinds: CompassPoint[];
  /** The saved hourly wind, or null if none has been downloaded yet. */
  hours: WindHour[] | null;
  timezone: string;
  onShow: (t: number) => void;
}

const FIT_TEXT: Record<WindFitLabel, string> = {
  good: 'Good wind',
  ok: 'Workable',
  bad: 'Wrong wind',
  unmarked: 'Set good winds above to rate it',
};

function sitTitle(s: StandSit, timezone: string) {
  const day = dayName(s.date, todayIn(timezone));
  if (day === 'Today') return s.kind === 'morning' ? 'This morning' : 'This evening';
  return `${day === 'Tomorrow' ? 'Tomorrow' : day.split(',')[0]} ${s.kind}`;
}

/** A 44 px compass: N tick at the top, the stand in the middle, and the
 *  scent cone drawn the way the wind carries it. */
export function ConeIcon({ wind, fit }: { wind: WindHour; fit: WindFitLabel }) {
  const calm = wind.mph < SCENT_CONE.calmBelowMph;
  const half = Math.max(SCENT_CONE.minHalfAngleDeg, SCENT_CONE.maxHalfAngleDeg - wind.mph * SCENT_CONE.halfAngleLossPerMph);
  const len = 8 + Math.min(1, wind.mph / 15) * 10; // 8–18 px
  const r = (d: number) => (d * Math.PI) / 180;
  const pt = (a: number) => `${22 + len * Math.sin(r(a))},${22 - len * Math.cos(r(a))}`;
  // Draw it pointing north, then rotate the group: simple and exact.
  const path = `M22,22 L${pt(-half)} A${len},${len} 0 0 1 ${pt(half)} Z`;
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden className={'cone-icon fit-' + fit}>
      <circle cx="22" cy="22" r="20" className="cone-ring" />
      <path d="M22,2 L22,7" className="cone-north" />
      {calm ? <circle cx="22" cy="22" r="7" className="cone" /> : (
        <path d={path} className="cone" transform={`rotate(${downwind(wind.deg)} 22 22)`} />
      )}
      <circle cx="22" cy="22" r="2.5" className="cone-stand" />
    </svg>
  );
}

export function StandWind({ at, goodWinds, hours, timezone, onShow }: Props) {
  if (!hours) return <p className="hint">No wind forecast on this phone yet. Open the forecast once with signal.</p>;
  const sits = standSits(hours, at, timezone, Date.now());
  if (!sits.length) return <p className="hint">The saved forecast has run out. Open the forecast with signal to refresh it.</p>;
  return (
    <ul className="list stand-wind">
      {sits.map((s) => {
        const fit = s.wind ? windFit(s.wind.deg, goodWinds) : null;
        return (
          <li key={`${s.date}-${s.kind}`}>
            <button type="button" className="list-row" disabled={!s.wind} onClick={() => onShow(s.t)}>
              {s.wind && fit ? <ConeIcon wind={s.wind} fit={fit} /> : <span className="cone-icon" />}
              <span className="list-main">
                <span>{sitTitle(s, timezone)}: {s.wind ? windText(s.wind) : 'no forecast'}</span>
                <span className={'list-sub' + (fit === 'bad' ? ' bad' : '')}>
                  {new Date(s.t).toLocaleTimeString([], { hour: 'numeric', timeZone: timezone })}
                  {fit ? `, ${FIT_TEXT[fit].toLowerCase()}` : ''}
                </span>
              </span>
              {s.wind && <ChevronRight size={20} className="chevron" aria-label="Show on the map" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
