// Base map tile sources. See docs/data-sources.md for licenses.
//
// "proxied" sources are fetched through our own server (/api/tiles/...), which
// keeps a disk cache. That means USGS is asked for each tile only once, and the
// phones can later download a whole property for offline use from our server.
//
// OpenTopoMap is NOT proxied or bulk-downloaded: its tile usage policy asks
// apps not to mass-download tiles, so it is an online-only option.

export interface TileSource {
  id: string;
  label: string;
  /** URL template the map uses. {z}/{x}/{y} are filled in by MapLibre. */
  url: string;
  /** Highest zoom the source actually has; the map stretches tiles beyond it. */
  maxzoom: number;
  attribution: string;
  /** Can tiles be cached on the phone for offline use? */
  offline: boolean;
}

/** Upstream URLs used by the server's tile proxy. Note ArcGIS uses z/y/x order. */
export const UPSTREAM_TILE_URLS: Record<string, string> = {
  'usgs-imagery':
    'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
  'usgs-topo':
    'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
};

const USGS_ATTRIBUTION =
  'Imagery & topo: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noreferrer">USGS The National Map</a>';

export const TILE_SOURCES: TileSource[] = [
  {
    id: 'usgs-imagery',
    label: 'Satellite',
    url: '/api/tiles/usgs-imagery/{z}/{x}/{y}',
    maxzoom: 16,
    attribution: USGS_ATTRIBUTION,
    offline: true,
  },
  {
    id: 'usgs-topo',
    label: 'Topo (USGS)',
    url: '/api/tiles/usgs-topo/{z}/{x}/{y}',
    maxzoom: 16,
    attribution: USGS_ATTRIBUTION,
    offline: true,
  },
  {
    id: 'opentopomap',
    label: 'Topo (OpenTopoMap, online only)',
    url: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
    maxzoom: 17,
    attribution:
      'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors, SRTM | Style © <a href="https://opentopomap.org" target="_blank" rel="noreferrer">OpenTopoMap</a> (CC-BY-SA)',
    offline: false,
  },
];
