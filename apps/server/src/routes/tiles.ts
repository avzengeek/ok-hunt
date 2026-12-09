// Map tile proxy + disk cache:  GET /api/tiles/:source/:z/:x/:y
//
// The phone asks OUR server for a tile. For sources whose terms allow caching
// (USGS, BLM), we keep each tile on disk: fetched once, then served from disk.
// Benefits:
//   - USGS is asked for each tile only once, no matter how many phones.
//   - Downloading a property for offline use (Milestone 4) comes from our server.
//   - Tiles keep working for areas we've seen even if USGS has an outage.
// Other sources (Oklahoma parcels) are passed straight through, never stored.
//
// Cached tiles live at  <TILE_CACHE_DIR>/<source>/<z>/<x>/<y>  (a Docker volume).
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UPSTREAM_TILES } from '@ok-hunt/shared';
import { HttpError } from '../errors';

export interface TileOptions {
  cacheDir: string;
  userAgent: string;
  /** Injected so tests can fake the upstream server. */
  fetchFn?: typeof fetch;
}

const params = z.object({
  source: z.string(),
  z: z.coerce.number().int().min(0).max(20),
  x: z.coerce.number().int().min(0),
  y: z.coerce.number().int().min(0),
});

/** Figure out the image type from the file's first bytes ("magic numbers"). */
function sniffContentType(buf: Buffer): string {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return 'application/octet-stream';
}

// Browsers may keep cacheable tiles for 30 days; pass-through tiles 10 minutes.
const CACHE_CONTROL = 'public, max-age=2592000';
const PASS_THROUGH_CACHE_CONTROL = 'public, max-age=600';

/** Half the width of the Web Mercator world in meters. */
const HALF_WORLD = 20037508.342789244;

/**
 * Corners of tile z/x/y in Web Mercator meters: "minX,minY,maxX,maxY".
 * The world is a square split into 2^z × 2^z tiles; y counts down from the top.
 */
export function tileBbox(z: number, x: number, y: number): string {
  const size = (2 * HALF_WORLD) / 2 ** z;
  const minX = -HALF_WORLD + x * size;
  const maxY = HALF_WORLD - y * size;
  return [minX, maxY - size, minX + size, maxY].map((n) => n.toFixed(2)).join(',');
}

export async function tileRoutes(app: FastifyInstance, opts: TileOptions) {
  const fetchFn = opts.fetchFn ?? fetch;
  // If two phones ask for the same uncached tile at once, fetch it only once.
  const inFlight = new Map<string, Promise<Buffer | null>>();

  async function fetchUpstream(source: string, z: number, x: number, y: number): Promise<Buffer | null> {
    const url = UPSTREAM_TILES[source].url
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y))
      .replace('{bbox}', tileBbox(z, x, y));
    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: { 'User-Agent': opts.userAgent },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // No internet, DNS failure, timeout... "502 Bad Gateway" = the server
      // behind us failed, not our own bug.
      throw new HttpError(502, 'Could not reach the tile server');
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new HttpError(502, `Tile server answered ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    // Map services often report errors as a 200 response with an XML or JSON
    // message instead of an image. Never pass that on (or cache it) as a tile.
    if (!sniffContentType(data).startsWith('image/')) {
      throw new HttpError(502, 'Tile server sent an error instead of an image');
    }
    return data;
  }

  app.get('/api/tiles/:source/:z/:x/:y', async (req, reply) => {
    const { source, z, x, y } = params.parse(req.params);
    // hasOwn (not `in`) so names like "constructor" don't count as sources.
    if (!Object.hasOwn(UPSTREAM_TILES, source)) throw new HttpError(404, 'Unknown tile source');
    const upstream = UPSTREAM_TILES[source];
    const max = 2 ** z;
    if (x >= max || y >= max) throw new HttpError(400, 'Tile out of range');

    // Built only from validated numbers + a known source name, so the path
    // can't escape the cache folder.
    const file = path.join(opts.cacheDir, source, String(z), String(x), String(y));

    // Not allowed to store this source: fetch and pass it straight through.
    if (!upstream.diskCache) {
      const data = await fetchUpstream(source, z, x, y);
      if (!data) throw new HttpError(404, 'No tile here');
      return reply
        .header('Content-Type', sniffContentType(data))
        .header('Cache-Control', PASS_THROUGH_CACHE_CONTROL)
        .header('X-Tile-Cache', 'PASS')
        .send(data);
    }

    let data: Buffer | null = await fs.readFile(file).catch(() => null);
    let cacheStatus = 'HIT';
    if (!data) {
      cacheStatus = 'MISS';
      let pending = inFlight.get(file);
      if (!pending) {
        pending = fetchUpstream(source, z, x, y).finally(() => inFlight.delete(file));
        inFlight.set(file, pending);
      }
      data = await pending;
      if (!data) throw new HttpError(404, 'No tile here');
      // Write to a temp file then rename: a crash mid-write never leaves a
      // half-written tile in the cache.
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, file);
    }

    return reply
      .header('Content-Type', sniffContentType(data))
      .header('Cache-Control', CACHE_CONTROL)
      .header('X-Tile-Cache', cacheStatus)
      .send(data);
  });
}
