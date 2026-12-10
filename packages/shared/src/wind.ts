// Wind on the map (Milestone 9): hourly wind for a property, and "scent
// cones": the area downwind of a stand where your scent drifts.
//
// THE CONE, and why it's this shape
//   Scent rides the wind away from you, spreading as it goes. Downwind is the
//   direction the wind blows TOWARD (a north wind carries your scent south).
//   - Stronger wind = a longer, narrower cone: scent is carried further and
//     doesn't wander much.
//   - Light wind = a short, wide cone: scent drifts slowly and swirls.
//   - Nearly calm = a circle: scent pools around you and goes any way the
//     air moves. Thermals (air sinking downhill at dawn and dusk, rising
//     during the day) matter most then, and the weather forecast can't see
//     them.
//   The numbers are a picture, not a measurement: real scent can carry much
//   further. The point is which side of the stand is "hot".
import { blindFit } from './predictor/engine';
import { addDays, HOUR, localDate, sunTimes } from './predictor/hours';
import type { CompassPoint } from './compass';
import type { Position } from './geo';

/** One hour of wind, as GET /api/wind returns it. */
export interface WindHour {
  /** Start of the hour, ISO (UTC). */
  time: string;
  /** Direction the wind blows FROM, degrees (0 = north). */
  deg: number;
  mph: number;
}

/** What GET /api/wind returns. */
export interface WindForecast {
  property_id: string;
  /** When the weather it comes from was downloaded. */
  fetched_at: string;
  hours: WindHour[];
}

export const SCENT_CONE = {
  /** Below this, draw a circle: scent goes every way. */
  calmBelowMph: 3,
  calmRadiusM: 90,
  /** Length: base + per mph, capped. */
  baseLengthM: 120,
  lengthPerMphM: 25,
  maxLengthM: 500,
  /** Half the cone's opening angle: wide in light wind, narrow in strong. */
  maxHalfAngleDeg: 45,
  minHalfAngleDeg: 15,
  halfAngleLossPerMph: 2,
};

const EARTH_RADIUS_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** The point `distanceM` away from `from` in direction `bearingDeg`. */
export function destination(from: Position, bearingDeg: number, distanceM: number): Position {
  const [lng, lat] = from;
  const d = distanceM / EARTH_RADIUS_M;
  const b = rad(bearingDeg);
  const lat1 = rad(lat);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng2 = rad(lng) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [Math.round(deg(lng2) * 1e7) / 1e7, Math.round(deg(lat2) * 1e7) / 1e7];
}

/** Direction the wind blows TOWARD (where scent goes). */
export const downwind = (fromDeg: number) => (fromDeg + 180) % 360;

/** The scent cone of a spot, as a closed polygon ring. */
export function scentCone(origin: Position, windFromDeg: number, mph: number): Position[] {
  const C = SCENT_CONE;
  if (mph < C.calmBelowMph) {
    const ring = Array.from({ length: 24 }, (_, i) => destination(origin, i * 15, C.calmRadiusM));
    return [...ring, ring[0]];
  }
  const length = Math.min(C.maxLengthM, C.baseLengthM + mph * C.lengthPerMphM);
  const half = Math.max(C.minHalfAngleDeg, C.maxHalfAngleDeg - mph * C.halfAngleLossPerMph);
  const toward = downwind(windFromDeg);
  const arc: Position[] = [];
  for (let i = 0; i <= 8; i++) arc.push(destination(origin, toward - half + (i * 2 * half) / 8, length));
  return [origin, ...arc, origin];
}

/** How a stand suits a wind: its "good wind" marking, or 'unmarked'. */
export type WindFitLabel = 'good' | 'ok' | 'bad' | 'unmarked';
export function windFit(windFromDeg: number, goodWinds: CompassPoint[]): WindFitLabel {
  if (!goodWinds.length) return 'unmarked';
  return blindFit(windFromDeg, goodWinds) ?? 'bad';
}

/** Hours from `fromMs` on (the hour containing it first), at most `limit`. */
export function upcomingHours(hours: WindHour[], fromMs: number, limit = 48): WindHour[] {
  const startOfHour = fromMs - (fromMs % 3_600_000);
  return hours.filter((h) => Date.parse(h.time) >= startOfHour).slice(0, limit);
}

/** The hour nearest to a time, or null if none is within 90 minutes. */
export function windAt(hours: WindHour[], t: number): WindHour | null {
  let best: WindHour | null = null;
  let gap = Infinity;
  for (const h of hours) {
    const g = Math.abs(Date.parse(h.time) - t);
    if (g < gap) { best = h; gap = g; }
  }
  return gap <= 90 * 60_000 ? best : null;
}

/**
 * A grid of points over a bounding box, for drawing wind arrows: about
 * `across` arrows across the wider side, with a margin around the edge.
 */
export function arrowGrid(bbox: [number, number, number, number], across = 5): Position[] {
  const [w, s, e, n] = bbox;
  const midLat = rad((s + n) / 2);
  const width = (e - w) * Math.cos(midLat);
  const height = n - s;
  const step = Math.max(width, height, 0.002) / across;
  const stepLng = step / Math.cos(midLat);
  const pts: Position[] = [];
  for (let lat = s - step / 2; lat <= n + step / 2 + 1e-9; lat += step) {
    for (let lng = w - stepLng / 2; lng <= e + stepLng / 2 + 1e-9; lng += stepLng) pts.push([lng, lat]);
  }
  return pts;
}

/** One sit (morning or evening) at a stand: when, and the wind then. */
export interface StandSit {
  kind: 'morning' | 'evening';
  /** YYYY-MM-DD, in the property's time zone. */
  date: string;
  /** The hour whose wind counts (ms). */
  t: number;
  wind: WindHour | null;
}

/**
 * The morning and evening sits for the next `days` days, starting today,
 * with the wind for each: the hour starting about an hour after sunrise (when deer are moving back
 * to bed and thermals still sink) and an hour before sunset. Sits already
 * over are skipped.
 */
export function standSits(hours: WindHour[], at: Position, timezone: string, now: number, days = 2): StandSit[] {
  const sits: StandSit[] = [];
  const today = localDate(now, timezone);
  for (let i = 0; i <= days && sits.length < days * 2; i++) {
    const date = addDays(today, i);
    const { sunrise, sunset } = sunTimes(date, at[1], at[0]);
    for (const [kind, exact] of [['morning', sunrise + HOUR], ['evening', sunset - HOUR]] as const) {
      const t = exact - (exact % HOUR); // the start of that hour, like the forecast's hours
      if (t < now - HOUR || sits.length >= days * 2) continue;
      sits.push({ kind, date, t, wind: windAt(hours, t) });
    }
  }
  return sits;
}
