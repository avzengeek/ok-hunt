// Wind for the map layer and scent cones (Milestone 9).
//
//   GET /api/wind?property_id=…   hour-by-hour wind, from 2 hours ago to
//                                 about 3 days ahead, or { wind: null }
//
// No new download: this reads the weather the forecast job already saved
// (forecast_snapshots, refreshed every few hours). The phone keeps a copy,
// so the wind layer works with no signal; 3 days (not just the 48 hours
// the slider shows) means a copy from yesterday still covers tomorrow.
//
// The weather model's grid is about 3 km, so this is ONE wind for the whole
// ranch: it can't see wind bending around hills, timber or creek bottoms.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { msToMph, type HourlyWeather, type WindForecast, type WindHour } from '@ok-hunt/shared';
import type { Sql } from '../db';

const query = z.object({ property_id: z.uuid() });
const BEFORE_MS = 2 * 3_600_000;
const AFTER_MS = 74 * 3_600_000;

/** The saved hourly wind for a property, around `now`, or null if none. */
export async function loadWind(sql: Sql, propertyId: string, now: Date): Promise<WindForecast | null> {
  const [row] = await sql<{ fetched_at: Date; hourly: HourlyWeather }[]>`
    SELECT fetched_at, hourly FROM forecast_snapshots
    WHERE property_id = ${propertyId} AND location_name = 'property'
    ORDER BY fetched_at DESC LIMIT 1`;
  if (!row) return null;

  const t0 = now.getTime();
  const h = row.hourly;
  const hours: WindHour[] = [];
  h.time.forEach((time, i) => {
    // Open-Meteo times are UTC without the 'Z'.
    const t = Date.parse(time.endsWith('Z') ? time : time + 'Z');
    const deg = h.wind_dir_deg[i], ms = h.wind_speed_ms[i];
    if (t < t0 - BEFORE_MS || t > t0 + AFTER_MS || deg == null || ms == null) return;
    hours.push({ time: new Date(t).toISOString(), deg: Math.round(deg), mph: Math.round(msToMph(ms) * 10) / 10 });
  });
  return { property_id: propertyId, fetched_at: row.fetched_at.toISOString(), hours };
}

export async function windRoutes(app: FastifyInstance, sql: Sql, now: () => Date = () => new Date()) {
  app.get('/api/wind', async (req): Promise<{ wind: WindForecast | null }> => {
    const { property_id } = query.parse(req.query);
    return { wind: await loadWind(sql, property_id, now()) };
  });
}
