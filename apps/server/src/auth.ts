// Sessions: who is making this request?
//
// HOW LOGIN WORKS
// 1. You log in with a username + password.
// 2. The server makes a long random token, sends it to the browser as a
//    cookie, and stores only a SHA-256 hash of it in the `sessions` table.
// 3. The browser sends the cookie back on every request automatically. The
//    server hashes it, finds the session, and knows who you are.
//
// The cookie is:
//   httpOnly  - page JavaScript can't read it (limits damage from any XSS bug)
//   SameSite=Lax - other websites can't make your browser send it on their
//                  forms/scripts (blocks cross-site request forgery)
//   Secure    - only sent over https, when the request came in over https
//               (Tailscale Serve); left off for plain http on localhost.
// Sessions last 90 days and are extended while you keep using the app, so
// hunters stay signed in for the season.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { User } from '@ok-hunt/shared';
import type { Sql } from './db';
import { HttpError } from './errors';

export const SESSION_COOKIE = 'okhunt_session';
const SESSION_DAYS = 90;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook for every logged-in /api request. */
    user: User | null;
  }
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const userColumns = (sql: Sql) =>
  sql`u.id, u.username, u.display_name, u.role, (u.deleted_at IS NOT NULL) AS disabled`;

export async function startSession(sql: Sql, reply: FastifyReply, userId: string) {
  const token = randomBytes(32).toString('base64url');
  await sql`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${hashToken(token)}, ${userId}, now() + ${`${SESSION_DAYS} days`}::interval)`;
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: SESSION_DAYS * 24 * 3600,
  });
}

export async function endSession(sql: Sql, req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await sql`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`;
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Logs a user out everywhere (password reset, account disabled). */
export async function endAllSessions(sql: Sql, userId: string) {
  await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
}

async function userFromCookie(sql: Sql, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const [row] = await sql<User[]>`
    UPDATE sessions s SET
      last_seen_at = now(),
      -- Slide the expiry forward, at most once an hour (fewer writes).
      expires_at = CASE WHEN s.last_seen_at < now() - interval '1 hour'
                        THEN now() + ${`${SESSION_DAYS} days`}::interval ELSE s.expires_at END
    FROM users u
    WHERE s.token_hash = ${hashToken(token)}
      AND s.expires_at > now()
      AND u.id = s.user_id AND u.deleted_at IS NULL
    RETURNING ${userColumns(sql)}`;
  return row ?? null;
}

// These work without logging in. Everything else under /api needs a session.
const PUBLIC = new Set(['/api/health', '/api/auth/status', '/api/auth/login', '/api/auth/setup']);

export function registerAuthHook(app: FastifyInstance, sql: Sql) {
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/')) return; // the web app's own files are public
    req.user = await userFromCookie(sql, req.cookies[SESSION_COOKIE]);
    if (!req.user && !PUBLIC.has(path)) throw new HttpError(401, 'Please sign in.');
  });
}

/** The logged-in user's id. Only call from routes that require login. */
export function currentUserId(req: FastifyRequest): string {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  return req.user.id;
}

export function requireAdmin(req: FastifyRequest): User {
  if (req.user?.role !== 'admin') throw new HttpError(403, 'Only an admin can do that.');
  return req.user;
}

// ---- Login rate limit ----
// After 10 wrong passwords for one username (or from one address) in 15
// minutes, further tries are refused until the window passes. Kept in memory:
// a restart clears it, which is fine for a private app behind Tailscale.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const failures = new Map<string, number[]>();

function recent(key: string) {
  const now = Date.now();
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(key, list);
  else failures.delete(key);
  return list;
}

export function checkLoginAllowed(ip: string, username: string) {
  if (recent(`ip:${ip}`).length >= MAX_FAILURES || recent(`user:${username}`).length >= MAX_FAILURES) {
    throw new HttpError(429, 'Too many wrong passwords. Wait 15 minutes and try again.');
  }
}

export function recordLoginFailure(ip: string, username: string) {
  for (const key of [`ip:${ip}`, `user:${username}`]) failures.set(key, [...recent(key), Date.now()]);
}

export function clearLoginFailures(ip: string, username: string) {
  failures.delete(`ip:${ip}`);
  failures.delete(`user:${username}`);
}
