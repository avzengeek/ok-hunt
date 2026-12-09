// Pins (stands, blinds, cameras, ...).
//
//   GET    /api/pins?property_id=…   pins of one property (not deleted)
//   GET    /api/pins/:id
//   PUT    /api/pins/:id             upsert, body = PinInput
//   DELETE /api/pins/:id             soft delete, body = { deleted_at }
//
// Same last-write-wins rules as properties; see properties.ts for comments.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, pinInputSchema, type Pin } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ property_id: z.uuid() });

export function selectPins(sql: Sql) {
  return sql`
    SELECT p.id, p.property_id, p.type, p.name, p.notes,
           ST_AsGeoJSON(p.geom, 7)::json AS geom,
           p.good_winds, p.attributes,
           p.created_at, p.updated_at, p.deleted_at, p.created_by, p.updated_by, p.server_seq,
           u.display_name AS created_by_name
    FROM pins p
    LEFT JOIN users u ON u.id = p.created_by`;
}

export async function getPin(sql: Sql, id: string): Promise<Pin | undefined> {
  const [row] = await sql<Pin[]>`${selectPins(sql)} WHERE p.id = ${id}`;
  return row;
}

export async function pinRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/pins', async (req) => {
    const { property_id } = listQuery.parse(req.query);
    return sql<Pin[]>`
      ${selectPins(sql)}
      WHERE p.property_id = ${property_id} AND p.deleted_at IS NULL
      ORDER BY p.name`;
  });

  app.get('/api/pins/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const row = await getPin(sql, id);
    if (!row || row.deleted_at) throw new HttpError(404, 'Pin not found');
    return row;
  });

  app.put('/api/pins/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const input = pinInputSchema.parse(req.body);
    const userId = currentUserId(req);

    const [property] = await sql`SELECT deleted_at FROM properties WHERE id = ${input.property_id}`;
    if (!property || property.deleted_at) throw new HttpError(400, 'That property does not exist (or was deleted).');

    const rows = await sql`
      INSERT INTO pins (id, property_id, type, name, notes, geom, good_winds, attributes, updated_at, created_by, updated_by)
      VALUES (
        ${id}, ${input.property_id}, ${input.type}, ${input.name}, ${input.notes},
        ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(input.geom)}::text), 4326),
        ${input.good_winds}::text[], ${sql.json(input.attributes as never)},
        ${input.updated_at}, ${userId}, ${userId}
      )
      ON CONFLICT (id) DO UPDATE SET
        property_id = EXCLUDED.property_id,
        type = EXCLUDED.type,
        name = EXCLUDED.name,
        notes = EXCLUDED.notes,
        geom = EXCLUDED.geom,
        good_winds = EXCLUDED.good_winds,
        attributes = EXCLUDED.attributes,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
      WHERE pins.deleted_at IS NULL
        AND pins.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (rows.length === 0) {
      // Last-write-wins rejected this edit. Log it so nothing vanishes silently.
      req.log.warn({ id, updated_at: input.updated_at }, 'Ignored older edit of %s', 'pin');
    }
    return { applied: rows.length > 0, record: await getPin(sql, id) };
  });

  app.delete('/api/pins/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE pins SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getPin(sql, id);
    if (!record) throw new HttpError(404, 'Pin not found');
    return { applied: rows.length > 0, record };
  });
}
