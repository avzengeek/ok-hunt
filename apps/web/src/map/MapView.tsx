// The map. React owns the app state; this component mirrors that state into a
// MapLibre map, which manages its own canvas outside React. The pattern:
//   1. create the map once (useEffect with [])
//   2. separate effects push each piece of state (base layer, boundary,
//      pins, drawing) into the map when it changes.
import { useEffect, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  GeolocateControl,
  NavigationControl,
  ScaleControl,
  AttributionControl,
  type StyleSpecification,
  type GeoJSONSource,
  setWorkerUrl,
} from 'maplibre-gl';
// MapLibre does its heavy lifting (decoding tiles) in a background "web
// worker" loaded from a separate file. Bundlers like Vite move files around,
// so we import the worker's final URL (?url) and tell MapLibre where it is.
// Without this the map never finishes loading.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type * as GeoJSON from 'geojson';
import {
  OVERLAY_SOURCES,
  TILE_SOURCES,
  pinTypeInfo,
  type BoundaryGeometry,
  type Pin,
  type Position,
} from '@ok-hunt/shared';

interface Props {
  baseLayerId: string;
  /** Ids of the overlays (property lines, section lines) that are switched on. */
  overlayIds: string[];
  boundary: BoundaryGeometry | null;
  pins: Pin[];
  /** Corners of a boundary being drawn, or null when not drawing. */
  draft: Position[] | null;
  selectedPinId: string | null;
  onPinClick: (pin: Pin) => void;
  onMapClick: (lngLat: Position) => void;
  onReady: (map: MapLibreMap) => void;
  /** Called whenever the blue-dot tracker gets a new GPS fix. */
  onUserPosition?: (position: Position, timestamp: number) => void;
}

// Oklahoma, roughly. Used until a property is selected.
setWorkerUrl(maplibreWorkerUrl);

const DEFAULT_CENTER: Position = [-97.5, 35.5];

// The teardrop is a 40px square rotated 45°, so its tip pokes ~8px below the
// element's box. Shift the marker up by that much so the tip marks the spot.
const TIP_OFFSET: [number, number] = [0, 8];

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** Build the map style: one raster source per base layer, plus our overlays. */
function buildStyle(baseLayerId: string, overlayIds: string[]): StyleSpecification {
  const sources: StyleSpecification['sources'] = {};
  for (const s of TILE_SOURCES) {
    sources[s.id] = {
      type: 'raster',
      tiles: [s.url],
      tileSize: 256,
      // Past maxzoom, MapLibre stretches the last real tiles instead of
      // asking the server for tiles that don't exist.
      maxzoom: s.maxzoom,
      attribution: s.attribution,
    };
  }
  for (const o of OVERLAY_SOURCES) {
    sources[o.id] = {
      type: 'raster',
      tiles: [o.url],
      // 512 px tiles: MapLibre asks for tiles one zoom level lower than the
      // map's zoom, hence minzoom - 1.
      tileSize: 512,
      minzoom: o.minzoom - 1,
      maxzoom: o.maxzoom,
      attribution: o.attribution,
    };
  }
  sources.boundary = { type: 'geojson', data: EMPTY };
  sources.draft = { type: 'geojson', data: EMPTY };

  return {
    version: 8,
    sources,
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#1b1f1b' } },
      ...TILE_SOURCES.map((s) => ({
        id: s.id,
        type: 'raster' as const,
        source: s.id,
        layout: { visibility: s.id === baseLayerId ? ('visible' as const) : ('none' as const) },
      })),
      // Overlays sit above the base map but below our own boundary and pins.
      ...OVERLAY_SOURCES.map((o) => ({
        id: o.id,
        type: 'raster' as const,
        source: o.id,
        minzoom: o.minzoom,
        layout: { visibility: overlayIds.includes(o.id) ? ('visible' as const) : ('none' as const) },
      })),
      // Property boundary: faint fill + bright blaze-orange outline that reads
      // well over both green imagery and pale topo maps.
      { id: 'boundary-fill', type: 'fill', source: 'boundary', paint: { 'fill-color': '#ff7a1a', 'fill-opacity': 0.08 } },
      { id: 'boundary-casing', type: 'line', source: 'boundary', paint: { 'line-color': '#000', 'line-width': 6, 'line-opacity': 0.5 } },
      { id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#ff7a1a', 'line-width': 3 } },
      // Boundary being drawn.
      { id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#ffd400', 'fill-opacity': 0.15 } },
      { id: 'draft-line', type: 'line', source: 'draft', filter: ['!=', '$type', 'Point'], paint: { 'line-color': '#ffd400', 'line-width': 3, 'line-dasharray': [2, 1] } },
      { id: 'draft-points', type: 'circle', source: 'draft', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 7, 'circle-color': '#ffd400', 'circle-stroke-color': '#000', 'circle-stroke-width': 2 } },
    ],
  };
}

