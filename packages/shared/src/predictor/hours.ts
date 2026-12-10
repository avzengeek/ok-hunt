// Helpers shared by the duck, deer and fish forecasts: turning Open-Meteo's
// hourly weather into hunter units, picking out hours, sun and moon times.
// All pure functions (no network, no clock).
import SunCalc from 'suncalc';
import { cToF, mmToIn, msToMph } from '../units';
import type { PredictorConfig } from './config';
import type { HourlyWeather, ScoreLabel } from './engine';

export const HOUR = 3600_000;

/** One hour of weather in hunter units. */
export interface Hour {
  t: number;
  date: string; // local YYYY-MM-DD
  temp: number | null; // °F
  mph: number | null;
  dir: number | null;
  hpa: number | null;
  cloud: number | null;
  inches: number | null;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
/** YYYY-MM-DD of an instant in a time zone. */
export function localDate(t: number, timezone: string) {
  let f = dateFormatters.get(timezone);
  if (!f) {
    // en-CA formats dates as YYYY-MM-DD.
    f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormatters.set(timezone, f);
  }
  return f.format(new Date(t));
}

export function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

/** Open-Meteo's metric arrays -> a list of hours in °F, mph and inches. */
export function toHours(hourly: HourlyWeather, timezone: string): Hour[] {
  return hourly.time.map((time, i) => {
    const t = Date.parse(time.endsWith('Z') ? time : time + 'Z');
    const c = hourly.temp_c[i], ms = hourly.wind_speed_ms[i], mm = hourly.precip_mm[i];
    return {
      t,
      date: localDate(t, timezone),
      temp: c === null ? null : cToF(c),
      mph: ms === null ? null : msToMph(ms),
      dir: hourly.wind_dir_deg[i],
      hpa: hourly.pressure_hpa[i],
      cloud: hourly.cloud_pct[i],
      inches: mm === null ? null : mmToIn(mm),
    };
  });
}

/** Lookups over a list of hours. */
export function hourTools(hours: Hour[]) {
  return {
    /** Hours with from <= t < to. */
    between: (from: number, to: number) => hours.filter((h) => h.t >= from && h.t < to),
    /** The hour closest to t (within half an hour), or null. */
    at: (t: number) => hours.find((h) => Math.abs(h.t - t) < HOUR / 2) ?? null,
  };
}

/** Average wind direction, weighted by speed (you can't just average
 *  degrees: the average of 350° and 10° is north, not south). */
export function meanWindDir(hours: Hour[]): number | null {
  let x = 0, y = 0;
  for (const h of hours) {
    if (h.dir === null || h.mph === null) continue;
    const r = (h.dir * Math.PI) / 180;
    x += Math.sin(r) * Math.max(h.mph, 0.1);
    y += Math.cos(r) * Math.max(h.mph, 0.1);
  }
  if (x === 0 && y === 0) return null;
  return Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360);
}

/** Within 67.5° of north: N, NE or NW on an 8-point compass. */
export const isNorthish = (deg: number | null) => deg !== null && (deg >= 292.5 || deg <= 67.5);

export function labelFor(score: number, cfg: PredictorConfig): ScoreLabel {
  if (score >= cfg.labels.great) return 'Great';
  if (score >= cfg.labels.good) return 'Good';
  if (score >= cfg.labels.fair) return 'Fair';
  return 'Poor';
}

/** Keep a score between 1 and 10, in half points. */
export const clampScore = (s: number) => Math.min(10, Math.max(1, Math.round(s * 2) / 2));
export const iso = (t: number) => new Date(t).toISOString();
export const fmt = (n: number) => String(Math.round(n));

/**
 * Sunrise and sunset (ms) for a local date. Solar noon is about 12:00 UTC
 * minus the longitude in hours; asking SunCalc about that instant gives this
 * local date's sunrise and sunset.
 */
export function sunTimes(date: string, lat: number, lon: number) {
  const [y, m, d] = date.split('-').map(Number);
  const noon = Date.UTC(y, m - 1, d, 12) - (lon / 15) * HOUR;
  const sun = SunCalc.getTimes(new Date(noon), lat, lon);
  return { noon, sunrise: sun.sunrise.getTime(), sunset: sun.sunset.getTime() };
}

/**
 * Biggest 24-hour temperature drop (°F) seen between `from` and `to`, and
 * whether pressure fell into a low and climbed back out (a front passing).
 * Used by all three forecasts.
 */
export function frontSigns(tools: ReturnType<typeof hourTools>, sunrise: number, fallHpa: number, riseHpa: number) {
  const { between, at } = tools;
  let drop24 = 0;
  for (const h of between(sunrise - 12 * HOUR, sunrise + 6 * HOUR)) {
    const before = at(h.t - 24 * HOUR);
    if (h.temp !== null && before?.temp != null) drop24 = Math.max(drop24, before.temp - h.temp);
  }
  // Pressure: find the lowest point in the 30 h before mid-morning, then
  // check it fell into that low and has risen since.
  const pWindow = between(sunrise - 30 * HOUR, sunrise + 3 * HOUR).filter((h) => h.hpa !== null);
  let fellThenRose = false;
  if (pWindow.length > 6) {
    const low = pWindow.reduce((a, b) => (b.hpa! < a.hpa! ? b : a));
    const before = between(low.t - 18 * HOUR, low.t).filter((h) => h.hpa !== null);
    const fell = before.length ? Math.max(...before.map((h) => h.hpa!)) - low.hpa! : 0;
    const rose = pWindow[pWindow.length - 1].hpa! - low.hpa!;
    fellThenRose = fell >= fallHpa && rose >= riseHpa;
  }
  return { drop24, fellThenRose };
}

// ------------------------------------------------------------------ moon

export interface MoonDay {
  /** How much of the moon is lit, 0 (new) to 1 (full). */
  illumination: number;
  /** Moon highest in the sky, and lowest (under your feet). */
  overhead: number;
  underfoot: number;
  /** Rising and setting during this day, if it does. */
  rise: number | null;
  set: number | null;
}

/**
 * The moon over one local day (solar noon ± 12 h), by checking its height
 * every 5 minutes. Simple and plenty accurate for "about when".
 */
export function moonDay(noon: number, lat: number, lon: number): MoonDay {
  const STEP = 5 * 60_000;
  let hi = { t: noon, alt: -Infinity }, lo = { t: noon, alt: Infinity };
  let rise: number | null = null, set: number | null = null;
  let prev: number | null = null;
  for (let t = noon - 12 * HOUR; t <= noon + 12 * HOUR; t += STEP) {
    const alt = SunCalc.getMoonPosition(new Date(t), lat, lon).altitude;
    if (alt > hi.alt) hi = { t, alt };
    if (alt < lo.alt) lo = { t, alt };
    if (prev !== null) {
      if (prev < 0 && alt >= 0 && rise === null) rise = t;
      if (prev >= 0 && alt < 0 && set === null) set = t;
    }
    prev = alt;
  }
  return {
    illumination: SunCalc.getMoonIllumination(new Date(noon)).fraction,
    overhead: hi.t,
    underfoot: lo.t,
    rise,
    set,
  };
}

/** Minutes between two instants, ignoring which comes first. */
export const minutesApart = (a: number, b: number) => Math.abs(a - b) / 60_000;
