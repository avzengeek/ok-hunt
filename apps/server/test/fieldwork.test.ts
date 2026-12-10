// Tests for the small field helpers in the shared package: a trail camera
// photo's date (exif.ts, using tiny hand-built JPEG headers) and which GPS
// fixes a track keeps (fieldwork.ts). No database needed.
import { describe, expect, it } from 'vitest';
import {
  arrowGrid, destination, distanceM, readExifDate, scentCone, shouldKeepFix, standSits, upcomingHours, windAt, windFit, zonedTimeToUtc,
  type Position, type TrackPoint, type WindHour,
} from '@ok-hunt/shared';

/**
 * A JPEG start (FF D8), an EXIF segment, then the start of the image data.
 * `withExifDir` puts the date in the Exif directory as DateTimeOriginal (what
 * cameras do); otherwise in IFD0 as DateTime (what some editors do).
 */
function fakeJpeg(date: string, { little = true, withExifDir = true } = {}) {
  const tiff: number[] = [];
  const u16 = (n: number) => (little ? [n & 255, n >> 8] : [n >> 8, n & 255]);
  const u32 = (n: number) => (little ? [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24] : [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
  const text = [...date].map((c) => c.charCodeAt(0)).concat(0); // 20 bytes
  // Layout: header (8) | IFD0 with 1 entry (18) | [Exif IFD with 1 entry (18)] | date
  const ifd0 = 8;
  const exifDir = ifd0 + 18;
  const dateAt = withExifDir ? exifDir + 18 : ifd0 + 18;
  tiff.push(...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(ifd0));
  if (withExifDir) {
    tiff.push(...u16(1), ...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifDir), ...u32(0));
    tiff.push(...u16(1), ...u16(0x9003), ...u16(2), ...u32(text.length), ...u32(dateAt), ...u32(0));
  } else {
    tiff.push(...u16(1), ...u16(0x0132), ...u16(2), ...u32(text.length), ...u32(dateAt), ...u32(0));
  }
  tiff.push(...text);
  const app1 = [...'Exif'].map((c) => c.charCodeAt(0)).concat(0, 0, ...tiff);
  const len = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xda, 0, 2]).buffer;
}

describe('readExifDate', () => {
  it('reads DateTimeOriginal (little-endian, like most cameras)', () => {
    expect(readExifDate(fakeJpeg('2026:11:28 06:42:13'))).toBe('2026-11-28T06:42:13');
  });

  it('reads DateTime from big-endian files', () => {
    expect(readExifDate(fakeJpeg('2025:01:02 18:05:00', { little: false, withExifDir: false }))).toBe('2025-01-02T18:05:00');
  });

  it('gives null for no date, an unset camera clock, or not a JPEG', () => {
    expect(readExifDate(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]).buffer)).toBeNull();
    expect(readExifDate(fakeJpeg('0000:00:00 00:00:00'))).toBeNull();
    expect(readExifDate(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBeNull();
  });

  it('does not crash on a cut-off file', () => {
    const whole = new Uint8Array(fakeJpeg('2026:11:28 06:42:13'));
    expect(readExifDate(whole.slice(0, 30).buffer)).toBeNull();
  });
});

describe('zonedTimeToUtc', () => {
  it('reads a camera time as Oklahoma time', () => {
    // CST is UTC-6 in winter, CDT is UTC-5 in summer.
    expect(zonedTimeToUtc('2026-11-28T06:42:13', 'America/Chicago')).toBe('2026-11-28T12:42:13.000Z');
    expect(zonedTimeToUtc('2026-07-04T06:00:00', 'America/Chicago')).toBe('2026-07-04T11:00:00.000Z');
  });

  it('is right on the day clocks change', () => {
    // 1 Nov 2026: clocks fall back at 2 am. 6 am is CST already.
    expect(zonedTimeToUtc('2026-11-01T06:00:00', 'America/Chicago')).toBe('2026-11-01T12:00:00.000Z');
    // 8 Mar 2026: clocks spring forward at 2 am. 6 am is CDT.
    expect(zonedTimeToUtc('2026-03-08T06:00:00', 'America/Chicago')).toBe('2026-03-08T11:00:00.000Z');
  });
});


