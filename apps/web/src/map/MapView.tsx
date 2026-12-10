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
import { pinIconSvg } from '../pinIcons';
import type * as GeoJSON from 'geojson';
import {
  OVERLAY_SOURCES,
  TILE_SOURCES,
  WIND_AWARE_PIN_TYPES,
  arrowGrid,
  downwind,
  pinTypeInfo,
  scentCone,
  windFit,
  type BoundaryGeometry,
  type Pin,
  type Position,
  type TrackKind,
  type WindHour,
} from '@ok-hunt/shared';

/** A saved GPS track, as the map needs it. */
export interface MapTrack {
  id: string;
  kind: TrackKind;
  coordinates: Position[];
}

interface Props {
  baseLayerId: string;
  /** Ids of the overlays (property lines, section lines) that are switched on. */
  overlayIds: string[];
  boundary: BoundaryGeometry | null;
  pins: Pin[];
  /** Corners of a boundary being drawn, or null when not drawing. */
  draft: Position[] | null;
  selectedPinId: string | null;
  /** Saved GPS tracks to draw (empty when they're switched off). */
  tracks: MapTrack[];
  selectedTrackId: string | null;
  /** The track being recorded right now, or null. */
  liveTrack: Position[] | null;
  /** The wind to draw (arrows + scent cones), or null when the layer is off. */
  wind: WindHour | null;
  onPinClick: (pin: Pin) => void;
  onMapClick: (lngLat: Position) => void;
  onReady: (map: MapLibreMap) => void;
  /** Called whenever the blue-dot tracker gets a new GPS fix. */
  onUserPosition?: (position: Position, timestamp: number) => void;
}

// Oklahoma, roughly. Used until a property is selected.
setWorkerUrl(maplibreWorkerUrl);

const DEFAULT_CENTER: Position = [-97.5, 35.5];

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
  sources.tracks = { type: 'geojson', data: EMPTY };
  sources.live = { type: 'geojson', data: EMPTY };
  sources['wind-cones'] = { type: 'geojson', data: EMPTY };
  sources['wind-arrows'] = { type: 'geojson', data: EMPTY };

  return {
    version: 8,
    sources,
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#e7ebe8' } },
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
      // Scent cones: where each stand's scent drifts (see shared/wind.ts).
      // White when the wind suits the stand (or it has no good winds set),
      // red when it's the wrong wind: deer downwind of you will smell you.
      { id: 'wind-cones-fill', type: 'fill', source: 'wind-cones',
        paint: {
          'fill-color': ['match', ['get', 'fit'], 'bad', '#e03131', '#ffffff'],
          'fill-opacity': ['match', ['get', 'fit'], 'bad', 0.3, 'ok', 0.16, 0.24],
        } },
      { id: 'wind-cones-line', type: 'line', source: 'wind-cones',
        paint: {
          'line-color': ['match', ['get', 'fit'], 'bad', '#e03131', '#ffffff'],
          'line-width': 1.5, 'line-opacity': 0.85,
        } },
      // GPS tracks, under the boundary and pins. White with a dark casing
      // (readable on imagery and topo); blood trails in red, because that's
      // what they are. The selected one is thicker.
      { id: 'tracks-casing', type: 'line', source: 'tracks', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#1f2a24', 'line-opacity': 0.5, 'line-width': ['case', ['get', 'selected'], 7, 4.5] } },
      { id: 'tracks-line', type: 'line', source: 'tracks', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'kind'], 'blood_trail', '#e03131', '#ffffff'],
          'line-width': ['case', ['get', 'selected'], 4, 2],
        } },
      // Property boundary: a single blaze-orange line (hunter orange is the
      // app's only accent color) with a thin dark casing so it reads over both
      // green imagery and pale topo maps. No fill: keep the imagery clear.
      { id: 'boundary-casing', type: 'line', source: 'boundary', paint: { 'line-color': '#1f2a24', 'line-width': 5, 'line-opacity': 0.45 } },
      { id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#ff6a13', 'line-width': 2.5 } },
      // Boundary being drawn: white dashes and white corner dots.
      { id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.12 } },
      { id: 'draft-line', type: 'line', source: 'draft', filter: ['!=', '$type', 'Point'], paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } },
      // The track being recorded: orange (the "something is happening" color), dashed.
      { id: 'live-casing', type: 'line', source: 'live', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1f2a24', 'line-width': 7, 'line-opacity': 0.5 } },
      { id: 'live-line', type: 'line', source: 'live', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ff6a13', 'line-width': 4 } },
      // Wind arrows point the way the air is moving (downwind). Bigger = stronger.
      { id: 'wind-arrows', type: 'symbol', source: 'wind-arrows',
        layout: {
          'icon-image': 'wind-arrow',
          'icon-rotate': ['get', 'rotate'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-size': ['interpolate', ['linear'], ['get', 'mph'], 0, 0.6, 25, 1.4],
        },
        paint: { 'icon-opacity': ['case', ['<', ['get', 'mph'], 3], 0.45, 0.9] } },
      { id: 'draft-points', type: 'circle', source: 'draft', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 6, 'circle-color': '#ffffff', 'circle-stroke-color': '#1f2a24', 'circle-stroke-width': 2 } },
    ],
  };
}

