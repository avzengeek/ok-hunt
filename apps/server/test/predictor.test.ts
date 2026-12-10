// Tests for the duck forecast engine, using made-up weather where we know
// what the answer should be. No database or network needed.
import { describe, expect, it } from 'vitest';
import {
  blindFit,
  DEFAULT_PREDICTOR_CONFIG as cfg,
  fToC,
  mergeConfig,
  mphToMs,
  predictDays,
  predictDeerDays,
  predictFishDays,
  rutPhase,
  type HourlyWeather,
  type NorthDaily,
} from '@ok-hunt/shared';

// SW Oklahoma.
const LAT = 34.29, LON = -98.97, TZ = 'America/Chicago';
const START = Date.UTC(2026, 11, 1, 0); // Dec 1, 00:00 UTC (= Nov 30, 6 pm CST)
const HOURS = 24 * 11;

interface W { tempF: number; mph: number; dir: number; hpa: number; cloud: number; mm?: number }

/** Build an hourly series from a function of "hours since START". */
function series(fn: (h: number) => W): HourlyWeather {
  const out: HourlyWeather = { time: [], temp_c: [], wind_speed_ms: [], wind_dir_deg: [], pressure_hpa: [], cloud_pct: [], precip_mm: [] };
  for (let h = 0; h < HOURS; h++) {
    const w = fn(h);
    out.time.push(new Date(START + h * 3600_000).toISOString().slice(0, 16)); // Open-Meteo style, no Z
    out.temp_c.push(fToC(w.tempF));
    out.wind_speed_ms.push(mphToMs(w.mph));
    out.wind_dir_deg.push(w.dir);
    out.pressure_hpa.push(w.hpa);
    out.cloud_pct.push(w.cloud);
    out.precip_mm.push(w.mm ?? 0);
  }
  return out;
}

const mild: W = { tempF: 50, mph: 6, dir: 180, hpa: 1015, cloud: 40 };
const run = (hourly: HourlyWeather, north: NorthDaily[] = [], config = cfg) =>
  predictDays({ lat: LAT, lon: LON, timezone: TZ, hourly, north, firstDay: '2026-12-04', days: 5 }, config);

// Hour index (since START) of local midnight starting Dec 5 in Chicago: 06:00 UTC Dec 5.
const DEC5 = 4 * 24 + 6;

