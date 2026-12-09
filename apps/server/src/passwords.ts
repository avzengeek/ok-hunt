// Password hashing with scrypt, which is built into Node.
//
// WHY scrypt and not argon2 (the plan said argon2): both are "slow on
// purpose" hashes made for passwords. argon2 needs a native add-on that must
// be compiled for the server's CPU; scrypt ships with Node, so the Docker
// image stays simple and builds the same on x86 and ARM. With these settings
// a guess costs ~50 ms and 16 MB of memory, which is plenty for a private app.
//
// Stored format:  scrypt$N$r$p$<salt base64>$<hash base64>
// Keeping the settings inside the string means we can raise them later and
// old hashes still verify.
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const scrypt = (password: string, salt: Buffer, keylen: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );

const N = 16384, R = 8, P = 1, KEYLEN = 32;

export const MIN_PASSWORD_LENGTH = 8;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // No stored hash: still do the work, so a wrong username takes as long as a
  // wrong password (otherwise timing reveals which usernames exist).
  const parts = (stored ?? DUMMY).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p),
  });
  return stored !== null && timingSafeEqual(actual, expected);
}

// A real hash of a random password, used by verifyPassword() above.
const DUMMY = await hashPassword(randomBytes(12).toString('hex'));
