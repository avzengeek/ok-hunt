// The plan for a day (Milestone 10): the Tomorrow screen and the evening
// alert both build it here, from things the phone already has (so it works
// offline) and the server already has (so the alert matches the screen).
//
//   - the three forecasts' scores for the day, and the best of them
//   - sunrise, sunset and legal hours (from the forecasts)
//   - who sits where, with the wind at each sit and whether it suits the stand
import type { Pin } from './schemas';
import type { Position } from './geo';
import type { StandAssignment, SitPeriod } from './fieldwork';
import type { ForecastSpecies, Prediction } from './predictor';
import type { ScoreLabel } from './predictor/engine';
import { degreesToCompass } from './compass';
import { sitTimes, windAt, windFit, type WindFitLabel, type WindHour } from './wind';
import { addDays, localDate } from './predictor/hours';

/** The date (YYYY-MM-DD) in a time zone, `offset` days from now: 0 = today, 1 = tomorrow. */
export const localDay = (nowMs: number, timezone: string, offset = 0) => addDays(localDate(nowMs, timezone), offset);

export interface PlanCheck {
  kind: 'morning' | 'evening';
  /** The hour whose wind counts (ms). */
  t: number;
  wind: WindHour | null;
  fit: WindFitLabel | null;
}

export interface PlanSit {
  assignment_id: string;
  user_id: string;
  pin_id: string;
  pin_name: string;
  pin_type: Pin['type'];
  at: Position;
  period: SitPeriod;
  note: string;
  /** Morning, evening, or both for an all-day sit. */
  checks: PlanCheck[];
}

export interface PlanScore {
  species: ForecastSpecies;
  score: number;
  label: ScoreLabel;
}

export interface DayPlan {
  date: string;
  /** Highest first. Empty when no forecast covers the day. */
  scores: PlanScore[];
  sunrise: string | null;
  sunset: string | null;
  /** Legal hours estimates, from the forecasts. */
  legal: { duck?: { start: string; end: string }; deer?: { start: string; end: string } };
  /** Morning sits first, then by stand name. */
  sits: PlanSit[];
}

export interface PlanInput {
  date: string;
  predictions: Partial<Record<ForecastSpecies, Prediction | null>>;
  assignments: StandAssignment[];
  pins: Pin[];
  /** Saved hourly wind (GET /api/wind), or null if none. */
  wind: WindHour[] | null;
}

const ORDER: Record<SitPeriod, number> = { am: 0, all: 1, pm: 2 };

export function dayPlan({ date, predictions, assignments, pins, wind }: PlanInput): DayPlan {
  const scores: PlanScore[] = [];
  let sunrise: string | null = null, sunset: string | null = null;
  const legal: DayPlan['legal'] = {};
  for (const species of ['duck', 'deer', 'fish'] as const) {
    const day = predictions[species]?.days.find((d) => d.date === date);
    if (!day) continue;
    scores.push({ species, score: day.score, label: day.label });
    sunrise ??= day.sunrise;
    sunset ??= day.sunset;
    if (species !== 'fish' && day.shooting) legal[species] = day.shooting;
  }
  scores.sort((a, b) => b.score - a.score);

  const pinById = new Map(pins.map((p) => [p.id, p]));
  const sits: PlanSit[] = [];
  for (const a of assignments) {
    const pin = pinById.get(a.pin_id);
    if (a.deleted_at || a.hunt_date !== date || !pin) continue;
    const at = pin.geom.coordinates as Position;
    const times = sitTimes(date, at);
    const kinds = a.period === 'am' ? ['morning'] as const : a.period === 'pm' ? ['evening'] as const : ['morning', 'evening'] as const;
    sits.push({
      assignment_id: a.id, user_id: a.user_id, pin_id: pin.id, pin_name: pin.name, pin_type: pin.type, at,
      period: a.period, note: a.note,
      checks: kinds.map((kind) => {
        const w = wind ? windAt(wind, times[kind]) : null;
        return { kind, t: times[kind], wind: w, fit: w ? windFit(w.deg, pin.good_winds) : null };
      }),
    });
  }
  sits.sort((x, y) => ORDER[x.period] - ORDER[y.period] || x.pin_name.localeCompare(y.pin_name));
  return { date, scores, sunrise, sunset, legal, sits };
}

const SPECIES_WORD: Record<ForecastSpecies, string> = { duck: 'Ducks', deer: 'Deer', fish: 'Fishing' };
const FIT_WORDS: Record<WindFitLabel, string> = { good: 'good wind', ok: 'workable wind', bad: 'wrong wind', unmarked: 'no good winds set' };
const PERIOD_WORD: Record<SitPeriod, string> = { am: 'morning', pm: 'evening', all: 'all day' };

/**
 * The evening alert's text for one hunter, or null if they're not booked.
 * e.g. "Oak stand, morning: NW 8 mph at 8 AM, good wind. Legal light
 * 6:58 AM. Best forecast: Deer 8 (Good)."
 */
export function planMessage(plan: DayPlan, userId: string, timezone: string): string | null {
  const mine = plan.sits.filter((s) => s.user_id === userId);
  if (!mine.length) return null;
  const clock = (t: number | string) =>
    new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone }).replace(':00 ', ' ');
  const parts = mine.map((s) => {
    const checks = s.checks.map((c) =>
      c.wind
        ? `${c.wind.mph < 3 ? 'calm' : `${degreesToCompass(c.wind.deg)} ${Math.round(c.wind.mph)} mph`} at ${clock(c.t)}, ${FIT_WORDS[c.fit!]}`
        : 'no wind forecast yet');
    return `${s.pin_name}, ${PERIOD_WORD[s.period]}: ${checks.join('; ')}.`;
  });
  const legal = plan.legal.deer ?? plan.legal.duck;
  if (legal) parts.push(`Legal light ${clock(legal.start)}.`);
  const best = plan.scores[0];
  if (best) parts.push(`Best forecast: ${SPECIES_WORD[best.species]} ${best.score} (${best.label}).`);
  return parts.join(' ');
}
