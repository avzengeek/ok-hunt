// The forecast worker: downloads weather and re-scores the duck, deer and
// fish forecasts for every property, every few hours, so the forecast is ready when someone
// opens the app (and works from the last good copy if the weather service
// is down).
//
// For each property with a boundary (we need its center point):
//   1. hourly forecast at the property (1 request)
//   2. daily lows at its freeze check-in locations up north (1 request)
//   3. save both raw (forecast_snapshots), so a future version of the
//      scoring can be re-run on exactly the same data
//   4. score the next 7 days for ducks, deer and fish from that same
//      weather, and save each (predictions, one row per forecast)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyBaseLogger } from 'fastify';
import {
  applyLearning,
  mergeConfig,
  predictDays,
  predictDeerDays,
  predictFishDays,
  type DayForecast,
  type ForecastSpecies,
  type PredictorConfig,
} from '@ok-hunt/shared';
import type { Sql } from '../db';
import { fetchDailyLows, fetchForecastHourly } from '../openMeteo';
import type { PushDeps } from '../push';
import { sendGreatDayAlerts } from './alerts';
import { backfillDayScores, loadModel, saveDayScore } from './learning';

export interface ForecastDeps {
  fetchFn: typeof fetch;
  config: PredictorConfig;
  /** Short fingerprint of the config, stored with each prediction. */
  configHash: string;
  /** Replaced in tests. */
  now?: () => Date;
}

export const FORECAST_DAYS = 7;

/** Defaults, plus the JSON file at PREDICTOR_CONFIG if there is one. */
export function loadPredictorConfig(path?: string): { config: PredictorConfig; configHash: string } {
  const overrides = path ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const config = mergeConfig(overrides);
  const configHash = createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 12);
  return { config, configHash };
}

const localToday = (now: Date, timezone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** Fetch weather and score one property. Throws if the weather service fails. */
export async function refreshProperty(sql: Sql, deps: ForecastDeps, propertyId: string) {
  const [p] = await sql<{ id: string; timezone: string; lat: number; lon: number; north_locations: { name: string; lat: number; lon: number }[] }[]>`
    SELECT id, timezone, ST_Y(center) AS lat, ST_X(center) AS lon, north_locations
    FROM properties WHERE id = ${propertyId} AND deleted_at IS NULL AND center IS NOT NULL`;
  if (!p) return null;

  const [hourly, north] = await Promise.all([
    fetchForecastHourly(deps.fetchFn, p.lat, p.lon),
    fetchDailyLows(deps.fetchFn, p.north_locations, p.timezone),
  ]);
  const now = deps.now?.() ?? new Date();

  const today = localToday(now, p.timezone);
  const input = { lat: p.lat, lon: p.lon, timezone: p.timezone, hourly, north, firstDay: today, days: FORECAST_DAYS };
  const forecasts: Record<ForecastSpecies, DayForecast[]> = {
    duck: predictDays(input, deps.config),
    deer: predictDeerDays(input, deps.config),
    fish: predictFishDays(input, deps.config),
  };

  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO forecast_snapshots (property_id, location_name, location, source, fetched_at, hourly)
      VALUES (${p.id}, 'property', ST_SetSRID(ST_MakePoint(${p.lon}, ${p.lat}), 4326), 'open-meteo', ${now}, ${tx.json(hourly as never)})`;
    for (const [i, loc] of north.entries()) {
      const where = p.north_locations[i];
      await tx`
        INSERT INTO forecast_snapshots (property_id, location_name, location, source, fetched_at, hourly)
        VALUES (${p.id}, ${loc.name}, ST_SetSRID(ST_MakePoint(${where.lon}, ${where.lat}), 4326), 'open-meteo', ${now}, ${tx.json(loc as never)})`;
    }
    for (const [species, days] of Object.entries(forecasts)) {
      await tx`
        INSERT INTO predictions (property_id, species, generated_at, forecast_fetched_at, config_hash, days)
        VALUES (${p.id}, ${species}, ${now}, ${now}, ${deps.configHash}, ${tx.json(days as never)})`;
    }
  });
  // Keep today's scores for good: learning compares them with the hunt logs.
  for (const [species, days] of Object.entries(forecasts) as [ForecastSpecies, DayForecast[]][]) {
    if (days[0]?.date === today) await saveDayScore(sql, p.id, days[0], 'forecast', deps.configHash, species);
  }
  return forecasts;
}

/** Old raw weather and old predictions aren't needed: keep two weeks. */
export async function pruneForecasts(sql: Sql) {
  await sql`DELETE FROM forecast_snapshots WHERE fetched_at < now() - interval '14 days'`;
  await sql`DELETE FROM predictions WHERE generated_at < now() - interval '14 days'`;
}

/**
 * Runs refreshProperty for every property now (after a short delay) and then
 * every `everyMs`. One property failing doesn't stop the others; the app
 * keeps showing the last good forecast until the next try. After each
 * property it sends "great day coming" phone alerts (see alerts.ts).
 */
export function startForecastWorker(sql: Sql, deps: ForecastDeps, push: PushDeps, log: FastifyBaseLogger, everyMs = 3 * 3600_000) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const props = await sql<{ id: string; name: string }[]>`
        SELECT id, name FROM properties WHERE deleted_at IS NULL AND center IS NOT NULL`;
      for (const p of props) {
        try {
          const result = await refreshProperty(sql, deps, p.id);
          log.info({ property: p.name }, 'Forecasts updated');
          // Hunted days with no stored score yet: rebuild from past weather.
          const rebuilt = await backfillDayScores(sql, deps, p.id).catch((err: Error) => {
            log.warn({ property: p.name, err: err.message }, 'Could not rebuild past forecasts');
            return 0;
          });
          if (rebuilt) log.info({ property: p.name, days: rebuilt }, 'Rebuilt past forecasts for hunt logs');
          if (result) {
            // Duck alerts use the forecast WITH what the hunt logs taught it.
            const ducks = applyLearning(result.duck, await loadModel(sql, p.id, deps.config), deps.config);
            for (const [species, days] of [['duck', ducks], ['deer', result.deer], ['fish', result.fish]] as const) {
              for (const a of await sendGreatDayAlerts(sql, push, p.id, days, species)) {
                log.info({ property: p.name, species, day: a.date, ...a.report }, 'Great-day alert sent');
              }
            }
          }
        } catch (err) {
          log.warn({ property: p.name, err: (err as Error).message }, 'Forecast update failed');
        }
      }
      await pruneForecasts(sql);
    } catch (err) {
      log.error(err, 'Forecast worker error');
    } finally {
      running = false;
    }
  }
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, everyMs);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
