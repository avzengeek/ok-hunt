export * from './config';
export * from './engine';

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

/** What GET /api/predictions returns. */
export interface Prediction {
  property_id: string;
  generated_at: string;
  /** When the weather it's based on was downloaded. */
  forecast_fetched_at: string;
  /** What the hunt logs taught the forecast (Milestone 6). */
  learning: LearnedModel;
  /** `base_score`: the general rules' score, before your hunt logs. */
  days: (DayForecast & { base_score: number; blinds: BlindPick[] })[];
}
export * from './learning';
