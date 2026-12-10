// The fish forecast, tuned for largemouth bass (with a tip each for crappie
// and catfish).
//
// Same style as the duck forecast (engine.ts): each day starts at
// `fish.baseScore`, factors add or subtract, the total stays 1-10.
//
// WATER TEMPERATURE drives almost everything a bass does, but no free source
// measures your pond. So we ESTIMATE it: a pond's surface roughly follows the
// average air temperature of the past week, with recent days counting most.
// It's a rough number (deep lakes lag more, small ponds less); check it with
// a thermometer now and then and log the real one in your hunt logs.
//
// Then the weather: bass feed hard as pressure falls ahead of a front and
// shut down on the clear, high-pressure "bluebird" day after it. Clouds, a
// light chop and a light rain help. Last, solunar periods (the moon), at low
// weight.
import { degreesToCompass } from '../compass';
import { round } from '../units';
import type { PredictorConfig } from './config';
import type { DayForecast, Factor, FlightWindow, PredictorInput } from './engine';
import {
  addDays, avg, clampScore, fmt, HOUR, hourTools, iso, labelFor, meanWindDir, minutesApart, moonDay, sunTimes,
  toHours, type Hour,
} from './hours';

/**
 * Estimated surface water temperature (°F) at the end of `date`: a weighted
 * average of the daily mean air temperature over the 7 days up to it, each
 * day back counting 0.75 times the one after. Null with under 3 days of data.
 */
export function estimateWaterF(hours: Hour[], date: string): number | null {
  let sum = 0, weights = 0, days = 0;
  for (let back = 0; back < 7; back++) {
    const temps = hours.filter((h) => h.date === addDays(date, -back)).map((h) => h.temp);
    const mean = temps.filter((t) => t !== null).length >= 12 ? avg(temps) : null;
    if (mean === null) continue;
    const w = 0.75 ** back;
    sum += mean * w;
    weights += w;
    days++;
  }
  if (days < 3) return null;
  // Surface water doesn't go much below freezing or above the mid-90s.
  return Math.min(95, Math.max(34, sum / weights));
}

type WaterBand = keyof PredictorConfig['fish']['water'];

export function waterBand(waterF: number, cfg: PredictorConfig): WaterBand {
  const W = cfg.fish.water;
  if (waterF < W.cold.upTo) return 'cold';
  if (waterF < W.cool.upTo) return 'cool';
  if (waterF < W.prime.upTo) return 'prime';
  if (waterF < W.warm.upTo) return 'warm';
  return 'hot';
}

const BAND_TEXT: Record<WaterBand, string> = {
  cold: 'bass are sluggish and deep. Fish slow, on the warmest afternoon.',
  cool: 'bass move shallow on warm, sunny afternoons.',
  prime: 'the best range for bass: spring spawn or the fall feed.',
  warm: 'bass feed well, best early and late.',
  hot: 'bass go deep and feed mostly at dawn, dusk and night.',
};

/** One-line tips for crappie and catfish at this water temperature. */
function otherFishNotes(waterF: number, rainIn: number): string[] {
  const crappie =
    waterF < 50 ? 'Crappie: deep brush piles and docks, slow baits, midday.'
      : waterF < 56 ? 'Crappie: moving toward the shallows as the water nears 55°F.'
        : waterF < 68 ? 'Crappie: spawning in shallow brush and reeds (about 55–65°F).'
          : waterF < 80 ? 'Crappie: back on deeper brush and bridge pilings; early and late.'
            : 'Crappie: deep and suspended; try at night under lights.';
  const catfish =
    rainIn >= 0.25 ? 'Catfish: rising, muddy water after rain is prime time.'
      : waterF < 50 ? 'Catfish: slow; deep holes with cut bait, midday.'
        : waterF < 70 ? 'Catfish: active all day; fresh cut bait near creek mouths.'
          : 'Catfish: best in the evening and at night.';
  return [crappie, catfish];
}

