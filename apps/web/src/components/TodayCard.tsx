// A compact "ducks / deer / fishing today" card on the map, for whichever
// forecast was looked at last. Tap it for the full forecast.
import { ChevronRight } from 'lucide-react';
import type { ForecastSpecies, Prediction } from '@ok-hunt/shared';
import { ScoreBadge } from './ForecastSheet';
import { FACTOR_SHORT, todayIn } from './forecastText';

const TITLE: Record<ForecastSpecies, string> = { duck: 'Ducks today', deer: 'Deer today', fish: 'Fishing today' };

export function TodayCard({ prediction, species, timezone, onOpen }: {
  prediction: Prediction; species: ForecastSpecies; timezone: string; onOpen: () => void;
}) {
  const day = prediction.days.find((d) => d.date === todayIn(timezone));
  if (!day) return null;
  // The two biggest reasons, whichever way they push.
  const top = [...day.factors].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 2);
  const s = day.summary;
  return (
    <button type="button" className="today-card" onClick={onOpen} aria-label={`${TITLE[species]}: ${day.score}, ${day.label}`}>
      <ScoreBadge score={day.score} label={day.label} />
      <span className="list-main">
        {TITLE[species]}
        <span className="list-sub">
          {top.length ? top.map((f) => FACTOR_SHORT[f.key] ?? f.key).join(', ') : 'Average day'}
          {s.wind_from ? `, ${s.wind_from} ${s.wind_mph} mph` : ''}
        </span>
      </span>
      <ChevronRight size={20} aria-hidden className="chevron" />
    </button>
  );
}
