// Properties (hunting areas) and their boundary polygons.
//
//   GET    /api/properties          list (not deleted)
//   GET    /api/properties/:id
//   PUT    /api/properties/:id      create-or-update ("upsert"), body = PropertyInput
//   DELETE /api/properties/:id      soft delete (also soft-deletes its pins)
//   POST   /api/properties/:id/merge  body { from_id }: move everything from
//                                    from_id into :id, then delete from_id
//
// A boundary can be several separate pieces (fields that don't touch).
//
// Why PUT with a client id instead of POST? The phone makes the id, so sending
// the same request twice (flaky signal, retry) can't create duplicates. Offline
// sync in Milestone 4 replays exactly these requests.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, propertyInputSchema, type Property } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });
const mergeInputSchema = z.object({ from_id: z.uuid() });

const SQ_METERS_PER_ACRE = 4046.8564224;

/**
 * The SELECT list that turns a row into the JSON the client gets.
 * ST_AsGeoJSON converts PostGIS geometry to GeoJSON (7 decimals ≈ 1 cm).
 * Casting to ::geography makes ST_Area return square meters on the real
 * Earth, rather than meaningless "square degrees".
 */
export function selectProperties(sql: Sql) {
  return sql`
    SELECT p.id, p.name, p.notes, p.timezone, p.north_locations,
           ST_AsGeoJSON(p.boundary, 7)::json AS boundary,
           ST_AsGeoJSON(p.center, 7)::json   AS center,
           round((ST_Area(p.boundary::geography) / ${SQ_METERS_PER_ACRE})::numeric, 1)::float8 AS acres,
           p.created_at, p.updated_at, p.deleted_at, p.created_by, p.updated_by, p.server_seq
    FROM properties p`;
}

export async function getProperty(sql: Sql, id: string): Promise<Property | undefined> {
  const [row] = await sql<Property[]>`${selectProperties(sql)} WHERE p.id = ${id}`;
  return row;
}

/** Reject self-intersecting polygons etc. with a readable reason. */
async function assertValidBoundary(sql: Sql, geojson: string | null) {
  if (!geojson) return;
  // Check each piece on its own. Pieces that overlap or share an edge are
  // fine (they get joined below); a piece whose own lines cross is not.
  const bad = await sql<{ n: number; reason: string }[]>`
    SELECT d.path[1] AS n, ST_IsValidReason(d.geom) AS reason
    FROM ST_Dump(ST_GeomFromGeoJSON(${geojson}::text)) d
    WHERE NOT ST_IsValid(d.geom)`;
  if (bad.length) {
    const which = bad[0].n ? ` (piece ${bad[0].n})` : '';
    throw new HttpError(400, `Boundary shape is not valid${which}: ${bad[0].reason}. Lines may cross each other. Try redrawing it.`);
  }
}

/**
 * SQL that turns the GeoJSON into what's stored: one MultiPolygon, with any
 * pieces that overlap or touch along an edge joined into one (ST_Union).
 * Separate fields stay separate pieces. NULL stays NULL.
 */
function storedBoundary(sql: Sql, geojson: string | null) {
  return sql`(
    SELECT ST_Multi(ST_Union(d.geom))
    FROM ST_Dump(ST_SetSRID(ST_GeomFromGeoJSON(${geojson}::text), 4326)) d
  )`;
}

