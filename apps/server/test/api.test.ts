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
import type { FastifyInstance, InjectOptions } from 'fastify';
import { connect, type Sql } from '../src/db';
import { runMigrations } from '../src/migrate';
import { ensureOwnerUser } from '../src/users';
import { buildApp } from '../src/app';
import { tileBbox } from '../src/routes/tiles';
import { loadPredictorConfig } from '../src/forecast/worker';
import { backfillDayScores } from '../src/forecast/learning';
import { forgetCachedKeys, type PushDeps } from '../src/push';
import { sendGreatDayAlerts } from '../src/forecast/alerts';
import { alertAdmins, collectHealth } from '../src/monitor';
import { hashToken } from '../src/auth';
import { sendPlanAlerts } from '../src/planAlerts';
import { localDay, zonedTimeToUtc, type DayForecast } from '@ok-hunt/shared';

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

/** The session token from a response's Set-Cookie header. */
function sessionCookie(res: { cookies: { name: string; value: string }[] }) {
  const c = res.cookies.find((x) => x.name === 'okhunt_session');
  if (!c) throw new Error('no session cookie');
  return c.value;
}

/** A fake Open-Meteo forecast: 3 days back + 8 ahead, steady NW wind; and
 *  daily lows (-10 °C) for however many places were asked about. */
function fakeForecast(calls: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (url.searchParams.has('daily')) {
      const n = url.searchParams.get('latitude')!.split(',').length;
      const time = Array.from({ length: 12 }, (_, i) => new Date(Date.now() + (i - 4) * 86400_000).toISOString().slice(0, 10));
      const one = { daily: { time, temperature_2m_min: time.map(() => -10) } };
      return Response.json(n === 1 ? one : Array.from({ length: n }, () => one));
    }
    const start = new Date(Date.now() - 3 * 86400_000);
    start.setUTCHours(0, 0, 0, 0);
    const time = Array.from({ length: 11 * 24 }, (_, h) => new Date(start.getTime() + h * 3600_000).toISOString().slice(0, 16));
    return Response.json({
      hourly: {
        time,
        temperature_2m: time.map(() => 5),
        wind_speed_10m: time.map(() => 6),     // ~13 mph
        wind_direction_10m: time.map(() => 315), // NW
        pressure_msl: time.map(() => 1016),
        cloud_cover: time.map(() => 50),
        precipitation: time.map(() => 0),
      },
    });
  }) as typeof fetch;
}

/** A fake Open-Meteo: one day of hourly data where each value encodes the hour. */
function fakeOpenMeteo(calls: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const date = url.searchParams.get('start_date')!;
    // Simulate a dropped connection on the first try for this coordinate.
    if (url.searchParams.get('latitude') === '35.00' && !calls.some((c, i) => i < calls.length - 1 && c.includes('latitude=35.00'))) {
      throw new TypeError('fetch failed');
    }
    const hours = Array.from({ length: 24 }, (_, h) => h);
    return Response.json({
      hourly: {
        time: hours.map((h) => `${date}T${String(h).padStart(2, '0')}:00`),
        temperature_2m: hours.map((h) => h - 5),         // 07:00 -> 2 °C
        wind_speed_10m: hours.map(() => 4.5),
        wind_direction_10m: hours.map(() => 359.6),       // rounds to 0 (north)
        pressure_msl: hours.map(() => 1021.4),
        cloud_cover: hours.map(() => 75),
        precipitation: hours.map((h) => (h === 7 ? null : 0)),
      },
    });
  }) as typeof fetch;
}

