export * from './config';
export * from './engine';
export * from './deer';
export * from './fish';

import type { BlindFit, DayForecast } from './engine';
import type { LearnedModel } from './learning';
import type { PinTypeKey } from '../pinTypes';

/** A blind that suits the day's morning wind. */
export interface BlindPick {
  pin_id: string;
  name: string;
  type: PinTypeKey;
  fit: BlindFit;
}

/** The three forecasts. */
export const FORECAST_SPECIES = [
  { key: 'duck', label: 'Ducks' },
  { key: 'deer', label: 'Deer' },
  { key: 'fish', label: 'Fish' },
] as const;
export type ForecastSpecies = (typeof FORECAST_SPECIES)[number]['key'];
export const FORECAST_SPECIES_KEYS = FORECAST_SPECIES.map((s) => s.key) as [ForecastSpecies, ...ForecastSpecies[]];

/** What GET /api/predictions returns. */
export interface Prediction {
  property_id: string;
  /** Missing on forecasts saved by older versions: those are ducks. */
  species?: ForecastSpecies;
  generated_at: string;
  /** When the weather it's based on was downloaded. */
  forecast_fetched_at: string;
  /** What the hunt logs taught the forecast (ducks only, Milestone 6). */
  learning: LearnedModel | null;
  /** `base_score`: the general rules' score, before your hunt logs.
   *  `blinds`: blinds/stands for the morning wind; deer also get
   *  `evening_blinds` for the wind before sunset. */
  days: (DayForecast & { base_score: number; blinds: BlindPick[]; evening_blinds?: BlindPick[] })[];
}
export * from './learning';