describe('shouldKeepFix', () => {
  const a: TrackPoint = [-97.055, 36.12, 1000];
  // 0.0001° of latitude is about 11 m.
  const step = (dLat: number, dt: number): TrackPoint => [a[0], a[1] + dLat, a[2] + dt];

  it('keeps the first good fix, skips imprecise ones', () => {
    expect(shouldKeepFix(undefined, a, 10, distanceM)).toBe(true);
    expect(shouldKeepFix(undefined, a, 80, distanceM)).toBe(false);
    expect(shouldKeepFix(undefined, a, NaN, distanceM)).toBe(false);
  });

  it('skips fixes while standing still and keeps them once walking', () => {
    expect(shouldKeepFix(a, step(0.00003, 30), 5, distanceM)).toBe(false); // ~3 m
    expect(shouldKeepFix(a, step(0.0001, 10), 5, distanceM)).toBe(true);   // ~11 m
  });

  it('skips jumps no hunter could make', () => {
    expect(shouldKeepFix(a, step(0.01, 5), 5, distanceM)).toBe(false); // 1.1 km in 5 s
  });
});

describe('scent cones', () => {
  const stand: Position = [-97.055, 36.12];
  // Bearing from a to b, degrees.
  const bearing = (a: Position, b: Position) => {
    const r = Math.PI / 180;
    const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  };

  it('finds a point a set distance and direction away', () => {
    const p = destination(stand, 90, 300);
    expect(distanceM(stand, p)).toBeCloseTo(300, 0);
    expect(bearing(stand, p)).toBeCloseTo(90, 0);
  });

  it('points downwind: a NW wind carries scent to the SE', () => {
    const ring = scentCone(stand, 315, 10);
    expect(ring[0]).toEqual(stand);
    expect(ring.at(-1)).toEqual(stand);
    const tip = ring[5]; // the middle of the far arc
    expect(bearing(stand, tip)).toBeCloseTo(135, 0);
    expect(distanceM(stand, tip)).toBeCloseTo(370, 0); // 120 + 10 × 25
  });

  it('is long and narrow in strong wind, capped at 500 m', () => {
    const ring = scentCone(stand, 0, 30);
    expect(Math.abs(distanceM(stand, ring[5]) - 500)).toBeLessThan(2);
    expect(Math.abs(bearing(stand, ring[1]) - 180)).toBeCloseTo(15, 0);
  });

  it('is a circle when the air is nearly calm', () => {
    const ring = scentCone(stand, 200, 2);
    expect(ring).toHaveLength(25);
    for (const p of ring) expect(distanceM(stand, p)).toBeCloseTo(90, 0);
  });

  it("rates a stand's wind from its good winds", () => {
    expect(windFit(315, ['NW'])).toBe('good');
    expect(windFit(0, ['NW'])).toBe('ok');
    expect(windFit(135, ['NW'])).toBe('bad');
    expect(windFit(135, [])).toBe('unmarked');
  });

  it('picks hours from the slider start and the hour nearest a time', () => {
    const t0 = Date.parse('2026-12-10T12:00:00Z');
    const hours: WindHour[] = Array.from({ length: 6 }, (_, i) => ({ time: new Date(t0 + i * 3600_000).toISOString(), deg: i * 10, mph: 5 }));
    expect(upcomingHours(hours, t0 + 90 * 60_000, 2).map((h) => h.deg)).toEqual([10, 20]);
    expect(windAt(hours, t0 + 100 * 60_000)?.deg).toBe(20);
    expect(windAt(hours, t0 + 10 * 3600_000)).toBeNull();
  });

  it('spreads wind arrows over the property', () => {
    const pts = arrowGrid([-97.06, 36.11, -97.04, 36.13], 4);
    expect(pts.length).toBeGreaterThan(12);
    expect(pts.length).toBeLessThan(60);
  });
});

describe('stand sits', () => {
  it('gives the next morning and evening winds, skipping sits already over', () => {
    // 10 Dec 2026, 3 pm in Oklahoma (21:00 UTC): this morning is over.
    const now = Date.parse('2026-12-10T21:00:00Z');
    const hours: WindHour[] = Array.from({ length: 72 }, (_, i) => ({
      time: new Date(Date.parse('2026-12-10T12:00:00Z') + i * 3600_000).toISOString(), deg: 180, mph: 8,
    }));
    const sits = standSits(hours, [-97.055, 36.12], 'America/Chicago', now);
    expect(sits.map((s) => `${s.date} ${s.kind}`)).toEqual([
      '2026-12-10 evening', '2026-12-11 morning', '2026-12-11 evening', '2026-12-12 morning',
    ]);
    // Sunset is about 5:10 pm, so the evening sit's wind is about 4 pm.
    expect(new Date(sits[0].t).toISOString().slice(11, 13)).toBe('22');
    expect(sits[0].wind).toMatchObject({ deg: 180, mph: 8 });
  });
});
