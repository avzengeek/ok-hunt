// The duck forecast, version 1: rules, not magic.
//
// Input: hourly weather for the property (a few days back + a week ahead)
// and daily low temperatures up the flyway. Output: for each day, a 1-10
// score, the reasons for it in plain English, ratings for the morning /
// midday / evening flights, and estimated shooting hours.
//
// Everything here is a pure function (no network, no database, no clock):
// the same input always gives the same answer. That makes it easy to test,
// and lets the phone re-score cached forecasts offline later.
import SunCalc from 'suncalc';
import { degreesToCompass, type CompassPoint } from '../compass';
import { cToF, mmToIn, msToMph, round } from '../units';
import type { PredictorConfig } from './config';

/** Hourly weather, metric, as Open-Meteo sends it (times in UTC). */
export interface HourlyWeather {
  time: string[];
  temp_c: (number | null)[];
  wind_speed_ms: (number | null)[];
  wind_dir_deg: (number | null)[];
  pressure_hpa: (number | null)[];
  cloud_pct: (number | null)[];
  precip_mm: (number | null)[];
}

/** Daily lows at one freeze check-in location. */
export interface NorthDaily {
  name: string;
  dates: string[]; // YYYY-MM-DD
  tmin_c: (number | null)[];
}

export interface PredictorInput {
  lat: number;
  lon: number;
  /** IANA zone of the property; decides where "a day" starts and ends. */
  timezone: string;
  hourly: HourlyWeather;
  north: NorthDaily[];
  /** First day to score, as YYYY-MM-DD in the property's time zone. */
  firstDay: string;
  /** How many days to score (fewer if the forecast runs out). */
  days: number;
}

export type ScoreLabel = 'Poor' | 'Fair' | 'Good' | 'Great';

export interface Factor {
  key: string;
  points: number;
  /** One plain-English sentence. */
  text: string;
}

export interface FlightWindow {
  key: 'morning' | 'midday' | 'evening';
  label: string;
  start: string;
  end: string;
  score: number;
  rating: ScoreLabel;
}

export interface DayForecast {
  date: string;
  score: number;
  label: ScoreLabel;
  factors: Factor[];
  windows: FlightWindow[];
  /** Estimate: 30 minutes before sunrise to sunset (Oklahoma ducks). */
  shooting: { start: string; end: string };
  sunrise: string;
  sunset: string;
  summary: {
    high_f: number | null;
    low_f: number | null;
    /** Wind at first light: the direction it blows FROM. */
    wind_from: CompassPoint | null;
    wind_deg: number | null;
    wind_mph: number | null;
    cloud_pct: number | null;
    precip_in: number;
  };
}

// ------------------------------------------------------------------ helpers

const HOUR = 3600_000;

