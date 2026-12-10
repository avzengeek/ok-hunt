// Server side of "the duck forecast learns from your hunt logs" (the math
// is in packages/shared/src/predictor/learning.ts).
//
//   saveDayScore      keep each day's forecast score for good (day_scores)
//   backfillDayScores rebuild the score of hunted days from before that,
//                     using past weather
//   loadModel         hunts + day scores -> what the logs say, per property
import {
  learnModel,
  outcomeScore,
  predictDays,
  type DayForecast,
  type ForecastSpecies,
  type LearnedModel,
  type LearningSample,
  type PredictorConfig,
  type WaterfowlDetails,
} from '@ok-hunt/shared';
import type { Sql } from '../db';
import { fetchDailyLowsRange, fetchHourlyRange } from '../openMeteo';
import type { ForecastDeps } from './worker';

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/**
 * Store a day's score (the general rules only, before learning).
 * 'forecast' rows are replaced by each later run that day, so the one kept
 * is the last, which saw the most real weather. 'history' rows never
 * replace a 'forecast' row.
 */
export async function saveDayScore(
  sql: Sql, propertyId: string, day: DayForecast, source: 'forecast' | 'history', configHash: string,
  species: ForecastSpecies = 'duck',
) {
  const factors = day.factors.map((f) => f.key);
  await sql`
    INSERT INTO day_scores (property_id, species, day, score, factors, source, config_hash)
    VALUES (${propertyId}, ${species}, ${day.date}, ${day.score}, ${factors}::text[], ${source}, ${configHash})
    ON CONFLICT (property_id, species, day) DO UPDATE SET
      score = EXCLUDED.score, factors = EXCLUDED.factors, source = EXCLUDED.source,
      config_hash = EXCLUDED.config_hash, computed_at = now()
    WHERE EXCLUDED.source = 'forecast' OR day_scores.source = 'history'`;
}

/**
 * Days that someone logged a duck hunt on, but that have no stored score
 * (hunts from before Milestone 6, or a day the worker didn't run): fetch
 * that day's past weather and score it now. At most `limit` per call, to
 * stay polite to the free weather service; the worker calls this every run.
 */
export async function backfillDayScores(sql: Sql, deps: ForecastDeps, propertyId: string, limit = 10) {
  const [p] = await sql<{ timezone: string; lat: number; lon: number; north_locations: { name: string; lat: number; lon: number }[] }[]>`
    SELECT timezone, ST_Y(center) AS lat, ST_X(center) AS lon, north_locations
    FROM properties WHERE id = ${propertyId} AND deleted_at IS NULL AND center IS NOT NULL`;
  if (!p) return 0;
  const missing = await sql<{ day: string }[]>`
    SELECT DISTINCT to_char(h.hunt_date, 'YYYY-MM-DD') AS day
    FROM hunt_logs h JOIN waterfowl_details w ON w.hunt_log_id = h.id
    WHERE h.property_id = ${propertyId} AND h.deleted_at IS NULL
      AND h.hunt_date < (now() AT TIME ZONE ${p.timezone})::date
      AND NOT EXISTS (SELECT 1 FROM day_scores d
                      WHERE d.property_id = h.property_id AND d.species = 'duck' AND d.day = h.hunt_date)
    ORDER BY day DESC LIMIT ${limit}`;
  let done = 0;
  for (const { day } of missing) {
    // The rules look back up to 3 days (fronts, cooling, freezes up north).
    const [hourly, north] = await Promise.all([
      fetchHourlyRange(deps.fetchFn, p.lat, p.lon, addDays(day, -4), addDays(day, 1)),
      fetchDailyLowsRange(deps.fetchFn, p.north_locations, p.timezone, addDays(day, -4), day),
    ]);
    const [scored] = predictDays({ lat: p.lat, lon: p.lon, timezone: p.timezone, hourly, north, firstDay: day, days: 1 }, deps.config);
    if (scored?.date === day) {
      await saveDayScore(sql, propertyId, scored, 'history', deps.configHash);
      done++;
    }
  }
  return done;
}

/** What this property's logged duck hunts teach the forecast. */
export async function loadModel(sql: Sql, propertyId: string, cfg: PredictorConfig): Promise<LearnedModel> {
  const rows = await sql<(Pick<WaterfowlDetails, 'flight_first_light' | 'flight_mid_morning' | 'flight_afternoon' | 'ducks_seen'> & {
    day: string; score: number; factors: string[];
  })[]>`
    SELECT to_char(h.hunt_date, 'YYYY-MM-DD') AS day, d.score, d.factors,
           w.flight_first_light, w.flight_mid_morning, w.flight_afternoon, w.ducks_seen
    FROM hunt_logs h
    JOIN waterfowl_details w ON w.hunt_log_id = h.id
    JOIN day_scores d ON d.property_id = h.property_id AND d.species = 'duck' AND d.day = h.hunt_date
    WHERE h.property_id = ${propertyId} AND h.deleted_at IS NULL`;

  // Several hunters logging the same morning is ONE day of evidence:
  // average their outcomes rather than counting the day several times.
  const byDay = new Map<string, { predicted: number; factors: string[]; outcomes: number[] }>();
  for (const r of rows) {
    const outcome = outcomeScore(r, cfg);
    if (outcome === null) continue;
    const entry = byDay.get(r.day) ?? { predicted: r.score, factors: r.factors, outcomes: [] };
    entry.outcomes.push(outcome);
    byDay.set(r.day, entry);
  }
  const samples: LearningSample[] = [...byDay].map(([date, e]) => ({
    date,
    predicted: e.predicted,
    factors: e.factors,
    outcome: e.outcomes.reduce((a, b) => a + b, 0) / e.outcomes.length,
  }));
  return learnModel(samples, cfg);
}
