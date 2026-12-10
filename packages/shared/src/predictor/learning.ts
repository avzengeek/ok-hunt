// LEARNING FROM YOUR HUNT LOGS (Milestone 6)
//
// The forecast's rules (engine.ts) are general waterfowl wisdom. Your ranch
// isn't general: maybe north winds matter more there, or your ponds hold
// birds on bluebird days. This file compares what the forecast SAID with what
// your logged hunts SHOWED, and nudges future forecasts accordingly.
//
// THE STEPS
// 1. Outcome: each logged duck hunt becomes a 1-10 "how good was it" score
//    (outcomeScore), from how much the birds flew and how many you saw.
//    Ducks shot are left out on purpose: that's shooting, not birds.
// 2. Surprise: outcome minus the forecast's score for that day. Positive =
//    better than forecast.
// 3. Average the surprises, but CAUTIOUSLY ("shrinkage"): we pretend there
//    were `priorHunts` extra hunts with zero surprise. So
//        adjustment = sum of surprises / (number of hunts + priorHunts)
//    With 2 hunts that's a fifth of their average; with 40 it's most of it.
//    A couple of lucky days can't swing the forecast, but a real pattern
//    over a season does.
// 4. Same again per factor ("on north-wind days, after the overall
//    adjustment, how surprised were we?"), for factors seen on at least
//    `minHuntsPerFactor` hunts. That's how it learns WHICH conditions your
//    place responds to more or less than the general rules say.
// 5. Caps: each factor's adjustment, and the total on any day, are capped.
//
// Everything here is plain arithmetic so the app can show exactly what your
// logs changed and why.
import type { WaterfowlDetails } from '../huntLogs';
import type { PredictorConfig } from './config';
import { labelFor, type DayForecast, type Factor } from './engine';

const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** 1-10 "how good was the hunt", or null when the log says too little. */
export function outcomeScore(w: Pick<WaterfowlDetails, 'flight_first_light' | 'flight_mid_morning' | 'flight_afternoon' | 'ducks_seen'>, cfg: PredictorConfig): number | null {
  const L = cfg.learning;
  const parts: { value: number; weight: number }[] = [];
  // First light counts double: it's when duck hunts are won or lost.
  const flights: [typeof w.flight_first_light, number][] = [
    [w.flight_first_light, 2], [w.flight_mid_morning, 1], [w.flight_afternoon, 1],
  ];
  for (const [level, weight] of flights) if (level) parts.push({ value: L.flightScores[level], weight });
  if (w.ducks_seen !== null) {
    // Log scale: 0 ducks = 1, then each doubling counts about the same
    // (seeing 20 instead of 10 matters as much as 100 instead of 50).
    const v = 1 + (9 * Math.log1p(w.ducks_seen)) / Math.log1p(L.ducksSeenForTen);
    parts.push({ value: clamp(v, 1, 10), weight: 2 });
  }
  if (!parts.length) return null;
  const total = parts.reduce((s, p) => s + p.weight, 0);
  return round1(parts.reduce((s, p) => s + p.value * p.weight, 0) / total);
}

/** One hunted day: what the forecast said, and what happened. */
export interface LearningSample {
  date: string;
  /** The forecast's score for that day, BEFORE any learning. */
  predicted: number;
  /** Keys of the factors that applied that day. */
  factors: string[];
  /** outcomeScore of the day (averaged if several people logged it). */
  outcome: number;
}

export interface LearnedModel {
  /** Hunts the model learned from. */
  hunts: number;
  /** Overall: are hunts better (+) or worse (-) than forecast? */
  overall: number;
  /** Per factor: extra points on days that factor applies. */
  factors: { key: string; adjust: number; hunts: number }[];
}

export function learnModel(samples: LearningSample[], cfg: PredictorConfig): LearnedModel {
  const L = cfg.learning;
  const n = samples.length;
  if (!L.enabled || !n) return { hunts: n, overall: 0, factors: [] };
  const surprise = samples.map((s) => s.outcome - s.predicted);
  const overall = clamp(surprise.reduce((a, b) => a + b, 0) / (n + L.priorHunts), -L.maxTotalAdjust, L.maxTotalAdjust);

  const byFactor = new Map<string, number[]>();
  samples.forEach((s, i) => {
    for (const key of new Set(s.factors)) {
      if (!byFactor.has(key)) byFactor.set(key, []);
      byFactor.get(key)!.push(surprise[i] - overall);
    }
  });
  const factors: LearnedModel['factors'] = [];
  for (const [key, list] of byFactor) {
    if (list.length < L.minHuntsPerFactor) continue;
    const adjust = clamp(list.reduce((a, b) => a + b, 0) / (list.length + L.priorHunts), -L.maxFactorAdjust, L.maxFactorAdjust);
    if (Math.abs(adjust) >= 0.05) factors.push({ key, adjust: round1(adjust), hunts: list.length });
  }
  factors.sort((a, b) => Math.abs(b.adjust) - Math.abs(a.adjust));
  return { hunts: n, overall: round1(overall), factors };
}

/** Short names for factors, for "your logs" explanations. */
export const FACTOR_NAMES: Record<string, string> = {
  cold_front: 'cold fronts', north_wind: 'north winds', temp_drop: 'cooling trends', overcast: 'overcast days',
  wind_good: 'good breezes', wind_calm: 'calm days', wind_gale: 'very windy days', precip_light: 'light rain or snow',
  precip_heavy: 'heavy rain', north_freeze: 'freezes up north', local_ice: 'local ice', bluebird: 'bluebird days',
  full_moon: 'bright moons',
};

/**
 * Add the "Your hunt logs" factor to each day and re-score it. Days keep
 * `base_score`: what the general rules alone said, so the app can show both.
 */
export function applyLearning(days: DayForecast[], model: LearnedModel, cfg: PredictorConfig): (DayForecast & { base_score: number })[] {
  return days.map((day) => {
    const base_score = day.score;
    if (!cfg.learning.enabled || !model.hunts) return { ...day, base_score };
    const keys = new Set(day.factors.map((f) => f.key));
    const parts = model.factors.filter((f) => keys.has(f.key));
    const raw = model.overall + parts.reduce((s, f) => s + f.adjust, 0);
    const points = round1(clamp(raw, -cfg.learning.maxTotalAdjust, cfg.learning.maxTotalAdjust));
    if (Math.abs(points) < 0.05) return { ...day, base_score };

    const why = [
      model.overall ? `your hunts run ${model.overall > 0 ? 'better' : 'worse'} than forecast overall (${signed(model.overall)})` : '',
      ...parts.map((f) => `${FACTOR_NAMES[f.key] ?? f.key} ${f.adjust > 0 ? 'beat' : 'fall short of'} the forecast here (${signed(f.adjust)}, ${f.hunts} hunts)`),
    ].filter(Boolean);
    const factor: Factor = {
      key: 'your_logs',
      points,
      text: `Your hunt logs (${model.hunts} hunt${model.hunts === 1 ? '' : 's'}): ${why.join('; ')}.`,
    };
    const score = clamp(Math.round((day.score + points) * 10) / 10, 1, 10);
    const delta = score - day.score;
    return {
      ...day,
      base_score,
      score,
      label: labelFor(score, cfg),
      factors: [...day.factors, factor],
      // The flight windows move with the day.
      windows: day.windows.map((w) => {
        const s = clamp(Math.round((w.score + delta) * 10) / 10, 1, 10);
        return { ...w, score: s, rating: labelFor(s, cfg) };
      }),
    };
  });
}

const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;
