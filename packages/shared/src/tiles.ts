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

/**
 * Where the server's tile proxy (/api/tiles/:source/:z/:x/:y) gets each source.
 *
 * URL placeholders the server fills in:
 *   {z} {x} {y}  standard web-map tile numbers (ArcGIS tile URLs use z/y/x order!)
 *   {bbox}       the tile's corners in Web Mercator meters (EPSG:3857), for
 *                services that draw an image for any box (WMS, ArcGIS "export")
 *
 * diskCache: keep tiles on the server's disk forever (only for sources whose
 * terms allow it). Otherwise tiles are just passed through, never stored.
 */
export interface UpstreamTiles {
  url: string;
  diskCache: boolean;
}

export const UPSTREAM_TILES: Record<string, UpstreamTiles> = {
  'usgs-imagery': {
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    diskCache: true,
  },
  'usgs-topo': {
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    diskCache: true,
  },
  // Oklahoma statewide tax parcels (OKMAPS). The state offers this layer
  // "for view only access ... through the OGC WMS web service" — no download.
  // So we pass images through without saving them, and it's online-only.
  // (We proxy it at all because the service doesn't send the CORS header
  // browsers need to load it directly into a map.)
  'ok-parcels': {
    url:
      'https://okmaps.org/geoserver/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap' +
      '&LAYERS=ogi_wms:current_statewide_parcels&STYLES=&SRS=EPSG:3857&BBOX={bbox}' +
      '&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=true',
    diskCache: false,
  },
  // Section / township lines from the BLM Public Land Survey System. Public
  // domain, so caching (and later offline download) is fine.
  plss: {
    url:
      'https://gis.blm.gov/arcgis/rest/services/Cadastral/BLM_Natl_PLSS_CadNSDI/MapServer/export' +
      '?bbox={bbox}&bboxSR=3857&imageSR=3857&size=512,512&format=png32&transparent=true&f=image',
    diskCache: true,
  },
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
    label: 'Topo',
    url: '/api/tiles/usgs-topo/{z}/{x}/{y}',
    maxzoom: 16,
    attribution: USGS_ATTRIBUTION,
    offline: true,
  },
  {
    id: 'opentopomap',
    label: 'Topo 2 (online only)',
    url: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
    maxzoom: 17,
    attribution:
      'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors, SRTM | Style © <a href="https://opentopomap.org" target="_blank" rel="noreferrer">OpenTopoMap</a> (CC-BY-SA)',
    offline: false,
  },
];

// ---------------------------------------------------------------- overlays
// Transparent layers drawn on top of the base map, each switched on/off on its
// own. Their tiles are 512 px so labels (owner names, section numbers) are
// drawn at a readable size.

export interface OverlaySource {
  id: string;
  label: string;
  /** One line shown under the switch. */
  description: string;
  url: string;
  /** Hidden below this map zoom (too much detail / too many requests). */
  minzoom: number;
  /** Highest tile zoom worth fetching; beyond it tiles are enlarged. */
  maxzoom: number;
  attribution: string;
  offline: boolean;
}

export const OVERLAY_SOURCES: OverlaySource[] = [
  {
    id: 'ok-parcels',
    label: 'Property lines',
    description:
      'Oklahoma county tax parcels with owner names (state snapshot, Oct 2026). Approximate, not a survey — always confirm boundaries and permission with the landowner. Online only.',
    url: '/api/tiles/ok-parcels/{z}/{x}/{y}',
    minzoom: 13,
    maxzoom: 17,
    attribution:
      'Parcels: <a href="https://okmaps.org" target="_blank" rel="noreferrer">OKMAPS</a> (OK OGI / Property Records Preservation), not a survey',
    offline: false,
  },
  {
    id: 'plss',
    label: 'Section lines',
    description: 'Public Land Survey sections and township/range labels (BLM), e.g. "Sec 16, 3S 17W".',
    url: '/api/tiles/plss/{z}/{x}/{y}',
    minzoom: 11,
    maxzoom: 15,
    attribution: 'Section lines: <a href="https://www.blm.gov" target="_blank" rel="noreferrer">BLM</a> PLSS CadNSDI',
    offline: true,
  },
];

