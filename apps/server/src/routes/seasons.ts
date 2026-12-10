// Seasons and bag limits (Milestone 10). Same sync rules as pins.
//
//   GET    /api/seasons                 every season (not deleted)
//   PUT    /api/seasons/:id             upsert, body = SeasonInput
//   DELETE /api/seasons/:id             soft delete, body = { deleted_at }
//
// Any signed-in hunter can add or change a season: it's a small group, and
// the dates and limits are public regulations, not a secret.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, seasonInputSchema, type Season } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });

export function selectSeasons(sql: Sql) {
  return sql`
    SELECT s.id, s.name, s.species,
           to_char(s.start_date, 'YYYY-MM-DD') AS start_date, to_char(s.end_date, 'YYYY-MM-DD') AS end_date,
           s.bag_limit, s.limit_per, s.limit_sex, s.notes,
           s.created_at, s.updated_at, s.deleted_at, s.created_by, s.updated_by, s.server_seq
    FROM seasons s`;
}

async function getSeason(sql: Sql, id: string): Promise<Season | undefined> {
  const [row] = await sql<Season[]>`${selectSeasons(sql)} WHERE s.id = ${id}`;
  return row;
}

export async function seasonRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/seasons', async () =>
    sql<Season[]>`${selectSeasons(sql)} WHERE s.deleted_at IS NULL ORDER BY s.start_date, s.name`);

  app.put('/api/seasons/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const s = seasonInputSchema.parse(req.body);
    const userId = currentUserId(req);
    const rows = await sql`
      INSERT INTO seasons (id, name, species, start_date, end_date, bag_limit, limit_per, limit_sex, notes,
                           updated_at, created_by, updated_by)
      VALUES (${id}, ${s.name}, ${s.species}, ${s.start_date}, ${s.end_date}, ${s.bag_limit}, ${s.limit_per},
              ${s.limit_sex}, ${s.notes}, ${s.updated_at}, ${userId}, ${userId})
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name, species = EXCLUDED.species, start_date = EXCLUDED.start_date,
        end_date = EXCLUDED.end_date, bag_limit = EXCLUDED.bag_limit, limit_per = EXCLUDED.limit_per,
        limit_sex = EXCLUDED.limit_sex, notes = EXCLUDED.notes,
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
      WHERE seasons.deleted_at IS NULL AND seasons.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (!rows.length) req.log.warn({ id, updated_at: s.updated_at }, 'Ignored older edit of %s', 'season');
    return { applied: rows.length > 0, record: await getSeason(sql, id) };
  });

  app.delete('/api/seasons/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE seasons SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getSeason(sql, id);
    if (!record) throw new HttpError(404, 'Season not found');
    return { applied: rows.length > 0, record };
  });
}
