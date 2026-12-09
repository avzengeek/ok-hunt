// The built-in "owner" account. Milestone 1 had no login, so this user was
// the creator of everything. On first run of Milestone 2 the first person to
// open the app names this account and sets its password (see routes/auth.ts).
import type { Sql } from './db';

// A fixed id so the owner is the same user on every machine and in backups.
export const OWNER_USER_ID = '00000000-0000-4000-8000-000000000001';

export async function ensureOwnerUser(sql: Sql): Promise<void> {
  await sql`
    INSERT INTO users (id, username, display_name, role)
    VALUES (${OWNER_USER_ID}, 'owner', 'Owner', 'admin')
    ON CONFLICT (id) DO NOTHING`;
}
