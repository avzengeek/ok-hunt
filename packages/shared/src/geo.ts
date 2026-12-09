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
