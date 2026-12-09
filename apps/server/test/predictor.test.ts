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
    expect(Date.parse(day.sunrise) - Date.parse(day.shooting.start)).toBe(30 * 60_000);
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

describe('acres on the phone', () => {
  it('matches PostGIS closely', async () => {
    const { boundaryAcres } = await import('@ok-hunt/shared');
    // The square from api.test.ts. PostGIS (on the WGS84 spheroid) says 246.8 acres.
    const sq = { type: 'Polygon' as const, coordinates: [[[-97.06, 36.12], [-97.05, 36.12], [-97.05, 36.13], [-97.06, 36.13], [-97.06, 36.12]] as [number, number][]] };
    const acres = boundaryAcres(sq);
    expect(Math.abs(acres - 246.8) / 246.8).toBeLessThan(0.005); // within half a percent
  });
});
