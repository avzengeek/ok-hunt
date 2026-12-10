// The deer forecast: when whitetails are most likely on their feet.
//
// Same style as the duck forecast (engine.ts): each day starts at
// `deer.baseScore`, factors add or subtract, the total stays 1-10, and every
// factor comes with a plain-English reason. The biggest signals:
//   - the rut, by calendar date (deer breed by day length, not weather)
//   - cold: a cooling trend or a front passing gets deer up and feeding
//   - heat: an unusually warm day pushes movement into the night
// Smaller ones: a storm coming, strong wind, a downpour, and the moon.
import { degreesToCompass } from '../compass';
import { round } from '../units';
import type { PredictorConfig } from './config';
import type { DayForecast, Factor, FlightWindow, PredictorInput } from './engine';
import {
  addDays, avg, clampScore, fmt, frontSigns, HOUR, hourTools, iso, labelFor, meanWindDir, minutesApart, moonDay,
  sunTimes, toHours,
} from './hours';

type RutPhase = keyof PredictorConfig['deer']['rut'];

/** Which rut phase a date falls in, or null outside the rut. */
export function rutPhase(date: string, cfg: PredictorConfig): RutPhase | null {
  const md = date.slice(5); // MM-DD sorts like a date within the year
  for (const [key, p] of Object.entries(cfg.deer.rut) as [RutPhase, PredictorConfig['deer']['rut'][RutPhase]][]) {
    if (md >= p.from && md <= p.to) return key;
  }
  return null;
}

