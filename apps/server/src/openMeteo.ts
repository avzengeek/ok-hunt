// Talking to Open-Meteo (free, no API key; credit "Weather data by
// Open-Meteo.com"). Used by the hunt log's weather lookup and the duck
// forecast worker.
import type { HourlyWeather, NorthDaily } from '@ok-hunt/shared';
import { HttpError } from './errors';

export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
export const HOURLY_VARS = ['temperature_2m', 'wind_speed_10m', 'wind_direction_10m', 'pressure_msl', 'cloud_cover', 'precipitation'] as const;

/** GET a JSON URL, with one retry after a dropped connection. */
export async function fetchJson<T>(fetchFn: typeof fetch, url: string): Promise<T> {
  let res: Response | undefined;
  for (let attempt = 1; !res; attempt++) {
    try {
      res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    } catch {
      if (attempt >= 2) throw new HttpError(502, 'Could not reach the weather service.');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!res.ok) throw new HttpError(502, `The weather service answered ${res.status}.`);
  return (await res.json()) as T;
}

type RawHourly = { time: string[] } & Record<(typeof HOURLY_VARS)[number], (number | null)[]>;

export const toHourlyWeather = (h: RawHourly): HourlyWeather => ({
  time: h.time,
  temp_c: h.temperature_2m,
  wind_speed_ms: h.wind_speed_10m,
  wind_dir_deg: h.wind_direction_10m,
  pressure_hpa: h.pressure_msl,
  cloud_pct: h.cloud_cover,
  precip_mm: h.precipitation,
});

/** Hourly weather at one spot: the last 3 days and the next 7 (UTC times). */
export async function fetchForecastHourly(fetchFn: typeof fetch, lat: number, lon: number): Promise<HourlyWeather> {
  const url = `${FORECAST_URL}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    `&hourly=${HOURLY_VARS.join(',')}&wind_speed_unit=ms&timezone=GMT&past_days=3&forecast_days=8`;
  const data = await fetchJson<{ hourly?: RawHourly }>(fetchFn, url);
  if (!data.hourly?.time?.length) throw new HttpError(502, 'The weather service sent no forecast.');
  return toHourlyWeather(data.hourly);
}

/** Daily lows at several places, in ONE request (Open-Meteo accepts lists). */
export async function fetchDailyLows(
  fetchFn: typeof fetch,
  places: { name: string; lat: number; lon: number }[],
  timezone: string,
): Promise<NorthDaily[]> {
  if (!places.length) return [];
  const url = `${FORECAST_URL}?latitude=${places.map((p) => p.lat.toFixed(2)).join(',')}` +
    `&longitude=${places.map((p) => p.lon.toFixed(2)).join(',')}` +
    `&daily=temperature_2m_min&timezone=${encodeURIComponent(timezone)}&past_days=4&forecast_days=8`;
  type One = { daily?: { time: string[]; temperature_2m_min: (number | null)[] } };
  const data = await fetchJson<One | One[]>(fetchFn, url);
  // One place comes back as an object, several as a list.
  const list = Array.isArray(data) ? data : [data];
  return places.map((p, i) => ({
    name: p.name,
    dates: list[i]?.daily?.time ?? [],
    tmin_c: list[i]?.daily?.temperature_2m_min ?? [],
  }));
}
