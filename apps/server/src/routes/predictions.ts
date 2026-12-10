// The duck, deer and fish forecasts.
//
//   GET  /api/predictions?property_id=…&species=duck|deer|fish
//                                          latest forecast, or null if none yet
//                                          (species defaults to duck)
//   POST /api/predictions/refresh          { property_id, species }: fetch
//                                          weather and re-score all three now
//                                          (at most every 10 min)
//
// Blind and stand suggestions are added here, at read time, from the CURRENT
// pins, so one added or edited after the forecast ran still shows up.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  applyLearning,
  blindFit,
  FORECAST_SPECIES_KEYS,
  WIND_AWARE_PIN_TYPES,
  type BlindPick,
  type CompassPoint,
  type DayForecast,
  type ForecastSpecies,
  type PinTypeKey,
  type Prediction,
} from '@ok-hunt/shared';
import type { Sql } from '../db';
import { HttpError } from '../errors';
import { refreshProperty, type ForecastDeps } from '../forecast/worker';
import { loadModel } from '../forecast/learning';

const propertyQuery = z.object({ property_id: z.uuid(), species: z.enum(FORECAST_SPECIES_KEYS).default('duck') });

/** Which pins each forecast suggests: ducks use every wind-aware pin (duck
 *  blinds first), deer only stands and ground blinds, fish none. */
const PICK_TYPES: Record<ForecastSpecies, PinTypeKey[]> = {
  duck: [...WIND_AWARE_PIN_TYPES],
  deer: ['stand', 'blind'],
  fish: [],
};

type Pin = { id: string; name: string; type: PinTypeKey; good_winds: CompassPoint[] };

/** Pins that suit a wind: good fits first, duck blinds before deer stands, then by name. */
function picksFor(pins: Pin[], windDeg: number | null | undefined): BlindPick[] {
  const picks: BlindPick[] = [];
  for (const p of pins) {
    const fit = blindFit(windDeg ?? null, p.good_winds);
    if (fit) picks.push({ pin_id: p.id, name: p.name, type: p.type, fit });
  }
  return picks.sort((a, b) =>
    (a.fit === b.fit ? 0 : a.fit === 'good' ? -1 : 1) ||
    (a.type === b.type ? 0 : a.type === 'duck_blind' ? -1 : b.type === 'duck_blind' ? 1 : 0) ||
    a.name.localeCompare(b.name));
}
const MIN_REFRESH_MS = 10 * 60_000;

async function latest(sql: Sql, propertyId: string, species: ForecastSpecies, cfg: ForecastDeps['config']): Promise<Prediction | null> {
  const [row] = await sql<{ generated_at: Date; forecast_fetched_at: Date; days: DayForecast[] }[]>`
    SELECT generated_at, forecast_fetched_at, days FROM predictions
    WHERE property_id = ${propertyId} AND species = ${species} ORDER BY generated_at DESC LIMIT 1`;
  if (!row) return null;

  const types = PICK_TYPES[species];
  const pins = types.length ? await sql<Pin[]>`
    SELECT id, name, type, good_winds FROM pins
    WHERE property_id = ${propertyId} AND deleted_at IS NULL AND type IN ${sql(types)}
      AND cardinality(good_winds) > 0` : [];

  // What the duck hunt logs teach, applied at read time (like the blinds),
  // so a hunt logged a minute ago already counts. Deer and fish don't learn yet.
  const learning = species === 'duck' ? await loadModel(sql, propertyId, cfg) : null;
  const days = learning ? applyLearning(row.days, learning, cfg) : row.days.map((d) => ({ ...d, base_score: d.score }));

  return {
    property_id: propertyId,
    species,
    generated_at: row.generated_at.toISOString(),
    forecast_fetched_at: row.forecast_fetched_at.toISOString(),
    learning,
    days: days.map((day) => ({
      ...day,
      blinds: picksFor(pins, day.summary.wind_deg),
      // Deer: evening sits pick their stand by the wind before sunset.
      ...(species === 'deer' ? { evening_blinds: picksFor(pins, day.summary.evening_wind_deg) } : {}),
    })),
  };
}

export async function predictionRoutes(app: FastifyInstance, sql: Sql, deps: ForecastDeps) {
  app.get('/api/predictions', async (req) => {
    const { property_id, species } = propertyQuery.parse(req.query);
    return { prediction: await latest(sql, property_id, species, deps.config) };
  });

  app.post('/api/predictions/refresh', async (req) => {
    const { property_id, species } = propertyQuery.parse(req.body);
    const current = await latest(sql, property_id, species, deps.config);
    const now = deps.now?.() ?? new Date();
    // Be polite to the free weather service: one refresh per 10 minutes.
    if (current && now.getTime() - Date.parse(current.forecast_fetched_at) < MIN_REFRESH_MS) {
      return { prediction: current };
    }
    const row = await refreshProperty(sql, deps, property_id);
    if (!row) throw new HttpError(400, 'Draw the property boundary first: the forecast is for its center.');
    return { prediction: await latest(sql, property_id, species, deps.config) };
  });
}