interface Hour {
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
function localDate(t: number, timezone: string) {
  let f = dateFormatters.get(timezone);
  if (!f) {
    // en-CA formats dates as YYYY-MM-DD.
    f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormatters.set(timezone, f);
  }
  return f.format(new Date(t));
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

/** Average wind direction, weighted by speed (you can't just average
 *  degrees: the average of 350° and 10° is north, not south). */
function meanWindDir(hours: Hour[]): number | null {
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
const isNorthish = (deg: number | null) => deg !== null && (deg >= 292.5 || deg <= 67.5);

export function labelFor(score: number, cfg: PredictorConfig): ScoreLabel {
  if (score >= cfg.labels.great) return 'Great';
  if (score >= cfg.labels.good) return 'Good';
  if (score >= cfg.labels.fair) return 'Fair';
  return 'Poor';
}

const clampScore = (s: number) => Math.min(10, Math.max(1, Math.round(s * 2) / 2));
const iso = (t: number) => new Date(t).toISOString();
const fmt = (n: number) => String(Math.round(n));

// ------------------------------------------------------------------ main

export function predictDays(input: PredictorInput, cfg: PredictorConfig): DayForecast[] {
  const { hourly, timezone } = input;
  const hours: Hour[] = hourly.time.map((time, i) => {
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
  const between = (from: number, to: number) => hours.filter((h) => h.t >= from && h.t < to);
  const at = (t: number) => hours.find((h) => Math.abs(h.t - t) < HOUR / 2) ?? null;

  const out: DayForecast[] = [];
  for (let d = 0; d < input.days; d++) {
    const date = addDays(input.firstDay, d);
    // Solar noon is about 12:00 UTC minus the longitude in hours; asking
    // SunCalc about that instant gives this local date's sunrise and sunset.
    const [y, m, dd] = date.split('-').map(Number);
    const noon = Date.UTC(y, m - 1, dd, 12) - (input.lon / 15) * HOUR;
    const sun = SunCalc.getTimes(new Date(noon), input.lat, input.lon);
    const sunrise = sun.sunrise.getTime();
    const sunset = sun.sunset.getTime();

    const morning = between(sunrise - HOUR, sunrise + 3 * HOUR);
    const daytime = between(sunrise - HOUR, sunset);
    // The forecast ran out: stop rather than score half a day.
    if (morning.filter((h) => h.temp !== null).length < 3) break;

    const factors: Factor[] = [];
    const add = (key: string, points: number, text: string) => factors.push({ key, points, text });

    const windDeg = meanWindDir(morning);
    const windFrom = windDeg === null ? null : degreesToCompass(windDeg);
    const windMph = avg(morning.map((h) => h.mph));
    const cloud = avg(morning.map((h) => h.cloud));
    const precipIn = daytime.reduce((s, h) => s + (h.inches ?? 0), 0);
    const dayTemps = hours.filter((h) => h.date === date).map((h) => h.temp).filter((x): x is number => x !== null);

    // ---- Cold front ----
    // Biggest 24-hour temperature drop seen between 12 h before sunrise and
    // 6 h after it.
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
      fellThenRose = fell >= cfg.coldFront.pressureFallHpa && rose >= cfg.coldFront.pressureRiseHpa;
    }
    if (drop24 >= cfg.coldFront.minTempDropF && isNorthish(windDeg) && fellThenRose) {
      add('cold_front', cfg.coldFront.points,
        `Cold front: ${fmt(drop24)}°F colder within a day, ${windFrom} wind, pressure climbing behind it. Fresh birds likely.`);
    }

    // ---- North wind ----
    if (isNorthish(windDeg)) {
      add('north_wind', cfg.northWind.points, `${windFrom} wind at first light helps push birds south and keeps them moving.`);
    }

    // ---- Cooling trend (vs. the two days before) ----
    // Same daytime hours, 1 and 2 days earlier (sunrise moves ~1 min a day,
    // so shifting by whole days is close enough).
    const daytimeAvg = (daysBack: number) =>
      avg(between(sunrise - HOUR - daysBack * 24 * HOUR, sunset - daysBack * 24 * HOUR).map((h) => h.temp));
    const todayAvg = daytimeAvg(0);
    const prevAvgs = [daytimeAvg(1), daytimeAvg(2)].filter((x): x is number => x !== null);
    if (todayAvg !== null && prevAvgs.length) {
      const drop = Math.max(...prevAvgs) - todayAvg;
      if (drop >= cfg.tempDrop.minDropF) {
        const pts = round(Math.min(1, drop / cfg.tempDrop.fullAtDropF) * cfg.tempDrop.maxPoints, 2);
        add('temp_drop', pts, `Cooling trend: about ${fmt(drop)}°F cooler than the last two days.`);
      }
    }

    // ---- Clouds ----
    if (cloud !== null && cloud >= cfg.overcast.minCloudPct) {
      add('overcast', cfg.overcast.points, `Overcast (${fmt(cloud)}% cloud): birds fly lower and longer.`);
    }

    // ---- Wind speed ----
    if (windMph !== null) {
      const w = cfg.wind;
      if (windMph >= w.goodMinMph && windMph <= w.goodMaxMph) {
        add('wind_good', w.goodPoints, `${fmt(windMph)} mph wind moves birds and brings your decoys to life.`);
      } else if (windMph < w.calmBelowMph) {
        add('wind_calm', w.calmPoints, `Nearly calm (${fmt(windMph)} mph): birds sit tight and decoys look dead.`);
      } else if (windMph > w.galeAboveMph) {
        add('wind_gale', w.galePoints, `Very strong wind (${fmt(windMph)} mph): flights shut down.`);
      }
    }

    // ---- Rain / snow ----
    if (precipIn >= cfg.precip.heavyMinIn) {
      add('precip_heavy', cfg.precip.heavyPoints, `Heavy rain or snow (${precipIn.toFixed(2)} in) keeps birds down.`);
    } else if (precipIn >= cfg.precip.lightMinIn) {
      add('precip_light', cfg.precip.lightPoints, 'Light rain or snow keeps birds moving.');
    }

    // ---- Hard freeze up north ----
    const nf = cfg.northFreeze;
    const frozen = input.north.filter((loc) => {
      let nights = 0;
      loc.dates.forEach((dt, i) => {
        const low = loc.tmin_c[i];
        if (dt > addDays(date, -nf.lookbackDays) && dt <= date && low !== null && cToF(low) <= nf.maxTempF) nights++;
      });
      return nights >= nf.minDays;
    });
    if (frozen.length) {
      add('north_freeze', nf.points,
        `Hard freeze up north (${frozen.map((l) => l.name).join(', ')}): birds have to leave frozen water.`);
    }

    // ---- Local ice ----
    let run = 0, longest = 0;
    for (const h of between(sunrise - 72 * HOUR, sunrise + 3 * HOUR)) {
      run = h.temp !== null && h.temp < cfg.localIce.belowTempF ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    if (longest >= cfg.localIce.minHours) {
      add('local_ice', cfg.localIce.points,
        `Ice risk: ${longest} hours below ${cfg.localIce.belowTempF}°F. Small ponds and sloughs may lock up.`);
    }

    // ---- Bluebird day ----
    const bb = cfg.bluebird;
    const pNow = at(sunrise + 3 * HOUR)?.hpa ?? null;
    const pBefore = at(sunrise - 21 * HOUR)?.hpa ?? null;
    const pMorning = avg(morning.map((h) => h.hpa));
    if (cloud !== null && cloud <= bb.maxCloudPct && windMph !== null && windMph <= bb.maxWindMph &&
        pMorning !== null && pMorning >= bb.minPressureHpa &&
        pNow !== null && pBefore !== null && Math.abs(pNow - pBefore) <= bb.maxPressureChangeHpa) {
      add('bluebird', bb.points, 'Bluebird day: clear, calm and a steady high. Birds fly high and early, if at all.');
    }

    // ---- Moon ----
    if (cfg.fullMoon.enabled) {
      const moon = SunCalc.getMoonIllumination(new Date(sunrise)).fraction;
      if (moon >= cfg.fullMoon.minIllumination) {
        add('full_moon', cfg.fullMoon.points, `Bright moon (${fmt(moon * 100)}% full): ducks may feed overnight.`);
      }
    }

    const score = clampScore(cfg.baseScore + factors.reduce((s, f) => s + f.points, 0));

    // ---- Time windows ----
    const shootStart = sunrise - 30 * 60_000;
    const stormy = factors.some((f) => ['cold_front', 'overcast', 'precip_light'].includes(f.key));
    const win = (key: FlightWindow['key'], label: string, start: number, end: number, adjust: number): FlightWindow => {
      const s = clampScore(score + adjust);
      return { key, label, start: iso(start), end: iso(end), score: s, rating: labelFor(s, cfg) };
    };
    const windows = [
      win('morning', 'Morning flight', shootStart, sunrise + 2 * HOUR, cfg.windows.morningAdjust),
      win('midday', 'Midday', sunrise + 2 * HOUR, sunset - 2 * HOUR,
        stormy ? cfg.windows.middayStormyAdjust : cfg.windows.middayAdjust),
      win('evening', 'Evening flight', sunset - 2 * HOUR, sunset, cfg.windows.eveningAdjust),
    ];

    out.push({
      date,
      score,
      label: labelFor(score, cfg),
      factors,
      windows,
      shooting: { start: iso(shootStart), end: iso(sunset) },
      sunrise: iso(sunrise),
      sunset: iso(sunset),
      summary: {
        high_f: dayTemps.length ? Math.round(Math.max(...dayTemps)) : null,
        low_f: dayTemps.length ? Math.round(Math.min(...dayTemps)) : null,
        wind_from: windFrom,
        wind_deg: windDeg,
        wind_mph: windMph === null ? null : Math.round(windMph),
        cloud_pct: cloud === null ? null : Math.round(cloud),
        precip_in: round(precipIn, 2),
      },
    });
  }
  return out;
}

// ------------------------------------------------------------------ blinds

export type BlindFit = 'good' | 'ok';

/**
 * How well a blind suits a wind. 'good' = the wind direction is one the
 * hunters marked as good for this blind; 'ok' = it's one compass point off
 * (45°) from a good direction. Otherwise null.
 */
export function blindFit(windDeg: number | null, goodWinds: CompassPoint[]): BlindFit | null {
  if (windDeg === null || !goodWinds.length) return null;
  const from = degreesToCompass(windDeg);
  if (goodWinds.includes(from)) return 'good';
  const neighbors = [degreesToCompass(windDeg + 45), degreesToCompass(windDeg - 45)];
  return goodWinds.some((w) => neighbors.includes(w)) ? 'ok' : null;
}
