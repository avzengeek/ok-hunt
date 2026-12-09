// Emergency password reset, run on the server itself:
//
//   docker compose exec app node --import tsx src/resetPassword.ts <username>
//
// Prints a new random password for that account and signs it out everywhere.
// For when the only admin forgets their password (admins can reset everyone
// else's from the app). Anyone who can run this already controls the server,
// so it doesn't weaken security.
import { randomBytes } from 'node:crypto';
import { config } from './config';
import { connect } from './db';
import { hashPassword } from './passwords';

const username = process.argv[2]?.toLowerCase();
if (!username) {
  console.error('Usage: node --import tsx src/resetPassword.ts <username>');
  process.exit(1);
}
const sql = connect(config.databaseUrl);
// Easy to read aloud and type on a phone: 3 groups of 4 letters/digits.
const password = randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').match(/.{4}/g)!.join('-');
const rows = await sql`
  UPDATE users SET password_hash = ${await hashPassword(password)}, deleted_at = NULL, updated_at = now()
  WHERE username = ${username} RETURNING id`;
if (!rows.length) {
  console.error(`No user named "${username}".`);
} else {
  await sql`DELETE FROM sessions WHERE user_id = ${rows[0].id}`;
  console.log(`New password for ${username}: ${password}`);
  console.log('Sign in with it, then change it from the menu.');
}
await sql.end();
process.exitCode = rows.length ? 0 : 1;
