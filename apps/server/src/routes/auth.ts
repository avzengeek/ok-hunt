// Login, logout, first-run setup, change password.
//
//   GET  /api/auth/status    { setup_needed, user }   (public)
//   POST /api/auth/setup     first run only: give the owner a name + password
//   POST /api/auth/login     { username, password }
//   POST /api/auth/logout
//   POST /api/auth/password  { current_password, new_password }
import type { FastifyInstance } from 'fastify';
import { changePasswordSchema, loginSchema, setupSchema, type AuthStatus, type User } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { HttpError } from '../errors';
import { OWNER_USER_ID } from '../users';
import { hashPassword, verifyPassword } from '../passwords';
import {
  checkLoginAllowed,
  clearLoginFailures,
  currentUserId,
  endAllSessions,
  endSession,
  recordLoginFailure,
  startSession,
  userColumns,
} from '../auth';

async function setupNeeded(sql: Sql) {
  const [row] = await sql`SELECT count(*)::int AS n FROM users WHERE password_hash IS NOT NULL`;
  return row.n === 0;
}

export async function authRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/auth/status', async (req): Promise<AuthStatus> => ({
    setup_needed: await setupNeeded(sql),
    user: req.user,
  }));

  // A brand-new install has one passwordless "owner" admin (made in
  // Milestone 1 so records had a creator). The first person to open the app
  // names that account and sets its password. Keeping the same user id means
  // everything created before login existed stays attributed to them.
  app.post('/api/auth/setup', async (req, reply) => {
    const input = setupSchema.parse(req.body);
    const hash = await hashPassword(input.password);
    // The WHERE makes this a one-time action even if two people race.
    const rows = await sql`
      UPDATE users SET username = ${input.username}, display_name = ${input.display_name},
                       password_hash = ${hash}, role = 'admin', updated_at = now()
      WHERE id = ${OWNER_USER_ID}
        AND NOT EXISTS (SELECT 1 FROM users WHERE password_hash IS NOT NULL)
      RETURNING id`;
    if (!rows.length) throw new HttpError(409, 'Setup is already done. Sign in instead.');
    await startSession(sql, reply, OWNER_USER_ID);
    return { ok: true };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const { username, password } = loginSchema.parse(req.body);
    checkLoginAllowed(req.ip, username);
    const [row] = await sql<(User & { password_hash: string | null })[]>`
      SELECT ${userColumns(sql)}, u.password_hash FROM users u WHERE u.username = ${username}`;
    // verifyPassword runs even for unknown users (same timing either way).
    const ok = (await verifyPassword(password, row?.password_hash ?? null)) && row && !row.disabled;
    if (!ok) {
      recordLoginFailure(req.ip, username);
      req.log.warn({ username, ip: req.ip }, 'Failed login');
      // Same message for every failure, so it doesn't reveal which part was wrong.
      throw new HttpError(401, 'Wrong username or password.');
    }
    clearLoginFailures(req.ip, username);
    await startSession(sql, reply, row.id);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await endSession(sql, req, reply);
    return { ok: true };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const userId = currentUserId(req);
    const input = changePasswordSchema.parse(req.body);
    const [row] = await sql`SELECT password_hash FROM users WHERE id = ${userId}`;
    if (!(await verifyPassword(input.current_password, row.password_hash))) {
      throw new HttpError(400, 'Your current password is wrong.');
    }
    await sql`UPDATE users SET password_hash = ${await hashPassword(input.new_password)}, updated_at = now() WHERE id = ${userId}`;
    // Sign out other devices (a changed password should lock out a lost phone),
    // then start a fresh session here.
    await endAllSessions(sql, userId);
    await startSession(sql, reply, userId);
    return { ok: true };
  });
}
