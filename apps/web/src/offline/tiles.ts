// "Download for offline": save every map tile around a property on the phone.
//
// Map tiles are square images numbered by zoom (z) and column/row (x, y).
// Each zoom step doubles the detail, so tile counts grow 4x per zoom. To keep
// the download small we only fetch close-up zooms (13-16) for the property
// plus a mile around it, and the zoomed-out levels (10-12) for a wider area
// so you can find your way to the ranch.
//
// Tiles go into the "okhunt-tiles-offline" cache, which the service worker
// (sw/sw.js) checks before the network. Only sources whose terms allow
// keeping copies are downloaded: USGS satellite and topo, and BLM section
// lines. Property lines (OKMAPS) and OpenTopoMap stay online-only.
import { OVERLAY_SOURCES, TILE_SOURCES, boundaryPieces, type BoundaryGeometry, type Position } from '@ok-hunt/shared';

export const OFFLINE_CACHE = 'okhunt-tiles-offline';
const PACKS_KEY = 'okhunt.offlinePacks';
const MILE_DEG = 1609 / 111_320; // one mile in degrees of latitude
const AVG_TILE_KB = 25; // rough, for the size estimate

export interface OfflinePack {
  downloadedAt: string;
  urls: string[];
  bytes: number;
}

type BBox = [west: number, south: number, east: number, north: number];

/** Web-map tile numbers for a longitude/latitude at zoom z. */
function tileXY(lng: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))];
}

/** The box around one boundary piece (its outer ring). */
function pieceBox(piece: Position[][]): BBox {
  const pts = piece[0];
  let [w, s] = pts[0];
  let [e, n] = pts[0];
  for (const [x, y] of pts) {
    w = Math.min(w, x); e = Math.max(e, x);
    s = Math.min(s, y); n = Math.max(n, y);
  }
  return [w, s, e, n];
}

function grow([w, s, e, n]: BBox, miles: number): BBox {
  const dLat = miles * MILE_DEG;
  const dLng = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180);
  return [w - dLng, s - dLat, e + dLng, n + dLat];
}

/** Every tile URL to download for a property boundary. */
export function offlineTileUrls(boundary: BoundaryGeometry): string[] {
  const sources = [
    ...TILE_SOURCES.filter((s) => s.offline).map((s) => ({ url: s.url, maxzoom: s.maxzoom })),
    ...OVERLAY_SOURCES.filter((s) => s.offline).map((s) => ({ url: s.url, maxzoom: s.maxzoom })),
  ];
  // Each piece of the boundary gets its own area (so fields a few miles
  // apart don't download everything in between). Pieces close together
  // share tiles: the Set keeps each URL once.
  const urls = new Set<string>();
  for (const piece of boundaryPieces(boundary)) {
    const box = pieceBox(piece);
    const near = grow(box, 1);
    const wide = grow(box, 8);
    for (const src of sources) {
      for (let z = 10; z <= Math.min(16, src.maxzoom); z++) {
        const [w, s, e, n] = z <= 12 ? wide : near;
        const [x0, y0] = tileXY(w, n, z); // top-left
        const [x1, y1] = tileXY(e, s, z); // bottom-right
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            urls.add(src.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)));
          }
        }
      }
    }
  }
  return [...urls];
}

export const estimateMb = (tiles: number) => Math.max(1, Math.round((tiles * AVG_TILE_KB) / 1024));

// ---- Which properties have been downloaded (kept in localStorage) ----

export function getPacks(): Record<string, OfflinePack> {
  try {
    return JSON.parse(localStorage.getItem(PACKS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function setPacks(packs: Record<string, OfflinePack>) {
  localStorage.setItem(PACKS_KEY, JSON.stringify(packs));
}

/** Can this browser save tiles? (Needs https:// or localhost.) */
export const canDownload = () => typeof caches !== 'undefined';

/**
 * Download (or update) a property's tiles. Six at a time: fast on a good
 * connection without hammering the server. Tiles already saved are skipped,
 * so a second run only fetches what's missing.
 */
export async function downloadPack(
  propertyId: string,
  boundary: BoundaryGeometry,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ failed: number }> {
  // Ask the browser not to clear our storage when the phone runs low on
  // space. (Browsers may say no; the download still works.)
  await navigator.storage?.persist?.().catch(() => false);

  const urls = offlineTileUrls(boundary);
  const cache = await caches.open(OFFLINE_CACHE);
  let next = 0;
  let done = 0;
  let failed = 0;
  let bytes = 0;

  async function worker() {
    while (next < urls.length && !signal.aborted) {
      const url = urls[next++];
      try {
        const saved = await cache.match(url);
        if (saved) {
          bytes += Number(saved.headers.get('Content-Length')) || AVG_TILE_KB * 1024;
        } else {
          // The header tells the service worker not to ALSO save it in the
          // "recently viewed" cache (it's going into the offline one).
          const res = await fetch(url, { signal, headers: { 'X-OkHunt-Download': '1' } });
          if (!res.ok) throw new Error(String(res.status));
          const blob = await res.blob();
          bytes += blob.size;
          await cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type, 'Content-Length': String(blob.size) } }));
        }
      } catch {
        if (signal.aborted) return;
        failed++;
      }
      onProgress(++done, urls.length);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  setPacks({ ...getPacks(), [propertyId]: { downloadedAt: new Date().toISOString(), urls, bytes } });
  return { failed };
}

/** Delete a property's tiles, except ones another downloaded property also uses. */
export async function removePack(propertyId: string) {
  const packs = getPacks();
  const pack = packs[propertyId];
  if (!pack) return;
  delete packs[propertyId];
  const stillUsed = new Set(Object.values(packs).flatMap((p) => p.urls));
  const cache = await caches.open(OFFLINE_CACHE);
  await Promise.all(pack.urls.filter((u) => !stillUsed.has(u)).map((u) => cache.delete(u)));
  setPacks(packs);
}