describe('duck forecast engine', () => {
  it('gives an ordinary day the base score with sane times', () => {
    const [day] = run(series(() => mild));
    expect(day.date).toBe('2026-12-04');
    expect(day.score).toBe(5);
    expect(day.label).toBe('Fair');
    expect(day.factors).toEqual([]);
    // Sunrise in SW Oklahoma in early December is around 7:30 am CST = 13:30 UTC.
    const sunrise = new Date(day.sunrise);
    expect(sunrise.getUTCHours() * 60 + sunrise.getUTCMinutes()).toBeGreaterThan(13 * 60);
    expect(sunrise.getUTCHours() * 60 + sunrise.getUTCMinutes()).toBeLessThan(14 * 60);
    expect(Date.parse(day.sunrise) - Date.parse(day.shooting!.start)).toBe(30 * 60_000);
    expect(day.windows.map((w) => [w.key, w.score])).toEqual([['morning', 5.5], ['midday', 3.5], ['evening', 4.5]]);
  });

  it('spots a cold front: big drop, north wind, pressure down then up', () => {
    const hourly = series((h) => {
      // Front passes ~9 pm local on Dec 4 (03:00 UTC Dec 5).
      const passed = h >= DEC5 - 3;
      const hpa = passed ? 1006 + Math.min(14, (h - (DEC5 - 3)) * 0.8) : 1016 - Math.max(0, h - (DEC5 - 30)) * 0.35;
      return passed
        ? { tempF: 30, mph: 16, dir: 320, hpa, cloud: 80 }
        : { tempF: 58, mph: 10, dir: 190, hpa, cloud: 50 };
    });
    const day = run(hourly).find((d) => d.date === '2026-12-05')!;
    const keys = day.factors.map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['cold_front', 'north_wind', 'temp_drop', 'overcast', 'wind_good']));
    expect(day.score).toBe(10); // 5 + 2.5 + 1 + 1 + 1 + 1, capped at 10
    expect(day.label).toBe('Great');
    expect(day.summary.wind_from).toBe('NW');
    expect(day.factors.find((f) => f.key === 'cold_front')!.text).toMatch(/28°F colder/);
    // A stormy day: midday is only a little worse than the day.
    expect(day.windows.find((w) => w.key === 'midday')!.score).toBe(9.5);
  });

  it('marks a bluebird day: clear, calm, high steady pressure', () => {
    const [day] = run(series(() => ({ tempF: 45, mph: 3, dir: 200, hpa: 1028, cloud: 5 })));
    expect(day.factors.map((f) => f.key).sort()).toEqual(['bluebird', 'wind_calm']);
    expect(day.score).toBe(2.5);
    expect(day.label).toBe('Poor');
  });

  it('warns about local ice after a long freeze', () => {
    const [day] = run(series(() => ({ ...mild, tempF: 20 })));
    expect(day.factors.map((f) => f.key)).toContain('local_ice');
  });

  it('counts a hard freeze up north, and names where', () => {
    const north: NorthDaily[] = [
      { name: 'Devils Lake, ND', dates: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'], tmin_c: [-5, -12, -15, -14] },
      { name: 'Cheyenne Bottoms, KS', dates: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'], tmin_c: [0, 1, -2, 2] },
    ];
    const [day] = run(series(() => mild), north);
    const f = day.factors.find((x) => x.key === 'north_freeze')!;
    expect(f.points).toBe(1.5);
    expect(f.text).toContain('Devils Lake');
    expect(f.text).not.toContain('Cheyenne');
  });

  it('scores rain: light helps, heavy hurts', () => {
    const light = run(series((h) => ({ ...mild, mm: h % 6 === 0 ? 0.3 : 0 })))[0];
    expect(light.factors.map((f) => f.key)).toContain('precip_light');
    const heavy = run(series(() => ({ ...mild, mm: 2 })))[0];
    expect(heavy.factors.map((f) => f.key)).toContain('precip_heavy');
  });

  it('stops where the forecast runs out', () => {
    const hourly = series(() => mild);
    const short = { ...hourly, time: hourly.time.slice(0, 24 * 6) };
    for (const k of ['temp_c', 'wind_speed_ms', 'wind_dir_deg', 'pressure_hpa', 'cloud_pct', 'precip_mm'] as const) {
      short[k] = hourly[k].slice(0, 24 * 6);
    }
    expect(run(short).map((d) => d.date)).toEqual(['2026-12-04', '2026-12-05', '2026-12-06']);
  });

  it('lets a settings file change weights, ignoring typos and wrong types', () => {
    const merged = mergeConfig({ coldFront: { points: 3 }, fullMoon: { enabled: true }, bogus: 1, wind: { goodPoints: 'lots' } } as never);
    expect(merged.coldFront.points).toBe(3);
    expect(merged.coldFront.minTempDropF).toBe(10);
    expect(merged.fullMoon.enabled).toBe(true);
    expect(merged.wind.goodPoints).toBe(1);
    expect('bogus' in merged).toBe(false);
  });

  it('matches blinds to the wind', () => {
    expect(blindFit(320, ['N', 'NW'])).toBe('good'); // 320° is NW
    expect(blindFit(0, ['NW'])).toBe('ok');           // N is next to NW
    expect(blindFit(180, ['N', 'NW'])).toBeNull();
    expect(blindFit(null, ['N'])).toBeNull();
    expect(blindFit(90, [])).toBeNull();
  });
});

// The moon changes by date, so most deer/fish tests switch it off and test it
// on its own.
const noMoon = mergeConfig({ deer: { moon: { enabled: false } }, fish: { solunar: { enabled: false } } });
const deer = (hourly: HourlyWeather, config = noMoon, firstDay = '2026-12-04') =>
  predictDeerDays({ lat: LAT, lon: LON, timezone: TZ, hourly, firstDay, days: 5 }, config);
const fish = (hourly: HourlyWeather, config = noMoon, firstDay = '2026-12-04') =>
  predictFishDays({ lat: LAT, lon: LON, timezone: TZ, hourly, firstDay, days: 5 }, config);