export async function propertyRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/properties', async () => {
    return sql<Property[]>`${selectProperties(sql)} WHERE p.deleted_at IS NULL ORDER BY p.name`;
  });

  app.get('/api/properties/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const row = await getProperty(sql, id);
    if (!row || row.deleted_at) throw new HttpError(404, 'Property not found');
    return row;
  });

  app.put('/api/properties/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const input = propertyInputSchema.parse(req.body);
    const userId = currentUserId(req);
    const boundary = input.boundary ? JSON.stringify(input.boundary) : null;
    await assertValidBoundary(sql, boundary);

    // INSERT ... ON CONFLICT DO UPDATE is an "upsert". The WHERE clause is
    // last-write-wins: only overwrite if the incoming edit is at least as new
    // as what we have, and never edit a deleted record (deletes are final).
    // If the WHERE fails, no row comes back and `applied` is false.
    const rows = await sql`
      WITH input AS (SELECT ${storedBoundary(sql, boundary)} AS b)
      INSERT INTO properties (id, name, notes, timezone, north_locations, boundary, center, updated_at, created_by, updated_by)
      -- The ::casts tell Postgres each parameter's type (in INSERT ... SELECT
      -- it can't work them out on its own).
      SELECT ${id}::uuid, ${input.name}::text, ${input.notes}::text, ${input.timezone}::text,
             ${sql.json(input.north_locations)}::jsonb,
             b, ST_PointOnSurface(b), ${input.updated_at}::timestamptz, ${userId}::uuid, ${userId}::uuid
      FROM input
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        notes = EXCLUDED.notes,
        timezone = EXCLUDED.timezone,
        north_locations = EXCLUDED.north_locations,
        boundary = EXCLUDED.boundary,
        center = EXCLUDED.center,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
      WHERE properties.deleted_at IS NULL
        AND properties.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (rows.length === 0) {
      // Last-write-wins rejected this edit. Log it so nothing vanishes silently.
      req.log.warn({ id, updated_at: input.updated_at }, 'Ignored older edit of %s', 'property');
    }
    return { applied: rows.length > 0, record: await getProperty(sql, id) };
  });

  app.delete('/api/properties/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const existing = await getProperty(sql, id);
    if (!existing) throw new HttpError(404, 'Property not found');

    // A transaction: either the property AND its pins are deleted, or nothing is.
    await sql.begin(async (tx) => {
      await tx`
        UPDATE properties SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
        WHERE id = ${id} AND deleted_at IS NULL`;
      await tx`
        UPDATE pins SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
        WHERE property_id = ${id} AND deleted_at IS NULL`;
    });
    return { applied: !existing.deleted_at, record: await getProperty(sql, id) };
  });

  // Combine two properties: everything on `from_id` (its boundary pieces,
  // pins, hunt logs, tracks, photos, stand bookings) moves to :id, and
  // `from_id` is deleted. For fields first made as separate properties.
  // Needs signal (it's one step on the server, so nothing half-moves).
  app.post('/api/properties/:id/merge', async (req) => {
    const { id } = idParams.parse(req.params);
    const { from_id } = mergeInputSchema.parse(req.body);
    const userId = currentUserId(req);
    if (from_id === id) throw new HttpError(400, 'Pick a different property to combine with.');
    const [into, from] = [await getProperty(sql, id), await getProperty(sql, from_id)];
    if (!into || into.deleted_at || !from || from.deleted_at) throw new HttpError(404, 'Property not found');

    await sql.begin(async (tx) => {
      // Both boundaries become one; touching pieces are joined, the rest stay separate.
      await tx`
        UPDATE properties p SET
          boundary = j.b, center = ST_PointOnSurface(j.b),
          updated_at = now(), updated_by = ${userId}
        FROM (
          SELECT ST_Multi(ST_Union(d.geom)) AS b
          FROM properties q, ST_Dump(q.boundary) d
          WHERE q.id IN (${id}, ${from_id})
        ) j
        WHERE p.id = ${id} AND j.b IS NOT NULL`;
      // Move everything that belongs to a property. updated_at = now() so
      // phones take the server's copy (last-write-wins) on their next sync.
      for (const table of ['pins', 'hunt_logs', 'tracks', 'photos'] as const) {
        await tx`UPDATE ${tx(table)} SET property_id = ${id}, updated_at = now(), updated_by = ${userId}
                 WHERE property_id = ${from_id}`;
      }
      // Bookings get their property from their pin; touch them so phones re-sync them.
      await tx`UPDATE stand_assignments SET updated_at = now()
               WHERE pin_id IN (SELECT id FROM pins WHERE property_id = ${id}) AND deleted_at IS NULL`;
      await tx`UPDATE properties SET deleted_at = now(), updated_at = now(), updated_by = ${userId}
               WHERE id = ${from_id}`;
    });
    return { applied: true, record: await getProperty(sql, id) };
  });
}