/** A white arrow with a dark edge, pointing up (north), drawn once on a
 *  canvas and handed to MapLibre as an image; the layer rotates it. */
function arrowImage(): ImageData {
  const size = 64; // drawn at 2x for sharp phones (pixelRatio: 2 below)
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.moveTo(32, 6);   // tip
  g.lineTo(50, 30);
  g.lineTo(38, 30);
  g.lineTo(38, 58);  // tail
  g.lineTo(26, 58);
  g.lineTo(26, 30);
  g.lineTo(14, 30);
  g.closePath();
  g.lineJoin = 'round';
  g.lineWidth = 5;
  g.strokeStyle = 'rgba(31, 42, 36, 0.85)';
  g.stroke();
  g.fillStyle = '#ffffff';
  g.fill();
  return g.getImageData(0, 0, size, size);
}

/** West, south, east, north edges of the property (or of the pins, if no
 *  boundary is drawn yet), or null if there's nothing to go by. */
function areaBox(boundary: BoundaryGeometry | null, pins: Pin[]): [number, number, number, number] | null {
  const pts: Position[] = boundary
    ? (boundary.type === 'Polygon' ? boundary.coordinates.flat() : boundary.coordinates.flat(2)) as Position[]
    : pins.map((p) => p.geom.coordinates as Position);
  if (!pts.length) return null;
  const lngs = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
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
      // start it collapsed. Tapping the info button opens it.
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
      map.addImage('wind-arrow', arrowImage(), { pixelRatio: 2 });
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

  // 2c'. GPS tracks.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    (map.getSource('tracks') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: props.tracks.map((t) => ({
        type: 'Feature',
        properties: { id: t.id, kind: t.kind, selected: t.id === props.selectedTrackId },
        geometry: { type: 'LineString', coordinates: t.coordinates },
      })),
    });
  }, [props.tracks, props.selectedTrackId, loaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    const live = props.liveTrack;
    (map.getSource('live') as GeoJSONSource).setData(
      live && live.length >= 2 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: live } } : EMPTY,
    );
  }, [props.liveTrack, loaded]);

  // 2c''. Wind: arrows spread over the property, and a scent cone from
  // every stand and blind. It's one wind for the whole ranch (see WindPanel).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    const w = props.wind;
    const box = w && areaBox(props.boundary, props.pins);
    (map.getSource('wind-arrows') as GeoJSONSource).setData(!w || !box ? EMPTY : {
      type: 'FeatureCollection',
      features: arrowGrid(box).map((p) => ({
        type: 'Feature',
        properties: { rotate: downwind(w.deg), mph: w.mph },
        geometry: { type: 'Point', coordinates: p },
      })),
    });
    (map.getSource('wind-cones') as GeoJSONSource).setData(!w ? EMPTY : {
      type: 'FeatureCollection',
      features: props.pins
        .filter((p) => WIND_AWARE_PIN_TYPES.includes(p.type))
        .map((p) => ({
          type: 'Feature',
          properties: { fit: windFit(w.deg, p.good_winds) },
          geometry: { type: 'Polygon', coordinates: [scentCone(p.geom.coordinates as Position, w.deg, w.mph)] },
        })),
    });
  }, [props.wind, props.pins, props.boundary, loaded]);

  // 2d. Pins as HTML markers. HTML (instead of a map symbol layer) makes it
  // easy to use SVG icons and big tap targets. Fine for hundreds of pins.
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
      el.setAttribute('aria-label', `${info.label}: ${pin.name}`);
      // pinIconSvg is our own static SVG markup, so innerHTML is safe here.
      el.innerHTML = `<span class="pin-dot">${pinIconSvg(pin.type)}</span><span class="pin-label"></span>`;
      // textContent (not innerHTML) for user-typed names: no HTML injection.
      el.querySelector('.pin-label')!.textContent = pin.name;
      el.addEventListener('click', (e) => {
        e.stopPropagation(); // don't also count as a map click
        propsRef.current.onPinClick(pin);
      });
      // The marker is a circle centered exactly on the spot (the label hangs
      // below it with position:absolute, so it doesn't shift the center).
      const marker = new Marker({ element: el, anchor: 'center' }).setLngLat(pin.geom.coordinates).addTo(map);
      markers.set(pin.id, marker);
    }
  }, [props.pins, props.selectedPinId]);

  return <div ref={containerRef} className="map" />;
}