describe('deer forecast engine', () => {
  it('knows the Oklahoma rut calendar', () => {
    expect(rutPhase('2026-10-10', cfg)).toBeNull();
    expect(rutPhase('2026-10-25', cfg)).toBe('seeking');
    expect(rutPhase('2026-11-08', cfg)).toBe('chasing');
    expect(rutPhase('2026-11-15', cfg)).toBe('peak'); // ODWC: peak breeding around Nov 15
    expect(rutPhase('2026-11-30', cfg)).toBe('post');
    expect(rutPhase('2026-12-13', cfg)).toBe('second');
    expect(rutPhase('2027-01-10', cfg)).toBeNull();
  });

  it('gives an ordinary post-rut day the base score, with legal hours to 30 min after sunset', () => {
    const [day] = deer(series(() => mild));
    expect(day.score).toBe(5);
    expect(day.factors).toEqual([]);
    expect(Date.parse(day.shooting!.end) - Date.parse(day.sunset)).toBe(30 * 60_000);
    expect(day.windows.map((w) => [w.key, w.score])).toEqual([['morning', 5.5], ['midday', 3.5], ['evening', 5.5]]);
    expect(day.summary.evening_wind_from).toBe('S');
  });

  it('adds the second rut and keeps midday open in the rut', () => {
    const day = deer(series(() => mild), noMoon, '2026-12-06')[0];
    expect(day.factors.map((f) => f.key)).toEqual(['rut_second']);
    expect(day.score).toBe(5.5);
  });

  it('likes a front passing and dislikes a warm spell', () => {
    const front = series((h) => {
      const passed = h >= DEC5 - 3;
      const hpa = passed ? 1006 + Math.min(14, (h - (DEC5 - 3)) * 0.8) : 1016 - Math.max(0, h - (DEC5 - 30)) * 0.35;
      return passed ? { tempF: 30, mph: 12, dir: 320, hpa, cloud: 60 } : { tempF: 58, mph: 10, dir: 190, hpa, cloud: 50 };
    });
    const cold = deer(front).find((d) => d.date === '2026-12-05')!;
    expect(cold.factors.map((f) => f.key)).toEqual(expect.arrayContaining(['front_passed', 'temp_drop']));
    expect(cold.score).toBeGreaterThanOrEqual(7);

    const warm = deer(series((h) => ({ ...mild, tempF: h >= DEC5 ? 78 : 50 }))).find((d) => d.date === '2026-12-05')!;
    expect(warm.factors.find((f) => f.key === 'warm_spell')?.text).toMatch(/high 78°F/);
    expect(warm.score).toBe(4);
  });

  it('marks strong wind and a downpour', () => {
    const [day] = deer(series(() => ({ ...mild, mph: 25, mm: 2 })));
    expect(day.factors.map((f) => f.key).sort()).toEqual(['precip_heavy', 'wind_strong']);
  });

  it('can count the moon, at low weight', () => {
    const days = deer(series(() => mild), cfg);
    const moonPts = days.flatMap((d) => d.factors).filter((f) => ['moon_transit', 'bright_moon'].includes(f.key));
    for (const f of moonPts) expect(Math.abs(f.points)).toBeLessThanOrEqual(0.25);
    expect(days[0].summary.moon_pct).toBeGreaterThanOrEqual(0);
  });
});

describe('fish forecast engine', () => {
  it('estimates water temperature and scores by it', () => {
    const prime = fish(series(() => ({ ...mild, tempF: 62 })))[0];
    expect(prime.summary.water_f).toBe(62);
    expect(prime.factors[0]).toMatchObject({ key: 'water_prime', points: 1.5 });
    expect(prime.shooting).toBeUndefined();
    expect(prime.notes![0]).toMatch(/^Crappie: spawning/);

    const cold = fish(series(() => ({ ...mild, tempF: 38 })))[0];
    expect(cold.factors[0]).toMatchObject({ key: 'water_cold', points: -1.5 });
    // Cold water: the warm middle of the day is the best window.
    const best = [...cold.windows].sort((a, b) => b.score - a.score)[0];
    expect(best.key).toBe('midday');
  });

  it('sees warming water', () => {
    // 45°F for days, then 70°F from Dec 5 (local).
    const day = fish(series((h) => ({ ...mild, tempF: h >= DEC5 ? 70 : 45 })), noMoon, '2026-12-08')[0];
    expect(day.factors.map((f) => f.key)).toContain('water_warming');
  });

  it('likes falling pressure before a front, not the bluebird day after', () => {
    const falling = fish(series((h) => ({ ...mild, tempF: 62, hpa: 1018 - Math.max(0, h - DEC5) * 0.3 }))).find((d) => d.date === '2026-12-05')!;
    expect(falling.factors.map((f) => f.key)).toContain('pre_front');

    const after = fish(series((h) => ({ ...mild, tempF: 62, cloud: 5, hpa: Math.min(1028, 1010 + Math.max(0, h - (DEC5 - 30)) * 0.5) })))
      .find((d) => d.date === '2026-12-05')!;
    expect(after.factors.map((f) => f.key)).toContain('post_front');
  });

  it('lists solunar periods: two majors, minors when the moon rises or sets', () => {
    const days = fish(series(() => mild), cfg);
    for (const d of days) {
      const majors = d.solunar!.filter((p) => p.kind === 'major');
      expect(majors).toHaveLength(2);
      for (const p of majors) expect(Date.parse(p.end) - Date.parse(p.start)).toBe(2 * 3600_000);
      // Moon overhead and underfoot are about 12 h 25 min apart.
      const gap = Math.abs(Date.parse(majors[1].start) - Date.parse(majors[0].start)) / 3600_000;
      expect(gap).toBeGreaterThan(11.5);
      expect(gap).toBeLessThan(13.5);
    }
  });
});

