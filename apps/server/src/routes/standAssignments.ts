// Stand assignments: who sits which stand or blind, on which day.
//
//   GET    /api/stand-assignments?property_id=…[&from=YYYY-MM-DD]
//   PUT    /api/stand-assignments/:id    upsert, body = StandAssignmentInput
//   DELETE /api/stand-assignments/:id    soft delete, body = { deleted_at }
//
// Two people on the same stand at the same time is ALLOWED here: a phone
// with no signal can't check what others booked, and refusing its edit when
// it reconnects would silently lose it. The app warns about clashes instead
// (assignmentConflicts in the shared package), and everyone sees both names.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, standAssignmentInputSchema, type StandAssignment } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ property_id: z.uuid(), from: z.iso.date().optional() });

export function selectAssignments(sql: Sql) {
  return sql`
    SELECT a.id, a.pin_id, p.property_id, a.user_id, to_char(a.hunt_date, 'YYYY-MM-DD') AS hunt_date,
           a.period, a.note,
           a.created_at, a.updated_at, a.deleted_at, a.created_by, a.updated_by, a.server_seq
    FROM stand_assignments a
    JOIN pins p ON p.id = a.pin_id`;
}

async function getAssignment(sql: Sql, id: string): Promise<StandAssignment | undefined> {
  const [row] = await sql<StandAssignment[]>`${selectAssignments(sql)} WHERE a.id = ${id}`;
  return row;
}

export async function standAssignmentRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/stand-assignments', async (req) => {
    const { property_id, from } = listQuery.parse(req.query);
    return sql<StandAssignment[]>`
      ${selectAssignments(sql)}
      WHERE p.property_id = ${property_id} AND a.deleted_at IS NULL
        ${from ? sql`AND a.hunt_date >= ${from}` : sql``}
      ORDER BY a.hunt_date, a.period`;
  });

  app.put('/api/stand-assignments/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const a = standAssignmentInputSchema.parse(req.body);
    const userId = currentUserId(req);

    const [pin] = await sql`SELECT deleted_at FROM pins WHERE id = ${a.pin_id}`;
    if (!pin || pin.deleted_at) throw new HttpError(400, 'That stand does not exist (or was deleted).');
    const [hunter] = await sql`SELECT id FROM users WHERE id = ${a.user_id}`;
    if (!hunter) throw new HttpError(400, 'That hunter does not exist.');

    const rows = await sql`
      INSERT INTO stand_assignments (id, pin_id, user_id, hunt_date, period, note, updated_at, created_by, updated_by)
      VALUES (${id}, ${a.pin_id}, ${a.user_id}, ${a.hunt_date}, ${a.period}, ${a.note}, ${a.updated_at}, ${userId}, ${userId})
      ON CONFLICT (id) DO UPDATE SET
        pin_id = EXCLUDED.pin_id, user_id = EXCLUDED.user_id, hunt_date = EXCLUDED.hunt_date,
        period = EXCLUDED.period, note = EXCLUDED.note,
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
      WHERE stand_assignments.deleted_at IS NULL AND stand_assignments.updated_at <= EXCLUDED.updated_at
      RETURNING id`;
    if (!rows.length) req.log.warn({ id, updated_at: a.updated_at }, 'Ignored older edit of %s', 'stand assignment');
    return { applied: rows.length > 0, record: await getAssignment(sql, id) };
  });

  app.delete('/api/stand-assignments/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE stand_assignments SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getAssignment(sql, id);
    if (!record) throw new HttpError(404, 'Assignment not found');
    return { applied: rows.length > 0, record };
  });
}
