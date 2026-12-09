// Hunter accounts. Admins create them (there's no public sign-up page).
//
//   GET   /api/users          everyone (for "who was on this hunt")
//   POST  /api/users          admin: create
//   PATCH /api/users/:id      admin: rename, change role, reset password, disable
//
// Users are never deleted: old hunt logs keep showing who was there.
// "Disabled" uses the deleted_at column and blocks login.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createUserSchema, updateUserSchema, type User } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { HttpError } from '../errors';
import { endAllSessions, requireAdmin, userColumns } from '../auth';
import { hashPassword } from '../passwords';
import { randomUUID } from 'node:crypto';

const idParams = z.object({ id: z.uuid() });

async function getUser(sql: Sql, id: string) {
  const [row] = await sql<User[]>`SELECT ${userColumns(sql)} FROM users u WHERE u.id = ${id}`;
  return row;
}

export async function userRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/users', async () => {
    // Only accounts that have been set up (the unnamed owner of a fresh
    // install doesn't count).
    return sql<User[]>`
      SELECT ${userColumns(sql)} FROM users u
      WHERE u.password_hash IS NOT NULL
      ORDER BY (u.deleted_at IS NOT NULL), lower(u.display_name)`;
  });

  app.post('/api/users', async (req) => {
    requireAdmin(req);
    const input = createUserSchema.parse(req.body);
    const id = randomUUID();
    const rows = await sql`
      INSERT INTO users (id, username, display_name, role, password_hash)
      VALUES (${id}, ${input.username}, ${input.display_name}, ${input.role}, ${await hashPassword(input.password)})
      ON CONFLICT (username) DO NOTHING
      RETURNING id`;
    if (!rows.length) throw new HttpError(409, `The username "${input.username}" is taken.`);
    return getUser(sql, id);
  });

  app.patch('/api/users/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = idParams.parse(req.params);
    const input = updateUserSchema.parse(req.body);
    const user = await getUser(sql, id);
    if (!user) throw new HttpError(404, 'User not found');
    // Guard rails so the group can't lock itself out.
    if (id === admin.id && (input.disabled || input.role === 'member')) {
      throw new HttpError(400, "You can't disable yourself or remove your own admin role.");
    }
    await sql.begin(async (tx) => {
      if (input.display_name !== undefined) await tx`UPDATE users SET display_name = ${input.display_name} WHERE id = ${id}`;
      if (input.role !== undefined) await tx`UPDATE users SET role = ${input.role} WHERE id = ${id}`;
      if (input.password !== undefined) {
        await tx`UPDATE users SET password_hash = ${await hashPassword(input.password)} WHERE id = ${id}`;
      }
      if (input.disabled !== undefined) {
        await tx`UPDATE users SET deleted_at = ${input.disabled ? tx`now()` : null} WHERE id = ${id}`;
      }
      await tx`UPDATE users SET updated_at = now() WHERE id = ${id}`;
    });
    // A reset password or a disabled account signs that person out everywhere.
    if (input.password !== undefined || input.disabled) await endAllSessions(sql, id);
    return getUser(sql, id);
  });
}
