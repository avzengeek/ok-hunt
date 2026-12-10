// GPS tracks: a walk to a stand, a blood trail, anything recorded with the
// phone's GPS.
//
//   GET    /api/tracks?property_id=…   tracks of one property (not deleted)
//   PUT    /api/tracks/:id             upsert, body = TrackInput
//   DELETE /api/tracks/:id             soft delete, body = { deleted_at }
//
// Same last-write-wins rules as pins (see properties.ts for the comments).
//
// STORAGE: one PostGIS LineStringM per track. "M" is an extra number on each
// vertex; we keep the GPS fix time there (Unix seconds), so a track remembers
// WHEN as well as WHERE. GeoJSON has no place for M, so the API sends points
// as plain [lng, lat, time] arrays instead of a GeoJSON geometry.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, trackInputSchema, type Track } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ property_id: z.uuid() });

export function selectTracks(sql: Sql) {
  return sql`
    SELECT t.id, t.property_id, t.name, t.kind, t.notes,
           -- Each vertex back to [lng, lat, time], in order.
           (SELECT json_agg(json_build_array(
                     round(ST_X(d.geom)::numeric, 7), round(ST_Y(d.geom)::numeric, 7), ST_M(d.geom)::bigint)
                   ORDER BY d.path)
            FROM ST_DumpPoints(t.geom) d) AS points,
           -- Length on the real (curved) earth, in meters. geography doesn't
           -- take the M values, so drop them first.
           round(ST_Length(ST_Force2D(t.geom)::geography))::int AS length_m,
           t.started_at, t.ended_at,
           t.created_at, t.updated_at, t.deleted_at, t.created_by, t.updated_by, t.server_seq,
           u.display_name AS created_by_name
    FROM tracks t
    LEFT JOIN users u ON u.id = t.created_by`;
}

async function getTrack(sql: Sql, id: string): Promise<Track | undefined> {
  const [row] = await sql<Track[]>`${selectTracks(sql)} WHERE t.id = ${id}`;
  return row;
}

export async function trackRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/tracks', async (req) => {
    const { property_id } = listQuery.parse(req.query);
    return sql<Track[]>`
      ${selectTracks(sql)}
      WHERE t.property_id = ${property_id} AND t.deleted_at IS NULL
      ORDER BY t.started_at DESC`;
  });

  app.put('/api/tracks/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const t = trackInputSchema.parse(req.body);
    const userId = currentUserId(req);

    const [property] = await sql`SELECT deleted_at FROM properties WHERE id = ${t.property_id}`;
    if (!property || property.deleted_at) throw new HttpError(400, 'That property does not exist (or was deleted).');

    // Well-Known Text, e.g. "LINESTRING M (-97.05 36.12 1764300000, ...)".
    // Zod already checked every value is a number, so this is safe to build.
    const wkt = `LINESTRING M (${t.points.map(([x, y, m]) => `${x} ${y} ${m}`).join(', ')})`;
    const startedAt = new Date(t.points[0][2] * 1000).toISOString();
    const endedAt = new Date(t.points[t.points.length - 1][2] * 1000).toISOString();

    const rows = await sql`
      INSERT INTO tracks (id, property_id, name, kind, notes, geom, started_at, ended_at, updated_at, created_by, updated_by)
      VALUES (${id}, ${t.property_id}, ${t.name}, ${t.kind}, ${t.notes}, ST_GeomFromText(${wkt}, 4326),
              ${startedAt}, ${endedAt}, ${t.updated_at}, ${userId}, ${userId})
      ON CONFLICT (id) DO UPDATE SET
        property_id = EXCLUDED.property_id, name = EXCLUDED.name, kind = EXCLUDED.kind,
        notes = EXCLUDED.notes, geom = EXCLUDED.geom,
        started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at,
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
      WHERE tracks.deleted_at IS NULL AND tracks.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (!rows.length) req.log.warn({ id, updated_at: t.updated_at }, 'Ignored older edit of %s', 'track');
    return { applied: rows.length > 0, record: await getTrack(sql, id) };
  });

  app.delete('/api/tracks/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE tracks SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getTrack(sql, id);
    if (!record) throw new HttpError(404, 'Track not found');
    return { applied: rows.length > 0, record };
  });
}
