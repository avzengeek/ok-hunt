// Milestone 1 has no login yet (that's Milestone 2). So that "created by" is
// real from day one, the server makes sure one "owner" user exists and treats
// every request as coming from them. Milestone 2 replaces currentUserId() with
// a lookup of the logged-in session — no other code has to change.
import type { FastifyRequest } from 'fastify';
import type { Sql } from './db';

// A fixed id so the owner is the same user on every machine and in backups.
export const OWNER_USER_ID = '00000000-0000-4000-8000-000000000001';

export async function ensureOwnerUser(sql: Sql): Promise<void> {
  await sql`
    INSERT INTO users (id, username, display_name, role)
    VALUES (${OWNER_USER_ID}, 'owner', 'Owner', 'admin')
    ON CONFLICT (id) DO NOTHING`;
}

export function currentUserId(_req: FastifyRequest): string {
  return OWNER_USER_ID;
}
