// Tests for the small field helpers in the shared package: a trail camera
// photo's date (exif.ts, using tiny hand-built JPEG headers) and which GPS
// fixes a track keeps (fieldwork.ts). No database needed.
import { describe, expect, it } from 'vitest';
import { distanceM, readExifDate, shouldKeepFix, zonedTimeToUtc, type TrackPoint } from '@ok-hunt/shared';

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
