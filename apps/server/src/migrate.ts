// A tiny migration runner. Each file in ../migrations is run once, in name
// order, inside a transaction. Applied file names are recorded in the
// schema_migrations table. To change the schema later: add 002_something.sql.
// Never edit a migration that has already run on the server.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config';
import { connect, type Sql } from './db';

export async function runMigrations(sql: Sql, dir = config.migrationsDir): Promise<string[]> {
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`;
  const done = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const text = await fs.readFile(path.join(dir, file), 'utf8');
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
    });
    applied.push(file);
  }
  return applied;
}

// Allow running directly: `npm run migrate`
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const sql = connect(config.databaseUrl);
  runMigrations(sql)
    .then((applied) => {
      console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => sql.end());
}
