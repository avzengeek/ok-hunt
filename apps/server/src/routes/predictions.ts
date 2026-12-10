// The duck forecast.
//
//   GET  /api/predictions?property_id=…    latest forecast, or null if none yet
//   POST /api/predictions/refresh          { property_id }: fetch weather and
//                                          re-score now (at most every 10 min)
//
// Blind suggestions are added here, at read time, from the CURRENT pins, so
// a blind added or edited after the forecast ran still shows up.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  applyLearning,
  blindFit,
  WIND_AWARE_PIN_TYPES,
  type BlindPick,
  type CompassPoint,
  type DayForecast,
  type PinTypeKey,
  type Prediction,
} from '@ok-hunt/shared';
import type { Sql } from '../db';
import { HttpError } from '../errors';
import { refreshProperty, type ForecastDeps } from '../forecast/worker';
import { loadModel } from '../forecast/learning';

const propertyQuery = z.object({ property_id: z.uuid() });
const MIN_REFRESH_MS = 10 * 60_000;

async function latest(sql: Sql, propertyId: string, cfg: ForecastDeps['config']): Promise<Prediction | null> {
  const [row] = await sql<{ generated_at: Date; forecast_fetched_at: Date; days: DayForecast[] }[]>`
    SELECT generated_at, forecast_fetched_at, days FROM predictions
    WHERE property_id = ${propertyId} ORDER BY generated_at DESC LIMIT 1`;
  if (!row) return null;

  const pins = await sql<{ id: string; name: string; type: PinTypeKey; good_winds: CompassPoint[] }[]>`
    SELECT id, name, type, good_winds FROM pins
    WHERE property_id = ${propertyId} AND deleted_at IS NULL AND type IN ${sql(WIND_AWARE_PIN_TYPES)}
      AND cardinality(good_winds) > 0`;

  // What the hunt logs teach, applied at read time (like the blinds), so a
  // hunt logged a minute ago already counts.
  const learning = await loadModel(sql, propertyId, cfg);

  return {
    property_id: propertyId,
    generated_at: row.generated_at.toISOString(),
    forecast_fetched_at: row.forecast_fetched_at.toISOString(),
    learning,
    days: applyLearning(row.days, learning, cfg).map((day) => {
      const blinds: BlindPick[] = [];
      for (const p of pins) {
        const fit = blindFit(day.summary.wind_deg, p.good_winds);
        if (fit) blinds.push({ pin_id: p.id, name: p.name, type: p.type, fit });
      }
      // Good fits first, duck blinds before deer stands, then by name.
      blinds.sort((a, b) =>
        (a.fit === b.fit ? 0 : a.fit === 'good' ? -1 : 1) ||
        (a.type === b.type ? 0 : a.type === 'duck_blind' ? -1 : b.type === 'duck_blind' ? 1 : 0) ||
        a.name.localeCompare(b.name));
      return { ...day, blinds };
    }),
  };
}

export async function predictionRoutes(app: FastifyInstance, sql: Sql, deps: ForecastDeps) {
  app.get('/api/predictions', async (req) => {
    const { property_id } = propertyQuery.parse(req.query);
    return { prediction: await latest(sql, property_id, deps.config) };
  });

  app.post('/api/predictions/refresh', async (req) => {
    const { property_id } = propertyQuery.parse(req.body);
    const current = await latest(sql, property_id, deps.config);
    const now = deps.now?.() ?? new Date();
    // Be polite to the free weather service: one refresh per 10 minutes.
    if (current && now.getTime() - Date.parse(current.forecast_fetched_at) < MIN_REFRESH_MS) {
      return { prediction: current };
    }
    const row = await refreshProperty(sql, deps, property_id);
    if (!row) throw new HttpError(400, 'Draw the property boundary first: the forecast is for its center.');
    return { prediction: await latest(sql, property_id, deps.config) };
  });
}