describe('acres on the phone', () => {
  it('matches PostGIS closely', async () => {
    const { boundaryAcres } = await import('@ok-hunt/shared');
    // The square from api.test.ts. PostGIS (on the WGS84 spheroid) says 246.8 acres.
    const sq = { type: 'Polygon' as const, coordinates: [[[-97.06, 36.12], [-97.05, 36.12], [-97.05, 36.13], [-97.06, 36.13], [-97.06, 36.12]] as [number, number][]] };
    const acres = boundaryAcres(sq);
    expect(Math.abs(acres - 246.8) / 246.8).toBeLessThan(0.005); // within half a percent
  });
});

// ------------------------------------------------------------------ learning from hunt logs
import { applyLearning, learnModel, outcomeScore, type DayForecast, type LearningSample } from '@ok-hunt/shared';

describe('learning from hunt logs', () => {
  const none = { flight_first_light: null, flight_mid_morning: null, flight_afternoon: null, ducks_seen: null };

  it('turns a log into a 1-10 outcome, first light counting double', () => {
    expect(outcomeScore(none, cfg)).toBeNull();
    expect(outcomeScore({ ...none, flight_first_light: 'high' }, cfg)).toBe(9);
    // (9*2 + 1*1) / 3
    expect(outcomeScore({ ...none, flight_first_light: 'high', flight_afternoon: 'none' }, cfg)).toBe(6.3);
    expect(outcomeScore({ ...none, ducks_seen: 0 }, cfg)).toBe(1);
    expect(outcomeScore({ ...none, ducks_seen: 150 }, cfg)).toBe(10);
    expect(outcomeScore({ ...none, ducks_seen: 1000 }, cfg)).toBe(10);
  });

  const sample = (outcome: number, factors: string[] = [], predicted = 5): LearningSample => ({ date: '2026-12-01', predicted, factors, outcome });

  it('barely moves on a couple of hunts, more on a season of them', () => {
    // Every hunt 3 points better than forecast.
    expect(learnModel([sample(8), sample(8)], cfg).overall).toBe(0.6); // 6 / (2 + 8)
    expect(learnModel(Array.from({ length: 32 }, () => sample(8)), cfg).overall).toBe(2); // 96/40 = 2.4, capped at 2
  });

  it('learns which conditions this place responds to', () => {
    // North-wind days beat the forecast by 3; other days are spot on.
    const samples = [
      ...Array.from({ length: 6 }, () => sample(8, ['north_wind'])),
      ...Array.from({ length: 6 }, () => sample(5, ['bluebird'])),
    ];
    const m = learnModel(samples, cfg);
    expect(m.overall).toBe(0.9); // 18 / (12 + 8)
    const north = m.factors.find((f) => f.key === 'north_wind')!;
    const blue = m.factors.find((f) => f.key === 'bluebird')!;
    expect(north.adjust).toBeGreaterThan(0.5);
    expect(blue.adjust).toBeLessThan(-0.2);
    expect(north.hunts).toBe(6);
  });

  it('ignores a factor seen on too few hunts, and can be switched off', () => {
    expect(learnModel([sample(9, ['cold_front']), sample(9, ['cold_front'])], cfg).factors).toEqual([]);
    const off = { ...cfg, learning: { ...cfg.learning, enabled: false } };
    expect(learnModel([sample(9)], off)).toEqual({ hunts: 1, overall: 0, factors: [] });
  });

  it('adds a "your hunt logs" reason and re-scores the day', () => {
    const day = {
      date: '2026-12-12', score: 7, label: 'Good', factors: [{ key: 'north_wind', points: 1, text: '' }],
      windows: [{ key: 'morning', label: 'Morning flight', start: '', end: '', score: 7.5, rating: 'Good' }],
    } as unknown as DayForecast;
    const [out] = applyLearning([day], { hunts: 14, overall: 0.4, factors: [{ key: 'north_wind', adjust: 0.8, hunts: 9 }] }, cfg);
    expect(out.base_score).toBe(7);
    expect(out.score).toBe(8.2);
    expect(out.label).toBe('Great');
    expect(out.windows[0].score).toBe(8.7);
    const f = out.factors.at(-1)!;
    expect(f).toMatchObject({ key: 'your_logs', points: 1.2 });
    expect(f.text).toBe('Your hunt logs (14 hunts): your hunts run better than forecast overall (+0.4); north winds beat the forecast here (+0.8, 9 hunts).');
    // No logs: nothing changes.
    expect(applyLearning([day], { hunts: 0, overall: 0, factors: [] }, cfg)[0]).toEqual({ ...day, base_score: 7 });
  });
});
