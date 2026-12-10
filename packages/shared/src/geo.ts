// Minimal GeoJSON geometry types. We only store three kinds of shapes:
// points (pins), polygons (property boundaries) and later lines (GPS tracks).
// Coordinates are always [longitude, latitude] — GeoJSON's order, which trips
// everyone up at least once.

export type Position = [number, number];

export interface PointGeometry {
  type: 'Point';
  coordinates: Position;
}

export interface PolygonGeometry {
  type: 'Polygon';
  coordinates: Position[][];
}

export interface MultiPolygonGeometry {
  type: 'MultiPolygon';
  coordinates: Position[][][];
}

export type BoundaryGeometry = PolygonGeometry | MultiPolygonGeometry;

// ---- Area on the phone (for offline use) ----
// The server computes acres with PostGIS; this gives nearly the same answer
// (within about half a percent) on the phone, so a boundary drawn with no
// signal still shows its size. Spherical-Earth formula, the same one used by
// common map libraries (Chamberlain & Duquette, "Some algorithms for polygons
// on a sphere").
const EARTH_RADIUS_M = 6378137;
const SQ_M_PER_ACRE = 4046.8564224;

function ringAreaM2(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[i + 1];
    sum += ((lon2 - lon1) * Math.PI) / 180 * (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180));
  }
  return Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/** Acres inside a Polygon or MultiPolygon (holes subtracted), 1 decimal. */
export function boundaryAcres(b: BoundaryGeometry): number {
  const polygons = b.type === 'Polygon' ? [b.coordinates] : b.coordinates;
  let m2 = 0;
  for (const rings of polygons) {
    rings.forEach((ring, i) => (m2 += i === 0 ? ringAreaM2(ring) : -ringAreaM2(ring)));
  }
  return Math.round((m2 / SQ_M_PER_ACRE) * 10) / 10;
}

/**
 * Distance in meters between two [lng, lat] points along the earth's surface
 * (the "haversine" formula). Close enough to PostGIS for anything on a ranch.
 */
export function distanceM(a: readonly number[], b: readonly number[]): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Length in meters of a line through the given points. */
export function lineLengthM(points: readonly (readonly number[])[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1], points[i]);
  return total;
}