export function predictDeerDays(input: Omit<PredictorInput, 'north'>, cfg: PredictorConfig): DayForecast[] {
  const D = cfg.deer;
  const hours = toHours(input.hourly, input.timezone);
  const tools = hourTools(hours);
  const { between, at } = tools;

  const out: DayForecast[] = [];
  for (let d = 0; d < input.days; d++) {
    const date = addDays(input.firstDay, d);
    const { noon, sunrise, sunset } = sunTimes(date, input.lat, input.lon);

    const dawn = between(sunrise - HOUR, sunrise + 3 * HOUR);
    const dusk = between(sunset - 3 * HOUR, sunset + HOUR);
    const daytime = between(sunrise - HOUR, sunset + HOUR);
    // The forecast ran out: stop rather than score half a day.
    if (dusk.filter((h) => h.temp !== null).length < 3 || dawn.filter((h) => h.temp !== null).length < 3) break;

    const factors: Factor[] = [];
    const add = (key: string, points: number, text: string) => factors.push({ key, points, text });

    const windDeg = meanWindDir(dawn);
    const eveningDeg = meanWindDir(dusk);
    const windMph = avg([...dawn, ...dusk].map((h) => h.mph));
    const cloud = avg(daytime.map((h) => h.cloud));
    const precipIn = daytime.reduce((s, h) => s + (h.inches ?? 0), 0);
    const dayTemps = hours.filter((h) => h.date === date).map((h) => h.temp).filter((x): x is number => x !== null);
    const high = dayTemps.length ? Math.max(...dayTemps) : null;

    // ---- Rut ----
    const phase = rutPhase(date, cfg);
    if (phase && D.rut[phase].points !== 0) add(`rut_${phase}`, D.rut[phase].points, D.rut[phase].text);

    // ---- Front just passed ----
    const F = D.frontPassed;
    const { drop24, fellThenRose } = frontSigns(tools, sunrise, F.pressureFallHpa, F.pressureRiseHpa);
    const frontPassed = drop24 >= F.minTempDropF && fellThenRose;
    if (frontPassed) {
      add('front_passed', F.points, `A front just passed: ${fmt(drop24)}°F colder and pressure climbing. Deer often move hard right after.`);
    }

    // ---- Cooling trend (daytime average vs. the two days before) ----
    const daytimeAvg = (daysBack: number) =>
      avg(between(sunrise - HOUR - daysBack * 24 * HOUR, sunset - daysBack * 24 * HOUR).map((h) => h.temp));
    const todayAvg = daytimeAvg(0);
    const prevAvgs = [daytimeAvg(1), daytimeAvg(2)].filter((x): x is number => x !== null);
    if (todayAvg !== null && prevAvgs.length) {
      const drop = Math.max(...prevAvgs) - todayAvg;
      if (drop >= D.tempDrop.minDropF) {
        const pts = round(Math.min(1, drop / D.tempDrop.fullAtDropF) * D.tempDrop.maxPoints, 2);
        add('temp_drop', pts, `About ${fmt(drop)}°F cooler than the last two days: deer get up and feed in the cold.`);
      }
    }

    // ---- Warm spell ----
    if (high !== null) {
      const recentHighs: number[] = [];
      for (let back = 1; back <= 5; back++) {
        const temps = hours.filter((h) => h.date === addDays(date, -back)).map((h) => h.temp).filter((x): x is number => x !== null);
        if (temps.length >= 12) recentHighs.push(Math.max(...temps));
      }
      const recent = avg(recentHighs);
      const month = Number(date.slice(5, 7));
      const coolSeason = month >= 11 || month <= 2;
      if ((recent !== null && high - recent >= D.warmSpell.aboveRecentF) || (coolSeason && high >= D.warmSpell.hotF)) {
        add('warm_spell', D.warmSpell.points, `Warm for the season (high ${fmt(high)}°F): deer bed in the shade and move after dark.`);
      }
    }

    // ---- Storm coming: pressure falling through the day ----
    const pMorning = at(sunrise)?.hpa ?? null;
    const pEvening = at(sunset)?.hpa ?? null;
    if (!frontPassed && pMorning !== null && pEvening !== null && pMorning - pEvening >= D.stormComing.fallHpa) {
      add('storm_coming', D.stormComing.points,
        `Pressure falling ${fmt(pMorning - pEvening)} hPa through the day: deer often feed ahead of a storm.`);
    }

    // ---- Wind ----
    if (windMph !== null && windMph > D.wind.strongAboveMph) {
      add('wind_strong', D.wind.strongPoints, `Windy (${fmt(windMph)} mph at dawn and dusk): deer hold tight in cover.`);
    }

    // ---- Downpour ----
    if (precipIn >= D.precip.heavyMinIn) {
      add('precip_heavy', D.precip.heavyPoints, `Heavy rain (${precipIn.toFixed(2)} in): deer stay bedded, then move once it quits.`);
    }

    // ---- Moon ----
    const moon = moonDay(noon, input.lat, input.lon);
    const M = D.moon;
    if (M.enabled) {
      const edges = [sunrise, sunset];
      const near = [moon.overhead, moon.underfoot].some((m) => edges.some((e) => minutesApart(m, e) <= M.transitWithinMin));
      if (near) {
        add('moon_transit', M.transitPoints, 'Moon overhead or underfoot near sunrise or sunset: some hunters see more movement then.');
      }
      if (moon.illumination >= M.minIllumination) {
        add('bright_moon', M.brightPoints, `Bright moon (${fmt(moon.illumination * 100)}% full): deer can feed all night, so dawn movement may be short.`);
      }
    }

    const score = clampScore(D.baseScore + factors.reduce((s, f) => s + f.points, 0));

    // ---- Time windows ----
    const W = D.windows;
    const edge = W.edgeHours * HOUR;
    const inRut = phase === 'chasing' || phase === 'peak' || phase === 'seeking';
    const legalStart = sunrise - 30 * 60_000;
    const legalEnd = sunset + 30 * 60_000;
    const win = (key: string, label: string, start: number, end: number, adjust: number): FlightWindow => {
      const s = clampScore(score + adjust);
      return { key, label, start: iso(start), end: iso(end), score: s, rating: labelFor(s, cfg) };
    };
    const windows = [
      win('morning', 'Morning sit', legalStart, sunrise + edge, W.morningAdjust),
      win('midday', 'Midday', sunrise + edge, sunset - edge, inRut ? W.middayRutAdjust : W.middayAdjust),
      win('evening', 'Evening sit', sunset - edge, legalEnd, W.eveningAdjust),
    ];

    out.push({
      date,
      score,
      label: labelFor(score, cfg),
      factors,
      windows,
      // Oklahoma deer: 30 minutes before sunrise to 30 minutes after sunset.
      shooting: { start: iso(legalStart), end: iso(legalEnd) },
      sunrise: iso(sunrise),
      sunset: iso(sunset),
      summary: {
        high_f: high === null ? null : Math.round(high),
        low_f: dayTemps.length ? Math.round(Math.min(...dayTemps)) : null,
        wind_from: windDeg === null ? null : degreesToCompass(windDeg),
        wind_deg: windDeg,
        wind_mph: windMph === null ? null : Math.round(windMph),
        cloud_pct: cloud === null ? null : Math.round(cloud),
        precip_in: round(precipIn, 2),
        evening_wind_from: eveningDeg === null ? null : degreesToCompass(eveningDeg),
        evening_wind_deg: eveningDeg,
        moon_pct: Math.round(moon.illumination * 100),
      },
    });
  }
  return out;
}
