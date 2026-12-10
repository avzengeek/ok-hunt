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

// ---- Boundary pieces ----
// A property's boundary can be several separate pieces (fields that don't
// touch). GeoJSON calls one piece a Polygon and several a MultiPolygon; the
// database always stores a MultiPolygon. These helpers let the app think in
// "pieces" without caring which of the two it has.

/** The boundary as a list of pieces; each piece is [outer ring, ...holes]. */
export function boundaryPieces(b: BoundaryGeometry | null): Position[][][] {
  if (!b) return [];
  return b.type === 'Polygon' ? [b.coordinates] : b.coordinates;
}

/** The boundary with one more piece (a closed ring) added. */
export function addBoundaryPiece(b: BoundaryGeometry | null, ring: Position[]): BoundaryGeometry {
  const pieces = boundaryPieces(b);
  return pieces.length
    ? { type: 'MultiPolygon', coordinates: [...pieces, [ring]] }
    : { type: 'Polygon', coordinates: [ring] };
}

/** The boundary without piece number `index` (0-based); null when none are left. */
export function removeBoundaryPiece(b: BoundaryGeometry | null, index: number): BoundaryGeometry | null {
  const pieces = boundaryPieces(b).filter((_, i) => i !== index);
  if (!pieces.length) return null;
  return pieces.length === 1 ? { type: 'Polygon', coordinates: pieces[0] } : { type: 'MultiPolygon', coordinates: pieces };
}

/** A rough middle of a piece (average of its outer corners); fine for labels. */
function pieceMiddle(piece: Position[][]): Position {
  const ring = piece[0].slice(0, -1); // the last corner repeats the first
  return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
}

const DIRECTIONS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

/**
 * A name for each piece that says where it is, so people can tell them
 * apart: the biggest is "Main piece", the others "Piece 0.4 mi east".
 */
export function pieceNames(b: BoundaryGeometry | null): string[] {
  const pieces = boundaryPieces(b);
  if (pieces.length < 2) return pieces.map(() => 'Main piece');
  const acres = pieces.map(pieceAcres);
  const main = acres.indexOf(Math.max(...acres));
  const [mx, my] = pieceMiddle(pieces[main]);
  return pieces.map((piece, i) => {
    if (i === main) return 'Main piece';
    const [x, y] = pieceMiddle(piece);
    // East-west degrees shrink toward the poles, hence the cosine.
    const angle = Math.atan2((x - mx) * Math.cos((my * Math.PI) / 180), y - my); // 0 = north, clockwise
    const dir = DIRECTIONS[Math.round(((angle * 180) / Math.PI + 360) / 45) % 8];
    const miles = distanceM([mx, my], [x, y]) / 1609.344;
    return `Piece ${miles < 0.1 ? 'next to it' : `${miles.toFixed(1)} mi`} ${dir}`.replace('next to it ' + dir, `just ${dir}`);
  });
}

/** Acres of one piece. */
export function pieceAcres(piece: Position[][]): number {
  return boundaryAcres({ type: 'Polygon', coordinates: piece });
}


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