/** Turn the list of drawn corners into features: points + line + polygon. */
function draftFeatures(points: Position[]): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = points.map((p) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: p },
  }));
  if (points.length >= 2) {
    features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [...points, points[0]] } });
  }
  if (points.length >= 3) {
    features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...points, points[0]]] } });
  }
  return { type: 'FeatureCollection', features };
}

export function MapView(props: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, Marker>());
  const [loaded, setLoaded] = useState(false);

  // Callbacks change every render; keep the latest in a ref so map event
  // handlers registered once still call the current version.
  const propsRef = useRef(props);
  propsRef.current = props;

  // 1. Create the map once.
  useEffect(() => {
    const map = new MapLibreMap({
      container: containerRef.current!,
      style: buildStyle(propsRef.current.baseLayerId, propsRef.current.overlayIds),
      center: DEFAULT_CENTER,
      zoom: 6,
      maxZoom: 19,
      attributionControl: false,
    });
    map.addControl(new AttributionControl({ compact: true }), 'bottom-left');
    map.addControl(new NavigationControl({ visualizePitch: false }), 'top-right');
    // Shows the blue "you are here" dot. Browsers only allow GPS on https://
    // (or localhost) — one reason we use Tailscale's HTTPS.
    const geolocate = new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true });
    geolocate.on('geolocate', (pos) =>
      propsRef.current.onUserPosition?.([pos.coords.longitude, pos.coords.latitude], pos.timestamp),
    );
    map.addControl(geolocate, 'top-right');
    map.addControl(new ScaleControl({ unit: 'imperial', maxWidth: 120 }), 'bottom-right');

    map.on('click', (e) => propsRef.current.onMapClick([e.lngLat.lng, e.lngLat.lat]));
    map.on('load', () => {
      // The credits box starts open on wide screens and would cover the map;
      // start it collapsed. Tapping the ⓘ button opens it.
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
      setLoaded(true);
      propsRef.current.onReady(map);
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // 2a. Switch base layer by toggling layer visibility.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    for (const s of TILE_SOURCES) {
      map.setLayoutProperty(s.id, 'visibility', s.id === props.baseLayerId ? 'visible' : 'none');
    }
  }, [props.baseLayerId, loaded]);

  // 2a'. Switch overlays on/off.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    for (const o of OVERLAY_SOURCES) {
      map.setLayoutProperty(o.id, 'visibility', props.overlayIds.includes(o.id) ? 'visible' : 'none');
    }
  }, [props.overlayIds, loaded]);

  // 2b. Property boundary.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    const src = map.getSource('boundary') as GeoJSONSource;
    src.setData(props.boundary ? { type: 'Feature', properties: {}, geometry: props.boundary } : EMPTY);
  }, [props.boundary, loaded]);

  // 2c. Boundary being drawn.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    (map.getSource('draft') as GeoJSONSource).setData(props.draft ? draftFeatures(props.draft) : EMPTY);
  }, [props.draft, loaded]);

  // 2d. Pins as HTML markers. HTML (instead of a map symbol layer) makes it
  // easy to use emoji icons and big tap targets. Fine for hundreds of pins.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    for (const m of markers.values()) m.remove();
    markers.clear();

    for (const pin of props.pins) {
      const info = pinTypeInfo(pin.type);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'pin-marker' + (pin.id === props.selectedPinId ? ' selected' : '');
      el.style.setProperty('--pin-color', info.color);
      el.setAttribute('aria-label', `${info.label}: ${pin.name}`);
      // The icon sits in a rotated "teardrop"; the inner span rotates it back upright.
      el.innerHTML = `<span class="pin-icon"><span>${info.icon}</span></span><span class="pin-label"></span>`;
      // textContent (not innerHTML) for user-typed names: no HTML injection.
      el.querySelector('.pin-label')!.textContent = pin.name;
      el.addEventListener('click', (e) => {
        e.stopPropagation(); // don't also count as a map click
        propsRef.current.onPinClick(pin);
      });
      const marker = new Marker({ element: el, anchor: 'bottom', offset: TIP_OFFSET }).setLngLat(pin.geom.coordinates).addTo(map);
      markers.set(pin.id, marker);
    }
  }, [props.pins, props.selectedPinId]);

  return <div ref={containerRef} className="map" />;
}
