// Weather at a place and time, for auto-filling a hunt log.
//
//   GET /api/weather/at?lat=…&lon=…&time=<ISO>
//
// Source: Open-Meteo (free, no API key, CC BY 4.0: credit "Weather data by
// Open-Meteo.com", shown in the hunt log screen). Two endpoints:
//   - forecast API: the last ~3 months and the next 2 weeks
//   - archive API: older dates (reanalysis data, from 1940 on). It runs
//     about 5 days behind, which is why recent dates use the forecast API.
// Values come back in metric and are stored that way (see shared/units.ts).
//
// One request fetches a whole day of hourly values, and we keep it in memory:
// filling several logs from the same morning costs one call.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WeatherAt } from '@ok-hunt/shared';
import { HttpError } from '../errors';

export interface WeatherOptions {
  /** Replaced in tests so they never touch the network. */
  fetchFn?: typeof fetch;
}

const query = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  time: z.iso.datetime({ offset: true }),
});

const HOURLY = ['temperature_2m', 'wind_speed_10m', 'wind_direction_10m', 'pressure_msl', 'cloud_cover', 'precipitation'] as const;
type Hourly = { time: string[] } & Record<(typeof HOURLY)[number], (number | null)[]>;

const DAY_MS = 24 * 3600 * 1000;
const FORECAST_PAST_DAYS = 60;   // well inside the forecast API's ~92 days
const FORECAST_AHEAD_DAYS = 15;
const FORECAST_TTL_MS = 30 * 60 * 1000; // recent days still get corrected
const MAX_CACHE = 500;

export async function weatherRoutes(app: FastifyInstance, opts: WeatherOptions = {}) {
  const fetchFn = opts.fetchFn ?? fetch;
  const cache = new Map<string, { at: number; hourly: Hourly; ttl: number }>();

  async function day(kind: 'forecast' | 'archive', lat: number, lon: number, date: string): Promise<Hourly> {
    // ~1 km rounding: plenty for weather, and nearby pins share a cache entry.
    const la = lat.toFixed(2), lo = lon.toFixed(2);
    const key = `${kind}|${la}|${lo}|${date}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.hourly;

    const base = kind === 'forecast' ? 'https://api.open-meteo.com/v1/forecast' : 'https://archive-api.open-meteo.com/v1/archive';
    const url = `${base}?latitude=${la}&longitude=${lo}&hourly=${HOURLY.join(',')}` +
      `&wind_speed_unit=ms&timezone=GMT&start_date=${date}&end_date=${date}`;
    let res: Response | undefined;
    // One retry: a dropped connection is common and usually works the second time.
    for (let attempt = 1; !res; attempt++) {
      try {
        res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
      } catch {
        if (attempt >= 2) throw new HttpError(502, 'Could not reach the weather service. Enter the weather by hand.');
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!res.ok) throw new HttpError(502, `The weather service answered ${res.status}. Enter the weather by hand.`);
    const hourly = ((await res.json()) as { hourly?: Hourly }).hourly;
    if (!hourly?.time?.length) throw new HttpError(502, 'The weather service had no data for that day.');

    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!); // drop the oldest
    cache.set(key, { at: Date.now(), hourly, ttl: kind === 'archive' ? Infinity : FORECAST_TTL_MS });
    return hourly;
  }

  app.get('/api/weather/at', async (req): Promise<WeatherAt> => {
    const { lat, lon, time } = query.parse(req.query);
    const t = new Date(time).getTime();
    const age = Date.now() - t;
    if (age < -FORECAST_AHEAD_DAYS * DAY_MS) throw new HttpError(400, 'That is too far in the future for a forecast.');
    const kind = age > FORECAST_PAST_DAYS * DAY_MS ? 'archive' : 'forecast';

    const hourly = await day(kind, lat, lon, new Date(t).toISOString().slice(0, 10));
    // The hour closest to the asked-for time. Open-Meteo's times are UTC
    // without a "Z" (because we asked for timezone=GMT).
    let best = 0;
    hourly.time.forEach((h, i) => {
      if (Math.abs(Date.parse(h + 'Z') - t) < Math.abs(Date.parse(hourly.time[best] + 'Z') - t)) best = i;
    });
    const v = (name: (typeof HOURLY)[number]) => hourly[name]?.[best] ?? null;
    const dir = v('wind_direction_10m');
    const cloud = v('cloud_cover');
    return {
      time: new Date(hourly.time[best] + 'Z').toISOString(),
      temp_c: v('temperature_2m'),
      wind_speed_ms: v('wind_speed_10m'),
      wind_dir_deg: dir === null ? null : Math.round(dir) % 360,
      pressure_hpa: v('pressure_msl'),
      cloud_pct: cloud === null ? null : Math.round(cloud),
      precip_mm: v('precipitation'),
      source: kind === 'forecast' ? 'open-meteo-forecast' : 'open-meteo-archive',
    };
  });
}
