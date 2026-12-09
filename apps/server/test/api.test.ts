// API tests against a REAL PostGIS database (spatial SQL is the part most
// likely to break, so faking the database would test very little).
//
// Run with:  TEST_DATABASE_URL=postgres://okhunt:okhunt@127.0.0.1:5432/okhunt_test npm test
// WARNING: the test database is wiped at the start of every run.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { connect, type Sql } from '../src/db';
import { runMigrations } from '../src/migrate';
import { ensureOwnerUser } from '../src/users';
import { buildApp } from '../src/app';
import { tileBbox } from '../src/routes/tiles';

const url = process.env.TEST_DATABASE_URL;

// A ~1 km square near Stillwater, OK. [lng, lat] order!
const square = {
  type: 'Polygon',
  coordinates: [[[-97.06, 36.12], [-97.05, 36.12], [-97.05, 36.13], [-97.06, 36.13], [-97.06, 36.12]]],
};
// A "bow tie": the edges cross, which PostGIS calls invalid.
const bowTie = {
  type: 'Polygon',
  coordinates: [[[-97.06, 36.12], [-97.05, 36.13], [-97.05, 36.12], [-97.06, 36.13], [-97.06, 36.12]]],
};

const at = (iso: string) => new Date(iso).toISOString();

describe.skipIf(!url)('API', () => {
  let sql: Sql;
  let app: FastifyInstance;
  let tileDir: string;
  const upstreamCalls: string[] = [];

  beforeAll(async () => {
    sql = connect(url!);
    await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations(sql);
    await ensureOwnerUser(sql);
    tileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'okhunt-tiles-'));
    app = await buildApp({
      sql,
      tiles: {
        cacheDir: tileDir,
        userAgent: 'test',
        // Fake USGS: 404 for zoom 1, a tiny "PNG" otherwise.
        fetchFn: (async (input: string | URL | Request) => {
          upstreamCalls.push(String(input));
          if (String(input).includes('/tile/3/')) throw new TypeError('fetch failed');
          // A map service reporting an error as XML with status 200.
          if (String(input).includes('bbox=0.00,0.00,')) return new Response('<?xml version="1.0"?><error/>', { status: 200 });
          if (String(input).includes('/tile/1/')) return new Response('', { status: 404 });
          return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), { status: 200 });
        }) as typeof fetch,
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await sql?.end();
    if (tileDir) await fs.rm(tileDir, { recursive: true, force: true });
  });

  const propertyId = randomUUID();

  it('reports healthy', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json().ok).toBe(true);
  });

  it('creates a property with a boundary and computes acres + center', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/properties/${propertyId}`,
      payload: { name: 'Test Ranch', boundary: square, updated_at: at('2026-01-01T10:00:00Z') },
    });
    expect(res.statusCode).toBe(200);
    const { applied, record } = res.json();
    expect(applied).toBe(true);
    expect(record.boundary.type).toBe('MultiPolygon');
    // 0.01° x 0.01° at 36°N ≈ 900 m x 1110 m ≈ 247 acres
    expect(record.acres).toBeGreaterThan(230);
    expect(record.acres).toBeLessThan(260);
    expect(record.center.type).toBe('Point');
    expect(record.created_by).toBeTruthy();
  });

  it('rejects a self-crossing boundary with a readable message', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/properties/${randomUUID()}`,
      payload: { name: 'Bad', boundary: bowTie, updated_at: at('2026-01-01T10:00:00Z') },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/not valid/);
  });

  const pinId = randomUUID();
  const pinBody = (over: Record<string, unknown> = {}) => ({
    property_id: propertyId,
    type: 'duck_blind',
    name: 'North pond blind',
    geom: { type: 'Point', coordinates: [-97.055, 36.125] },
    good_winds: ['N', 'NW'],
    updated_at: at('2026-01-02T10:00:00Z'),
    ...over,
  });

  it('creates and lists a pin with its wind directions and creator', async () => {
    const put = await app.inject({ method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody() });
    expect(put.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    const pins = list.json();
    expect(pins).toHaveLength(1);
    expect(pins[0].good_winds).toEqual(['N', 'NW']);
    expect(pins[0].geom.coordinates).toEqual([-97.055, 36.125]);
    expect(pins[0].created_by_name).toBe('Owner');
  });

  it('is idempotent: sending the same upsert twice makes one pin', async () => {
    await app.inject({ method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody() });
    const list = await app.inject({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    expect(list.json()).toHaveLength(1);
  });

  it('last-write-wins: an OLDER edit does not overwrite a newer one', async () => {
    const newer = await app.inject({
      method: 'PUT', url: `/api/pins/${pinId}`,
      payload: pinBody({ name: 'Newer name', updated_at: at('2026-01-03T10:00:00Z') }),
    });
    expect(newer.json().applied).toBe(true);
    const older = await app.inject({
      method: 'PUT', url: `/api/pins/${pinId}`,
      payload: pinBody({ name: 'Stale offline edit', updated_at: at('2026-01-02T12:00:00Z') }),
    });
    expect(older.json().applied).toBe(false);
    expect(older.json().record.name).toBe('Newer name');
  });

  it('rejects unknown pin types and bad coordinates', async () => {
    const badType = await app.inject({ method: 'PUT', url: `/api/pins/${randomUUID()}`, payload: pinBody({ type: 'ufo' }) });
    expect(badType.statusCode).toBe(400);
    const badPoint = await app.inject({
      method: 'PUT', url: `/api/pins/${randomUUID()}`,
      payload: pinBody({ geom: { type: 'Point', coordinates: [200, 36] } }),
    });
    expect(badPoint.statusCode).toBe(400);
  });

  it('soft-deletes a pin, and a later edit does not bring it back', async () => {
    const del = await app.inject({
      method: 'DELETE', url: `/api/pins/${pinId}`, payload: { deleted_at: at('2026-01-04T10:00:00Z') },
    });
    expect(del.json().record.deleted_at).toBeTruthy();
    const edit = await app.inject({
      method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody({ updated_at: at('2026-01-05T10:00:00Z') }),
    });
    expect(edit.json().applied).toBe(false);
    const list = await app.inject({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    expect(list.json()).toHaveLength(0);
    // Still in the database as a tombstone (other devices need to learn about the delete).
    const [row] = await sql`SELECT deleted_at FROM pins WHERE id = ${pinId}`;
    expect(row.deleted_at).toBeTruthy();
  });

  it('deleting a property also soft-deletes its pins', async () => {
    const p2 = randomUUID();
    await app.inject({ method: 'PUT', url: `/api/properties/${p2}`, payload: { name: 'Lease', updated_at: at('2026-01-01T00:00:00Z') } });
    const pin = randomUUID();
    await app.inject({ method: 'PUT', url: `/api/pins/${pin}`, payload: pinBody({ property_id: p2 }) });
    await app.inject({ method: 'DELETE', url: `/api/properties/${p2}`, payload: { deleted_at: at('2026-02-01T00:00:00Z') } });
    const [row] = await sql`SELECT deleted_at FROM pins WHERE id = ${pin}`;
    expect(row.deleted_at).toBeTruthy();
    const props = await app.inject({ method: 'GET', url: '/api/properties' });
    expect(props.json().map((p: { id: string }) => p.id)).not.toContain(p2);
  });

  it('stamps an increasing server_seq on every write (the sync bookmark)', async () => {
    const rows = await sql`SELECT server_seq FROM pins ORDER BY server_seq`;
    const seqs = rows.map((r) => Number(r.server_seq));
    expect(seqs.every((s) => s > 0)).toBe(true);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  describe('tile proxy', () => {
    it('computes Web Mercator boxes for tiles', () => {
      expect(tileBbox(0, 0, 0)).toBe('-20037508.34,-20037508.34,20037508.34,20037508.34');
      // zoom 1, x=1, y=0 is the top-right quarter of the world
      expect(tileBbox(1, 1, 0)).toBe('0.00,0.00,20037508.34,20037508.34');
    });

    it('passes Oklahoma parcels through without storing them', async () => {
      const before = upstreamCalls.length;
      for (let i = 0; i < 2; i++) {
        const res = await app.inject({ method: 'GET', url: '/api/tiles/ok-parcels/14/3685/6530' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['x-tile-cache']).toBe('PASS');
      }
      expect(upstreamCalls.length).toBe(before + 2); // fetched both times
      expect(upstreamCalls.at(-1)).toContain('okmaps.org/geoserver/wms');
      expect(upstreamCalls.at(-1)).toMatch(/BBOX=-?\d+\.\d\d,/);
      const stored = await fs.readdir(tileDir);
      expect(stored).not.toContain('ok-parcels');
    });

    it('never serves or caches an error message as a tile', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/tiles/plss/1/1/0' });
      expect(res.statusCode).toBe(502);
      await expect(fs.stat(path.join(tileDir, 'plss/1/1/0'))).rejects.toThrow();
    });

    it('fetches a tile once, then serves it from the disk cache', async () => {
      const first = await app.inject({ method: 'GET', url: '/api/tiles/usgs-imagery/12/900/1600' });
      expect(first.statusCode).toBe(200);
      expect(first.headers['x-tile-cache']).toBe('MISS');
      expect(first.headers['content-type']).toBe('image/png');
      // ArcGIS URLs are z/y/x — check we swapped them.
      expect(upstreamCalls.at(-1)).toContain('/tile/12/1600/900');

      const calls = upstreamCalls.length;
      const second = await app.inject({ method: 'GET', url: '/api/tiles/usgs-imagery/12/900/1600' });
      expect(second.headers['x-tile-cache']).toBe('HIT');
      expect(upstreamCalls.length).toBe(calls);
    });

    it('passes through 404s and rejects bad requests', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/tiles/usgs-topo/1/0/0' })).statusCode).toBe(404);
      // Upstream unreachable (no internet) → 502, not a crash.
      expect((await app.inject({ method: 'GET', url: '/api/tiles/usgs-topo/3/0/0' })).statusCode).toBe(502);
      expect((await app.inject({ method: 'GET', url: '/api/tiles/google/1/0/0' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/tiles/constructor/1/0/0' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/tiles/usgs-topo/2/9/0' })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: '/api/tiles/usgs-topo/2/..%2F/0' })).statusCode).toBe(400);
    });
  });
});