export function predictFishDays(input: Omit<PredictorInput, 'north'>, cfg: PredictorConfig): DayForecast[] {
  const F = cfg.fish;
  const hours = toHours(input.hourly, input.timezone);
  const { between, at } = hourTools(hours);

  const out: DayForecast[] = [];
  for (let d = 0; d < input.days; d++) {
    const date = addDays(input.firstDay, d);
    const { noon, sunrise, sunset } = sunTimes(date, input.lat, input.lon);
    const daytime = between(sunrise - HOUR, sunset + HOUR);
    // The forecast ran out: stop rather than score half a day.
    if (daytime.filter((h) => h.temp !== null).length < 8) break;

    const factors: Factor[] = [];
    const add = (key: string, points: number, text: string) => factors.push({ key, points, text });

    const windDeg = meanWindDir(daytime);
    const windMph = avg(daytime.map((h) => h.mph));
    const cloud = avg(daytime.map((h) => h.cloud));
    const precipIn = daytime.reduce((s, h) => s + (h.inches ?? 0), 0);
    const rain24 = between(sunrise - 18 * HOUR, sunset).reduce((s, h) => s + (h.inches ?? 0), 0);
    const dayTemps = hours.filter((h) => h.date === date).map((h) => h.temp).filter((x): x is number => x !== null);

    // ---- Water temperature ----
    // Yesterday's estimate: this morning's water. (Today's average would
    // include tonight's forecast.)
    const water = estimateWaterF(hours, addDays(date, -1));
    if (water !== null) {
      const band = waterBand(water, cfg);
      const pts = F.water[band].points;
      add(`water_${band}`, pts, `Water about ${fmt(water)}°F (estimated): ${BAND_TEXT[band]}`);

      // ---- Warming / cooling trend ----
      const before = estimateWaterF(hours, addDays(date, -4));
      if (before !== null && water < F.trend.belowF) {
        const change = water - before;
        if (change >= F.trend.warmingF) {
          add('water_warming', F.trend.warmingPoints, `Water warming (about ${fmt(change)}°F in 3 days): bass get active.`);
        } else if (-change >= F.trend.coolingF) {
          add('water_cooling', F.trend.coolingPoints, `Water cooling fast (about ${fmt(-change)}°F in 3 days): bass sulk until it settles.`);
        }
      }
    }

    // ---- Pressure: falling ahead of a front, or the bluebird day after ----
    const pMorning = at(sunrise)?.hpa ?? null;
    const pEvening = at(sunset)?.hpa ?? null;
    const pDayBefore = at(sunrise - 24 * HOUR)?.hpa ?? null;
    const P = F.postFront;
    if (pMorning !== null && pEvening !== null && pMorning - pEvening >= F.preFront.fallHpa) {
      add('pre_front', F.preFront.points, `Pressure falling ${fmt(pMorning - pEvening)} hPa through the day: bass often feed hard before a front.`);
    } else if (pMorning !== null && pDayBefore !== null && pMorning - pDayBefore >= P.riseHpa &&
               pMorning >= P.minPressureHpa && cloud !== null && cloud <= P.maxCloudPct) {
      add('post_front', P.points, 'Bluebird day after a front: clear sky and high pressure. Bass tuck into cover; fish slow and tight to it.');
    }

    // ---- Clouds ----
    if (cloud !== null && cloud >= F.overcast.minCloudPct) {
      add('overcast', F.overcast.points, `Cloudy (${fmt(cloud)}%): bass roam and hit moving baits longer.`);
    }

    // ---- Wind ----
    if (windMph !== null) {
      if (windMph >= F.wind.chopMinMph && windMph <= F.wind.chopMaxMph) {
        add('wind_chop', F.wind.chopPoints, `${fmt(windMph)} mph breeze: a light chop stirs up bait. Fish the windblown bank.`);
      } else if (windMph > F.wind.strongAboveMph) {
        add('wind_strong', F.wind.strongPoints, `Windy (${fmt(windMph)} mph): hard to fish and to handle a boat. Try the sheltered side.`);
      }
    }

    // ---- Rain ----
    if (precipIn >= F.precip.heavyMinIn) {
      add('precip_heavy', F.precip.heavyPoints, `Heavy rain (${precipIn.toFixed(2)} in): muddy runoff, and watch for lightning.`);
    } else if (precipIn >= F.precip.lightMinIn) {
      add('precip_light', F.precip.lightPoints, 'Light rain: low light and fresh water get bass moving.');
    }

    // ---- Solunar ----
    const moon = moonDay(noon, input.lat, input.lon);
    const S = F.solunar;
    const solunar: NonNullable<DayForecast['solunar']> = [];
    if (S.enabled) {
      const period = (kind: 'major' | 'minor', t: number, halfMin: number) =>
        solunar.push({ kind, start: iso(t - halfMin * 60_000), end: iso(t + halfMin * 60_000) });
      period('major', moon.overhead, S.majorMin);
      period('major', moon.underfoot, S.majorMin);
      if (moon.rise !== null) period('minor', moon.rise, S.minorMin);
      if (moon.set !== null) period('minor', moon.set, S.minorMin);
      solunar.sort((a, b) => a.start.localeCompare(b.start));

      const majorAtTwilight = [moon.overhead, moon.underfoot].some(
        (m) => minutesApart(m, sunrise) <= S.twilightWithinMin || minutesApart(m, sunset) <= S.twilightWithinMin);
      if (majorAtTwilight) {
        add('solunar_twilight', S.twilightPoints, 'Solunar major period lines up with sunrise or sunset.');
      }
      if (moon.illumination <= S.phaseWithin || moon.illumination >= 1 - S.phaseWithin) {
        add('solunar_phase', S.phasePoints, `${moon.illumination >= 0.5 ? 'Full' : 'New'} moon: solunar tables rate these days higher.`);
      }
    }

    const score = clampScore(F.baseScore + factors.reduce((s, f) => s + f.points, 0));

    // ---- Time windows, by water temperature ----
    const W = F.windows;
    const adj = water === null ? W.normal : water < W.coldBelowF ? W.cold : water > W.hotAboveF ? W.hot : W.normal;
    const win = (key: string, label: string, start: number, end: number, adjust: number): FlightWindow => {
      const s = clampScore(score + adjust);
      return { key, label, start: iso(start), end: iso(end), score: s, rating: labelFor(s, cfg) };
    };
    const windows = [
      win('morning', 'Early', sunrise - HOUR, sunrise + 2 * HOUR, adj.morning),
      win('midday', 'Midday', sunrise + 2 * HOUR, sunset - 2 * HOUR, adj.midday),
      win('evening', 'Evening', sunset - 2 * HOUR, sunset + HOUR, adj.evening),
    ];

    out.push({
      date,
      score,
      label: labelFor(score, cfg),
      factors,
      windows,
      solunar,
      notes: water === null ? [] : otherFishNotes(water, rain24),
      sunrise: iso(sunrise),
      sunset: iso(sunset),
      summary: {
        high_f: dayTemps.length ? Math.round(Math.max(...dayTemps)) : null,
        low_f: dayTemps.length ? Math.round(Math.min(...dayTemps)) : null,
        wind_from: windDeg === null ? null : degreesToCompass(windDeg),
        wind_deg: windDeg,
        wind_mph: windMph === null ? null : Math.round(windMph),
        cloud_pct: cloud === null ? null : Math.round(cloud),
        precip_in: round(precipIn, 2),
        water_f: water === null ? null : Math.round(water),
        moon_pct: Math.round(moon.illumination * 100),
      },
    });
  }
  return out;
}