describe.skipIf(!url)('API', () => {
  let sql: Sql;
  let app: FastifyInstance;
  let tileDir: string;
  let photoDir: string;
  const upstreamCalls: string[] = [];
  const weatherCalls: string[] = [];
  const forecastCalls: string[] = [];
  /** Notifications the fake push service "delivered": endpoint + decoded message. */
  const pushed: { endpoint: string; msg: { title: string; body: string; url: string } }[] = [];
  const push: PushDeps = {
    contact: 'mailto:test@example.com',
    // A fake push service. Endpoints containing "gone" answer 410 (the phone
    // removed the app), like Apple and Google do.
    send: async (sub, payload, options) => {
      expect(options.vapidDetails?.publicKey).toBeTruthy();
      if (sub.endpoint.includes('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      pushed.push({ endpoint: sub.endpoint, msg: JSON.parse(String(payload)) });
      return { statusCode: 201 };
    },
  };
  /** Session cookie of the admin set up in beforeAll. */
  let adminCookie = '';
  /** Like app.inject, but signed in as the admin (unless cookies are given). */
  const api = (o: InjectOptions) => app.inject({ ...o, cookies: o.cookies ?? { okhunt_session: adminCookie } });

  beforeAll(async () => {
    sql = connect(url!);
    await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations(sql);
    await ensureOwnerUser(sql);
    forgetCachedKeys();
    tileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'okhunt-tiles-'));
    photoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'okhunt-photos-'));
    app = await buildApp({
      sql,
      photos: { dir: photoDir },
      weather: { fetchFn: fakeOpenMeteo(weatherCalls) },
      forecast: { fetchFn: fakeForecast(forecastCalls), ...loadPredictorConfig() },
      push,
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
    // First-run setup makes the admin used by most tests.
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { username: 'Kai', display_name: 'Kai', password: 'correct horse battery' },
    });
    expect(setup.statusCode).toBe(200);
    adminCookie = sessionCookie(setup);
  });

  afterAll(async () => {
    await app?.close();
    await sql?.end();
    if (tileDir) await fs.rm(tileDir, { recursive: true, force: true });
    if (photoDir) await fs.rm(photoDir, { recursive: true, force: true });
  });

  const propertyId = randomUUID();

  it('reports healthy', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json().ok).toBe(true);
  });

  it('creates a property with a boundary and computes acres + center', async () => {
    const res = await api({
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
    const res = await api({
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
    const put = await api({ method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody() });
    expect(put.statusCode).toBe(200);
    const list = await api({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    const pins = list.json();
    expect(pins).toHaveLength(1);
    expect(pins[0].good_winds).toEqual(['N', 'NW']);
    expect(pins[0].geom.coordinates).toEqual([-97.055, 36.125]);
    expect(pins[0].created_by_name).toBe('Kai'); // the owner, renamed at setup
  });

  it('is idempotent: sending the same upsert twice makes one pin', async () => {
    await api({ method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody() });
    const list = await api({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    expect(list.json()).toHaveLength(1);
  });

  it('last-write-wins: an OLDER edit does not overwrite a newer one', async () => {
    const newer = await api({
      method: 'PUT', url: `/api/pins/${pinId}`,
      payload: pinBody({ name: 'Newer name', updated_at: at('2026-01-03T10:00:00Z') }),
    });
    expect(newer.json().applied).toBe(true);
    const older = await api({
      method: 'PUT', url: `/api/pins/${pinId}`,
      payload: pinBody({ name: 'Stale offline edit', updated_at: at('2026-01-02T12:00:00Z') }),
    });
    expect(older.json().applied).toBe(false);
    expect(older.json().record.name).toBe('Newer name');
  });

  it('rejects unknown pin types and bad coordinates', async () => {
    const badType = await api({ method: 'PUT', url: `/api/pins/${randomUUID()}`, payload: pinBody({ type: 'ufo' }) });
    expect(badType.statusCode).toBe(400);
    const badPoint = await api({
      method: 'PUT', url: `/api/pins/${randomUUID()}`,
      payload: pinBody({ geom: { type: 'Point', coordinates: [200, 36] } }),
    });
    expect(badPoint.statusCode).toBe(400);
  });

  it('soft-deletes a pin, and a later edit does not bring it back', async () => {
    const del = await api({
      method: 'DELETE', url: `/api/pins/${pinId}`, payload: { deleted_at: at('2026-01-04T10:00:00Z') },
    });
    expect(del.json().record.deleted_at).toBeTruthy();
    const edit = await api({
      method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody({ updated_at: at('2026-01-05T10:00:00Z') }),
    });
    expect(edit.json().applied).toBe(false);
    const list = await api({ method: 'GET', url: `/api/pins?property_id=${propertyId}` });
    expect(list.json()).toHaveLength(0);
    // Still in the database as a tombstone (other devices need to learn about the delete).
    const [row] = await sql`SELECT deleted_at FROM pins WHERE id = ${pinId}`;
    expect(row.deleted_at).toBeTruthy();
  });

  it('deleting a property also soft-deletes its pins', async () => {
    const p2 = randomUUID();
    await api({ method: 'PUT', url: `/api/properties/${p2}`, payload: { name: 'Lease', updated_at: at('2026-01-01T00:00:00Z') } });
    const pin = randomUUID();
    await api({ method: 'PUT', url: `/api/pins/${pin}`, payload: pinBody({ property_id: p2 }) });
    await api({ method: 'DELETE', url: `/api/properties/${p2}`, payload: { deleted_at: at('2026-02-01T00:00:00Z') } });
    const [row] = await sql`SELECT deleted_at FROM pins WHERE id = ${pin}`;
    expect(row.deleted_at).toBeTruthy();
    const props = await api({ method: 'GET', url: '/api/properties' });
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
        const res = await api({ method: 'GET', url: '/api/tiles/ok-parcels/14/3685/6530' });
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
      const res = await api({ method: 'GET', url: '/api/tiles/plss/1/1/0' });
      expect(res.statusCode).toBe(502);
      await expect(fs.stat(path.join(tileDir, 'plss/1/1/0'))).rejects.toThrow();
    });

    it('fetches a tile once, then serves it from the disk cache', async () => {
      const first = await api({ method: 'GET', url: '/api/tiles/usgs-imagery/12/900/1600' });
      expect(first.statusCode).toBe(200);
      expect(first.headers['x-tile-cache']).toBe('MISS');
      expect(first.headers['content-type']).toBe('image/png');
      // ArcGIS URLs are z/y/x — check we swapped them.
      expect(upstreamCalls.at(-1)).toContain('/tile/12/1600/900');

      const calls = upstreamCalls.length;
      const second = await api({ method: 'GET', url: '/api/tiles/usgs-imagery/12/900/1600' });
      expect(second.headers['x-tile-cache']).toBe('HIT');
      expect(upstreamCalls.length).toBe(calls);
    });

    it('passes through 404s and rejects bad requests', async () => {
      expect((await api({ method: 'GET', url: '/api/tiles/usgs-topo/1/0/0' })).statusCode).toBe(404);
      // Upstream unreachable (no internet) → 502, not a crash.
      expect((await api({ method: 'GET', url: '/api/tiles/usgs-topo/3/0/0' })).statusCode).toBe(502);
      expect((await api({ method: 'GET', url: '/api/tiles/google/1/0/0' })).statusCode).toBe(404);
      expect((await api({ method: 'GET', url: '/api/tiles/constructor/1/0/0' })).statusCode).toBe(404);
      expect((await api({ method: 'GET', url: '/api/tiles/usgs-topo/2/9/0' })).statusCode).toBe(400);
      expect((await api({ method: 'GET', url: '/api/tiles/usgs-topo/2/..%2F/0' })).statusCode).toBe(400);
    });
  });

  // ------------------------------------------------------------------ accounts
  describe('accounts', () => {
    const memberPassword = 'duck season 2026';
    let memberId = '';

    it('refuses API calls without a session, but not health/status', async () => {
      const anon = { cookies: {} };
      expect((await api({ method: 'GET', url: '/api/properties', ...anon })).statusCode).toBe(401);
      expect((await api({ method: 'GET', url: '/api/tiles/usgs-topo/2/0/0', ...anon })).statusCode).toBe(401);
      expect((await api({ method: 'GET', url: '/api/properties', cookies: { okhunt_session: 'forged' } })).statusCode).toBe(401);
      const status = await api({ method: 'GET', url: '/api/auth/status', ...anon });
      expect(status.json()).toEqual({ setup_needed: false, user: null });
    });

    it('only allows first-run setup once', async () => {
      const again = await api({
        method: 'POST', url: '/api/auth/setup', cookies: {},
        payload: { username: 'mallory', display_name: 'M', password: 'takeover1234' },
      });
      expect(again.statusCode).toBe(409);
    });

    it('stores a scrypt hash, never the password', async () => {
      const [row] = await sql`SELECT username, password_hash FROM users WHERE username = 'kai'`;
      expect(row.password_hash).toMatch(/^scrypt\$/);
      expect(row.password_hash).not.toContain('correct horse');
    });

    it('lets the admin create a member, who can then log in', async () => {
      const res = await api({
        method: 'POST', url: '/api/users',
        payload: { username: 'Sam', display_name: 'Sam', password: memberPassword },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ username: 'sam', role: 'member', disabled: false });
      memberId = res.json().id;

      const dup = await api({ method: 'POST', url: '/api/users', payload: { username: 'sam', display_name: 'Other', password: 'whatever123' } });
      expect(dup.statusCode).toBe(409);

      const login = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'SAM', password: memberPassword } });
      expect(login.statusCode).toBe(200);
      const status = await api({ method: 'GET', url: '/api/auth/status', cookies: { okhunt_session: sessionCookie(login) } });
      expect(status.json().user).toMatchObject({ username: 'sam', role: 'member' });
    });

    it('does not let members manage users', async () => {
      const login = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: memberPassword } });
      const asSam = { okhunt_session: sessionCookie(login) };
      const create = await api({ method: 'POST', url: '/api/users', cookies: asSam, payload: { username: 'x1', display_name: 'X', password: 'abcdefgh1' } });
      expect(create.statusCode).toBe(403);
      // Members can still see the list (to pick hunters on a log).
      expect((await api({ method: 'GET', url: '/api/users', cookies: asSam })).json()).toHaveLength(2);
    });

    it('rejects a wrong password with one vague message', async () => {
      const wrong = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: 'nope-nope' } });
      const nobody = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'nobody', password: 'nope-nope' } });
      expect(wrong.statusCode).toBe(401);
      expect(nobody.json().error).toBe(wrong.json().error);
    });

    it('changing your password signs out your other devices', async () => {
      const phone = sessionCookie(await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: memberPassword } }));
      const laptop = sessionCookie(await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: memberPassword } }));
      const bad = await api({
        method: 'POST', url: '/api/auth/password', cookies: { okhunt_session: phone },
        payload: { current_password: 'wrong-one', new_password: 'new password 1' },
      });
      expect(bad.statusCode).toBe(400);
      const ok = await api({
        method: 'POST', url: '/api/auth/password', cookies: { okhunt_session: phone },
        payload: { current_password: memberPassword, new_password: 'new password 1' },
      });
      expect(ok.statusCode).toBe(200);
      expect((await api({ method: 'GET', url: '/api/properties', cookies: { okhunt_session: laptop } })).statusCode).toBe(401);
      expect((await api({ method: 'GET', url: '/api/properties', cookies: { okhunt_session: sessionCookie(ok) } })).statusCode).toBe(200);
    });

    it('disabling a user blocks login and ends their sessions', async () => {
      const s = sessionCookie(await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: 'new password 1' } }));
      const res = await api({ method: 'PATCH', url: `/api/users/${memberId}`, payload: { disabled: true } });
      expect(res.json().disabled).toBe(true);
      expect((await api({ method: 'GET', url: '/api/properties', cookies: { okhunt_session: s } })).statusCode).toBe(401);
      const login = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: 'new password 1' } });
      expect(login.statusCode).toBe(401);
      // Re-enable + admin password reset works.
      await api({ method: 'PATCH', url: `/api/users/${memberId}`, payload: { disabled: false, password: 'reset by kai 1' } });
      const again = await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: 'reset by kai 1' } });
      expect(again.statusCode).toBe(200);
    });

    it("won't let the admin lock themself out", async () => {
      const [me] = await sql`SELECT id FROM users WHERE username = 'kai'`;
      const res = await api({ method: 'PATCH', url: `/api/users/${me.id}`, payload: { disabled: true } });
      expect(res.statusCode).toBe(400);
    });

    it('logs out', async () => {
      const s = sessionCookie(await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'sam', password: 'reset by kai 1' } }));
      await api({ method: 'POST', url: '/api/auth/logout', cookies: { okhunt_session: s } });
      expect((await api({ method: 'GET', url: '/api/properties', cookies: { okhunt_session: s } })).statusCode).toBe(401);
    });

    it('rate-limits repeated wrong passwords', async () => {
      const tries = [];
      for (let i = 0; i < 11; i++) {
        tries.push((await api({ method: 'POST', url: '/api/auth/login', cookies: {}, payload: { username: 'ratelimited', password: 'guess' + i } })).statusCode);
      }
      expect(tries.slice(0, 10).every((c) => c === 401)).toBe(true);
      expect(tries[10]).toBe(429);
    });
  });

  // ------------------------------------------------------------------ hunt logs
  describe('hunt logs', () => {
    const logId = randomUUID();
    const blindId = randomUUID();
    const logBody = (over: Record<string, unknown> = {}) => ({
      property_id: propertyId,
      pin_id: blindId,
      hunt_date: '2026-12-05',
      start_at: '2026-12-05T12:45:00Z',
      end_at: '2026-12-05T16:30:00Z',
      species: ['waterfowl'],
      wind_dir_deg: 340,
      wind_speed_ms: 5.4,
      temp_c: -2,
      pressure_hpa: 1024,
      weather_source: 'auto',
      harvests: [{ species: 'Mallard', count: 3, sex: 'male' }, { species: 'Gadwall', count: 1 }],
      waterfowl: {
        ducks_seen: 120, ducks_harvested: 4, species: ['mallard', 'gadwall'],
        flight_first_light: 'high', flight_mid_morning: 'medium', worked_decoys: 'yes', water_condition: 'partial_ice',
      },
      updated_at: at('2026-12-05T17:00:00Z'),
      ...over,
    });

    beforeAll(async () => {
      await api({ method: 'PUT', url: `/api/pins/${blindId}`, payload: pinBody({ name: 'Slough blind', updated_at: at('2026-12-01T00:00:00Z') }) });
    });

    it('saves a waterfowl log with harvests as one record', async () => {
      const res = await api({ method: 'PUT', url: `/api/hunt-logs/${logId}`, payload: logBody() });
      expect(res.statusCode).toBe(200);
      const log = res.json().record;
      expect(log.hunt_date).toBe('2026-12-05');
      expect(log.pin_name).toBe('Slough blind');
      expect(log.created_by_name).toBe('Kai');
      expect(log.harvests).toEqual([
        { species: 'Mallard', count: 3, sex: 'male', notes: '', hunter_id: null },
        { species: 'Gadwall', count: 1, sex: null, notes: '', hunter_id: null },
      ]);
      expect(log.waterfowl).toMatchObject({ ducks_seen: 120, flight_first_light: 'high', flight_afternoon: null, water_condition: 'partial_ice' });
    });

    it('lists logs by property and by pin', async () => {
      const byProp = await api({ method: 'GET', url: `/api/hunt-logs?property_id=${propertyId}` });
      expect(byProp.json()).toHaveLength(1);
      const byPin = await api({ method: 'GET', url: `/api/hunt-logs?property_id=${propertyId}&pin_id=${randomUUID()}` });
      expect(byPin.json()).toHaveLength(0);
    });

    it('ignores an older edit, including its waterfowl details', async () => {
      const older = await api({
        method: 'PUT', url: `/api/hunt-logs/${logId}`,
        payload: logBody({ notes: 'stale', waterfowl: null, updated_at: at('2026-12-05T16:00:00Z') }),
      });
      expect(older.json().applied).toBe(false);
      expect(older.json().record.notes).toBe('');
      expect(older.json().record.waterfowl.ducks_seen).toBe(120);
    });

    it('drops the waterfowl details when a newer edit removes them', async () => {
      const res = await api({
        method: 'PUT', url: `/api/hunt-logs/${logId}`,
        payload: logBody({ species: ['deer'], waterfowl: null, updated_at: at('2026-12-06T08:00:00Z') }),
      });
      expect(res.json().record.waterfowl).toBeNull();
    });

    it('keeps deer counts, fish caught and water temperature', async () => {
      const id = randomUUID();
      const res = await api({
        method: 'PUT', url: `/api/hunt-logs/${id}`,
        payload: logBody({ species: ['deer', 'fishing'], waterfowl: null, deer_seen: 7, bucks_seen: 2, fish_caught: 11, water_temp_c: 12.5 }),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().record).toMatchObject({ species: ['deer', 'fishing'], deer_seen: 7, bucks_seen: 2, fish_caught: 11, water_temp_c: 12.5 });
      // Not filled in: null, not 0.
      const blank = await api({ method: 'PUT', url: `/api/hunt-logs/${randomUUID()}`, payload: logBody({ waterfowl: null }) });
      expect(blank.json().record).toMatchObject({ deer_seen: null, bucks_seen: null, fish_caught: null, water_temp_c: null });
      await api({ method: 'DELETE', url: `/api/hunt-logs/${id}`, payload: { deleted_at: at('2026-12-06T09:00:00Z') } });
      await api({ method: 'DELETE', url: `/api/hunt-logs/${blank.json().record.id}`, payload: { deleted_at: at('2026-12-06T09:00:00Z') } });
    });

    it('rejects bad logs', async () => {
      const otherProp = randomUUID();
      await api({ method: 'PUT', url: `/api/properties/${otherProp}`, payload: { name: 'Elsewhere', updated_at: at('2026-01-01T00:00:00Z') } });
      const wrongPin = await api({ method: 'PUT', url: `/api/hunt-logs/${randomUUID()}`, payload: logBody({ property_id: otherProp }) });
      expect(wrongPin.statusCode).toBe(400);
      const backwards = await api({ method: 'PUT', url: `/api/hunt-logs/${randomUUID()}`, payload: logBody({ end_at: '2026-12-05T10:00:00Z' }) });
      expect(backwards.statusCode).toBe(400);
      const badFlight = await api({
        method: 'PUT', url: `/api/hunt-logs/${randomUUID()}`,
        payload: logBody({ waterfowl: { flight_first_light: 'insane' } }),
      });
      expect(badFlight.statusCode).toBe(400);
    });

    it('soft-deletes a log', async () => {
      const del = await api({ method: 'DELETE', url: `/api/hunt-logs/${logId}`, payload: { deleted_at: at('2026-12-07T00:00:00Z') } });
      expect(del.json().applied).toBe(true);
      expect((await api({ method: 'GET', url: `/api/hunt-logs?property_id=${propertyId}` })).json()).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------ weather
  describe('weather', () => {
    it('returns the nearest hour from the forecast API for recent times', async () => {
      const time = new Date(Date.now() - 2 * 86400_000);
      time.setUTCHours(7, 20, 0, 0); // nearest hour: 07:00
      const res = await api({ method: 'GET', url: `/api/weather/at?lat=36.1251&lon=-97.0551&time=${time.toISOString()}` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        temp_c: 2, wind_speed_ms: 4.5, wind_dir_deg: 0, pressure_hpa: 1021.4, cloud_pct: 75, precip_mm: null,
        source: 'open-meteo-forecast',
      });
      expect(res.json().time).toMatch(/T07:00:00/);
      expect(weatherCalls.at(-1)).toContain('api.open-meteo.com');
      expect(weatherCalls.at(-1)).toContain('latitude=36.13');
    });

    it('uses the archive API for old dates, and caches the day', async () => {
      const before = weatherCalls.length;
      for (const hour of ['12', '15']) {
        const res = await api({ method: 'GET', url: `/api/weather/at?lat=36.12&lon=-97.05&time=2024-11-20T${hour}:00:00Z` });
        expect(res.json().source).toBe('open-meteo-archive');
      }
      expect(weatherCalls.length - before).toBe(1);
      expect(weatherCalls.at(-1)).toContain('archive-api.open-meteo.com');
    });

    it('retries once when the connection drops', async () => {
      const res = await api({ method: 'GET', url: '/api/weather/at?lat=35&lon=-97&time=2024-11-21T12:00:00Z' });
      expect(res.statusCode).toBe(200);
      expect(weatherCalls.filter((c) => c.includes('latitude=35.00'))).toHaveLength(2);
    });

    it('rejects far-future times and bad coordinates', async () => {
      expect((await api({ method: 'GET', url: '/api/weather/at?lat=36&lon=-97&time=2099-01-01T00:00:00Z' })).statusCode).toBe(400);
      expect((await api({ method: 'GET', url: '/api/weather/at?lat=360&lon=-97&time=2024-01-01T00:00:00Z' })).statusCode).toBe(400);
    });
  });

  // ------------------------------------------------------------------ photos
  describe('photos', () => {
    const photoId = randomUUID();
    const photoPin = randomUUID();
    // The smallest valid-looking JPEG start: FF D8 FF + some bytes.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);

    beforeAll(async () => {
      await api({ method: 'PUT', url: `/api/pins/${photoPin}`, payload: pinBody({ type: 'trail_camera', name: 'Cam 1' }) });
    });

    it('saves a record, then the image, then serves it back', async () => {
      const rec = await api({
        method: 'PUT', url: `/api/photos/${photoId}`,
        payload: { property_id: propertyId, pin_id: photoPin, caption: 'Big 8', updated_at: at('2026-12-01T00:00:00Z') },
      });
      expect(rec.json().record).toMatchObject({ has_file: false, caption: 'Big 8', created_by_name: 'Kai' });

      const up = await api({ method: 'PUT', url: `/api/photos/${photoId}/file`, headers: { 'content-type': 'image/jpeg' }, payload: jpeg });
      expect(up.statusCode).toBe(200);
      expect(up.json()).toMatchObject({ has_file: true, mime_type: 'image/jpeg', size_bytes: jpeg.length });

      const file = await api({ method: 'GET', url: `/api/photos/${photoId}/file` });
      expect(file.headers['content-type']).toBe('image/jpeg');
      expect(file.rawPayload.equals(jpeg)).toBe(true);
      expect((await api({ method: 'GET', url: `/api/photos/${photoId}/file`, cookies: {} })).statusCode).toBe(401);

      const list = await api({ method: 'GET', url: `/api/photos?pin_id=${photoPin}` });
      expect(list.json()).toHaveLength(1);
    });

    it('rejects files that are not what they claim', async () => {
      const fake = await api({ method: 'PUT', url: `/api/photos/${photoId}/file`, headers: { 'content-type': 'image/png' }, payload: jpeg });
      expect(fake.statusCode).toBe(400);
      const noRecord = await api({ method: 'PUT', url: `/api/photos/${randomUUID()}/file`, headers: { 'content-type': 'image/jpeg' }, payload: jpeg });
      expect(noRecord.statusCode).toBe(404);
      const both = await api({
        method: 'PUT', url: `/api/photos/${randomUUID()}`,
        payload: { property_id: propertyId, pin_id: photoPin, hunt_log_id: randomUUID(), updated_at: at('2026-12-01T00:00:00Z') },
      });
      expect(both.statusCode).toBe(400);
    });

    it('soft-deletes a photo', async () => {
      await api({ method: 'DELETE', url: `/api/photos/${photoId}`, payload: { deleted_at: at('2026-12-02T00:00:00Z') } });
      expect((await api({ method: 'GET', url: `/api/photos?pin_id=${photoPin}` })).json()).toHaveLength(0);
      expect((await api({ method: 'GET', url: `/api/photos/${photoId}/file` })).statusCode).toBe(404);
    });
  });

  // ------------------------------------------------------------------ duck forecast
  describe('duck forecast', () => {
    it('gives new properties the default freeze check-in spots', async () => {
      const res = await api({ method: 'GET', url: `/api/properties/${propertyId}` });
      expect(res.json().north_locations.map((l: { name: string }) => l.name)).toContain('Devils Lake, ND');
    });

    it('has no forecast until the worker or a refresh runs', async () => {
      const res = await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}` });
      expect(res.json()).toEqual({ prediction: null });
    });

    it('refuses a property without a boundary', async () => {
      const bare = randomUUID();
      await api({ method: 'PUT', url: `/api/properties/${bare}`, payload: { name: 'No lines yet', updated_at: at('2026-01-01T00:00:00Z') } });
      const res = await api({ method: 'POST', url: '/api/predictions/refresh', payload: { property_id: bare } });
      expect(res.statusCode).toBe(400);
    });

    it('fetches weather, scores 7 days and suggests blinds for the wind', async () => {
      const res = await api({ method: 'POST', url: '/api/predictions/refresh', payload: { property_id: propertyId } });
      expect(res.statusCode).toBe(200);
      const p = res.json().prediction;
      expect(p.days).toHaveLength(7);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
      expect(p.days[0].date).toBe(today);
      const day = p.days[1];
      const keys = day.factors.map((f: { key: string }) => f.key);
      expect(keys).toEqual(expect.arrayContaining(['north_wind', 'wind_good', 'north_freeze']));
      expect(day.score).toBe(8.5); // 5 + 1 + 1 + 1.5
      // "Slough blind" (good winds N, NW) fits a NW wind; the trail camera isn't a blind.
      expect(day.blinds).toEqual([expect.objectContaining({ name: 'Slough blind', fit: 'good' })]);
      // Two requests: the property, and all four freeze spots at once.
      expect(forecastCalls).toHaveLength(2);
      expect(forecastCalls[1].split('latitude=')[1].split('&')[0].split(',')).toHaveLength(4);
      const [snap] = await sql`SELECT count(*)::int AS n FROM forecast_snapshots WHERE property_id = ${propertyId}`;
      expect(snap.n).toBe(5);
    });

    it('does not hammer the weather service: refreshes at most every 10 minutes', async () => {
      await api({ method: 'POST', url: '/api/predictions/refresh', payload: { property_id: propertyId } });
      expect(forecastCalls).toHaveLength(2);
      const res = await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}` });
      expect(res.json().prediction.days).toHaveLength(7);
    });

    it("keeps today's score for learning, for each forecast", async () => {
      const rows = await sql`
        SELECT species, to_char(day, 'YYYY-MM-DD') AS day, source, score FROM day_scores
        WHERE property_id = ${propertyId} ORDER BY species`;
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
      const get = async (species: string) =>
        (await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}&species=${species}` })).json().prediction;
      // Stored BEFORE learning: the general rules' score for today.
      expect(rows).toEqual(await Promise.all(['deer', 'duck', 'fish'].map(async (species) =>
        ({ species, day: today, source: 'forecast', score: (await get(species)).days[0].base_score }))));
    });

    it('serves deer and fish forecasts from the same weather', async () => {
      const calls = forecastCalls.length;
      const standId = randomUUID();
      await api({ method: 'PUT', url: `/api/pins/${standId}`, payload: pinBody({ type: 'stand', name: 'Creek stand', good_winds: ['NW'] }) });
      const get = async (species: string) =>
        (await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}&species=${species}` })).json().prediction;

      const deer = await get('deer');
      expect(deer.species).toBe('deer');
      expect(deer.learning).toBeNull();
      expect(deer.days).toHaveLength(7);
      const d = deer.days[1];
      // Deer: 30 minutes before sunrise to 30 minutes after sunset.
      expect(Date.parse(d.shooting.end) - Date.parse(d.sunset)).toBe(30 * 60_000);
      expect(d.windows.map((w: { label: string }) => w.label)).toEqual(['Morning sit', 'Midday', 'Evening sit']);
      // Stands only (not the duck blind), for the morning AND the evening wind.
      expect(d.blinds).toEqual([expect.objectContaining({ name: 'Creek stand', fit: 'good' })]);
      expect(d.evening_blinds).toEqual([expect.objectContaining({ name: 'Creek stand', fit: 'good' })]);

      const fish = await get('fish');
      const f = fish.days[1];
      expect(f.blinds).toEqual([]);
      expect(f.shooting).toBeUndefined();
      // The fake weather is a steady 5 °C (41 °F): cold water.
      expect(f.summary.water_f).toBe(41);
      expect(f.factors[0]).toMatchObject({ key: 'water_cold', points: -1.5 });
      expect(f.solunar.filter((s: { kind: string }) => s.kind === 'major')).toHaveLength(2);
      expect(f.notes).toHaveLength(2);

      // No extra weather downloads: all three came from one refresh.
      expect(forecastCalls.length).toBe(calls);
      expect((await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}&species=bass` })).statusCode).toBe(400);
      await api({ method: 'DELETE', url: `/api/pins/${standId}`, payload: { deleted_at: at('2026-12-09T00:00:00Z') } });
    });

    it('serves the saved hourly wind for the map, with no new download', async () => {
      const calls = forecastCalls.length;
      const res = await api({ method: 'GET', url: `/api/wind?property_id=${propertyId}` });
      expect(res.statusCode).toBe(200);
      const { wind } = res.json();
      expect(wind.property_id).toBe(propertyId);
      // 2 hours back to ~74 ahead: enough to cover tomorrow from a day-old copy.
      expect(wind.hours.length).toBeGreaterThanOrEqual(75);
      expect(wind.hours.length).toBeLessThanOrEqual(77);
      expect(Date.parse(wind.hours[0].time)).toBeLessThanOrEqual(Date.now() - 3600_000);
      expect(wind.hours[0]).toEqual({ time: expect.stringMatching(/Z$/), deg: 315, mph: 13.4 });
      expect(forecastCalls.length).toBe(calls);
      // A property with no forecast yet has no wind.
      expect((await api({ method: 'GET', url: `/api/wind?property_id=${randomUUID()}` })).json()).toEqual({ wind: null });
      expect((await api({ method: 'GET', url: '/api/wind?property_id=nope' })).statusCode).toBe(400);
    });

    it('learns from logged duck hunts, rebuilding past days from old weather', async () => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
      const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() - 86400_000));
      const duckLog = (hunt_date: string, ducks_seen: number) => api({
        method: 'PUT', url: `/api/hunt-logs/${randomUUID()}`,
        payload: {
          property_id: propertyId, hunt_date, species: ['waterfowl'], updated_at: at('2026-12-09T00:00:00Z'),
          waterfowl: { flight_first_light: 'high', ducks_seen },
        },
      });
      expect((await duckLog(today, 120)).statusCode).toBe(200);
      expect((await duckLog(yesterday, 150)).statusCode).toBe(200);

      // Yesterday has no stored score: the worker rebuilds it from past weather.
      const calls = forecastCalls.length;
      expect(await backfillDayScores(sql, { fetchFn: fakeForecast(forecastCalls), ...loadPredictorConfig() }, propertyId)).toBe(1);
      expect(forecastCalls.slice(calls).every((u) => u.includes('start_date='))).toBe(true);
      const [hist] = await sql`SELECT source FROM day_scores WHERE property_id = ${propertyId} AND day = ${yesterday}`;
      expect(hist.source).toBe('history');
      // Nothing left to rebuild.
      expect(await backfillDayScores(sql, { fetchFn: fakeForecast(forecastCalls), ...loadPredictorConfig() }, propertyId)).toBe(0);

      const p = (await api({ method: 'GET', url: `/api/predictions?property_id=${propertyId}` })).json().prediction;
      expect(p.learning.hunts).toBe(2);
      expect(p.learning.overall).toBeGreaterThan(0); // both hunts beat a forecast of ~7
      const day = p.days[1];
      expect(day.score).toBeGreaterThan(day.base_score);
      expect(day.factors.at(-1)).toMatchObject({ key: 'your_logs' });
      expect(day.factors.at(-1).text).toMatch(/^Your hunt logs \(2 hunts\)/);
    });
  });

  // ------------------------------------------------------------------ trail cameras
  describe('trail camera photos', () => {
    const cam = randomUUID();
    beforeAll(async () => {
      await api({ method: 'PUT', url: `/api/pins/${cam}`, payload: pinBody({ type: 'trail_camera', name: 'Creek cam' }) });
    });

    it('saves tags and the time the camera took the picture', async () => {
      const id = randomUUID();
      const res = await api({
        method: 'PUT', url: `/api/photos/${id}`,
        payload: {
          property_id: propertyId, pin_id: cam, tags: ['buck', 'doe'],
          taken_at: at('2026-11-28T12:42:13Z'), updated_at: at('2026-12-01T00:00:00Z'),
        },
      });
      expect(res.json().record).toMatchObject({ tags: ['buck', 'doe'], taken_at: '2026-11-28T12:42:13.000Z' });
      // Retag later.
      const edit = await api({
        method: 'PUT', url: `/api/photos/${id}`,
        payload: { property_id: propertyId, pin_id: cam, tags: ['hogs'], taken_at: at('2026-11-28T12:42:13Z'), updated_at: at('2026-12-02T00:00:00Z') },
      });
      expect(edit.json().record.tags).toEqual(['hogs']);
    });

    it('rejects unknown tags', async () => {
      const res = await api({
        method: 'PUT', url: `/api/photos/${randomUUID()}`,
        payload: { property_id: propertyId, pin_id: cam, tags: ['bigfoot'], updated_at: at('2026-12-01T00:00:00Z') },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ------------------------------------------------------------------ tracks
  describe('GPS tracks', () => {
    const trackId = randomUUID();
    const t0 = Date.parse('2026-12-05T12:00:00Z') / 1000;
    // About 1.1 km due north (0.01° of latitude), in three fixes.
    const points = [[-97.055, 36.12, t0], [-97.055, 36.125, t0 + 300], [-97.055, 36.13, t0 + 600]];

    it('saves a track and gives back its points, times and length', async () => {
      const res = await api({
        method: 'PUT', url: `/api/tracks/${trackId}`,
        payload: { property_id: propertyId, name: 'Walk to north blind', points, updated_at: at('2026-12-05T12:10:00Z') },
      });
      expect(res.statusCode).toBe(200);
      const { record } = res.json();
      expect(record.points).toEqual(points);
      expect(record.kind).toBe('walk');
      expect(record.started_at).toBe('2026-12-05T12:00:00.000Z');
      expect(record.ended_at).toBe('2026-12-05T12:10:00.000Z');
      expect(record.length_m).toBeGreaterThan(1100);
      expect(record.length_m).toBeLessThan(1120);
      expect(record.created_by_name).toBe('Kai');
      const list = await api({ method: 'GET', url: `/api/tracks?property_id=${propertyId}` });
      expect(list.json().map((t: { id: string }) => t.id)).toEqual([trackId]);
    });

    it('ignores an older edit and rejects bad tracks', async () => {
      const old = await api({
        method: 'PUT', url: `/api/tracks/${trackId}`,
        payload: { property_id: propertyId, name: 'Old name', points, updated_at: at('2026-12-05T12:00:00Z') },
      });
      expect(old.json()).toMatchObject({ applied: false, record: { name: 'Walk to north blind' } });
      const one = await api({ method: 'PUT', url: `/api/tracks/${randomUUID()}`, payload: { property_id: propertyId, points: [points[0]], updated_at: at('2026-12-05T12:00:00Z') } });
      expect(one.statusCode).toBe(400);
      const backwards = await api({ method: 'PUT', url: `/api/tracks/${randomUUID()}`, payload: { property_id: propertyId, points: [points[1], points[0]], updated_at: at('2026-12-05T12:00:00Z') } });
      expect(backwards.statusCode).toBe(400);
    });

    it('soft-deletes a track', async () => {
      const del = await api({ method: 'DELETE', url: `/api/tracks/${trackId}`, payload: { deleted_at: at('2026-12-06T00:00:00Z') } });
      expect(del.json().applied).toBe(true);
      expect((await api({ method: 'GET', url: `/api/tracks?property_id=${propertyId}` })).json()).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------ stand assignments
  describe('stand assignments', () => {
    const stand = randomUUID();
    const aId = randomUUID();
    let me = '';
    beforeAll(async () => {
      await api({ method: 'PUT', url: `/api/pins/${stand}`, payload: pinBody({ type: 'stand', name: 'Oak stand' }) });
      me = (await api({ method: 'GET', url: '/api/auth/status' })).json().user.id;
    });

    it('books a hunter on a stand for a morning', async () => {
      const res = await api({
        method: 'PUT', url: `/api/stand-assignments/${aId}`,
        payload: { pin_id: stand, user_id: me, hunt_date: '2026-12-12', period: 'am', updated_at: at('2026-12-08T00:00:00Z') },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().record).toMatchObject({ pin_id: stand, property_id: propertyId, user_id: me, hunt_date: '2026-12-12', period: 'am' });
    });

    it('allows a clash (the app warns instead) and filters by date', async () => {
      const clash = await api({
        method: 'PUT', url: `/api/stand-assignments/${randomUUID()}`,
        payload: { pin_id: stand, user_id: me, hunt_date: '2026-12-12', updated_at: at('2026-12-08T00:00:00Z') },
      });
      expect(clash.json().record.period).toBe('all');
      const all = (await api({ method: 'GET', url: `/api/stand-assignments?property_id=${propertyId}` })).json();
      expect(all).toHaveLength(2);
      const later = (await api({ method: 'GET', url: `/api/stand-assignments?property_id=${propertyId}&from=2026-12-13` })).json();
      expect(later).toHaveLength(0);
    });

    it('rejects a missing stand or hunter', async () => {
      const noPin = await api({ method: 'PUT', url: `/api/stand-assignments/${randomUUID()}`, payload: { pin_id: randomUUID(), user_id: me, hunt_date: '2026-12-12', updated_at: at('2026-12-08T00:00:00Z') } });
      expect(noPin.statusCode).toBe(400);
      const noUser = await api({ method: 'PUT', url: `/api/stand-assignments/${randomUUID()}`, payload: { pin_id: stand, user_id: randomUUID(), hunt_date: '2026-12-12', updated_at: at('2026-12-08T00:00:00Z') } });
      expect(noUser.statusCode).toBe(400);
    });

    it('soft-deletes an assignment', async () => {
      await api({ method: 'DELETE', url: `/api/stand-assignments/${aId}`, payload: { deleted_at: at('2026-12-09T00:00:00Z') } });
      expect((await api({ method: 'GET', url: `/api/stand-assignments?property_id=${propertyId}` })).json()).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ phone alerts
  describe('phone alerts', () => {
    const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } });

    it('makes its keys once and keeps them', async () => {
      const a = (await api({ method: 'GET', url: '/api/push/key' })).json().publicKey;
      forgetCachedKeys();
      const b = (await api({ method: 'GET', url: '/api/push/key' })).json().publicKey;
      expect(a).toMatch(/^[A-Za-z0-9_-]{80,}$/);
      expect(b).toBe(a);
    });

    it('subscribes a phone and sends it a test', async () => {
      const res = await api({ method: 'PUT', url: '/api/push/subscription', payload: sub('https://push.example/kai-phone') });
      expect(res.statusCode).toBe(200);
      const report = (await api({ method: 'POST', url: '/api/push/test' })).json();
      expect(report).toEqual({ sent: 1, failed: 0, removed: 0 });
      expect(pushed.at(-1)).toMatchObject({ endpoint: 'https://push.example/kai-phone', msg: { title: 'OK Hunt' } });
    });

    it('only accepts https push services', async () => {
      const res = await api({ method: 'PUT', url: '/api/push/subscription', payload: sub('http://push.example/x') });
      expect(res.statusCode).toBe(400);
    });

    it('forgets a phone the push service says is gone', async () => {
      await api({ method: 'PUT', url: '/api/push/subscription', payload: sub('https://push.example/gone-phone') });
      const report = (await api({ method: 'POST', url: '/api/push/test' })).json();
      expect(report).toEqual({ sent: 1, failed: 0, removed: 1 });
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM push_subscriptions`;
      expect(n).toBe(1);
    });

    it('announces a Great day tomorrow, once', async () => {
      const day = (date: string, label: DayForecast['label'], score: number) =>
        ({
          date, label, score,
          factors: [{ key: 'north_freeze', points: 1.5, text: 'Hard freeze up north should push new birds down.' }],
          windows: [], shooting: { start: '', end: '' }, sunrise: '', sunset: '',
          summary: { high_f: 40, low_f: 25, wind_from: 'NW', wind_deg: 315, wind_mph: 13.4, cloud_pct: 50, precip_in: 0 },
        }) as DayForecast;
      // Today Great (too late), tomorrow Great, day after Fair, 3 days out Great (too far).
      const days = [day('2026-12-10', 'Great', 9), day('2026-12-11', 'Great', 8.5), day('2026-12-12', 'Fair', 4), day('2026-12-13', 'Great', 9)];
      const before = pushed.length;
      const sent = await sendGreatDayAlerts(sql, push, propertyId, days);
      expect(sent.map((s) => s.date)).toEqual(['2026-12-11']);
      expect(pushed.slice(before)).toHaveLength(1);
      expect(pushed.at(-1)!.msg).toMatchObject({
        title: 'Tomorrow looks great for ducks',
        body: 'Test Ranch: 8.5/10. Hard freeze up north should push new birds down. NW wind 13 mph at first light.',
        url: `/?forecast=${propertyId}`,
      });
      // The next worker run three hours later says nothing new.
      expect(await sendGreatDayAlerts(sql, push, propertyId, days)).toEqual([]);
      expect(pushed).toHaveLength(before + 1);
    });

    it('lets each phone pick which forecasts alert it', async () => {
      const ep = 'https://push.example/kai-phone';
      const topics = async () => (await api({ method: 'GET', url: `/api/push/subscription?endpoint=${encodeURIComponent(ep)}` })).json().topics;
      expect(await topics()).toEqual(['duck']); // the default
      await api({ method: 'PUT', url: '/api/push/subscription', payload: { ...sub(ep), topics: ['deer', 'fish'] } });
      expect(await topics()).toEqual(['deer', 'fish']);
      // Re-sent on app open without topics: the choice is kept.
      await api({ method: 'PUT', url: '/api/push/subscription', payload: sub(ep) });
      expect(await topics()).toEqual(['deer', 'fish']);

      const day = (date: string) =>
        ({
          date, label: 'Great', score: 9,
          factors: [{ key: 'rut_chasing', points: 1.5, text: 'Rut chasing phase: bucks on their feet all day.' }],
          windows: [], sunrise: '', sunset: '',
          summary: { high_f: 40, low_f: 25, wind_from: 'N', wind_deg: 0, wind_mph: 6, cloud_pct: 50, precip_in: 0, water_f: 58 },
        }) as DayForecast;
      const days = [day('2026-11-08'), day('2026-11-09')];
      const before = pushed.length;
      // Ducks are off for this phone now: nothing sent, and the alert isn't used up.
      expect(await sendGreatDayAlerts(sql, push, propertyId, days, 'duck')).toEqual([]);
      expect(await sendGreatDayAlerts(sql, push, propertyId, days, 'deer')).toHaveLength(1);
      expect(pushed.at(-1)!.msg).toMatchObject({
        title: 'Tomorrow looks great for deer',
        body: 'Test Ranch: 9/10. Rut chasing phase: bucks on their feet all day. N wind 6 mph at dawn and dusk.',
        url: `/?forecast=${propertyId}&species=deer`,
      });
      // Fish has its own "once per day" record.
      await sendGreatDayAlerts(sql, push, propertyId, days, 'fish');
      expect(pushed.at(-1)!.msg.title).toBe('Tomorrow looks great for fishing');
      expect(pushed.at(-1)!.msg.body).toMatch(/Water about 58°F\.$/);
      expect(pushed).toHaveLength(before + 2);
    });

    it('turns alerts off', async () => {
      await api({ method: 'DELETE', url: '/api/push/subscription', payload: { endpoint: 'https://push.example/kai-phone' } });
      expect((await api({ method: 'POST', url: '/api/push/test' })).json()).toEqual({ sent: 0, failed: 0, removed: 0 });
    });
  });

  // ------------------------------------------------------------------ server health
  describe('properties in several pieces', () => {
    // Boxes 0.01° wide; `box(x)` starts at longitude -97.2 + x.
    const box = (x: number, y = 0) => [[
      [-97.2 + x, 36.2 + y], [-97.19 + x, 36.2 + y], [-97.19 + x, 36.21 + y], [-97.2 + x, 36.21 + y], [-97.2 + x, 36.2 + y],
    ]];
    // Every property made here is deleted afterwards: the health check
    // expects each property with a boundary to have a forecast.
    const made: string[] = [];
    const put = (id: string, name: string, boundary: unknown, when = '2026-03-01T00:00:00Z') => {
      made.push(id);
      return api({ method: 'PUT', url: `/api/properties/${id}`, payload: { name, boundary, updated_at: at(when) } });
    };
    afterAll(async () => {
      for (const id of made) await api({ method: 'DELETE', url: `/api/properties/${id}`, payload: { deleted_at: at('2026-06-01T00:00:00Z') } });
    });

    it('keeps separate fields as separate pieces, and joins pieces that share an edge', async () => {
      const id = randomUUID();
      // Two fields with a gap between them.
      let res = await put(id, 'Split', { type: 'MultiPolygon', coordinates: [box(0), box(0.02)] });
      expect(res.statusCode).toBe(200);
      expect(res.json().record.boundary.coordinates).toHaveLength(2);
      const acresOne = (await put(randomUUID(), 'One', { type: 'Polygon', coordinates: box(0) })).json().record.acres;
      expect(res.json().record.acres).toBeCloseTo(acresOne * 2, 0);
      // A third field right next to the first (shared edge) becomes part of it.
      res = await put(id, 'Split', { type: 'MultiPolygon', coordinates: [box(0), box(0.02), box(0.01)] }, '2026-03-02T00:00:00Z');
      expect(res.statusCode).toBe(200);
      expect(res.json().record.boundary.coordinates).toHaveLength(1);
      expect(res.json().record.acres).toBeCloseTo(acresOne * 3, 0);
    });

    it('still rejects a piece whose own lines cross, naming the piece', async () => {
      const res = await put(randomUUID(), 'Bad', { type: 'MultiPolygon', coordinates: [box(0), bowTie.coordinates] });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/piece 2/);
    });

    it('combines two properties: boundary, pins, logs, bookings move; the other is deleted', async () => {
      const home = randomUUID(), field = randomUUID();
      await put(home, 'Home', { type: 'Polygon', coordinates: box(0, 0.1) });
      await put(field, 'East field', { type: 'Polygon', coordinates: box(0.03, 0.1) });
      const pin = randomUUID(), log = randomUUID(), booking = randomUUID();
      await api({ method: 'PUT', url: `/api/pins/${pin}`, payload: {
        property_id: field, type: 'stand', name: 'East stand',
        geom: { type: 'Point', coordinates: [-97.165, 36.305] }, updated_at: at('2026-03-01T00:00:00Z') } });
      await api({ method: 'PUT', url: `/api/hunt-logs/${log}`, payload: {
        property_id: field, pin_id: pin, hunt_date: '2026-03-01', updated_at: at('2026-03-01T00:00:00Z') } });
      const me = (await api({ method: 'GET', url: '/api/auth/status' })).json().user.id;
      await api({ method: 'PUT', url: `/api/stand-assignments/${booking}`, payload: {
        pin_id: pin, user_id: me, hunt_date: '2026-03-05', updated_at: at('2026-03-01T00:00:00Z') } });
      const seqBefore = (await api({ method: 'GET', url: '/api/sync?since=0' })).json().seq;

      expect((await api({ method: 'POST', url: `/api/properties/${home}/merge`, payload: { from_id: home } })).statusCode).toBe(400);
      const res = await api({ method: 'POST', url: `/api/properties/${home}/merge`, payload: { from_id: field } });
      expect(res.statusCode).toBe(200);
      expect(res.json().record.boundary.coordinates).toHaveLength(2);

      // Phones see every moved record in their next sync.
      const changes = (await api({ method: 'GET', url: `/api/sync?since=${seqBefore}` })).json();
      expect(changes.pins.find((p: { id: string }) => p.id === pin).property_id).toBe(home);
      expect(changes.hunt_logs.find((l: { id: string }) => l.id === log).property_id).toBe(home);
      expect(changes.stand_assignments.find((a: { id: string }) => a.id === booking).property_id).toBe(home);
      expect(changes.properties.find((p: { id: string }) => p.id === field).deleted_at).toBeTruthy();
      // The pin was moved, not deleted with its old property.
      expect(changes.pins.find((p: { id: string }) => p.id === pin).deleted_at).toBeNull();
      // Combining with a deleted property is refused.
      expect((await api({ method: 'POST', url: `/api/properties/${home}/merge`, payload: { from_id: field } })).statusCode).toBe(404);
    });
  });

  describe('planning: seasons, harvest hunters, tomorrow\'s plan', () => {
    it('stores seasons and sends them to phones', async () => {
      const id = randomUUID();
      const body = {
        name: 'Deer gun', species: 'deer', start_date: '2026-11-21', end_date: '2026-12-06',
        bag_limit: 6, limit_per: 'season', limit_sex: 'any', updated_at: at('2026-12-01T00:00:00Z'),
      };
      const put = await api({ method: 'PUT', url: `/api/seasons/${id}`, payload: body });
      expect(put.statusCode).toBe(200);
      expect(put.json().record).toMatchObject({ name: 'Deer gun', start_date: '2026-11-21', bag_limit: 6, notes: '' });
      expect((await api({ method: 'GET', url: '/api/seasons' })).json()).toHaveLength(1);
      const sync = (await api({ method: 'GET', url: '/api/sync?since=0' })).json();
      expect(sync.seasons.map((x: { id: string }) => x.id)).toContain(id);
      // Ends before it starts: refused.
      const bad = await api({ method: 'PUT', url: `/api/seasons/${randomUUID()}`, payload: { ...body, end_date: '2026-11-01' } });
      expect(bad.statusCode).toBe(400);
      const del = await api({ method: 'DELETE', url: `/api/seasons/${id}`, payload: { deleted_at: at('2026-12-02T00:00:00Z') } });
      expect(del.json().record.deleted_at).toBeTruthy();
      expect((await api({ method: 'GET', url: '/api/seasons' })).json()).toHaveLength(0);
    });

    it('keeps who took each harvest', async () => {
      const [me] = await sql`SELECT id FROM users WHERE username = 'kai'`;
      const id = randomUUID();
      const res = await api({
        method: 'PUT', url: `/api/hunt-logs/${id}`,
        payload: {
          property_id: propertyId, hunt_date: '2026-11-25', species: ['deer'], updated_at: at('2026-12-01T00:00:00Z'),
          harvests: [{ species: 'Buck', count: 1, sex: 'male', hunter_id: me.id }, { species: 'Doe' }],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().record.harvests).toEqual([
        { species: 'Buck', count: 1, sex: 'male', notes: '', hunter_id: me.id },
        { species: 'Doe', count: 1, sex: null, notes: '', hunter_id: null },
      ]);
    });

    it("sends tomorrow's plan in the evening, once, to phones that want it", async () => {
      const [me] = await sql`SELECT id FROM users WHERE username = 'kai'`;
      const ep = 'https://push.example/kai-phone';
      const sub = { endpoint: ep, keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } };
      await api({ method: 'PUT', url: '/api/push/subscription', payload: { ...sub, topics: ['plan'] } });

      const pinId = randomUUID();
      await api({ method: 'PUT', url: `/api/pins/${pinId}`, payload: pinBody({ type: 'stand', name: 'Plan stand', good_winds: ['NW'] }) });
      const today = localDay(Date.now(), 'America/Chicago');
      const tomorrow = localDay(Date.now(), 'America/Chicago', 1);
      await api({
        method: 'PUT', url: `/api/stand-assignments/${randomUUID()}`,
        payload: { pin_id: pinId, user_id: me.id, hunt_date: tomorrow, period: 'am', updated_at: at('2026-12-01T00:00:00Z') },
      });

      // 3 PM: too early.
      expect(await sendPlanAlerts(sql, push, new Date(zonedTimeToUtc(`${today}T15:00:00`, 'America/Chicago')))).toEqual([]);
      const before = pushed.length;
      const evening = new Date(zonedTimeToUtc(`${today}T19:30:00`, 'America/Chicago'));
      expect(await sendPlanAlerts(sql, push, evening)).toEqual([{ property_id: propertyId, user_id: me.id }]);
      expect(pushed.slice(before)).toHaveLength(1);
      const msg = pushed.at(-1)!.msg;
      expect(msg.title).toBe('Tomorrow at Test Ranch');
      // The fake weather is a steady NW wind of about 13 mph: right for this stand.
      expect(msg.body).toMatch(/^Plan stand, morning: NW 13 mph at \d{1,2}(:\d\d)? AM, good wind\. Legal light \d{1,2}(:\d\d)? AM\. Best forecast: \w+ [\d.]+ \(\w+\)\.$/);
      expect(msg.url).toBe(`/?plan=1&property=${propertyId}`);
      // An hour later: already sent.
      expect(await sendPlanAlerts(sql, push, new Date(evening.getTime() + 3600_000))).toEqual([]);
      await api({ method: 'DELETE', url: `/api/pins/${pinId}`, payload: { deleted_at: at('2026-12-09T00:00:00Z') } });
      await api({ method: 'DELETE', url: '/api/push/subscription', payload: { endpoint: ep } });
    });
  });

  describe('server health', () => {
    const backup = (hoursAgo: number, ok = true, message = 'Restore test passed.') => sql`
      INSERT INTO backup_runs (started_at, ok, verified, file, db_bytes, photo_files, disk_free_bytes, disk_total_bytes, message)
      VALUES (now() - ${hoursAgo} * interval '1 hour', ${ok}, ${ok}, 'db/db-x.dump', 12345, 3, 50e9, 100e9, ${message})`;
    const kinds = async () => (await api({ method: 'GET', url: '/api/admin/health' })).json().problems.map((p: { kind: string }) => p.kind);

    it('is for admins only', async () => {
      // Logging in is rate-limited by now (an earlier test), so make the
      // member's session directly.
      const user = (await api({ method: 'POST', url: '/api/users', payload: { username: 'cody', display_name: 'Cody', password: 'deer camp 2026' } })).json();
      const cody = randomUUID();
      await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${hashToken(cody)}, ${user.id}, now() + interval '1 day')`;
      expect((await api({ method: 'GET', url: '/api/admin/health', cookies: { okhunt_session: cody } })).statusCode).toBe(403);
    });

    it('says when no backup has run, then when one is late or failed', async () => {
      expect(await kinds()).toContain('backup_none');
      await backup(2);
      const h = (await api({ method: 'GET', url: '/api/admin/health' })).json();
      expect(h.problems.map((p: { kind: string }) => p.kind)).not.toContain('backup_none');
      expect(h.backup.last).toMatchObject({ ok: true, verified: true, file: 'db/db-x.dump', db_bytes: 12345 });
      expect(h.backup.disk).toEqual({ free_bytes: 50e9, total_bytes: 100e9 });
      expect(h.counts.users).toBeGreaterThan(0);
      expect(h.data_disk.total_bytes).toBeGreaterThan(0);

      await sql`DELETE FROM backup_runs`;
      await backup(40);
      expect(await kinds()).toContain('backup_old');
      await backup(1, false, 'Failed while dumping the database.');
      const failed = (await api({ method: 'GET', url: '/api/admin/health' })).json().problems.find((p: { kind: string }) => p.kind === 'backup_failed');
      expect(failed.text).toMatch(/Failed while dumping the database/);
    });

    it('notices forecasts that stopped updating', async () => {
      const h = await collectHealth(sql, os.tmpdir(), new Date(Date.now() + 10 * 3600_000));
      expect(h.problems.find((p) => p.kind === 'forecast_stale')?.text).toContain('Test Ranch');
      const now = await collectHealth(sql, os.tmpdir());
      expect(now.problems.map((p) => p.kind)).not.toContain('forecast_stale');
    });

    it("alerts admins' phones once a day per problem", async () => {
      await api({ method: 'PUT', url: '/api/push/subscription', payload: { endpoint: 'https://push.example/admin-phone', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } } });
      const problems = [{ kind: 'backup_old', text: 'No backup for 40 hours.' }];
      const before = pushed.length;
      expect(await alertAdmins(sql, push, problems, '2026-12-10')).toEqual(['backup_old']);
      expect(pushed.at(-1)!.msg).toMatchObject({ title: 'OK Hunt server needs attention', body: 'No backup for 40 hours.' });
      expect(await alertAdmins(sql, push, problems, '2026-12-10')).toEqual([]);
      expect(await alertAdmins(sql, push, problems, '2026-12-11')).toEqual(['backup_old']);
      expect(pushed).toHaveLength(before + 2);
      await api({ method: 'DELETE', url: '/api/push/subscription', payload: { endpoint: 'https://push.example/admin-phone' } });
    });
  });

  // ------------------------------------------------------------------ sync
  describe('offline sync download', () => {
    it('returns everything (deletes included) and a bookmark, then only newer changes', async () => {
      const all = (await api({ method: 'GET', url: '/api/sync?since=0' })).json();
      expect(all.seq).toBeGreaterThan(0);
      expect(all.properties.length).toBeGreaterThan(0);
      // The pin deleted earlier comes down as a tombstone so phones drop it too.
      expect(all.pins.some((p: { id: string; deleted_at: string | null }) => p.id === pinId && p.deleted_at)).toBe(true);
      expect(all.hunt_logs.length).toBeGreaterThan(0);
      expect(all.photos.length).toBeGreaterThan(0);
      expect(all.tracks.length).toBeGreaterThan(0);
      expect(all.stand_assignments.length).toBeGreaterThan(0);
      expect(all.users.map((u: { username: string }) => u.username)).toContain('kai');
      expect(all.users[0]).not.toHaveProperty('password_hash');

      const none = (await api({ method: 'GET', url: `/api/sync?since=${all.seq}` })).json();
      expect(none).toMatchObject({ seq: all.seq, properties: [], pins: [], hunt_logs: [], photos: [], tracks: [], stand_assignments: [], users: [] });

      const fresh = randomUUID();
      await api({ method: 'PUT', url: `/api/pins/${fresh}`, payload: pinBody({ name: 'New stand', type: 'stand', updated_at: at('2026-12-08T00:00:00Z') }) });
      const next = (await api({ method: 'GET', url: `/api/sync?since=${all.seq}` })).json();
      expect(next.pins.map((p: { name: string }) => p.name)).toEqual(['New stand']);
      expect(next.seq).toBeGreaterThan(all.seq);
    });

    it('needs a login', async () => {
      expect((await api({ method: 'GET', url: '/api/sync', cookies: {} })).statusCode).toBe(401);
    });
  });
});
